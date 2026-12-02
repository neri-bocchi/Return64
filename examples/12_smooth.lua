-- title: Clay Studio
-- author: Return64
-- Smooth shading (Gouraud): the same piece twice on a turntable, flat on the left and with glSmooth(true)
-- on the right. LEFT/RIGHT pick the piece, UP/DOWN move the light around it, A stops the turntable,
-- B changes the glaze.
--
-- The pieces are built with glMkMesh at startup (a torus, a vase turned on a lathe and a lumpy blob)
-- next to the console's own sphere, cylinder and cube. glSmooth averages the normals of the faces that
-- share a vertex, but keeps the edges sharper than 60 degrees: that is why the cube looks the same on both sides.

local sin, cos, pi = math.sin, math.cos, math.pi

-- glazes: {base color, a darker one for stripes}
local GLAZES = {
  {name = "terracotta", a = 0xD8743CFF, b = 0xB0552AFF},
  {name = "celadon",    a = 0x8CC7A8FF, b = 0x6BA88AFF},
  {name = "cobalt",     a = 0x3E64D8FF, b = 0xE8E8F0FF},
  {name = "gold",       a = 0xF2C14EFF, b = 0xD9A030FF},
}

-- A surface of revolution or any grid of points: p[i][j] = {x, y, z}, i around (closed), j along.
-- Points are computed once and shared, so neighbouring triangles have exactly the same vertices
-- (glSmooth groups the corners by position).
local function gridMesh(p, nu, nv, closedV, color)
  local d = {}
  local function tri(a, b, c, col)
    d[#d + 1] = a[1]; d[#d + 1] = a[2]; d[#d + 1] = a[3]
    d[#d + 1] = b[1]; d[#d + 1] = b[2]; d[#d + 1] = b[3]
    d[#d + 1] = c[1]; d[#d + 1] = c[2]; d[#d + 1] = c[3]
    d[#d + 1] = col
  end
  local lastV = closedV and nv or nv - 1
  for i = 0, nu - 1 do
    local i2 = (i + 1) % nu
    for j = 0, lastV - 1 do
      local j2 = (j + 1) % nv
      local col = color(i, j)
      local a, b, c, e = p[i][j], p[i2][j], p[i2][j2], p[i][j2]
      tri(a, c, b, col)
      tri(a, e, c, col)
    end
  end
  return d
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
  -- tilt: turned forward to show more of it; y: lifted so that it rests on the turntable
  {name = "torus", build = torus, tilt = 1.0, y = 0.06},
  {name = "vase", build = vase, tilt = 0, y = -0.08},
  {name = "blob", build = blob, tilt = 0, y = -0.06},
  {name = "sphere", prim = glSphere, size = 2, tilt = 0, y = -0.18},
  {name = "cylinder", prim = glCyl, size = 1.7, tilt = 0, y = -0.33},
  {name = "cube", prim = glCube, size = 1.5, tilt = 0, y = -0.43},
}

local sel, glaze, spin, paused, lightA, t = 1, 1, 0, false, -0.8, 0
local meshes = {}   -- meshes[glaze][piece]

function init()
  for gi, g in ipairs(GLAZES) do
    meshes[gi] = {}
    for pi_, pc in ipairs(PIECES) do
      if pc.build then meshes[gi][pi_] = glMkMesh(pc.build(g)) end
    end
  end
end

function update()
  t = t + 1 / 60
  if btnp(LEFT) then sel = (sel - 2) % #PIECES + 1 end
  if btnp(RIGHT) then sel = sel % #PIECES + 1 end
  if btn(UP) then lightA = lightA + 0.03 end
  if btn(DOWN) then lightA = lightA - 0.03 end
  if btnp(BTN_A) then paused = not paused end
  if btnp(BTN_B) then glaze = glaze % #GLAZES + 1 end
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
  glCyl(0x5A4A40FF)
  glPop()
  glPush()
  glMove(x, pc.y, 0)
  glTurn(pc.tilt, spin, 0)
  if pc.build then glMesh(meshes[glaze][sel])
  else
    glSize(pc.size)
    pc.prim(g.a)
  end
  glPop()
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
  glPlane(0x2A3142FF)
  glPop()

  piece(-1.65, false)
  piece(1.65, true)

  -- the light: a small sun where it comes from
  local lx, ly = glProject(cos(lightA) * 4, 3.4, sin(lightA) * 4)
  if lx then circf(lx, ly, 6, YELLOW) end

  text("CLAY STUDIO", 16, 12, WHITE, 3)
  local pc = PIECES[sel]
  text(pc.name .. "  -  " .. GLAZES[glaze].name .. " glaze", 16, 42, CREAM)
  text("FLAT", SW // 4 - 16, SH - 92, LGRAY, 2)
  text("glSmooth(true)", SW * 3 // 4 - 56, SH - 92, YELLOW, 2)
  text("LEFT/RIGHT piece  UP/DOWN light  A turntable  B glaze", 16, SH - 22, GRAY)
  text(string.format("CPU %d%%", math.floor(cpuuse() * 100)), SW - 90, 12, GRAY)
end
