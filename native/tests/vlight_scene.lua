-- Vertex light (glMkMesh with a light table): a big terrain with colored light that goes up to 2 (drawn from its
-- GPU buffer), a small lit quad, a textured lit floor with fog, a lit mesh with a color override and brightness k,
-- and a lit face seen from behind. Used to compare OpenGL with the software renderer.
local terrain, quad, floor, TEX
local function light(x, z)          -- a warm light on one side and a blue one on the other, overbright in the middle
  local a = math.max(0, 1.6 - math.abs(x - 1.5) * 0.4)
  local b = math.max(0, 1.2 - math.abs(x + 2) * 0.35)
  return 0.15 + a, 0.12 + a * 0.7 + b * 0.3, 0.2 + b
end
function init()
  TEX = image("glass")
  local d, l, N = {}, {}, 20
  local function h(x, z) return math.sin(x * 0.7) * math.cos(z * 0.6) * 0.6 end
  for i = 0, N - 1 do for j = 0, N - 1 do
    local x0, z0, x1, z1 = (i - N / 2) * 0.5, (j - N / 2) * 0.5, (i - N / 2 + 1) * 0.5, (j - N / 2 + 1) * 0.5
    local c = rgb(200, 190, 170)
    local tri = {{x0, z0}, {x0, z1}, {x1, z1}, {x0, z0}, {x1, z1}, {x1, z0}}
    for k = 1, 6 do
      local x, z = tri[k][1], tri[k][2]
      d[#d + 1] = x; d[#d + 1] = h(x, z); d[#d + 1] = z
      local r, g, b = light(x, z)
      l[#l + 1] = r; l[#l + 1] = g; l[#l + 1] = b
      if k == 3 or k == 6 then d[#d + 1] = c end
    end
  end end
  terrain = glMkMesh(d, nil, l)
  quad = glMkMesh({-1, -1, 0, -1, 1, 0, 1, 1, 0, 0xFF8040FF, -1, -1, 0, 1, 1, 0, 1, -1, 0, 0xFF8040FF}, nil,
                  {0, 0, 0, 2, 2, 2, 1, 0.2, 0.2, 0, 0, 0, 1, 0.2, 0.2, 0.2, 0.2, 1})
  floor = glMkMesh({-2, 0, -2, -2, 0, 2, 2, 0, 2, WHITE, -2, 0, -2, 2, 0, 2, 2, 0, -2, WHITE},
                   {0, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0},
                   {0.2, 0.2, 0.2, 1.8, 1.2, 0.6, 1, 1, 1, 0.2, 0.2, 0.2, 1, 1, 1, 0.4, 0.6, 1.6})
end
function draw()
  cls(0x203040FF)
  glCam(0, 4, -9, 0, 0, 1)
  glFog(8, 22, 0x203040FF)
  glLight(0, 1, 0) glAmbient(0.1)           -- they do not apply to lit meshes
  glPush() glMove(0, -1.2, 4) glMesh(terrain) glPop()
  glPush() glMove(-3, 1.5, 0) glTurn(0, 0.4, 0) glMesh(quad) glPop()
  glPush() glMove(3, 1.5, 0) glTurn(0, -0.4, 0) glMesh(quad, 0x40C0FFFF, 0.7) glPop()
  glTexture(TEX) glTexRepeat(2, 2)
  glPush() glMove(0, 0.5, -1) glTurn(-0.5, 0, 0) glMesh(floor) glPop()
  glTexture(nil)
  glCull(false)
  glPush() glMove(0, 3, 2) glTurn(0, math.pi, 0) glMesh(quad, nil, 1.5) glPop()
  glCull(true)
end
