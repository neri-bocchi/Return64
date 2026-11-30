-- title: Bench: 2D alpha
-- For r64n bench: like draw2d, but every rectangle, circle, line and text is translucent (RGBA colors with
-- alpha between 64 and 191), so each pixel is blended with what is below.
function draw()
  cls(0x000055FF)
  for i = 1, BENCH or 1 do
    local x, y = i * 37 % 600, i * 53 % 440
    local k = i % 4
    local c = (i * 2654435761) % 0x1000000 * 256 + 64 + i % 128
    if k == 0 then rectf(x, y, 24, 16, c)
    elseif k == 1 then circf(x, y, 10, c)
    elseif k == 2 then line(x, y, x + 30, y + 20, c)
    else text("HELLO", x, y, c) end
  end
end
