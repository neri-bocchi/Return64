-- title: Bench: GPU fill
-- For r64n bench: planes that cover the whole screen, one behind the other (back to front, so
-- none is rejected by depth). Each plane costs few cycles and 2 triangles, but paints
-- 300,000 pixels: measures whether the spec puts a limit on fill.
local PAL = {} for i = 0, 63 do PAL[i] = rgb((i >> 4) * 85, (i >> 2 & 3) * 85, (i & 3) * 85) end   -- the 64 base colors
function draw()
  cls(DBLUE)
  glCam(0, 0, -5, 0, 0, 0)
  glCull(false)
  local n = BENCH or 1
  for i = n, 1, -1 do
    glPush() glMove(0, 0, i * 0.01) glTurn(-90, 0, 0) glSize(40) glPlane(PAL[i % 63 + 1]) glPop()
  end
end
