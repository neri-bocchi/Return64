-- title: Bench: 2D fill
-- For r64n bench: rectangles that cover the whole screen. Each rectf costs 10 cycles regardless of its
-- size: measures whether the spec puts a limit on 2D fill.
local PAL = {} for i = 0, 63 do PAL[i] = rgb((i >> 4) * 85, (i >> 2 & 3) * 85, (i & 3) * 85) end   -- the 64 base colors
function draw()
  for i = 1, BENCH or 1 do rectf(0, 0, SW, SH, PAL[i % 64]) end
end
