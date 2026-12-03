-- title: Clay Studio
-- author: Return64
-- Smooth shading (Gouraud): the same piece twice on a turntable, flat on the left and with glSmooth(true)
-- on the right. LEFT/RIGHT pick the piece, UP/DOWN move the light around it, A stops the turntable,
-- B changes the glaze and X turns the textures off and on.
--
-- The glazes, the wood and the floor are textures (12_smooth/clay.png, drawn by examples/tools/art.js). With
-- glSmooth the light is blended across each triangle and applied to every texel, so textures work the same.
--
-- The pieces are built with glMkMesh at startup (a torus, a vase turned on a lathe and a lumpy blob)
-- next to the console's own sphere, cylinder and cube. glSmooth averages the normals of the faces that
-- share a vertex, but keeps the edges sharper than 60 degrees: that is why the cube looks the same on both sides.

local sin, cos, pi = math.sin, math.cos, math.pi

-- glazes: the cell of their texture in clay.png, and two colors for when the textures are off
local GLAZES = {
  {name = "terracotta", cell = 1, a = 0xD8743CFF, b = 0xB0552AFF},
  {name = "celadon",    cell = 2, a = 0x8CC7A8FF, b = 0x6BA88AFF},
  {name = "cobalt",     cell = 3, a = 0x3E64D8FF, b = 0xE8E8F0FF},
  {name = "gold",       cell = 4, a = 0xF2C14EFF, b = 0xD9A030FF},
}
local WOOD, TILES = 5, 6     -- the other cells of clay.png

