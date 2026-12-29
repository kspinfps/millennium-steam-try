local ok_json, json_mod = pcall(require, "json")
if not ok_json then
    ok_json, json_mod = pcall(require, "cjson")
end
local http       = require("http")
local millennium = require("millennium")
local logger     = require("logger")

local M = {}

local TTL_SECONDS           = 1800
local FAIL_COOLDOWN_SECONDS = 60
local HTTP_TIMEOUT_SECONDS  = 3
local HTTP_USER_AGENT       = "Millennium-Steam-TRY/1.2.0 (+https://github.com/kspinfps/millennium-steam-try)"
local REFRESH_WATCHDOG_SECONDS = 30
local CLOCK_SKEW_TOLERANCE = 300
local MIN_VALID_RATE        = 1
local MAX_VALID_RATE        = 10000

local SOURCES = {
    {
        name = "binance-vision",
        family = "binance",
        url = "https://data-api.binance.vision/api/v3/ticker/price?symbol=USDTTRY",
        extract = function(parsed)
            if type(parsed) ~= "table" then
                return nil
            end
            if type(parsed.price) == "string" or type(parsed.price) == "number" then
                return tonumber(parsed.price)
            end
            return nil
        end,
    },
    {
        name = "binance",
        family = "binance",
        url = "https://api.binance.com/api/v3/ticker/price?symbol=USDTTRY",
        extract = function(parsed)
            if type(parsed) ~= "table" then
                return nil
            end
            if type(parsed.price) == "string" or type(parsed.price) == "number" then
                return tonumber(parsed.price)
            end
            return nil
        end,
    },
    {
        name = "open-er-api",
        family = "open-er-api",
        url = "https://open.er-api.com/v6/latest/USD",
        extract = function(parsed)
            if type(parsed) ~= "table" or type(parsed.rates) ~= "table" then
                return nil
            end
            local try_val = parsed.rates.TRY
            if type(try_val) == "string" or type(try_val) == "number" then
                return tonumber(try_val)
            end
            return nil
        end,
    },
    {
        name = "frankfurter",
        family = "frankfurter",
        url = "https://api.frankfurter.app/latest?from=USD&to=TRY",
        extract = function(parsed)
            if type(parsed) ~= "table" or type(parsed.rates) ~= "table" then
                return nil
            end
            local try_val = parsed.rates.TRY
            if type(try_val) == "string" or type(try_val) == "number" then
                return tonumber(try_val)
            end
            return nil
        end,
    },
}

local state = {
    rate              = 0,
    updated_at        = 0,
    source            = "",
    refreshing        = false,
    error             = "",
    rev               = 0,
    last_attempt_at   = 0,
    enabled           = true,
    show_usd          = false,
    show_original_usd = false,
    convert_client_ui = true,
}

---@type function|nil
local unsubscribe_config = nil

---@type thread|nil
local active_worker_co = nil
local refresh_started_at = 0
local refresh_gen = 0

---@param val any
---@param default boolean
---@return boolean
local function config_bool(val, default)
    if val == true or val == "true" or val == 1 or val == "1" then
        return true
    elseif val == false or val == "false" or val == 0 or val == "0" then
        return false
    end
    return default
end

---@param rate number|nil
---@return boolean
local function is_valid_rate(rate)
    return type(rate) == "number" and rate > MIN_VALID_RATE and rate < MAX_VALID_RATE
end

---@param now number
---@return boolean
local function is_stale(now)
    return state.rate <= 0 or state.updated_at <= 0
        or state.updated_at > now + CLOCK_SKEW_TOLERANCE
        or (now - state.updated_at) >= TTL_SECONDS
end

---@return ExchangeRateState
local function build_snapshot()
    return {
        rate              = state.rate,
        updated_at        = state.updated_at,
        source            = state.source,
        refreshing        = state.refreshing,
        error             = state.error,
        rev               = state.rev,
        enabled           = state.enabled,
        show_usd          = state.show_usd,
        show_original_usd = state.show_original_usd,
        convert_client_ui = state.convert_client_ui,
    }
end

