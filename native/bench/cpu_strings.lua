-- title: Bench: CPU strings
-- colors: palette
-- For r64n bench: the CPU at its limit building strings (concatenation, string.format, sub, find).
local last = ""
function update()
  for i = 1, BENCH or 1 do
    local t = "SCORE " .. i .. " / " .. string.format("%05d", i * 7)
    if t:find("99", 1, true) then last = t:sub(1, 12) end
  end
end
function draw() cls(1) text("CPU: STRINGS " .. last, 8, 8, 63) end
