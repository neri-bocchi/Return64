-- title: Bench: CPU arithmetic
-- colors: palette
-- For r64n bench: the CPU at its limit with math (additions, products, integer divisions, modulo).
-- BENCH (set by r64n bench) is the number of iterations per frame.
local s, a, b = 0, 1.5, 0.25
function update()
  for i = 1, BENCH or 1 do
    a = a * 1.0001 + b
    b = (b + i % 7) * 0.5
    s = s + (a // 1) - b
  end
  if s > 1e9 then s, a = 0, 1.5 end
end
function draw() cls(1) text("CPU: ARITHMETIC", 8, 8, 63) end
