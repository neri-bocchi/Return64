-- title: Sun Road
-- author: Return64
-- res: 640x480
-- Arcade 3D racing: reach the finish before time runs out.
-- A accelerates, B brakes, left and right steer. With the manual gearbox (chosen on the title screen) X shifts gear.
-- At the end of each stage the road splits: the side you take picks the next stage
-- (left is easier; right is harder). There are 5 stages out of 15 possible ones.
-- Everything is 3D: the road is built as meshes in chunks, with real curves and hills, and the sky is a mesh
-- that surrounds the camera.

local floor, sin, cos, atan, abs, min, max, pi = math.floor, math.sin, math.cos, math.atan, math.abs, math.min, math.max, math.pi

-- ================= measurements =================
local SEG = 4            -- meters between two points of the road (a "segment")
local HALF = 6           -- half the roadway: three 4 m lanes (centers at -4, 0 and 4)
local CURB = 7.2         -- end of the red and white curb
local SIDE = 250         -- width of the ground on each side
local VIEW = 100         -- segments visible ahead (400 m)
local CHUNK = 50         -- segments per mesh
local LENGTH = 600       -- segments per stage (2.4 km)
local ZONE = 110         -- segments with the divider before the checkpoint (where the next stage is chosen)
local LEVELS = 5
local KMH = 216          -- meters per frame to km/h
local VLOW, VHIGH = 1.1, 1.7      -- top speed in each gear (238 and 367 km/h)
local DRIFT = 3.2        -- how much a curve pushes outwards (times speed squared)

local function C(r, g, b) return rgb(r * 85, g * 85, b * 85) end   -- channels 0-3, like the old palette levels
local DGRAY = C(1, 1, 1)

-- ================= themes =================
-- sky: bands from the top down to the horizon. haze: color of the fog and the horizon.
-- seed: random seed for the sky (mountains and clouds)
local THEMES = {
  coast = {name = "COAST", seed = 5, sky = {C(0, 1, 3), C(0, 2, 3), C(1, 2, 3), C(2, 3, 3)}, haze = C(2, 3, 3),
           ground = {C(3, 3, 2), C(3, 2, 1)}, road = {DGRAY, DGRAY}, sea = C(0, 1, 3), beach = 40, side = 1,
           hills = C(1, 2, 2), sun = "day", clouds = true, props = {"palm", "palm", "palm", "sign"},
           dens = 0.35, traffic = 5},
  desert = {name = "DESERT", seed = 8, sky = {C(1, 2, 3), C(2, 2, 3), C(3, 2, 2), C(3, 3, 2)}, haze = C(3, 3, 2),
            ground = {C(3, 2, 1), C(2, 2, 1)}, road = {DGRAY, DGRAY}, hills = C(2, 1, 1), height = 300,
            sun = "day", props = {"cactus", "cactus", "rock", "rock", "sign"}, dens = 0.22, traffic = 5},
  forest = {name = "FOREST", seed = 6, sky = {C(0, 1, 3), C(1, 2, 3), C(2, 3, 3)}, haze = C(2, 3, 2),
            ground = {C(0, 2, 0), C(1, 2, 0)}, road = {DGRAY, DGRAY}, hills = C(0, 1, 1), height = 350,
            sun = "day", clouds = true, props = {"pine", "pine", "pine", "tree", "tree"}, dens = 0.6, traffic = 6},
  canyon = {name = "CANYON", seed = 5, sky = {C(0, 1, 3), C(1, 1, 3), C(2, 2, 3), C(3, 2, 2)}, haze = C(3, 2, 2),
            ground = {C(2, 1, 0), C(2, 1, 1)}, road = {DGRAY, DGRAY}, wall = {C(3, 1, 0), C(2, 1, 0)}, width = 22,
            hills = C(2, 1, 0), height = 500, sun = "day", props = {"rock"}, dens = 0.12, traffic = 5},
  city = {name = "CITY", seed = 6, sky = {C(1, 0, 2), C(2, 0, 2), C(3, 1, 2), C(3, 2, 1)}, haze = C(3, 2, 1),
          ground = {C(2, 2, 2), C(2, 2, 1)}, road = {DGRAY, DGRAY}, hills = C(1, 0, 1), height = 120,
          sun = "evening", props = {"building", "building", "building", "sign"}, dens = 0.5, near = 14,
          lamps = true, traffic = 8},
  farmland = {name = "FARMLAND", seed = 5, sky = {C(0, 2, 3), C(1, 2, 3), C(2, 3, 3)}, haze = C(2, 3, 3),
              ground = {C(2, 3, 0), C(3, 3, 0)}, road = {DGRAY, DGRAY}, hills = C(1, 2, 1), height = 200,
              sun = "day", clouds = true, props = {"windmill", "tree", "tree", "sign"}, dens = 0.15, traffic = 6},
  snow = {name = "SNOW", seed = 5, sky = {C(1, 2, 3), C(2, 2, 3), C(2, 3, 3), C(3, 3, 3)}, haze = C(3, 3, 3),
          ground = {C(3, 3, 3), C(2, 3, 3)}, road = {DGRAY, DGRAY}, hills = C(2, 2, 3), peaks = C(3, 3, 3),
          height = 450, sun = "day", props = {"pine", "pine", "rock"}, dens = 0.45, traffic = 6},
  sunset = {name = "SUNSET", seed = 9, sky = {C(1, 0, 1), C(2, 0, 2), C(3, 1, 1), C(3, 2, 0)}, haze = C(3, 2, 1),
            ground = {C(3, 2, 1), C(2, 1, 1)}, road = {DGRAY, DGRAY}, sea = C(1, 0, 2), beach = 36, side = -1,
            hills = C(1, 0, 1), sun = "dusk", props = {"palm", "palm", "sign"}, dens = 0.35, traffic = 6},
  night = {name = "NIGHT", seed = 5, sky = {C(0, 0, 0), C(0, 0, 1), C(0, 0, 2), C(0, 1, 2)}, haze = C(0, 1, 2),
           ground = {C(0, 1, 0), C(0, 1, 1)}, road = {DGRAY, DGRAY}, hills = C(0, 0, 1), height = 200,
           sun = "moon", props = {"building", "tree", "sign"}, dens = 0.25, lamps = true, dark = true, traffic = 7},
}

-- the stage pyramid: level*10 + number (from left to right)
local MAP = {
  [11] = "coast",
  [21] = "forest", [22] = "desert",
  [31] = "farmland", [32] = "canyon", [33] = "city",
  [41] = "snow", [42] = "sunset", [43] = "desert", [44] = "night",
  [51] = "coast", [52] = "forest", [53] = "canyon", [54] = "snow", [55] = "sunset",
}

-- repeatable randomness (each stage always comes out the same)
local function rng(seed)
  local s = seed % 2147483646 + 1
  return function(a, b)
    s = (s * 16807) % 2147483647
    local r = (s - 1) / 2147483646
    if a then return a + r * (b - a) end
    return r
  end
end

-- ================= 3D models =================
local function tri(t, a, b, c, col)
  local n = #t
  t[n + 1], t[n + 2], t[n + 3] = a[1], a[2], a[3]
  t[n + 4], t[n + 5], t[n + 6] = b[1], b[2], b[3]
  t[n + 7], t[n + 8], t[n + 9] = c[1], c[2], c[3]
  t[n + 10] = col
