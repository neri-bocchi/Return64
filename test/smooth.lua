-- title: Smooth test
-- author: Return64
-- Gouraud test shared by the web (test/run.js) and the native test suites: smooth primitives, a smooth textured
-- mesh with UVs seen from both sides, fog, and the same shapes flat for comparison. Everything is static:
--   node cli/r64.js run test/smooth.lua --frames 1 --png test/smooth.png
-- Image: test/smooth/checker.png (8x8, 3 colors + holes).

local C, M

function init()
  C = image("checker")
  -- half a cylinder bent from a 8x4 grid: neighbor triangles share their corners (smooth), with UVs
  local d, uv = {}, {}
  for i = 0, 7 do
    for j = 0, 3 do
      local a0, a1 = i / 8 * math.pi, (i + 1) / 8 * math.pi
      local x0, z0, x1, z1 = math.cos(a0), math.sin(a0), math.cos(a1), math.sin(a1)
      local y0, y1 = j * 0.5, (j + 1) * 0.5
      local u0, u1, v0, v1 = i / 8, (i + 1) / 8, j / 4, (j + 1) / 4
      for _, v in ipairs({x0, y0, z0, x0, y1, z0, x1, y1, z1, WHITE, x0, y0, z0, x1, y1, z1, x1, y0, z1, WHITE}) do d[#d + 1] = v end
      for _, v in ipairs({u0, v0, u0, v1, u1, v1, u0, v0, u1, v1, u1, v0}) do uv[#uv + 1] = v end
    end
  end
  M = glMkMesh(d, uv)
end

local function row(y, smooth)
  glSmooth(smooth)
  glPush() glMove(-3, y, 0) glSize(1.4) glSphere(RED) glPop()
  glPush() glMove(-1, y, 0) glSize(1.2) glTurn(0.4, 0.3, 0) glCyl(SKY) glPop()
  glPush() glMove(1, y, 0) glSize(1.1) glTurn(0.5, 0.6, 0) glCube(ORANGE) glPop()
  glPush() glMove(3, y, 0) glSize(1.3) glTurn(-0.3, 0.8, 0) glSphere(0x40FF60A0) glPop()   -- translucent
end

function draw()
  cls(rgb(20, 30, 50))
  glCam(0, 1.5, -8, 0, 0.5, 0)
  glFov(60)
  glLit(true)
  glAmbient(0.25)
  glLight(-0.6, 1, -0.5)
  glFog(7, 16, rgb(20, 30, 50))
  row(2.2, true)
  row(0.4, false)
  -- the smooth textured mesh, both sides (culling off), far enough to get some fog
  glSmooth(true)
  glCull(false)
  glTexture(C)
  glTexRepeat(2, 1)
  glPush() glMove(0, -3.6, 0.5) glTurn(0.2, 0.5, 0) glSize(1.5, 1, 1.5) glMesh(M) glPop()
  glTexture(nil)
  glCull(true)
  glSmooth(false)
end
