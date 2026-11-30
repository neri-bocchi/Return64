-- title: Engine
-- all the drawing functions, to compare the OpenGL renderer with the software one
local M, MUV
function init()
  sprdef(1, 4, "1111" .. "1221" .. "1221" .. "1111", {RED, YELLOW})
  local d, uv = {}, {}
  for i = 0, 9 do
    local x = i * 0.3
    for _, v in ipairs({x, 0, 0, x + 0.3, 0, 0, x, 0.6, 0, 20 + i}) do d[#d + 1] = v end
    for _, v in ipairs({0, 1, 1, 1, 0, 0}) do uv[#uv + 1] = v end
  end
  M = glMkMesh(d)
  MUV = glMkMesh(d, uv)
end
local t = 0
function update() t = t + 1 end
function draw()
  cls(DBLUE)
  -- 2D below the 3D: the 3D must cover it
  rectf(0, 200, 640, 80, ORANGE)
  text("BELOW THE 3D", 10, 230, BLACK, 3)
  glCam(0, 2, -6, 0, 0.5, 0)
  glFog(4, 14, DBLUE)
  glPush(); glMove(-2.5, 0.5, 0); glTurn(0.3, t * 0.02, 0); glCube(RED); glPop()
  glPush(); glMove(-0.8, 0.5, 0); glSize(-1, 1, 1); glTurn(0, t * 0.02, 0); glPyramid(GREEN); glPop()   -- mirrored
  glLit(false)
  glPush(); glMove(0.8, 0.5, 0); glSphere(CYAN); glPop()
  glLit(true)
  glCull(false)
  glPush(); glMove(2.3, 0.2, 0); glTurn(0, 2.5, 0); glPlane(YELLOW); glPop()
  glPush(); glMove(-1.5, -0.5, 2); glMesh(M); glPop()
  glCull(true)
  glTri(-3, 2, 3, -1, 2.5, 3, -2, 1.5, 3, MAGENTA)
  glLine(-3, -0.5, -1, 3, -0.5, 6, WHITE)
  glSpr(1, 0, 2.2, 1, 0.6)
  glPush(); glMove(-1, 2.5, 6); glMesh(M, PINK); glPop()
  glFog(0, 0, -1)
  local c = pget(320, 240)
  text("PGET " .. c, 10, 10, WHITE, 2)
  rect(5, 5, 200, 30, LIME)
end