end
local function quad(t, a, b, c, d, col) tri(t, a, b, c, col) tri(t, a, c, d, col) end

local function box(t, x0, y0, z0, x1, y1, z1, col, top)
  local A, B, Cc, D = {x0, y0, z0}, {x1, y0, z0}, {x1, y0, z1}, {x0, y0, z1}
  local E, F, G, H = {x0, y1, z0}, {x1, y1, z0}, {x1, y1, z1}, {x0, y1, z1}
  quad(t, A, B, F, E, col) quad(t, Cc, D, H, G, col)
  quad(t, B, Cc, G, F, col) quad(t, D, A, E, H, col)
  quad(t, E, F, G, H, top or col) quad(t, A, D, Cc, B, col)
end

-- truncated cone (a cone if r1 = 0). col can be a list: one color per side
local function prism(t, cx, cz, y0, r0, y1, r1, sides, col, cap)
  for k = 0, sides - 1 do
    local a0, a1 = 2 * pi * k / sides, 2 * pi * (k + 1) / sides
    local c = type(col) == "table" and col[k % #col + 1] or col
    local p0 = {cx + sin(a0) * r0, y0, cz + cos(a0) * r0}
    local p1 = {cx + sin(a1) * r0, y0, cz + cos(a1) * r0}
    local q0 = {cx + sin(a0) * r1, y1, cz + cos(a0) * r1}
    local q1 = {cx + sin(a1) * r1, y1, cz + cos(a1) * r1}
    if r1 > 0 then quad(t, p0, p1, q1, q0, c) else tri(t, p0, p1, q0, c) end
    if cap and r1 > 0 then tri(t, {cx, y1, cz}, q0, q1, cap) end
  end
end

local MOD = {}
local SHADOW = {2.0, 4.5, 0}   -- shadow of the player's car

local function models()
  local GREEN1, GREEN2, TRUNK = C(0, 2, 0), C(1, 3, 0), C(2, 1, 0)
  -- palm tree: curved trunk and drooping leaves
  local t = {}
  local x = 0
  for k = 0, 5 do
    local nx = x + 0.08 + k * 0.03
    prism(t, x, 0, k * 1.3, 0.36 - k * 0.025, (k + 1) * 1.3, 0.34 - k * 0.025, 5, k % 2 == 0 and TRUNK or C(1, 1, 0))
    x = nx
  end
  local top = {x, 7.8, 0}
  for k = 0, 7 do
    local a = k * pi / 4 + 0.2
    local dx, dz = sin(a), cos(a)
    local rx, rz = cos(a) * 0.45, -sin(a) * 0.45
    local m = {x + dx * 1.7, 8.3, dz * 1.7}
    local p = {x + dx * 3.4, 6.6, dz * 3.4}
    local col = k % 2 == 0 and GREEN1 or GREEN2
    tri(t, top, {m[1] - rx, m[2], m[3] - rz}, {m[1] + rx, m[2], m[3] + rz}, col)
    tri(t, {m[1] - rx, m[2], m[3] - rz}, p, {m[1] + rx, m[2], m[3] + rz}, col)
  end
  box(t, x - 0.3, 7.3, -0.3, x + 0.3, 7.8, 0.3, C(1, 1, 0))
  MOD.palm = glMkMesh(t)

  -- pine: trunk and three cones
  t = {}
  prism(t, 0, 0, 0, 0.35, 1.6, 0.3, 5, TRUNK)
  prism(t, 0, 0, 1.2, 2.6, 4.2, 0, 7, {C(0, 1, 0), C(0, 2, 1)})
  prism(t, 0, 0, 3.0, 2.1, 6.0, 0, 7, {C(0, 2, 0), C(0, 1, 0)})
  prism(t, 0, 0, 4.8, 1.5, 7.6, 0, 7, {C(0, 1, 0), C(0, 2, 1)})
  MOD.pine = glMkMesh(t)

  -- round tree
  t = {}
  prism(t, 0, 0, 0, 0.4, 2.2, 0.35, 5, TRUNK)
  prism(t, 0, 0, 1.8, 1.2, 3.0, 2.5, 8, {GREEN1, GREEN2})
  prism(t, 0, 0, 3.0, 2.5, 4.4, 2.3, 8, {GREEN2, GREEN1})
  prism(t, 0, 0, 4.4, 2.3, 5.6, 0.9, 8, {GREEN1, GREEN2}, GREEN2)
  MOD.tree = glMkMesh(t)

  -- cactus
  t = {}
  local CV = C(1, 2, 1)
  prism(t, 0, 0, 0, 0.45, 4.6, 0.4, 6, {CV, C(0, 2, 1)}, CV)
  box(t, 0.3, 1.8, -0.25, 1.4, 2.3, 0.25, CV)
  prism(t, 1.15, 0, 1.8, 0.3, 3.6, 0.28, 6, CV, CV)
  box(t, -1.2, 2.5, -0.22, -0.3, 2.95, 0.22, CV)
  prism(t, -1.0, 0, 2.5, 0.28, 4.0, 0.25, 6, CV, CV)
  MOD.cactus = glMkMesh(t)

  -- rock
  t = {}
  prism(t, 0, 0, 0, 2.4, 1.4, 2.0, 6, {C(2, 1, 1), C(1, 1, 1)})
  prism(t, 0.2, 0.1, 1.4, 2.0, 2.6, 0.8, 6, {C(2, 1, 1), C(2, 2, 1)}, C(2, 2, 2))
  MOD.rock = glMkMesh(t)

  -- building: a block with bands of windows (lit at night)
  for v = 1, 2 do
    t = {}
    local base = v == 1 and C(1, 1, 2) or C(2, 1, 1)
    local win = v == 1 and C(3, 3, 1) or C(0, 1, 2)
    box(t, -5, 0, -5, 5, 28, 5, base, C(1, 1, 1))
    for p = 0, 8 do box(t, -5.1, 2 + p * 3, -5.1, 5.1, 3.2 + p * 3, 5.1, win) end
    MOD["building" .. v] = glMkMesh(t)
  end

  -- street lamp: the arm points to -x (towards the road when it is on the right)
  t = {}
  prism(t, 0, 0, 0, 0.14, 7.5, 0.12, 5, C(1, 1, 1))
  box(t, -2.6, 7.3, -0.08, 0, 7.5, 0.08, C(1, 1, 1))
  box(t, -2.9, 6.95, -0.35, -2.0, 7.3, 0.35, C(3, 3, 2))
  MOD.lamp = glMkMesh(t)

  -- road sign: the face looks at -z (towards whoever is driving in)
  t = {}
  box(t, -2.6, 0, -0.15, -2.3, 3.0, 0.15, C(1, 1, 1))
  box(t, 2.3, 0, -0.15, 2.6, 3.0, 0.15, C(1, 1, 1))
  box(t, -3.4, 3.0, -0.2, 3.4, 4.0, 0.2, C(3, 0, 1))
  box(t, -3.4, 4.0, -0.2, 3.4, 5.0, 0.2, C(3, 3, 0))
  box(t, -3.4, 5.0, -0.2, 3.4, 6.0, 0.2, C(0, 2, 3))
  MOD.sign = glMkMesh(t)

  -- beach umbrella
  t = {}
  prism(t, 0, 0, 0, 0.06, 2.4, 0.06, 4, C(3, 3, 3))
  prism(t, 0, 0, 2.0, 1.9, 2.7, 0, 8, {C(3, 0, 0), C(3, 3, 3)})
  MOD.umbrella = glMkMesh(t)

  -- windmill
  t = {}
  prism(t, 0, 0, 0, 1.4, 10, 0.7, 6, C(3, 3, 3), C(2, 1, 1))
  box(t, -0.9, 9.6, -1.2, 0.9, 11.2, 0.6, C(2, 1, 1))
  box(t, -0.25, 10.15, -1.5, 0.25, 15.5, -1.3, C(3, 3, 2))
  box(t, -0.25, 5.0, -1.5, 0.25, 10.65, -1.3, C(3, 3, 2))
  box(t, -5.4, 10.15, -1.5, -0.25, 10.65, -1.3, C(3, 3, 2))
  box(t, 0.25, 10.15, -1.5, 5.4, 10.65, -1.3, C(3, 3, 2))
  MOD.windmill = glMkMesh(t)

  -- start / checkpoint / finish arch, with a checkered flag
  t = {}
  box(t, -9.2, 0, -0.6, -8.0, 8.2, 0.6, C(3, 3, 3))
  box(t, 8.0, 0, -0.6, 9.2, 8.2, 0.6, C(3, 3, 3))
  for k = 0, 21 do
    for f = 0, 1 do
      local col = (k + f) % 2 == 0 and C(3, 3, 3) or C(0, 0, 0)
      box(t, -8.8 + k * 0.8, 6.2 + f * 0.8, -0.3, -8.0 + k * 0.8, 7.0 + f * 0.8, 0.3, col)
    end
  end
  MOD.arch = glMkMesh(t)

  -- the player's car: an imported model (07_road/camaro.glb), rotated so the nose faces +z
  MOD.player = glModel("camaro", {height = 1.3, rotate = 115.5})

  -- traffic: cars of several colors, a pickup and two trucks
  MOD.cars = {}
  local function sedan(col)
    local s = {}
    box(s, -0.88, 0.3, -2.1, 0.88, 0.82, 2.1, col)
    box(s, -0.76, 0.82, -1.15, 0.76, 1.38, 0.75, C(0, 1, 2), col)
    box(s, -0.86, 0.5, -2.14, -0.5, 0.64, -2.1, C(3, 0, 0))
    box(s, 0.5, 0.5, -2.14, 0.86, 0.64, -2.1, C(3, 0, 0))
    for _, w in ipairs({-1.4, 1.4}) do
      box(s, -0.95, 0, w - 0.32, 0.95, 0.6, w + 0.32, C(0, 0, 0))
    end
    return {mesh = glMkMesh(s), length = 4.3, width = 1.8, center = 0}
  end
  -- the blue one is an imported model (07_road/sedan.glb, "Car" from Poly by Google): it carries its colors in
  -- the texture and already faces +z. It is 3.9 m long; the width does not count the mirrors
  MOD.cars[1] = {mesh = glModel("sedan", {height = 1.4}), length = 3.9, width = 1.8, center = 0}
  MOD.cars[2] = sedan(C(3, 3, 0))
  MOD.cars[3] = sedan(C(0, 2, 1))
  MOD.cars[4] = sedan(C(3, 3, 3))
  -- pickup and truck: imported models (07_road/pickup.glb, "Mitsubishi L200" by Muhammad Reyhan, and
  -- 07_road/truck.glb, "Truck" by Quaternius). Both already face +z; the width does not count the mirrors
  MOD.cars[5] = {mesh = glModel("pickup", {height = 1.8}), length = 5.0, width = 1.8, center = 0}
  MOD.cars[6] = {mesh = glModel("truck", {height = 3.0}), length = 5.5, width = 2.4, center = 0}
  -- cargo truck: 07_road/cargo_truck.glb ("Cargo Truck" by J-Toastie, converted from FBX with assimp)
  MOD.cars[7] = {mesh = glModel("cargo_truck", {height = 3.3}), length = 9.1, width = 2.3, center = 0}
  for _, a in ipairs(MOD.cars) do a.shadow = {a.width + 0.1, a.length + 0.2, a.center} end
end

-- ================= sky =================
-- a mesh that surrounds the camera: color bands, mountains, sun or moon and clouds. It does not use fog.
local SKIES = {}
local function makeSky(name)
  local T = THEMES[name]
  local r = rng(T.seed * 131 + 7)
  local t = {}
  local R, S = 3000, 20
  local heights = {2600, 1000, 420, 170, 60, 0}
  local cols = {}
  for k = 1, 5 do cols[k] = T.sky[min(k, #T.sky)] end
  local function ring(y0, y1, col, radius)
    for k = 0, S - 1 do
      local a0, a1 = 2 * pi * k / S, 2 * pi * (k + 1) / S
      quad(t, {sin(a0) * radius, y0, cos(a0) * radius}, {sin(a1) * radius, y0, cos(a1) * radius},
              {sin(a1) * radius, y1, cos(a1) * radius}, {sin(a0) * radius, y1, cos(a0) * radius}, col)
    end
  end
  for k = 1, 5 do ring(heights[k + 1], heights[k], cols[k], R) end
  ring(-50, 0, T.haze, R)
  ring(-2600, -50, T.ground[1], R)
  -- mountains
  local N = 36
  for k = 0, N - 1 do
    local a = 2 * pi * (k + r()) / N
    local w = 2 * pi / N * (0.8 + r() * 0.9)
    local h = (T.height or 90) * (0.3 + r() * 0.7)
    local Rm = 2700
    local p0 = {sin(a - w) * Rm, -40, cos(a - w) * Rm}
    local p1 = {sin(a + w) * Rm, -40, cos(a + w) * Rm}
    local pc = {sin(a) * Rm, h, cos(a) * Rm}
    tri(t, p0, p1, pc, T.hills)
    if T.peaks and h > 200 then
      local f = 0.3
      local q0 = {pc[1] + (p0[1] - pc[1]) * f, h + (-40 - h) * f, pc[3] + (p0[3] - pc[3]) * f}
      local q1 = {pc[1] + (p1[1] - pc[1]) * f, h + (-40 - h) * f, pc[3] + (p1[3] - pc[3]) * f}
      tri(t, q0, q1, {pc[1], pc[2] + 1, pc[3]}, T.peaks)
    end
  end
  -- sun, sunset sun (striped) or moon; always ahead and slightly to the right (angle 0.5)
  local az, Rs = 0.5, 2850
  local function disc(cy, rad, col, stripes)
    local ux, uz = cos(az), -sin(az)           -- right, on the plane of the sky
    local cx, cz = sin(az) * Rs, cos(az) * Rs
    local F = 16
    for k = 0, F - 1 do
      local a0, a1 = 2 * pi * k / F, 2 * pi * (k + 1) / F
      local c = col
      if stripes then c = (sin(a0) + sin(a1)) < 0 and C(3, 1, 1) or col end
      tri(t, {cx, cy, cz}, {cx + ux * sin(a0) * rad, cy + cos(a0) * rad, cz + uz * sin(a0) * rad},
             {cx + ux * sin(a1) * rad, cy + cos(a1) * rad, cz + uz * sin(a1) * rad}, c)
    end
  end
  if T.sun == "day" then disc(1100, 90, C(3, 3, 2))
  elseif T.sun == "evening" then disc(260, 160, C(3, 2, 0), true)
  elseif T.sun == "dusk" then disc(120, 260, C(3, 3, 0), true)
  elseif T.sun == "moon" then disc(700, 80, C(3, 3, 3)) end
  -- clouds: flat ellipses
  if T.clouds then
    for k = 1, 9 do
      local a = r() * 2 * pi
      local cy, rw, rh = 500 + r() * 700, 200 + r() * 250, 40 + r() * 30
      local cx, cz = sin(a) * 2800, cos(a) * 2800
      local ux, uz = cos(a), -sin(a)
      for q = 0, 9 do
        local a0, a1 = 2 * pi * q / 10, 2 * pi * (q + 1) / 10
        tri(t, {cx, cy, cz}, {cx + ux * sin(a0) * rw, cy + cos(a0) * rh, cz + uz * sin(a0) * rw},
               {cx + ux * sin(a1) * rw, cy + cos(a1) * rh, cz + uz * sin(a1) * rw}, C(3, 3, 3))
      end
    end
  end
  SKIES[name] = glMkMesh(t)
end

-- ================= stages =================
local STAGES = {}       -- by level*10 + number, each one is built only once

-- Building a stage costs more than fits in a frame: it is done in 5 steps (one per frame).
local RADIUS = {palm = 0.7, pine = 1.2, tree = 1.6, cactus = 0.8, rock = 2.2, building1 = 5.5, building2 = 5.5,
                lamp = 0.3, sign = 3.2, umbrella = 0.4, windmill = 1.5}

local function newStage(id)
  local level, num = id // 10, id % 10
  local dif = (level - 1) / 4 * 0.6 + (level > 1 and (num - 1) / (level - 1) * 0.4 or 0)   -- 0 to 1
  return {id = id, level = level, num = num, T = THEMES[MAP[id]], r = rng(id * 7919 + 17), step = 1,
          cmax = 0.010 + dif * 0.018, hmax = 8 + dif * 30, cv = {}, alt = {},
          px = {}, py = {}, pz = {}, ph = {}, props = {}}
end

-- places props along the side between segments from and to (they stay sorted by segment)
local function placeProps(P, from, to)
  local T, r, props, px, py, pz, ph = P.T, P.r, P.props, P.px, P.py, P.pz, P.ph
  local far = T.wall and (T.width - 12) or (T.near and 26 or 32)
  local function place(k, d, kind, sc, rot)
    local hh = ph[k]
    props[#props + 1] = {k = k, d = d, x = px[k] + cos(hh) * d, y = py[k], z = pz[k] - sin(hh) * d,
                         g = hh + rot, e = sc, m = MOD[kind], r = RADIUS[kind] * sc}
  end
  for k = from, to do
    if T.lamps and k % 10 == 0 then place(k, 8.6, "lamp", 1, 0) end
    if T.lamps and k % 10 == 5 then place(k, -8.6, "lamp", 1, pi) end
    if r() < T.dens then
      local side = T.side or (r() < 0.5 and -1 or 1)
      local kind = T.props[1 + floor(r() * #T.props)]
      if kind == "building" then kind = r() < 0.5 and "building1" or "building2" end
      local d = (T.near or 10) + r() * far
      local rot = r() * 2 * pi
      local sc = 0.8 + r() * 0.5
      if kind == "sign" then d, rot, sc = 11 + r() * 3, -side * 0.35, 1 end
      if kind == "building1" or kind == "building2" then rot, sc = 0, 0.8 + r() * 0.7 end
      place(k, side * d, kind, sc, rot)
    end
    if T.sea and r() < 0.07 then place(k, -T.side * (11 + r() * (T.beach - 15)), "umbrella", 1, 0) end
  end
end

-- does the next step; returns the stage once it is finished
local function stageStep(P)
  local r, cv, alt = P.r, P.cv, P.alt
  local last = LENGTH - ZONE - 20
  if P.step == 1 then        -- curves: they ramp up and down gradually
    for k = -60, LENGTH + 61 do cv[k] = 0 end
    local i = 40
    while i < last do
      local len = min(floor(r(40, 120)), last - i)
      local c = r() < 0.25 and 0 or (r() * 2 - 1) * P.cmax
      for k = 0, len - 1 do cv[i + k] = c * min(1, k / 15, (len - 1 - k) / 15) end
      i = i + len
    end
  elseif P.step == 2 then    -- hills
    local y = 0
    for k = -60, 39 do alt[k] = 0 end
    local i = 40
    while i < last do
      local len = min(floor(r(50, 150)), last - i)
      local dh = (r() * 2 - 1) * P.hmax
      for k = 0, len - 1 do alt[i + k] = y + dh * (1 - cos(pi * k / len)) / 2 end
      y = y + dh
      i = i + len
    end
    for k = i, LENGTH + 61 do alt[k] = y end
  elseif P.step == 3 then    -- the points of the road
    local px, py, pz, ph = P.px, P.py, P.pz, P.ph
    for k = -60, -1 do px[k], py[k], pz[k], ph[k] = 0, 0, k * SEG, 0 end
    local x, z, h = 0, 0, 0
    for k = 0, LENGTH + 61 do
      px[k], py[k], pz[k], ph[k] = x, alt[k], z, h
      h = h + cv[k]
      x, z = x + sin(h) * SEG, z + cos(h) * SEG
    end
  elseif P.step == 4 then
    placeProps(P, 30, 360)
  else
    placeProps(P, 361, LENGTH - 6)
    local px, py, pz, ph = P.px, P.py, P.pz, P.ph
    local E = {id = P.id, level = P.level, num = P.num, T = P.T, theme = MAP[P.id], px = px, py = py, pz = pz, ph = ph,
               props = P.props, meshes = {}, first = P.id == 11,
               finish = {x = px[LENGTH], y = py[LENGTH], z = pz[LENGTH], h = ph[LENGTH]}}
    STAGES[P.id] = E
    return E
  end
  P.step = P.step + 1
end

local function createStage(id)
  local P = newStage(id)
  while true do
    local E = stageStep(P)
    if E then return E end
  end
end

-- ================= road meshes =================
-- a road segment between points i and i+1 is made of strips (from one lateral offset to another)
local ax, ay, az, ca, sa, bx, by, bz, cb, sb = 0, 0, 0, 1, 0, 0, 0, 0, 1, 0
local function q(t, n, x1, y1, z1, x2, y2, z2, x3, y3, z3, x4, y4, z4, c)
  t[n + 1], t[n + 2], t[n + 3], t[n + 4], t[n + 5], t[n + 6], t[n + 7], t[n + 8], t[n + 9], t[n + 10] =
    x1, y1, z1, x2, y2, z2, x3, y3, z3, c
  t[n + 11], t[n + 12], t[n + 13], t[n + 14], t[n + 15], t[n + 16], t[n + 17], t[n + 18], t[n + 19], t[n + 20] =
    x1, y1, z1, x3, y3, z3, x4, y4, z4, c
  return n + 20
end
local function strip(t, n, o0, o1, dy, c)
  local y1, y2 = ay + dy, by + dy
  return q(t, n, ax + ca * o0, y1, az - sa * o0, ax + ca * o1, y1, az - sa * o1,
                 bx + cb * o1, y2, bz - sb * o1, bx + cb * o0, y2, bz - sb * o0, c)
end
local function wall(t, n, o, y0, y1, c)
  local x1, z1, x2, z2 = ax + ca * o, az - sa * o, bx + cb * o, bz - sb * o
  return q(t, n, x1, ay + y0, z1, x1, ay + y1, z1, x2, by + y1, z2, x2, by + y0, z2, c)
end

local function segment(t, n, E, i)
  local T = E.T
  ax, ay, az = E.px[i], E.py[i], E.pz[i]
  ca, sa = cos(E.ph[i]), sin(E.ph[i])
  bx, by, bz = E.px[i + 1], E.py[i + 1], E.pz[i + 1]
  cb, sb = cos(E.ph[i + 1]), sin(E.ph[i + 1])
  local a3 = floor(i / 3) % 2 + 1
  local cs, cc = T.ground[a3], T.road[a3]
  -- road: checkered at the start and at the checkpoints; otherwise, three lanes with stripes
  if (i >= LENGTH - 3 and i < LENGTH) or (E.first and i >= 0 and i < 3) then
    for k = -6, 5 do n = strip(t, n, k, k + 1, 0, (k + i) % 2 == 0 and WHITE or BLACK) end
  else
    local line = i % 8 < 4 and WHITE or cc
    n = strip(t, n, -HALF, -2.12, 0, cc)
    n = strip(t, n, -2.12, -1.88, 0, line)
    n = strip(t, n, -1.88, 1.88, 0, cc)
    n = strip(t, n, 1.88, 2.12, 0, line)
    n = strip(t, n, 2.12, HALF, 0, cc)
  end
  local cr = floor(i / 2) % 2 == 0 and RED or WHITE
  n = strip(t, n, -CURB, -HALF, 0, cr)
  n = strip(t, n, HALF, CURB, 0, cr)
  -- ground, sea or canyon walls
  if T.wall then
    local cm = T.wall[floor(i / 4) % 2 + 1]
    n = strip(t, n, -T.width, -CURB, 0, cs)
    n = strip(t, n, CURB, T.width, 0, cs)
    n = wall(t, n, -T.width, 0, 45, cm)
    n = wall(t, n, T.width, 0, 45, cm)
  elseif T.sea then
    local m = -T.side
    if m < 0 then
      n = strip(t, n, -T.beach, -CURB, 0, cs)
      n = strip(t, n, -1500, -T.beach, -0.7, T.sea)
      n = strip(t, n, CURB, SIDE, 0, cs)
    else
      n = strip(t, n, CURB, T.beach, 0, cs)
      n = strip(t, n, T.beach, 1500, -0.7, T.sea)
      n = strip(t, n, -SIDE, -CURB, 0, cs)
    end
  else
    n = strip(t, n, -SIDE, -CURB, 0, cs)
    n = strip(t, n, CURB, SIDE, 0, cs)
  end
  -- divider before the checkpoint: choose the next stage
  if i >= LENGTH - ZONE and i < LENGTH - 3 then
    local cd = floor(i / 2) % 2 == 0 and YELLOW or BLACK
    n = strip(t, n, -0.3, 0.3, 0.8, cd)
    n = wall(t, n, -0.3, 0, 0.8, cd)
    n = wall(t, n, 0.3, 0, 0.8, cd)
  end
  return n
end

-- meshes are built little by little (a few segments per frame), so the game does not stutter
local job = nil
local jobStage = nil    -- stage being built
local function startJob(E, c)
  job = {E = E, c = c, i = c * CHUNK, last = min((c + 1) * CHUNK, LENGTH + 60), t = {}, n = 0}
end
local function continueJob(steps)
  local o = job
  local to = min(o.i + steps, o.last)
  local t, n, E = o.t, o.n, o.E
  for i = o.i, to - 1 do n = segment(t, n, E, i) end
  o.i, o.n = to, n
  if to >= o.last then
    E.meshes[o.c] = glMkMesh(t)
    job = nil
  end
end

-- ================= game state =================
local state = "title"        -- title | countdown | race | timeout | finish | over
local E, prev = nil, nil     -- current stage and the previous one (to see what was left behind)
local baseH = 0              -- where the current stage points in the world (for the sky and the light)
local choice = nil           -- 0 left, 1 right
local J = {}
local cars = {}
local time, score, record, countdown = 0, 0, 0, 0
local message, messageT = "", 0
local route = {}             -- stages driven through
local radio = true
local automatic = true      -- automatic gearbox (otherwise X shifts gear)
local option = 1           -- title: 1 radio, 2 gearbox
local demo = false         -- demo: the car drives itself (starts by itself if nobody touches anything on the title)
local idle = 0
local shake, still = 0, 0
local t = 0                  -- frames

local function newPlayer()
  J = {s = 3.5, x = -4, v = 0, gear = 1, steer = 0, state = "normal", t = 0, roll = 0, lift = 0, yaw = 0}
end

local function nextId(side) return (E.level + 1) * 10 + E.num + side end

-- builds what will be seen soon (one thing per frame)
local function work()
  if jobStage then
    if stageStep(jobStage) then jobStage = nil end
    return
  end
  if job then continueJob(state == "title" and 50 or 16) return end
  local c0 = max(0, floor((J.s - 4) / CHUNK))
  for c = c0, c0 + 2 do
    if c <= LENGTH // CHUNK and not E.meshes[c] then
      if c < LENGTH // CHUNK or E.level == LEVELS then startJob(E, c) return end
    end
  end
  if E.level < LEVELS then
    if J.s > LENGTH - ZONE - 200 then
      for side = 0, 1 do
        local id = nextId(side)
        if not STAGES[id] then jobStage = newStage(id) return end
      end
    end
    if choice then
      local S = STAGES[nextId(choice)]
      for c = 0, 2 do if not S.meshes[c] then startJob(S, c) return end end
    end
  end
end

-- ================= music =================
-- an original tune: F G Am Am / F G C E, at 128 beats per minute (one step = 7 frames)
local MELODY = {
  "A4 . C5 . F5 . . . E5 . D5 . C5 . . .",
  "B4 . D5 . G5 . . . F5 . E5 . D5 . . .",
  "C5 . E5 . A5 . . . G5 . E5 . C5 . D5 .",
  "E5 . . . . . . . A4 . . . . . . .",
  "A4 . C5 . F5 . . . G5 . A5 . G5 . F5 .",
  "G5 . . . D5 . . . B4 . D5 . G5 . . .",
  "E5 . G5 . C6 . . . B5 . G5 . E5 . . .",
  "G#5 . . . E5 . . . B4 . . . E5 . . .",
}
local BASS = {"F", "G", "A", "A", "F", "G", "C", "E"}
local STEP = 7
local NOTES = {}
local function prepareMusic()
  local all = {}
  for _, bar in ipairs(MELODY) do
    for tok in bar:gmatch("%S+") do all[#all + 1] = tok end
  end
  for k = 1, #all do
    if all[k] ~= "." then
      local len = 1
      while k + len <= #all and all[k + len] == "." do len = len + 1 end
      NOTES[k - 1] = {all[k], len * STEP / 60 * 0.9}
    end
  end
end

local function music()
  if not radio or t % STEP ~= 0 then return end
  local k = (t // STEP) % 128
  local bar, p = k // 16 + 1, k % 16
  local m = NOTES[k]
  if m then note(m[1], m[2], 0, 0.13) end
  if p % 2 == 0 then note(BASS[bar] .. (p % 4 == 0 and "2" or "3"), 0.1, 2, 0.2) end
  if p == 0 or p == 8 or p == 11 then beep(60, 0.09, 3, 0.4) end
  if p == 4 or p == 12 then beep(1800, 0.06, 4, 0.14) end
  if p % 4 == 2 then beep(8000, 0.02, 4, 0.05) end
end

-- ================= road: position at a point =================
local function point(Et, s)
  local i = floor(s)
  if i < -60 then i = -60 elseif i > LENGTH + 60 then i = LENGTH + 60 end
  local f = s - i
  if f < 0 then f = 0 elseif f > 1 then f = 1 end
  local px, py, pz, ph = Et.px, Et.py, Et.pz, Et.ph
  local x0, y0, z0, h0 = px[i], py[i], pz[i], ph[i]
  return x0 + (px[i + 1] - x0) * f, y0 + (py[i + 1] - y0) * f, z0 + (pz[i + 1] - z0) * f, h0 + (ph[i + 1] - h0) * f,
         (py[i + 1] - y0) / SEG
end

-- ================= race =================
local function startRace()
  E = STAGES[11] or createStage(11)
  prev, baseH, choice = nil, 0, nil
  newPlayer()
  cars = {}
  time, score, countdown = 55, 0, 200
  route = {11}
  message, messageT = "", 0
  state = "countdown"
end

local function crash(hard)
  if J.state ~= "normal" then return end
  if hard and J.v > 0.55 then
    J.state, J.t = "rollover", 100
    beep(90, 0.6, 4, 0.7) beep(50, 0.7, 0, 0.4)
    shake = 25
  else
    J.state, J.t = "spin", 45
    beep(300, 0.35, 4, 0.5)
    shake = 10
  end
end

local function passCheckpoint()
  if E.level == LEVELS then
    state = "finish"
    message, messageT = "FINISH!", 600
    note("C5", 0.15, 0, 0.4) note("E5", 0.15, 0, 0.4) note("G5", 0.3, 0, 0.4)
    return
  end
  local nxt = STAGES[nextId(choice or 0)]
  prev = E
  baseH = baseH + E.finish.h
  E = nxt
  J.s = J.s - LENGTH
  choice = nil
  cars = {}
  local extra = 40 - E.level * 2
  time = time + extra
  route[#route + 1] = E.id
  message, messageT = "CHECKPOINT! +" .. extra .. " SEC", 150
  note("G5", 0.12, 0, 0.35) note("C6", 0.25, 0, 0.35)
end

local function traffic()
  local T = E.T
  local count = T.traffic + E.level
  if #cars < count and t % 15 == 0 then
    local s = J.s + VIEW * 0.85 + math.random() * 15
    if s < LENGTH - 8 then
      local lanes = s > LENGTH - ZONE - 8 and {-4, 4} or {-4, 0, 4}
      local x = lanes[math.random(#lanes)]
      local free = true
      for _, a in ipairs(cars) do if a.x == x and abs(a.s - s) < 6 then free = false end end
      if free then
        local m = MOD.cars[math.random(#MOD.cars)]
        cars[#cars + 1] = {s = s, x = x, v = 0.35 + math.random() * 0.35, m = m}
      end
    end
  end
  for k = #cars, 1, -1 do
    local a = cars[k]
    local ds = (a.s - J.s) * SEG
    if ds < 0 and ds > -12 and abs(a.x - J.x) < 2.2 and a.v > J.v then a.v = J.v end   -- does not drive through the player
    a.s = a.s + a.v / SEG
    if a.s < J.s - 15 or a.s > LENGTH - 3 or a.s > J.s + VIEW * 1.3 then
      table.remove(cars, k)
    elseif J.state == "normal" and state ~= "over" then
      local len = (a.m.length + 4.3) / 2
      if abs(ds) < len and abs(a.x - J.x) < (a.m.width + 1.8) / 2 * 0.9 and ds > 0 then
        if J.v - a.v > 0.45 then crash(false) else beep(150, 0.12, 4, 0.4) end
        J.v = a.v * 0.7
        J.s = a.s - len / SEG - 0.02
      end
    end
  end
end

-- first prop from a segment on (the search resumes from the last time: the road always moves forward)
local function firstProp(Et, from)
  local c, k = Et.props, Et.start or 1
  if k > 1 and c[k - 1] and c[k - 1].k >= from then k = 1 end
  while c[k] and c[k].k < from do k = k + 1 end
  Et.start = k
  return k
end

-- autopilot: looks for a free lane and compensates for the curve
local autoLane = -4
local function autopilot(curve)
  local zone = J.s > LENGTH - ZONE - 12 and J.s < LENGTH
  for _, a in ipairs(cars) do
    local ds = (a.s - J.s) * SEG
    if ds > 0 and ds < 45 and abs(a.x - autoLane) < 2 then
      if zone then autoLane = (autoLane > 0 and 1 or -1) * (abs(autoLane) > 3 and 1.6 or 4.3)
      else autoLane = autoLane == -4 and 0 or autoLane == 0 and 4 or 0 end
      break
    end
  end
  if zone and abs(autoLane) < 1.5 then autoLane = 4.3 end
  local step = min(J.v, 0.8) * 0.26 + 0.001
  local d = (autoLane - J.x) * 0.3 / step + curve * J.v * J.v * DRIFT / step
  return max(-1, min(1, d))
end

local function drive()
  local T = E.T
  local i = floor(J.s)
  if J.state ~= "normal" then
    J.t = J.t - 1
    if J.state == "spin" then
      J.yaw = J.yaw + 0.3 * J.t / 45
      J.v = J.v * 0.96
    else
      local f = 1 - J.t / 100
      J.lift = sin(min(1, f * 1.6) * pi) * 3.5
      J.roll = J.roll + (J.t > 40 and 4 * pi / 60 or 0)
      J.v = J.v * 0.95
    end
    if J.t <= 0 then
      J.state, J.yaw, J.roll, J.lift = "normal", 0, 0, 0
      J.x = max(-HALF + 1, min(HALF - 1, J.x))
      J.v = 0
    end
  else
    local gas = state == "race" and (demo or btn(UP) or btn(BTN_A))
    local brake = not demo and (btn(DOWN) or btn(BTN_B))
    local shift = state == "race" and (btnp(BTN_X) or btnp(BTN_Y))
    if automatic and state == "race" then
      shift = (J.gear == 1 and gas and J.v > VLOW - 0.06) or (J.gear == 2 and J.v < 0.62)
    end
    if shift then
      J.gear = 3 - J.gear
      beep(J.gear == 1 and 180 or 260, 0.05, 0, 0.3)
    end
    if state == "finish" then gas = J.v < 0.7 end
    local vmax = J.gear == 1 and VLOW or VHIGH
    if gas then
      local accel = J.gear == 1 and 0.0105 or (J.v < 0.65 and 0.0028 or 0.0068)
      if J.v < vmax then J.v = min(vmax, J.v + accel * (1.2 - J.v / vmax)) else J.v = J.v - 0.006 end
    else
      J.v = J.v - 0.003
    end
    if brake then J.v = J.v - 0.022 end
    local off = abs(J.x) > CURB
    if off and J.v > 0.45 then J.v = J.v - 0.014 end
    J.v = max(0, J.v)
    -- steering and the force of the curve (pushes outwards, harder at higher speed)
    local dir = (btn(RIGHT) and 1 or 0) - (btn(LEFT) and 1 or 0)
    local curve = E.ph[i + 1] - E.ph[i]
    if demo then dir = autopilot(curve) end
    if state == "finish" then dir = 0 end
    J.x = J.x + dir * min(J.v, 0.8) * 0.26
    J.x = J.x - curve * J.v * J.v * DRIFT
    J.steer = J.steer + (dir * 0.2 - J.steer) * 0.15
    if abs(curve) * J.v * J.v * DRIFT > 0.07 and t % 6 == 0 then beep(700, 0.05, 4, 0.12) end
    -- walls, divider and roadside props
    local limit = T.wall and T.width - 1.5 or SIDE - 10
    if abs(J.x) > limit then J.x = J.x > 0 and limit or -limit J.v = J.v * 0.9 end
    if i >= LENGTH - ZONE and i < LENGTH - 3 then
      if not choice then choice = J.x < 0 and 0 or 1 end
      if choice == 0 and J.x > -1.3 then J.x = -1.3 J.v = J.v * 0.98 end
      if choice == 1 and J.x < 1.3 then J.x = 1.3 J.v = J.v * 0.98 end
    end
    if off then
      local c = E.props
      for k = firstProp(E, J.s - 1), #c do
        local o = c[k]
        if o.k > J.s + 2 then break end
        if o.k > J.s - 1 and abs(o.d - J.x) < o.r + 0.9 and abs((o.k - J.s) * SEG) < o.r + 2 then
          crash(true)
          J.v = J.v * 0.3
          break
        end
      end
    end
  end
  J.s = J.s + J.v / SEG
  if J.s >= LENGTH and state ~= "finish" then passCheckpoint() end
end

-- ================= game loop =================
function init()
  record = loaddata("record") or 0
  models()
  for name in pairs(THEMES) do makeSky(name) end
  prepareMusic()
  E = createStage(11)
  newPlayer()
end

function update()
  t = t + 1
  work()
  music()
  if shake > 0 then shake = shake - 1 end
  if messageT > 0 then messageT = messageT - 1 end
  if state == "title" then
    if btnp(UP) or btnp(DOWN) then option = 3 - option end
    if btnp(LEFT) or btnp(RIGHT) then
      if option == 1 then radio = not radio else automatic = not automatic end
    end
    idle = idle + 1
    if btnp(UP) or btnp(DOWN) or btnp(LEFT) or btnp(RIGHT) then idle = 0 end
    if btnp(BTN_A) or btnp(START) then demo = false startRace() end
    if idle > 900 then demo = true startRace() end
    return
  end
  if demo and (btnp(BTN_A) or btnp(START) or state == "over") then
    demo, state, idle = false, "title", 0
    E, prev, baseH = STAGES[11], nil, 0
    newPlayer()
    cars = {}
    return
  end
  if state == "over" then
    still = still + 1
    if still > 60 and (btnp(BTN_A) or btnp(START)) then
      state = "title"
      E = STAGES[11]
      prev, baseH = nil, 0
      newPlayer()
      cars = {}
    end
    return
  end
  if state == "countdown" then
    countdown = countdown - 1
    if countdown == 180 or countdown == 120 or countdown == 60 then beep(440, 0.15, 0, 0.4) end
    if countdown == 0 then beep(880, 0.4, 0, 0.4) state = "race" end
  end
  if state == "race" then
    time = time - 1 / 60
    if time <= 0 then
      time = 0
      state = "timeout"
      message, messageT = "OUT OF TIME", 100000
      beep(200, 0.5, 2, 0.4)
    end
  end
  drive()
  traffic()
  if state == "race" or state == "timeout" then score = score + floor(J.v * 12) end
  -- engine: a hum that rises with the revs
  if state ~= "title" and t % 3 == 0 then
    local revs = J.v / (J.gear == 1 and VLOW or VHIGH)
    beep(45 + revs * 120 + (J.gear - 1) * 10, 0.06, 2, 0.05)
  end
  if (state == "timeout" and J.v == 0) or (state == "finish" and messageT < 420) then
    if state == "finish" then score = score + floor(time) * 1000 end
    state = "over"
    still = 0
    if score > record and not demo then record = score savedata("record", record) end
  end
end

-- ================= drawing =================
-- shadow: {width, length, center}
local function drawCar(Et, s, x, mesh, yaw, roll, lift, shadow)
  local px, py, pz, h, slope = point(Et, s)
  local ch, sh = cos(h), sin(h)
  local wx, wz = px + ch * x, pz - sh * x
  if shadow then
    glPush() glMove(wx, py + 0.03, wz) glTurn(-atan(slope), h, 0) glMove(0, 0, shadow[3])
    glSize(shadow[1], 1, shadow[2]) glPlane(BLACK) glPop()
  end
  glPush()
  glMove(wx, py + (lift or 0), wz)
  glTurn(-atan(slope), h + (yaw or 0), roll or 0)
  glMesh(mesh)
  glPop()
end

local function drawChunks(Et, from, to)
  for c = max(0, floor(from / CHUNK)), floor(to / CHUNK) do
    local m = Et.meshes[c]
    if m then glMesh(m) end
  end
end

local function drawProps(Et, from, to)
  local c = Et.props
  for k = firstProp(Et, from), #c do
    local o = c[k]
    if o.k > to then break end
    do
      glPush()
      glMove(o.x, o.y, o.z)
      glTurn(0, o.g, 0)
      if o.e ~= 1 then glSize(o.e) end
      glMesh(o.m)
      glPop()
    end
  end
end

local function centered(s, y, c, k)
  local x = (SW - #s * 4 * k) // 2
  text(s, x + k // 2 + 1, y + k // 2 + 1, BLACK, k)   -- shadow, so it reads over any background
  text(s, x, y, c, k)
end
local function label(s, x, y, c, k)
  text(s, x + 2, y + 2, BLACK, k)
  text(s, x, y, c, k)
end

local function stageMap(x0, y0)
  -- the stage pyramid: the route driven so far in yellow
  local done = {}
  for _, id in ipairs(route) do done[id] = true end
  for n = 1, LEVELS do
    for k = 1, n do
      local id = n * 10 + k
      local x = x0 + (k - (n + 1) / 2) * 14
      local y = y0 + (n - 1) * 10
      local col = id == E.id and (t % 20 < 10 and WHITE or YELLOW) or done[id] and YELLOW or DGRAY
      rectf(x - 4, y, 9, 7, col)
    end
  end
end

local function hud()
  if state == "title" then
    centered("SUN ROAD", 68, YELLOW, 8)
    centered("3D RACING", 140, WHITE, 3)
    centered("RADIO:  < " .. (radio and "COASTAL WAVE" or "NO MUSIC") .. " >", 300, option == 1 and YELLOW or CYAN, 2)
    centered("GEARBOX:  < " .. (automatic and "AUTOMATIC" or "MANUAL (X SHIFTS)") .. " >", 326, option == 2 and YELLOW or CYAN, 2)
    if t % 60 < 40 then centered("PRESS A OR START", 370, WHITE, 3) end
    centered("A ACCELERATE   B BRAKE   ARROWS STEER", 420, LGRAY, 2)
    centered("RECORD " .. record, 448, LGRAY, 2)
    return
  end
  -- top: score, time, stage and map
  label("SCORE", 12, 8, CYAN, 2)
  label(tostring(score), 12, 26, WHITE, 3)
  local tt = math.ceil(time)
  centered("TIME", 6, YELLOW, 2)
  local ct = tt <= 10 and (t % 30 < 15 and RED or WHITE) or WHITE
  centered(tostring(tt), 22, ct, 6)
  label("STAGE " .. E.level, SW - 150, 8, LIME, 2)
  label(E.T.name, SW - 150, 26, WHITE, 2)
  stageMap(SW - 40, 8)
  -- bottom: speed, gear and engine revs
  local kmh = floor(J.v * KMH)
  label(kmh .. " KM/H", 12, SH - 34, WHITE, 3)
  label(J.gear == 1 and "LOW" or "HIGH", 12, SH - 56, J.gear == 1 and ORANGE or LIME, 2)
  local revs = J.v / (J.gear == 1 and VLOW or VHIGH)
  for b = 0, 15 do
    local col = b < revs * 16 and (b < 10 and LIME or b < 13 and YELLOW or RED) or DGRAY
    rectf(190 + b * 12, SH - 30 - b, 9, 14 + b, col)
  end
  -- on-screen signs
  if state == "countdown" then
    local n = countdown // 60 + 1
    centered(n > 3 and "" or tostring(n), 180, YELLOW, 12)
  elseif state == "race" and countdown > -60 then
    countdown = countdown - 1
    centered("GO!", 180, LIME, 12)
  end
  if E.level < LEVELS and J.s > LENGTH - ZONE - 170 and J.s < LENGTH and state ~= "over" and state ~= "timeout" then
    local left, right = THEMES[MAP[nextId(0)]].name, THEMES[MAP[nextId(1)]].name
    if not choice then
      centered("< " .. left .. "      " .. right .. " >", 110, t % 30 < 20 and WHITE or YELLOW, 3)
    else
      centered("NEXT: " .. (choice == 0 and left or right), 110, YELLOW, 3)
    end
  end
  if demo and t % 60 < 40 then centered("DEMO - PRESS A", 200, WHITE, 3) end
  if messageT > 0 then centered(message, 160, t % 20 < 14 and YELLOW or ORANGE, 4) end
  if state == "over" then
    rectf(120, 200, SW - 240, 150, BLACK)
    rect(120, 200, SW - 240, 150, YELLOW)
    centered(E.level == LEVELS and J.s >= LENGTH and "CONGRATULATIONS" or "END OF THE ROAD", 216, YELLOW, 4)
    centered("SCORE " .. score, 260, WHITE, 3)
    if score >= record and score > 0 then centered("NEW RECORD!", 292, LIME, 2) end
    if still > 60 and t % 60 < 40 then centered("A TO GO BACK", 318, CYAN, 2) end
  end
end

function draw()
  local T = E.T
  cls(T.haze)
  glCull(false)
  glFov(58)
  -- camera: behind and above the car, looking at the road a little further ahead
  local ex, ey, ez, tx, ty, tz
  if state == "title" then
    local px, py, pz = point(E, J.s)
    local a = t * 0.006 + 2.4
    local cx, cz = px + cos(0) * J.x, pz
    ex, ey, ez = cx + sin(a) * 9, py + 2.6, cz + cos(a) * 9
    tx, ty, tz = cx, py + 0.8, cz
  else
    local cs = J.s - 1.7
    local cx, cy, cz, ch = point(E, cs)
    ex, ey, ez = cx + cos(ch) * J.x * 0.85, cy + 3.3, cz - sin(ch) * J.x * 0.85
    local qx, qy, qz, qh = point(E, J.s + 6)
    tx, ty, tz = qx + cos(qh) * J.x * 0.5, qy + 1.1, qz - sin(qh) * J.x * 0.5
    if shake > 0 or (abs(J.x) > CURB and J.v > 0.2) then
      local k = shake > 0 and shake * 0.012 or 0.06
      ey = ey + (math.random() - 0.5) * k
      ex = ex + (math.random() - 0.5) * k
    end
  end
  glCam(ex, ey, ez, tx, ty, tz)
  -- the sky (no fog), centered on the camera
  glFog(0, 1, -1)
  glLit(false)
  glPush() glMove(ex, ey, ez) glTurn(0, -baseH, 0) glMesh(SKIES[E.theme]) glPop()
  -- sunlight (fixed in the world: it turns with the stage)
  local la = 0.5 - baseH
  glLight(sin(la) * 0.6, 1, cos(la) * 0.6)
  glAmbient(T.dark and 0.35 or 0.55)
  glFog(VIEW * SEG * 0.45, VIEW * SEG, T.haze)
  -- road
  local from, to = J.s - 6, J.s + VIEW
  drawChunks(E, from, min(to, LENGTH - 1))
  if prev and J.s < 12 then
    glPush()
    glTurn(0, -prev.finish.h, 0)
    glMove(-prev.finish.x, -prev.finish.y, -prev.finish.z)
    drawChunks(prev, LENGTH - 12, LENGTH - 1)
    glPop()
  end
  local upcoming = nil
  if to >= LENGTH then
    if E.level == LEVELS then drawChunks(E, LENGTH, to)
    elseif choice then
      upcoming = STAGES[nextId(choice)]
      glPush()
      glMove(E.finish.x, E.finish.y, E.finish.z)
      glTurn(0, E.finish.h, 0)
      drawChunks(upcoming, 0, to - LENGTH)
      glPop()
    end
  end
  -- objects (lit)
  glLit(true)
  if to >= LENGTH then
    glPush() glMove(E.finish.x, E.finish.y, E.finish.z) glTurn(0, E.finish.h, 0) glMesh(MOD.arch) glPop()
  end
  if E.first and J.s < VIEW then glMesh(MOD.arch) end
  drawProps(E, from, to)
  if upcoming then
    glPush()
    glMove(E.finish.x, E.finish.y, E.finish.z)
    glTurn(0, E.finish.h, 0)
    drawProps(upcoming, 0, to - LENGTH)
    glPop()
  end
  for _, a in ipairs(cars) do drawCar(E, a.s, a.x, a.m.mesh, 0, 0, 0, a.m.shadow) end
  drawCar(E, J.s, J.x, MOD.player, J.steer * (J.v > 0.05 and 1 or 0) + J.yaw, J.roll + J.steer * 0.15, J.lift, J.lift < 0.5 and SHADOW or nil)
  hud()
end
