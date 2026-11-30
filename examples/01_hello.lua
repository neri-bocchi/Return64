-- title: Hello 3D
-- author: Return64
-- First example: spinning 3D primitives with 2D text on top.

local t = 0
local shapes = {"cube", "pyramid", "sphere", "cylinder"}
local colors = {RED, YELLOW, CYAN, MAGENTA}
local draws = {glCube, glPyramid, glSphere, glCyl}   -- functions are values too

function update()
  t = t + 1 / 60
end

function draw()
  cls(DBLUE)
  glCam(math.sin(t * 0.3) * 2, 2.5, -7, 0, 0, 0)

  -- floor
  glPush()
  glMove(0, -1, 0)
  glSize(10, 1, 10)
  glPlane(DGREEN)
  glPop()

  -- four shapes in a circle
  for i = 1, #shapes do
    local a = t + i * math.pi / 2
    local x, z = math.cos(a) * 2.2, math.sin(a) * 2.2
    glPush()
    glMove(x, 0, z)
    glTurn(t, t * 1.3, 0)
    draws[i](colors[i])
    glPop()
    -- glProject returns the position on screen (or nil if it is behind the camera)
    local sx, sy = glProject(x, 0.9, z)
    if sx then text(shapes[i], sx - #shapes[i] * 4, sy, WHITE) end
  end

  text("RETURN64 - HELLO 3D", 12, 12, WHITE, 3)
  text("FPS " .. fps(), SW - 100, 12, YELLOW)
end
