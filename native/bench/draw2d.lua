-- title: Bench: 2D
-- colors: palette
-- For r64n bench: the screen full of 2D (text, rectangles, circles and lines), which is drawn
-- in software and uploaded to the GPU every frame.
function draw()
  cls(1)
  for i = 1, BENCH or 1 do
    local x, y = i * 37 % 600, i * 53 % 440
    local k = i % 4
    if k == 0 then rectf(x, y, 24, 16, i % 63 + 1)
    elseif k == 1 then circf(x, y, 10, i % 63 + 1)
    elseif k == 2 then line(x, y, x + 30, y + 20, i % 63 + 1)
    else text("HELLO", x, y, i % 63 + 1) end
  end
end
