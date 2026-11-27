---@meta

---Enqueue a Lua coroutine to be driven asynchronously by the Millennium lua-host event loop.
---@param co thread
function millennium.start_coroutine(co) end

---@class json
local json = {}

---Decode a JSON string into a Lua value.
---@param str string
---@return any
function json.decode(str) end

---Encode a Lua value into a JSON string.
---@param val any
---@return string
function json.encode(val) end