-- A surface of revolution or any grid of points: p[i][j] = {x, y, z}, i around (closed), j along.
-- Points are computed once and shared, so neighbouring triangles have exactly the same vertices
-- (glSmooth groups the corners by position). The texture goes once around (u) and once along (v):
-- the last column uses u = 1, not 0, so the texture does not jump back at the seam.
local function gridMesh(p, nu, nv, closedV, color)
  local d, uv = {}, {}
  local function tri(a, b, c, col, ta, tb, tc)
    for _, q in ipairs({a, b, c}) do d[#d + 1] = q[1]; d[#d + 1] = q[2]; d[#d + 1] = q[3] end
    d[#d + 1] = col
    for _, q in ipairs({ta, tb, tc}) do uv[#uv + 1] = q[1]; uv[#uv + 1] = q[2] end
  end
  local lastV = closedV and nv or nv - 1
  for i = 0, nu - 1 do
    local i2 = (i + 1) % nu
    local u1, u2 = i / nu, (i + 1) / nu
    for j = 0, lastV - 1 do
      local j2 = (j + 1) % nv
      local v1, v2 = j / lastV, (j + 1) / lastV
      local col = color(i, j)
      local a, b, c, e = p[i][j], p[i2][j], p[i2][j2], p[i][j2]
      tri(a, c, b, col, {u1, v1}, {u2, v2}, {u2, v1})
      tri(a, e, c, col, {u1, v1}, {u1, v2}, {u2, v2})
    end
  end
  return d, uv
end

local function stripes(g, every)
  return function(i, j) return (j // every) % 2 == 0 and g.a or g.b end
end

-- torus: a ring of radius R with a tube of radius r
local function torus(g)
  local R, r, nu, nv, p = 0.95, 0.42, 36, 18, {}
  for i = 0, nu - 1 do
    local a = i / nu * 2 * pi
    p[i] = {}
    for j = 0, nv - 1 do
      local b = j / nv * 2 * pi
      local rr = R + r * cos(b)
      p[i][j] = {rr * cos(a), r * sin(b), rr * sin(a)}
    end
  end
  return gridMesh(p, nu, nv, true, function(i, j) return g.a end)
end

-- vase: a profile (radius by height) turned on a lathe
local function vase(g)
  local prof = {{0.05, -1.1}, {0.55, -1.1}, {0.62, -0.95}, {0.72, -0.6}, {0.78, -0.2}, {0.7, 0.2},
                {0.5, 0.55}, {0.32, 0.8}, {0.3, 1.0}, {0.38, 1.15}, {0.42, 1.22}}
  local nu, p = 32, {}
  for i = 0, nu - 1 do
    local a = i / nu * 2 * pi
    p[i] = {}
    for j = 0, #prof - 1 do
      local q = prof[j + 1]
      p[i][j] = {q[1] * cos(a), q[2], q[1] * sin(a)}
    end
  end
  return gridMesh(p, nu, #prof, false, stripes(g, 2))
end

-- blob: a sphere with soft bumps (latitude j from pole to pole)
local function blob(g)
  local nu, nv, p = 40, 24, {}
  for i = 0, nu - 1 do
    local a = i / nu * 2 * pi
    p[i] = {}
    for j = 0, nv do
      local b = j / nv * pi
      local r = 1 + 0.12 * sin(a * 3) * sin(b * 3) + 0.05 * sin(a * 5) * sin(b) ^ 2
      -- the poles are the same point for every i
      local s = (j == 0 or j == nv) and 0 or sin(b)
      p[i][j] = {r * s * cos(a), r * cos(b), r * s * sin(a)}
    end
  end
  return gridMesh(p, nu, nv + 1, false, function(i, j) return g.a end)
end

local PIECES = {
  -- tilt: turned forward to show more of it; y: lifted so that it rests on the turntable;
  -- rep: how many times the texture repeats around and along the piece
  {name = "torus", build = torus, tilt = 1.0, y = 0.06, rep = {6, 2}},
  {name = "vase", build = vase, tilt = 0, y = -0.08, rep = {4, 1}},
  {name = "blob", build = blob, tilt = 0, y = -0.06, rep = {4, 2}},
  {name = "sphere", prim = glSphere, size = 2, tilt = 0, y = -0.18, rep = {2, 1}},
  {name = "cylinder", prim = glCyl, size = 1.7, tilt = 0, y = -0.33, rep = {2, 1}},
  {name = "cube", prim = glCube, size = 1.5, tilt = 0, y = -0.43, rep = {1, 1}},
}

local sel, glaze, spin, paused, lightA, t = 1, 1, 0, false, -0.8, 0
local textured = true
local TEX
local meshes = {}   -- meshes[glaze][piece]

function init()
  TEX = image("clay")
  grid(TEX, 64, 64)
  for gi, g in ipairs(GLAZES) do
    meshes[gi] = {}
    for pi_, pc in ipairs(PIECES) do
      if pc.build then meshes[gi][pi_] = glMkMesh(pc.build(g)) end   -- build returns the triangles and their UVs
    end
  end
end

-- the texture of a cell repeated (ru, rv) times, or none when the textures are off
local function useTexture(cell, ru, rv)
  if not textured then glTexture(nil) return end
  glTexture(TEX, cell)
  glTexRepeat(ru, rv)
end

function update()
  t = t + 1 / 60
  if btnp(LEFT) then sel = (sel - 2) % #PIECES + 1 end
  if btnp(RIGHT) then sel = sel % #PIECES + 1 end
  if btn(UP) then lightA = lightA + 0.03 end
  if btn(DOWN) then lightA = lightA - 0.03 end
  if btnp(BTN_A) then paused = not paused end
  if btnp(BTN_B) then glaze = glaze % #GLAZES + 1 end
  if btnp(BTN_X) then textured = not textured end
  if not paused then spin = spin + 0.012 end
end

local function piece(x, smooth)
  local pc, g = PIECES[sel], GLAZES[glaze]
  glSmooth(smooth)
  -- turntable (always flat: it is a cylinder with sharp rims)
  glPush()
  glMove(x, -1.25, 0)
  glTurn(0, spin, 0)
  glSize(2.6, 0.14, 2.6)
  useTexture(WOOD, 2, 1)
  glCyl(0x5A4A40FF)
  glPop()
  glPush()
  glMove(x, pc.y, 0)
  glTurn(pc.tilt, spin, 0)
  useTexture(g.cell, pc.rep[1], pc.rep[2])
  if pc.build then glMesh(meshes[glaze][sel])
  else
    glSize(pc.size)
    pc.prim(g.a)
  end
  glPop()
  glTexture(nil)
  glSmooth(false)
end

function draw()
  cls(0x1C2230FF)
  glCam(0, 1.3, -6.4, 0, -0.1, 0)
  glAmbient(0.28)
  glLight(cos(lightA), 0.9, sin(lightA))

  -- floor
  glPush()
  glMove(0, -1.33, 0)
  glSize(14, 1, 8)
  useTexture(TILES, 7, 4)
  glPlane(0x2A3142FF)
  glTexture(nil)
  glPop()

  piece(-1.65, false)
  piece(1.65, true)

  -- the light: a small sun where it comes from
  local lx, ly = glProject(cos(lightA) * 4, 3.4, sin(lightA) * 4)
  if lx then circf(lx, ly, 6, YELLOW) end

  text("CLAY STUDIO", 16, 12, WHITE, 3)
  local pc = PIECES[sel]
  text(pc.name .. "  -  " .. GLAZES[glaze].name .. " glaze" .. (textured and "" or "  (no textures)"), 16, 42, CREAM)
  text("FLAT", SW // 4 - 16, SH - 92, LGRAY, 2)
  text("glSmooth(true)", SW * 3 // 4 - 56, SH - 92, YELLOW, 2)
  text("LEFT/RIGHT piece  UP/DOWN light  A turntable  B glaze  X textures", 16, SH - 22, GRAY)
  text(string.format("CPU %d%%", math.floor(cpuuse() * 100)), SW - 90, 12, GRAY)
end
