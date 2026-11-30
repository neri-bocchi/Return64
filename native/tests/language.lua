-- title: Lua 5.3 Test
-- real Lua: the output must match tests/language.expected
local t = {10, 20, 30, x = 1}
print(#t, t[2], t.x, 7 // 2, 7 / 2, 2^10, 10 / 2, math.type(1), math.type(1.0))
local function fib(n) if n < 2 then return n end return fib(n - 1) + fib(n - 2) end
print(fib(20))
local V = {}
V.__index = V
V.__add = function(a, b) return setmetatable({x = a.x + b.x}, V) end
V.__tostring = function(v) return "V(" .. v.x .. ")" end
print(tostring(setmetatable({x = 1}, V) + setmetatable({x = 2}, V)))
local co = coroutine.wrap(function() for i = 1, 3 do coroutine.yield(i * 10) end end)
print(co(), co(), co())
print(string.format("%5.2f|%d|%s|%x", 3.14159, 42, "hello", 255), ("abc"):upper(), ("x"):rep(3, "-"))
print(string.gsub("hello world", "(%w+)", "<%1>"))
print(pcall(function() error("boom") end))
print(select("#", 1, nil, 3), table.concat({1, 2, 3}, ","), utf8.char(72, 105))
local s = 0
for i = 1, 10 do if i % 2 == 0 then goto continue end s = s + i ::continue:: end
print(s, 3 & 5, 1 << 4, ~0)
print(io, os.execute, require, debug, string.dump, dofile)
print(load("return 1 + 2")(), load("\27Lua")) 
savedata("k", {a = {1, 2}, n = 3.5, s = "x\n"})
local v = loaddata("k")
print(v.a[2], v.n, v.s == "x\n", loaddata("nothing"))
print(SW, SH, glProject(0, 0, 100) ~= nil, image("nothing"))
function update() end
