-- title: Bench: GPU loose cubes
-- colors: palette
-- For r64n bench: thousands of small primitives (glCube), each with its glPush/glMove/glTurn/glPop.
-- It is the small-mesh path that the OpenGL renderer batches. The CPU limits it (each call costs cycles).
function draw()
  cls(1)
  glCam(0, 30, -70, 0, 0, 0)
  glFog(60, 160, 1)
  local t = frame() * 0.02
  for i = 1, BENCH or 1 do
    glPush()
    glMove(i % 40 * 2.5 - 50, i // 1600 * 2.5, i // 40 % 40 * 2.5 - 50)
    glTurn(0, t + i, 0)
    glCube(i % 63 + 1)
    glPop()
  end
end
