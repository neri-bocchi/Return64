-- title: Bench: 2D fill
-- colors: palette
-- For r64n bench: rectangles that cover the whole screen. Each rectf costs 10 cycles regardless of its
-- size: measures whether the spec puts a limit on 2D fill.
function draw()
  for i = 1, BENCH or 1 do rectf(0, 0, SW, SH, i % 64) end
end
