local json       = require("json")
local http       = require("http")
local millennium = require("millennium")
local logger     = require("logger")

local M = {}

local TTL_SECONDS           = 1800
local FAIL_COOLDOWN_SECONDS = 60
local HTTP_TIMEOUT_SECONDS  = 3
local HTTP_USER_AGENT       = "Millennium-Steam-TRY/1.1.0 (+https://github.com/kspinfps/millennium-steam-try)"
local MIN_VALID_RATE        = 1
local MAX_VALID_RATE        = 10000

local SOURCES = {
    {
        name = "binance-vision",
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

---@param val any
---@param default boolean
---@return boolean
local function config_bool(val, default)
    if val == nil then
        return default
    end
    return val == true
end

---@param rate number|nil
---@return boolean
local function is_valid_rate(rate)
    return type(rate) == "number" and rate > MIN_VALID_RATE and rate < MAX_VALID_RATE
end

---@param now number
---@return boolean
local function is_stale(now)
    return state.rate <= 0 or state.updated_at <= 0 or (now - state.updated_at) >= TTL_SECONDS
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

local function fetch_rate_impl()
    local last_err = "all exchange rate sources failed"

    for i = 1, #SOURCES do
        local src = SOURCES[i]
        local res, req_err = http.get(src.url, {
            timeout = HTTP_TIMEOUT_SECONDS,
            user_agent = HTTP_USER_AGENT,
        })

        if res and res.status == 200 and type(res.body) == "string" then
            local ok, parsed = pcall(json.decode, res.body)
            if ok and type(parsed) == "table" then
                local ok_ext, rate = pcall(src.extract, parsed)
                if ok_ext and is_valid_rate(rate) then
                    local now = os.time()
                    state.rate = rate
                    state.updated_at = now
                    state.source = src.name
                    state.error = ""
                    state.refreshing = false
                    state.rev = state.rev + 1

                    millennium.config.set("cached_rate", rate)
                    millennium.config.set("cached_rate_ts", now)
                    millennium.config.set("cached_source", src.name)

                    logger:info(string.format("Exchange rate updated: 1 USD = %.4f TRY (%s)", rate, src.name))
                    return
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

    state.error = last_err
    state.refreshing = false
    state.last_attempt_at = os.time()
    state.rev = state.rev + 1
    logger:warn("Failed to refresh USD/TRY exchange rate: " .. last_err)
end

local function fetch_rate_worker()
    local ok, err = pcall(fetch_rate_impl)
    if not ok then
        state.error = tostring(err)
        state.last_attempt_at = os.time()
        state.rev = state.rev + 1
        logger:error("Exchange rate worker error: " .. tostring(err))
    end
    state.refreshing = false
end

---@param force boolean
---@return boolean started
function M.trigger_refresh(force)
    if state.refreshing then
        return false
    end

    local now = os.time()
    if not force then
        if not is_stale(now) then
            return false
        end
        if state.last_attempt_at > 0 and (now - state.last_attempt_at) < FAIL_COOLDOWN_SECONDS then
            return false
        end
    end

    state.refreshing = true
    state.last_attempt_at = now

    if type(millennium.start_coroutine) == "function" then
        local co = coroutine.create(function()
            local ok, err = pcall(fetch_rate_worker)
            active_worker_co = nil
            if not ok then
                state.refreshing = false
                state.error = "Beklenmeyen kur hatası: " .. tostring(err)
                logger:error("Exchange rate coroutine error: " .. tostring(err))
            end
        end)
        active_worker_co = co
        millennium.start_coroutine(co)
        return true
    end

    state.refreshing = false
    state.error = "millennium.start_coroutine unavailable"
    logger:warn("Cannot refresh exchange rate asynchronously: millennium.start_coroutine is unavailable")
    return false
end

function M.init()
    local cached_rate = tonumber(millennium.config.get("cached_rate"))
    local cached_ts = tonumber(millennium.config.get("cached_rate_ts")) or 0
    local cached_source = millennium.config.get("cached_source")

    if is_valid_rate(cached_rate) then
        state.rate = cached_rate
        state.updated_at = cached_ts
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
    if is_stale(os.time()) then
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
    if is_stale(os.time()) then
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
