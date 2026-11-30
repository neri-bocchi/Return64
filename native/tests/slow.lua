-- title: Slow
-- Each frame uses about 3 times the CPU budget: the game must slow down, not fail.
local n = 0
function update()
  for i = 1, 200000 do n = n + i % 7 end
end
