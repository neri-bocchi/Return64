-- title: Bench: GPU loose cubes
-- For r64n bench: thousands of small primitives (glCube), each with its glPush/glMove/glTurn/glPop.
-- It is the small-mesh path that the OpenGL renderer batches. The CPU limits it (each call costs cycles).
local PAL = {} for i = 0, 63 do PAL[i] = rgb((i >> 4) * 85, (i >> 2 & 3) * 85, (i & 3) * 85) end   -- the 64 base colors
function draw()
  cls(DBLUE)
  glCam(0, 30, -70, 0, 0, 0)
  glFog(60, 160, DBLUE)
  local t = frame() * 0.02
  for i = 1, BENCH or 1 do
    glPush()
    glMove(i % 40 * 2.5 - 50, i // 1600 * 2.5, i // 40 % 40 * 2.5 - 50)
    glTurn(0, t + i, 0)
    glCube(PAL[i % 63 + 1])
    glPop()
  end
end
