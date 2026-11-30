-- title: Bench: CPU calls
-- colors: palette
-- For r64n bench: the CPU at its limit with function calls, closures and methods (metatables).
local Vec = {}
Vec.__index = Vec
function Vec.new(x, y) return setmetatable({x = x, y = y}, Vec) end
function Vec:len2() return self.x * self.x + self.y * self.y end
local function add(a, b) return a + b end
local v = Vec.new(3, 4)
local function counter() local n = 0 return function() n = n + 1 return n end end
local c = counter()
local s = 0
function update()
  for i = 1, BENCH or 1 do
    s = add(s, v:len2()) + c() - i
  end
  if s > 1e9 then s = 0 end
end
function draw() cls(1) text("CPU: CALLS", 8, 8, 63) end
