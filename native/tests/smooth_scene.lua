-- glSmooth (Gouraud): smooth and flat primitives, a big glMkMesh (drawn from the GPU buffer),
-- a textured sphere and a plane seen from behind. Used to compare OpenGL with the software renderer.
local terrain, TEX
function init()
  TEX = image("glass")
  local d, N = {}, 24
  local function h(x, z) return math.sin(x * 0.7) * math.cos(z * 0.6) * 0.6 end
  for i = 0, N - 1 do for j = 0, N - 1 do
    local x0, z0, x1, z1 = (i - N / 2) * 0.5, (j - N / 2) * 0.5, (i - N / 2 + 1) * 0.5, (j - N / 2 + 1) * 0.5
    local c = rgb(80 + i * 6, 160, 90 + j * 5)
    for _, v in ipairs({x0, h(x0, z0), z0, x0, h(x0, z1), z1, x1, h(x1, z1), z1, c,
                        x0, h(x0, z0), z0, x1, h(x1, z1), z1, x1, h(x1, z0), z0, c}) do d[#d + 1] = v end
  end end
  terrain = glMkMesh(d)
end
function draw()
  cls(0x203040FF)
  glCam(0, 4, -9, 0, 0, 1)
  glFog(8, 22, 0x203040FF)
  glSmooth(true)
  glPush() glMove(0, -1.2, 4) glMesh(terrain) glPop()
  glPush() glMove(-3, 1, 0) glSize(1.8) glSphere(ORANGE) glPop()
  glPush() glMove(0, 1, 0) glTurn(0.3, 0.5, 0) glSize(1.4, 2, 1.4) glCyl(0x55AAFFFF) glPop()
  glPush() glMove(3, 1, 0) glTurn(0.4, 0.7, 0) glSize(1.5) glCube(YELLOW) glPop()
  glTexture(TEX) glTexRepeat(3, 3)
  glPush() glMove(-1.5, 3, 2) glSize(1.6) glSphere() glPop()
  glTexture(nil)
  glCull(false)
  glPush() glMove(2, 3, 2) glTurn(1.2, 0, 0) glSize(2) glPlane(0xCC88FFFF) glPop()
  glCull(true)
  glSmooth(false)
  glPush() glMove(-4, 3, 4) glSphere(GREEN) glPop()
end
