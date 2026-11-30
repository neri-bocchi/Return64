-- title: Bench: CPU tables
-- colors: palette
-- For r64n bench: the CPU at its limit creating tables and reading fields. It generates a lot of garbage, so
-- it also measures Lua's garbage collector.
local pool = {}
for i = 1, 512 do pool[i] = {x = 0, y = 0, z = 0} end
function update()
  for i = 1, BENCH or 1 do
    local t = {x = i, y = i * 2, z = 0}
    t.z = t.x + t.y
    pool[i % 512 + 1] = t
  end
  local s = 0
  for i = 1, #pool do s = s + pool[i].z end
end
function draw() cls(1) text("CPU: TABLES AND MEMORY", 8, 8, 63) end
