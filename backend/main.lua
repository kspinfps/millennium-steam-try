---@class ExchangeRateState
---@field rate number
---@field updated_at number
---@field source string
---@field refreshing boolean
---@field error string
---@field rev number
---@field enabled boolean
---@field show_usd boolean
---@field show_original_usd boolean
---@field convert_client_ui boolean

local logger        = require("logger")
local millennium    = require("millennium")
local exchange_rate = require("exchange_rate")

---@type string|nil
local cached_icon_svg = nil

---@ffi
---@return ExchangeRateState
function get_state()
    return exchange_rate.get_state()
end

---@ffi
---@return ExchangeRateState
function request_refresh()
    return exchange_rate.request_refresh()
end

---@ffi
---@return string
function get_icon_svg()
    if cached_icon_svg == nil then
        cached_icon_svg = millennium.assets.read("resources/icon.svg") or ""
    end
    return cached_icon_svg
end

local function on_load()
    exchange_rate.init()
    logger:info("Steam TRY loaded with Millennium " .. tostring(millennium.version()))
    millennium.ready()
end

local function on_frontend_loaded()
    exchange_rate.warmup()
end

local function on_unload()
    exchange_rate.shutdown()
    logger:info("Steam TRY unloaded")
end

return {
    on_load = on_load,
    on_frontend_loaded = on_frontend_loaded,
    on_unload = on_unload,
}