local function fetch_rate_worker(my_gen)
    if not ok_json or type(json_mod) ~= "table" or type(json_mod.decode) ~= "function" then
        return "JSON decoder unavailable (json/cjson)"
    end

    local candidates = {}
    local last_err = "all exchange rate sources failed"
    for _, src in ipairs(SOURCES) do
        if my_gen ~= refresh_gen then return end
        local res, req_err = http.get(src.url, {
            timeout = HTTP_TIMEOUT_SECONDS,
            user_agent = HTTP_USER_AGENT,
        })
        if my_gen ~= refresh_gen then return end

        if res and res.status == 200 and type(res.body) == "string" then
            local ok, parsed = pcall(json_mod.decode, res.body)
            if ok and type(parsed) == "table" then
                local ok_ext, rate = pcall(src.extract, parsed)
                if ok_ext and is_valid_rate(rate) then
                    local now = os.time()
                    local age = now - state.updated_at
                    local outlier = state.rate > 0 and state.updated_at > 0 and age >= 0 and age < 86400
                        and math.abs(rate - state.rate) / state.rate > 0.25
                    if outlier then
                        for _, candidate in ipairs(candidates) do
                            if src.family ~= candidate.family
                                and math.abs(rate - candidate.rate) / candidate.rate <= 0.10 then
                                outlier = false
                                break
                            end
                        end
                    end

                    if outlier then
                        candidates[#candidates + 1] = { rate = rate, source = src.name, family = src.family }
                    else
                        state.rate = rate
                        state.updated_at = now
                        state.source = src.name
                        state.error = ""
                        state.rev = state.rev + 1

                        millennium.config.set("cached_rate", rate)
                        millennium.config.set("cached_rate_ts", now)
                        millennium.config.set("cached_source", src.name)

                        logger:info(string.format("Exchange rate updated: 1 USD = %.4f TRY (%s)", rate, src.name))
                        return
                    end
                elseif not ok_ext then
                    last_err = src.name .. ": extract error: " .. tostring(rate)
                else
                    last_err = src.name .. ": invalid rate value"
                end
            else
                last_err = src.name .. ": invalid JSON response"
            end
        else
            local status = res and tostring(res.status) or tostring(req_err or "request failed")
            last_err = src.name .. ": " .. status
        end
    end

    if candidates[1] then
        return candidates[1].source .. ": unconfirmed exchange rate change (>25%)"
    end
    return last_err
end

local function finish_refresh(my_gen, err)
    if my_gen ~= refresh_gen then return end
    state.refreshing = false
    active_worker_co = nil
    if err then
        state.error = tostring(err)
        state.last_attempt_at = os.time()
        state.rev = state.rev + 1
        logger:warn("Failed to refresh USD/TRY exchange rate: " .. state.error)
    end
end

---@param force boolean
---@return boolean started
function M.trigger_refresh(force)
    local now = os.time()
    if state.refreshing and (refresh_started_at == 0
        or now - refresh_started_at >= REFRESH_WATCHDOG_SECONDS
        or refresh_started_at > now + CLOCK_SKEW_TOLERANCE) then
        refresh_gen = refresh_gen + 1
        state.refreshing = false
        active_worker_co = nil
        state.last_attempt_at = 0
        logger:warn("Exchange rate refresh timed out, releasing lock")
    end
    if state.last_attempt_at > now + CLOCK_SKEW_TOLERANCE then
        state.last_attempt_at = 0
    end
    if state.refreshing then return false end
    if not force then
        if not is_stale(now) then return false end
        if state.last_attempt_at > 0 and (now - state.last_attempt_at) < FAIL_COOLDOWN_SECONDS then
            return false
        end
    end

    refresh_gen = refresh_gen + 1
    local my_gen = refresh_gen
    refresh_started_at = now
    state.refreshing = true
    state.last_attempt_at = now

    local function run()
        local ok, err = pcall(fetch_rate_worker, my_gen)
        if not ok then err = "Exchange rate worker error: " .. tostring(err) end
        finish_refresh(my_gen, err)
    end

    if type(millennium.start_coroutine) == "function" then
        local co = coroutine.create(run)
        active_worker_co = co
        local ok, started = pcall(millennium.start_coroutine, co)
        if ok and started ~= false then return true end
        active_worker_co = nil
    end

    -- Only an existing worker coroutine can safely run the HTTP fallback.
    local ok_co, running, is_main = pcall(coroutine.running)
    if ok_co and running ~= nil and not is_main then
        run()
        return true
    end
    finish_refresh(my_gen, "Coroutine scheduler unavailable")
    return false
end

function M.init()
    local cached_rate = tonumber(millennium.config.get("cached_rate"))
    local cached_ts = tonumber(millennium.config.get("cached_rate_ts")) or 0
    local cached_source = millennium.config.get("cached_source")

    if is_valid_rate(cached_rate) then
        state.rate = cached_rate
        state.updated_at = cached_ts > os.time() + CLOCK_SKEW_TOLERANCE and 0 or cached_ts
        state.source = type(cached_source) == "string" and cached_source or ""
    end

    state.enabled = config_bool(millennium.config.get("enabled"), true)
    state.show_usd = config_bool(millennium.config.get("show_usd"), false)
    state.show_original_usd = config_bool(millennium.config.get("show_original_usd"), false)
    state.convert_client_ui = config_bool(millennium.config.get("convert_client_ui"), true)

    if unsubscribe_config then
        pcall(unsubscribe_config)
        unsubscribe_config = nil
    end

    unsubscribe_config = millennium.config.on_change(function(key, value)
        if key == "enabled" then
            state.enabled = config_bool(value, true)
        elseif key == "show_usd" then
            state.show_usd = config_bool(value, false)
        elseif key == "show_original_usd" then
            state.show_original_usd = config_bool(value, false)
        elseif key == "convert_client_ui" then
            state.convert_client_ui = config_bool(value, true)
        else
            return
        end
        state.rev = state.rev + 1
    end)
end

function M.warmup()
    if state.refreshing or is_stale(os.time()) then
        M.trigger_refresh(false)
    end
end

function M.shutdown()
    if unsubscribe_config then
        pcall(unsubscribe_config)
        unsubscribe_config = nil
    end
end

---@return ExchangeRateState
function M.get_state()
    if state.refreshing or is_stale(os.time()) then
        M.trigger_refresh(false)
    end
    return build_snapshot()
end

---@return ExchangeRateState
function M.request_refresh()
    M.trigger_refresh(true)
    return build_snapshot()
end

return M
