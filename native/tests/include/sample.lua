-- test library for "-- include:" (tests/include.lua)
--[[ long
comment ]]
local M = {}
local long = [[
two
lines]]
local odd = [==[with ]] inside and "quotes" and \backslashes]==]
M.text = "hello -- not a comment" .. 'and \'this\' neither'
M.newline = "one\
two"
function M.sum(a, b)   -- comment at the end
  return a + b
end
M.long, M.odd = long, odd
local t = {1, 2, 3}
M.idx = t[2]   --[==[ another
comment ]==] M.after = true
return M
