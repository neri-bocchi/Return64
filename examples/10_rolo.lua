-- title: Rolo Rush
-- author: Return64
-- fps: 60
-- res: 640x480
-- A fast 3D platformer with momentum physics. Rolo, a red armadillo, races along a track that floats
-- over the sea: downhill slopes give speed, uphill slopes take it away, and a loop is only completed
-- with enough speed (at the top the track must push harder than gravity pulls; if not, Rolo falls).
--
-- Up: run. Down: brake. Left/right: move sideways. A: jump. B (held): roll into a ball
-- (less friction, it knocks enemies out, but it does not accelerate). START: back to the title.
-- Collect sparks; an enemy touched without being a ball scatters them (they bounce, and they can be
-- picked up again). Without sparks, back to the last flag.
--
-- How it works:
--  * the track is a curve sampled every meter, with a frame per sample (forward T, up N, right B),
--    built at startup from a list of pieces: straights, turns with banking, hills, slopes, loops
--    (shifted sideways, like a corkscrew), ramps and gaps;
--  * on the track, Rolo is (s, d): meters along it and meters to the side. Gravity along T speeds him up
--    or slows him down, and the normal force (v^2 * curvature + gravity along N) decides whether he stays
--    stuck to it: if it is negative (the top of a slow loop, the crest of a fast hill, the lip of a ramp)
--    he takes off;
--  * in the air he is a free 3D point with gravity, and he lands when he touches the surface again.

local sin, cos, sqrt, abs, floor, min, max, atan, asin, pi = math.sin, math.cos, math.sqrt, math.abs,
  math.floor, math.min, math.max, math.atan, math.asin, math.pi

-- ================= constants =================
local DT = 1 / 60
local G = 24              -- gravity (m/s2): a bit more than the real one, for a livelier feel
local ACC = 16            -- running acceleration (m/s2)
local TOP = 21            -- running gets to this speed; slopes, boosts and springs go beyond
local MAXV = 46
local BRAKE = 30
local HW = 3.5            -- half the width of the track
local RAD = 0.5           -- radius of Rolo
local CHUNK = 32          -- samples per track mesh

-- ================= the course =================
-- pieces: {"straight", length}, {"turn", length, angle (+ right), bank}, {"hill", length, height},
-- {"slope", length, height change}, {"loop", radius, sideways shift}, {"ramp", length, angle},
-- {"gap", length, drop}. o = objects: {"orbs", at, d, count, spacing, [height], [arc]},
-- {"boost", at, d}, {"spring", at, d}, {"crate", at, d}, {"bug", at, d}, {"check", at}, {"goal", at}
local COURSE = {
  {"straight", 40, o = {{"orbs", 14, 0, 6, 2.5}}},
  {"slope", 70, -16, o = {{"orbs", 8, -1.5, 5, 3}, {"orbs", 40, 1.5, 5, 3}}},
  {"straight", 24, o = {{"boost", 4, 0}, {"orbs", 12, 0, 5, 2}}},
  {"loop", 8, 7, o = {{"orbs", 6, 0, 10, 4}}},
  {"straight", 44, o = {{"bug", 14, 0}, {"orbs", 20, -2, 5, 2.5}, {"bug", 32, 1.5}, {"crate", 39, -2}, {"crate", 39, 0}, {"crate", 39, 2}}},
  {"turn", 60, 1.6, 0.4, o = {{"orbs", 10, 1.5, 8, 5}}},
  {"hill", 50, 7, o = {{"orbs", 18, 0, 7, 2.2, 1.2}}},
  {"straight", 28, o = {{"check", 4}, {"crate", 16, -2}, {"crate", 16, 0}, {"crate", 16, 2}, {"crate", 17.2, -1}, {"crate", 17.2, 1}}},
  {"ramp", 14, 0.32},
  {"gap", 20, 4, o = {{"orbs", 1, 0, 8, 2.4, 2, 3}}},
  {"straight", 36, o = {{"orbs", 6, 0, 6, 2.5}, {"bug", 22, -2}, {"bug", 27, 2}}},
  {"turn", 80, -2.2, -0.45, o = {{"orbs", 10, -1.5, 10, 5}}},
  {"slope", 50, 10},
  {"straight", 24, o = {{"spring", 8, 0}, {"orbs", 12, 0, 6, 2, 7, 3}}},
  {"slope", 90, -24, o = {{"boost", 20, 0}, {"orbs", 30, 0, 8, 4}}},
  {"loop", 9, 7},
  {"straight", 14},
  {"loop", 9, -7},
  {"turn", 100, 3.14, 0.55, o = {{"orbs", 10, 2, 12, 6}}},
  {"hill", 30, 3}, {"hill", 30, 3}, {"hill", 30, 3, o = {{"bug", 15, 0}}},
  {"straight", 26, o = {{"check", 4}, {"boost", 14, 0}}},
  {"ramp", 16, 0.35},
  {"gap", 28, 6, o = {{"orbs", 1, 0, 12, 2.2, 2, 5}}},
  {"straight", 42, o = {{"bug", 10, 0}, {"bug", 18, -2}, {"bug", 24, 2}, {"orbs", 8, 0, 10, 3}}},
  {"slope", 40, -10},
  {"loop", 11, 8, o = {{"orbs", 8, 0, 12, 5}}},
  {"straight", 70, o = {{"goal", 30}}},
}

-- ================= track data =================
-- one entry per sample (1 m): position, frame, curvature, gap, camera heading, loop weight
local PX, PY, PZ, TX, TY, TZ, NX, NY, NZ, BX, BY, BZ = {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}
local K, KB, HOLE, HEAD, LOOPW, LOOP = {}, {}, {}, {}, {}, {}
local NS = 0
local loops = {}          -- {cx, cy, cz, bx, bz, r, side}
local objects = {}        -- every object; buckets[chunk] = the ones of that chunk
local buckets = {}
local checks, goalS = {}, 0
local seaY = 0
local chunks = {}         -- {mesh, x, y, z, r}
local deco = {}           -- palm islands: {x, y, z, s}

local function build()
  local px, py, pz = 0, 0, 0
  local tx, ty, tz, nx, ny, nz, bx, by, bz = 0, 0, 1, 0, 1, 0, 1, 0, 0
  local i = 0
  local function rotY(a)
    local c, s = cos(a), sin(a)
    tx, tz = c * tx + s * tz, -s * tx + c * tz
    nx, nz = c * nx + s * nz, -s * nx + c * nz
    bx, bz = c * bx + s * bz, -s * bx + c * bz
  end
  local function pitch(a)      -- nose up: T towards N
    local c, s = cos(a), sin(a)
    tx, ty, tz, nx, ny, nz = tx * c + nx * s, ty * c + ny * s, tz * c + nz * s, nx * c - tx * s, ny * c - ty * s, nz * c - tz * s
  end
  local function roll(a)       -- N towards B (+ = lean right)
    local c, s = cos(a), sin(a)
    nx, ny, nz, bx, by, bz = nx * c + bx * s, ny * c + by * s, nz * c + bz * s, bx * c - nx * s, by * c - ny * s, bz * c - nz * s
  end
  local function fix()         -- keep the frame orthonormal
    local l = sqrt(tx * tx + ty * ty + tz * tz); tx, ty, tz = tx / l, ty / l, tz / l
    bx, by, bz = ny * tz - nz * ty, nz * tx - nx * tz, nx * ty - ny * tx
    l = sqrt(bx * bx + by * by + bz * bz); bx, by, bz = bx / l, by / l, bz / l
    nx, ny, nz = ty * bz - tz * by, tz * bx - tx * bz, tx * by - ty * bx
  end
  local head = 0
  local function emit(hole, loop)
    PX[i], PY[i], PZ[i], TX[i], TY[i], TZ[i] = px, py, pz, tx, ty, tz
    NX[i], NY[i], NZ[i], BX[i], BY[i], BZ[i] = nx, ny, nz, bx, by, bz
    HOLE[i], LOOP[i] = hole, loop
    if not loop then head = atan(tx, tz) end
    HEAD[i], LOOPW[i] = head, 0
    i = i + 1
  end
  local function forward(d) px, py, pz = px + tx * d, py + ty * d, pz + tz * d end
  for _, p in ipairs(COURSE) do
    local kind, start = p[1], i
    if kind == "straight" then
      for _ = 1, p[2] do emit(false) forward(1) end
    elseif kind == "turn" then
      local L, ang, bank = p[2], p[3], p[4] or 0
      local function b(u) return bank * min(1, u / 0.25, (1 - u) / 0.25) end
      for k = 0, L - 1 do
        emit(false) forward(1)
        rotY(ang / L)
        roll(b((k + 1) / L) - b(k / L))
        fix()
      end
    elseif kind == "hill" or kind == "slope" then
      local L, H = p[2], p[3]
      local function th(u)
        if kind == "hill" then return atan(H * pi / L * sin(2 * pi * u)) end
        return atan(H * pi / (2 * L) * sin(pi * u))
      end
      for k = 0, L - 1 do
        emit(false) forward(1)
        pitch(th((k + 1) / L) - th(k / L))
        fix()
      end
    elseif kind == "loop" then
      local R, shift = p[2], p[3]
      local L = floor(2 * pi * R + 0.5)
      loops[#loops + 1] = {cx = px + nx * R + bx * shift / 2, cy = py + ny * R, cz = pz + nz * R + bz * shift / 2,
        bx = bx, bz = bz, r = R, side = shift >= 0 and -1 or 1}
      for k = 0, L - 1 do
        emit(false, #loops)
        forward(1)
        local u = (k + 0.5) / L
        local sh = shift / L * (1 - cos(2 * pi * u))
        px, py, pz = px + bx * sh, py + by * sh, pz + bz * sh
        pitch(2 * pi / L)
        fix()
      end
      -- back to exactly level (the pitch steps add up to 2 pi, but rounding drifts a little)
      ty = 0; fix(); nx, ny, nz = 0, 1, 0; fix()
    elseif kind == "ramp" then
      local L, ang = p[2], p[3]
      for _ = 0, L - 1 do emit(false) forward(1) pitch(ang / L) fix() end
    elseif kind == "gap" then
      local L, drop = p[2], p[3]
      -- the frame goes back to level for the landing side; the gap samples have no surface
      local a = asin(max(-1, min(1, ty)))
      pitch(-a) fix()
      for _ = 1, L do emit(true) forward(1) py = py - drop / L end
    end
    p.start = start
  end
  NS = i
  -- curvature along N: (T[i+1] - T[i-1]) / 2 . N[i] (positive = concave, like the inside of a loop)
  for j = 0, NS - 1 do
    local a, b = max(0, j - 1), min(NS - 1, j + 1)
    K[j] = ((TX[b] - TX[a]) * NX[j] + (TY[b] - TY[a]) * NY[j] + (TZ[b] - TZ[a]) * NZ[j]) / max(1, b - a)
    -- and sideways (a turn): moving along it, v^2 * KB pushes outwards
    KB[j] = ((TX[b] - TX[a]) * BX[j] + (TY[b] - TY[a]) * BY[j] + (TZ[b] - TZ[a]) * BZ[j]) / max(1, b - a)
  end
  -- the camera turns to the side view near the loops
  local inLoop = {}
  for j = 0, NS - 1 do inLoop[j] = LOOP[j] end
  for j = 0, NS - 1 do
    if inLoop[j] then
      for q = max(0, j - 14), min(NS - 1, j + 14) do
        local w = 1 - max(0, abs(q - j) - 4) / 10
        if w > LOOPW[q] then LOOPW[q] = w; LOOP[q] = inLoop[j] end
      end
    end
  end
  local lowest = 0
  for j = 0, NS - 1 do lowest = min(lowest, PY[j]) end
  seaY = lowest - 14
end

-- world position of (s, d, h) on the track
local function place(s, d, h)
  local j = max(0, min(NS - 1, floor(s + 0.5)))
  local f = s - j
  return PX[j] + TX[j] * f + BX[j] * d + NX[j] * h, PY[j] + TY[j] * f + BY[j] * d + NY[j] * h,
    PZ[j] + TZ[j] * f + BZ[j] * d + NZ[j] * h
end

local function addObject(o)
  objects[#objects + 1] = o
  local c = floor(o.s / CHUNK)
  buckets[c] = buckets[c] or {}
  table.insert(buckets[c], o)
end

local function spawnObjects()
  objects, buckets, checks = {}, {}, {0}
  for _, p in ipairs(COURSE) do
    for _, q in ipairs(p.o or {}) do
      local kind, s = q[1], p.start + q[2]
      if kind == "orbs" then
        local n, sp, h, arc = q[4], q[5], q[6] or 1, q[7] or 0
        for k = 0, n - 1 do
          local ss = s + k * sp
          local hh = h + (n > 1 and sin(pi * k / (n - 1)) * arc or 0)
          local x, y, z = place(ss, q[3], hh)
          addObject({kind = "orb", s = ss, x = x, y = y, z = z})
        end
      elseif kind == "check" then
        checks[#checks + 1] = s
        addObject({kind = "check", s = s, d = 0})
      elseif kind == "goal" then
        goalS = s
        addObject({kind = "goal", s = s, d = 0})
      else
        local x, y, z = place(s, q[3], kind == "crate" and 0.5 or 0)
        addObject({kind = kind, s = s, d = q[3], d0 = q[3], x = x, y = y, z = z, ph = s * 0.7})
      end
    end
  end
end

-- ================= meshes =================
local function C(r, g, b) return rgb(r, g, b) end
local function tri(t, a, b, c, col)
  local n = #t
  t[n + 1], t[n + 2], t[n + 3] = a[1], a[2], a[3]
  t[n + 4], t[n + 5], t[n + 6] = b[1], b[2], b[3]
  t[n + 7], t[n + 8], t[n + 9] = c[1], c[2], c[3]
  t[n + 10] = col
end
local function quad(t, a, b, c, d, col) tri(t, a, b, c, col) tri(t, a, c, d, col) end
-- a box from (x0, y0, z0) to (x1, y1, z1)
local function box(t, x0, y0, z0, x1, y1, z1, col, top)
  local p = {{x0, y0, z0}, {x1, y0, z0}, {x1, y0, z1}, {x0, y0, z1}, {x0, y1, z0}, {x1, y1, z0}, {x1, y1, z1}, {x0, y1, z1}}
  quad(t, p[5], p[6], p[7], p[8], top or col)
  quad(t, p[1], p[2], p[3], p[4], col)
  quad(t, p[1], p[2], p[6], p[5], col) quad(t, p[2], p[3], p[7], p[6], col)
  quad(t, p[3], p[4], p[8], p[7], col) quad(t, p[4], p[1], p[5], p[8], col)
end
-- an n-sided prism (or cone, with r1 = 0) around the y axis, from y0 to y1
local function prism(t, x, z, y0, r0, y1, r1, n, col, cap)
  for k = 0, n - 1 do
    local a, b = k * 2 * pi / n, (k + 1) * 2 * pi / n
    local c = type(col) == "table" and col[k % #col + 1] or col
    local p0, p1 = {x + sin(a) * r0, y0, z + cos(a) * r0}, {x + sin(b) * r0, y0, z + cos(b) * r0}
    local q0, q1 = {x + sin(a) * r1, y1, z + cos(a) * r1}, {x + sin(b) * r1, y1, z + cos(b) * r1}
    if r1 > 0 then quad(t, p0, p1, q1, q0, c) else tri(t, p0, p1, q0, c) end
    if cap and r1 > 0 then tri(t, {x, y1, z}, q0, q1, cap) end
  end
end

local COL = {}
local function colors()
  COL.a, COL.b = C(250, 170, 70), C(255, 230, 170)       -- track checker: orange and cream
  COL.c = C(235, 120, 60)
  COL.rail, COL.railTop = C(60, 110, 200), C(140, 200, 255)
  COL.under, COL.side = C(70, 60, 80), C(110, 90, 100)
  COL.pillar, COL.pillarTop = C(150, 140, 160), C(190, 180, 200)
  COL.sand, COL.grass, COL.grass2, COL.trunk = C(235, 210, 140), C(70, 180, 70), C(40, 140, 60), C(140, 90, 40)
  COL.sea, COL.sky = C(30, 110, 190), C(120, 190, 255)
end

-- the track, in chunks of CHUNK samples: surface, rails, sides, underside and pillars
local function buildTrack()
  colors()
  for c = 0, (NS - 2) // CHUNK do
    local t = {}
    local a, b = c * CHUNK, min(NS - 2, c * CHUNK + CHUNK)
    local function P(j, d, h) return {PX[j] + BX[j] * d + NX[j] * h, PY[j] + BY[j] * d + NY[j] * h, PZ[j] + BZ[j] * d + NZ[j] * h} end
    for j = a, b - 1 do
      if not HOLE[j] and not HOLE[j + 1] then
        local k = j + 1
        -- surface: 4 strips with a checker that marks the speed
        for q = 0, 3 do
          local d0, d1 = -HW + q * HW / 2, -HW + (q + 1) * HW / 2
          local col = ((j // 2 + q) % 2 == 0) and COL.a or COL.b
          if LOOP[j] and LOOPW[j] >= 1 and q % 3 == 0 then col = COL.c end
          quad(t, P(j, d0, 0), P(j, d1, 0), P(k, d1, 0), P(k, d0, 0), col)
        end
        -- rails: an inner face and a top on each side
        for _, sd in ipairs({-1, 1}) do
          local e, f = sd * HW, sd * (HW + 0.3)
          quad(t, P(j, e, 0), P(j, e, 0.45), P(k, e, 0.45), P(k, e, 0), COL.rail)
          quad(t, P(j, e, 0.45), P(j, f, 0.45), P(k, f, 0.45), P(k, e, 0.45), COL.railTop)
          quad(t, P(j, f, 0.45), P(j, f, -0.5), P(k, f, -0.5), P(k, f, 0.45), COL.side)
        end
        quad(t, P(j, -HW - 0.3, -0.5), P(j, HW + 0.3, -0.5), P(k, HW + 0.3, -0.5), P(k, -HW - 0.3, -0.5), COL.under)
        -- pillars down to the sea, where the track is level enough
        if j % 12 == 6 and NY[j] > 0.9 and not LOOP[j] then
          for _, d in ipairs({-HW + 0.6, HW - 0.6}) do
            local x, y, z = PX[j] + BX[j] * d, PY[j] - 0.5, PZ[j] + BZ[j] * d
            box(t, x - 0.35, seaY, z - 0.35, x + 0.35, y, z + 0.35, COL.pillar, COL.pillarTop)
          end
        end
      end
    end
    -- palm islands beside the track
    if c % 2 == 1 then
      local j = (a + b) // 2
      local sd = (c // 2) % 2 == 0 and 1 or -1
      local hx, hz = cos(HEAD[j]), -sin(HEAD[j])
      local dd = 22 + (c * 7) % 17
      local x, z = PX[j] + hx * dd * sd, PZ[j] + hz * dd * sd
      local r = 5 + c % 4
      prism(t, x, z, seaY - 1, r + 1.5, seaY + 1.2, r, 8, COL.sand, COL.sand)
      prism(t, x, z, seaY + 1.2, r * 0.8, seaY + 1.6, r * 0.6, 8, {COL.grass, COL.grass2}, COL.grass)
      -- a palm tree: leaning trunk and leaves
      local lx = 0
      for q = 0, 4 do
        prism(t, x + lx, z, seaY + 1.4 + q * 1.4, 0.35 - q * 0.04, seaY + 1.4 + (q + 1) * 1.4, 0.31 - q * 0.04, 5, COL.trunk)
        lx = lx + 0.12 + q * 0.05
      end
      local top = {x + lx, seaY + 8.4, z}
      for q = 0, 6 do
        local an = q * 2 * pi / 7
        local m = {x + lx + sin(an) * 1.8, seaY + 8.9, z + cos(an) * 1.8}
        local e = {x + lx + sin(an) * 3.6, seaY + 7.0, z + cos(an) * 3.6}
        local rx, rz = cos(an) * 0.5, -sin(an) * 0.5
        local col = q % 2 == 0 and COL.grass or COL.grass2
        tri(t, top, {m[1] - rx, m[2], m[3] - rz}, {m[1] + rx, m[2], m[3] + rz}, col)
        tri(t, {m[1] - rx, m[2], m[3] - rz}, e, {m[1] + rx, m[2], m[3] + rz}, col)
      end
    end
    if #t > 0 then
      -- bounding sphere of the chunk, to skip the ones far from the camera
      local cx, cy, cz, n = 0, 0, 0, 0
      for q = 1, #t, 10 do cx, cy, cz, n = cx + t[q], cy + t[q + 1], cz + t[q + 2], n + 1 end
      cx, cy, cz = cx / n, cy / n, cz / n
      local r = 0
      for q = 1, #t, 10 do
        local dx, dy, dz = t[q] - cx, t[q + 1] - cy, t[q + 2] - cz
        r = max(r, dx * dx + dy * dy + dz * dz)
      end
      chunks[#chunks + 1] = {mesh = glMkMesh(t), x = cx, y = cy, z = cz, r = sqrt(r)}
    end
  end
end

local MESH = {}
local function buildModels()
  local RED, DARK, CREAM, PINK = C(210, 50, 40), C(140, 25, 25), C(250, 220, 170), C(240, 150, 140)
  -- Rolo running: a banded shell, head with a snout and ears, tail and 4 legs (4 frames)
  local function body(t)
    local NI, NJ = 7, 8
    local function sp(i, j)
      local th, ph = i * pi / NI, j * pi / NJ
      return {0.42 * sin(th) * cos(ph), 0.3 + 0.38 * sin(th) * sin(ph), 0.55 * cos(th)}
    end
    for i = 0, NI - 1 do for j = 0, NJ - 1 do
      quad(t, sp(i, j), sp(i + 1, j), sp(i + 1, j + 1), sp(i, j + 1), i % 2 == 0 and RED or DARK)
    end end
    quad(t, {-0.4, 0.3, 0.45}, {0.4, 0.3, 0.45}, {0.4, 0.3, -0.45}, {-0.4, 0.3, -0.45}, CREAM)
    -- head
    local h = {0, 0.42, 0.55}
    tri(t, {-0.16, 0.5, 0.5}, {0.16, 0.5, 0.5}, {0, 0.36, 0.95}, CREAM)
    tri(t, {-0.16, 0.5, 0.5}, {0, 0.26, 0.5}, {0, 0.36, 0.95}, PINK)
    tri(t, {0.16, 0.5, 0.5}, {0, 0.26, 0.5}, {0, 0.36, 0.95}, PINK)
    tri(t, {-0.1, 0.55, 0.55}, {-0.22, 0.78, 0.45}, {-0.02, 0.56, 0.48}, DARK)
    tri(t, {0.1, 0.55, 0.55}, {0.22, 0.78, 0.45}, {0.02, 0.56, 0.48}, DARK)
    box(t, -0.12, 0.47, 0.6, -0.07, 0.52, 0.66, C(20, 20, 30))
    box(t, 0.07, 0.47, 0.6, 0.12, 0.52, 0.66, C(20, 20, 30))
    prism(t, 0, -0.55, 0.15, 0.08, 0.32, 0, 4, DARK)
    return h
  end
  MESH.run = {}
  for f = 0, 3 do
    local t = {}
    body(t)
    for q, l in ipairs({{-0.25, 0.25}, {0.25, 0.25}, {-0.25, -0.25}, {0.25, -0.25}}) do
      local ph = f * pi / 2 + ((q == 1 or q == 4) and 0 or pi)
      local dz, up = sin(ph) * 0.16, max(0, cos(ph)) * 0.08
      box(t, l[1] - 0.07, up, l[2] + dz - 0.07, l[1] + 0.07, 0.32, l[2] + dz + 0.07, DARK, RED)
    end
    MESH.run[f + 1] = glMkMesh(t)
  end
  -- Rolo as a ball: a sphere with bands around the x axis, so the spin can be seen
  local t = {}
  local NA, NB = 6, 10
  local function bp(a, b)
    local A, B = a * pi / NA, b * 2 * pi / NB
    return {RAD * cos(A), RAD * sin(A) * cos(B), RAD * sin(A) * sin(B)}
  end
  for a = 0, NA - 1 do for b = 0, NB - 1 do
    quad(t, bp(a, b), bp(a + 1, b), bp(a + 1, b + 1), bp(a, b + 1), (a == 0 or a == NA - 1) and CREAM or (b % 2 == 0 and RED or DARK))
  end end
  MESH.ball = glMkMesh(t)
  -- spark: a small crystal (octahedron)
  t = {}
  local Y1, Y2 = C(255, 240, 90), C(255, 180, 30)
  local up, dn = {0, 0.4, 0}, {0, -0.4, 0}
  local ring = {{0.28, 0, 0}, {0, 0, 0.28}, {-0.28, 0, 0}, {0, 0, -0.28}}
  for k = 1, 4 do
    local a, b = ring[k], ring[k % 4 + 1]
    tri(t, up, a, b, k % 2 == 0 and Y1 or Y2) tri(t, dn, a, b, k % 2 == 0 and Y2 or Y1)
  end
  MESH.orb = glMkMesh(t)
  -- bug: a beetle with a shiny shell and legs
  t = {}
  local SH, SH2 = C(120, 40, 170), C(70, 20, 110)
  for k = 0, 7 do
    local a, b = k * pi / 4, (k + 1) * pi / 4
    local p0, p1 = {sin(a) * 0.5, 0.25, cos(a) * 0.6}, {sin(b) * 0.5, 0.25, cos(b) * 0.6}
    tri(t, {0, 0.75, 0}, p0, p1, k % 2 == 0 and SH or SH2)
    tri(t, {0, 0.15, 0}, p0, p1, C(40, 20, 40))
  end
  box(t, -0.2, 0.2, 0.5, 0.2, 0.5, 0.8, C(40, 30, 50))
  box(t, -0.15, 0.4, 0.78, -0.05, 0.48, 0.84, C(255, 255, 255))
  box(t, 0.05, 0.4, 0.78, 0.15, 0.48, 0.84, C(255, 255, 255))
  for _, s in ipairs({-1, 1}) do for _, z in ipairs({-0.3, 0, 0.3}) do
    box(t, s * 0.45, 0, z - 0.04, s * 0.65, 0.25, z + 0.04, C(40, 20, 40))
  end end
  MESH.bug = glMkMesh(t)
  -- crate
  t = {}
  box(t, -0.5, -0.5, -0.5, 0.5, 0.5, 0.5, C(190, 130, 60), C(220, 160, 80))
  for _, s in ipairs({-1, 1}) do
    box(t, -0.52, -0.52, s * 0.4 - 0.1, 0.52, 0.52, s * 0.4 + 0.1, C(120, 70, 30))
    box(t, s * 0.4 - 0.1, -0.52, -0.52, s * 0.4 + 0.1, 0.52, 0.52, C(120, 70, 30))
  end
  MESH.crate = glMkMesh(t)
  -- boost pad (flat, arrows) and spring
  t = {}
  quad(t, {-1.4, 0.03, -1.4}, {1.4, 0.03, -1.4}, {1.4, 0.03, 1.4}, {-1.4, 0.03, 1.4}, C(40, 40, 60))
  for k = 0, 1 do
    local z = -0.9 + k * 1.1
    tri(t, {-1, 0.06, z}, {0, 0.06, z + 0.8}, {0, 0.06, z + 0.3}, C(80, 255, 230))
    tri(t, {1, 0.06, z}, {0, 0.06, z + 0.8}, {0, 0.06, z + 0.3}, C(80, 255, 230))
  end
  MESH.boost = glMkMesh(t)
  t = {}
  prism(t, 0, 0, 0, 0.8, 0.15, 0.8, 8, C(90, 90, 110), C(90, 90, 110))
  for k = 0, 2 do prism(t, 0, 0, 0.15 + k * 0.15, 0.55 - k * 0.05, 0.3 + k * 0.15, 0.5 - k * 0.05, 6, C(200, 200, 220)) end
  prism(t, 0, 0, 0.6, 0.9, 0.75, 0.9, 8, C(240, 60, 60), C(255, 220, 60))
  MESH.spring = glMkMesh(t)
  -- flag post (checkpoint) and goal arch
  t = {}
  box(t, -0.08, 0, -0.08, 0.08, 3, 0.08, C(230, 230, 240))
  tri(t, {0, 3, 0}, {0, 2.2, 0}, {1.2, 2.6, 0}, C(60, 220, 120))
  MESH.flag = glMkMesh(t)
  t = {}
  box(t, -HW - 0.6, 0, -0.3, -HW, 5, 0.3, C(240, 240, 255))
  box(t, HW, 0, -0.3, HW + 0.6, 5, 0.3, C(240, 240, 255))
  for k = 0, 7 do
    box(t, -HW - 0.6 + k * (2 * HW + 1.2) / 8, 5, -0.3, -HW - 0.6 + (k + 1) * (2 * HW + 1.2) / 8, 6, 0.3, k % 2 == 0 and C(20, 20, 20) or C(255, 255, 255))
  end
  MESH.goal = glMkMesh(t)
  -- shadow: a dark transparent disc
  t = {}
  for k = 0, 11 do
    local a, b = k * pi / 6, (k + 1) * pi / 6
    tri(t, {0, 0, 0}, {sin(a) * 0.55, 0, cos(a) * 0.55}, {sin(b) * 0.55, 0, cos(b) * 0.55}, 0x00000070)
  end
  MESH.shadow = glMkMesh(t)
  -- clouds (one mesh, around the origin; drawn far and centered on the camera)
  t = {}
  math.randomseed(5)
  for _ = 1, 14 do
    local a, d = math.random() * 2 * pi, 160 + math.random() * 60
    local x, z, y = sin(a) * d, cos(a) * d, 25 + math.random() * 30
    for q = 0, 2 do
      local cx = x + (q - 1) * 7
      prism(t, cx, z, y, 6 - abs(q - 1) * 2, y + 3, 4 - abs(q - 1), 6, C(255, 255, 255), C(255, 255, 255))
    end
  end
  MESH.clouds = glMkMesh(t)
  -- small sprites for particles
  sprdef(1, 3, [[
    .0.
    010
    .0.
  ]], {C(255, 200, 40), C(255, 255, 200)})
  sprdef(2, 2, [[
    00
    00
  ]], {C(255, 255, 255)})
end

-- ================= state =================
local P = {}              -- the player
local state = "title"
local clock, orbs, best, ending = 0, 0, nil, 0
local cp = 0              -- last checkpoint (sample)
local parts = {}          -- particles: {x, y, z, vx, vy, vz, life, spr, size}
local loose = {}          -- scattered sparks: {x, y, z, vx, vy, vz, life}
local flying = {}         -- crates hit: {x, y, z, vx, vy, vz, a, va, life}
local eye = {0, 4, -8}
local look = {0, 0, 0}
local camHead = 0
local t = 0

local function reset(s)
  P.ground, P.s, P.d, P.v, P.vd = true, s, 0, 0, 0
  P.x, P.y, P.z = place(s, 0, RAD)
  P.vx, P.vy, P.vz = 0, 0, 0
  P.ball, P.spin, P.hurt, P.hint, P.rollHeld = false, 0, 0, floor(s), false
  P.anim = 0
end

local function startGame()
  reset(0)
  spawnObjects()
  orbs, clock, cp, parts, loose, flying = 0, 0, 0, {}, {}, {}
  state = "play"
  camHead = HEAD[0]
  eye = {PX[0] - sin(camHead) * 8, PY[0] + 4, PZ[0] - cos(camHead) * 8}
end

local function burst(x, y, z, n, spr, speed)
  for _ = 1, n do
    if #parts < 80 then
      local a, b = math.random() * 2 * pi, math.random() * pi
      parts[#parts + 1] = {x = x, y = y, z = z, vx = cos(a) * sin(b) * speed, vy = cos(b) * speed + 2, vz = sin(a) * sin(b) * speed,
        life = 30 + math.random(20), spr = spr, size = spr == 1 and 0.5 or 0.25}
    end
  end
end

-- lose the sparks: they fly out and bounce, and can be picked up again for a while
local function scatter()
  local n = min(orbs, 16)
  for k = 1, n do
    local a = k * 2 * pi / n
    loose[#loose + 1] = {x = P.x, y = P.y + 0.5, z = P.z, vx = cos(a) * 6 + P.vx * 0.3, vy = 9 + (k % 3) * 2,
      vz = sin(a) * 6 + P.vz * 0.3, life = 240}
  end
  orbs = 0
  beep(300, 0.25, 2, 0.4)
end

-- ================= physics =================
-- the frame at (fractional) sample s, into these locals
local ftx, fty, ftz, fnx, fny, fnz, fbx, fby, fbz
local function frameAt(s)
  local j = max(0, min(NS - 2, floor(s)))
  local f = max(0, min(1, s - j))
  local g = 1 - f
  ftx, fty, ftz = TX[j] * g + TX[j + 1] * f, TY[j] * g + TY[j + 1] * f, TZ[j] * g + TZ[j + 1] * f
  fnx, fny, fnz = NX[j] * g + NX[j + 1] * f, NY[j] * g + NY[j + 1] * f, NZ[j] * g + NZ[j + 1] * f
  fbx, fby, fbz = BX[j] * g + BX[j + 1] * f, BY[j] * g + BY[j + 1] * f, BZ[j] * g + BZ[j + 1] * f
  return j, f
end

local function takeOff()
  frameAt(P.s)
  P.ground = false
  P.vx = ftx * P.v + fbx * P.vd
  P.vy = fty * P.v + fby * P.vd
  P.vz = ftz * P.v + fbz * P.vd
  P.hint = floor(P.s)
  P.air = 0
end

local function jump(power)
  frameAt(P.s)
  takeOff()
  P.vx, P.vy, P.vz = P.vx + fnx * power, P.vy + fny * power, P.vz + fnz * power
  P.ball = true
end

local function groundStep(up, down, steer, roll)
  local j, f = frameAt(P.s)
  -- along the track: gravity, running, braking, friction and air drag
  local a = -G * fty
  if not roll then
    if up and P.v < TOP then a = a + ACC end
    if down then a = a - (P.v > 0.5 and BRAKE or ACC * 0.6) end
  end
  local fr = roll and 0.6 or ((up or down) and 1 or 6)
  P.v = P.v + a * DT
  if abs(P.v) < fr * DT then P.v = 0 else P.v = P.v - (P.v > 0 and 1 or -1) * fr * DT end
  P.v = P.v - P.v * abs(P.v) * 0.006 * DT   -- air drag
  P.v = max(-18, min(MAXV, P.v))
  -- sideways: steering, the slope of the banking and the push outwards of the turns
  local kb = KB[j] * (1 - f) + KB[j + 1] * f
  P.vd = (P.vd + (steer * (roll and 9 or 18) - G * fby - P.v * P.v * kb) * DT) * 0.9
  P.d = P.d + P.vd * DT
  if abs(P.d) > HW - RAD then P.d = (P.d > 0 and 1 or -1) * (HW - RAD); P.vd = 0 end
  P.s = P.s + P.v * DT
  if P.s < 0 then P.s, P.v = 0, 0 end
  if P.s > NS - 2 then P.s, P.v = NS - 2, 0 end
  -- the normal force: the track must push (v^2 * curvature - gravity along N > 0) or he takes off
  local k = K[j] * (1 - f) + K[j + 1] * f
  local push = P.v * P.v * k + G * fny
  local h = HOLE[floor(P.s + 0.5)]
  if h or push < 0 then
    takeOff()
    return
  end
  P.x, P.y, P.z = place(P.s, P.d, RAD)
  P.anim = P.anim + abs(P.v) * DT * 1.6
  P.spin = P.spin + P.v * DT / RAD
end

-- the nearest sample to (x, y, z), searching around the hint
local function nearest(x, y, z, hint, win)
  local best, bd = hint, 1e9
  for j = max(0, hint - win), min(NS - 1, hint + win) do
    local dx, dy, dz = x - PX[j], y - PY[j], z - PZ[j]
    local d = dx * dx + dy * dy + dz * dz
    if d < bd then bd, best = d, j end
  end
  return best, bd
end

local function airStep(up, down, steer)
  P.air = P.air + 1
  -- a little air control, relative to the camera
  local hx, hz = sin(camHead), cos(camHead)
  local fwd = (up and 1 or 0) - (down and 1 or 0)
  P.vx = P.vx + (hx * fwd + hz * steer) * 7 * DT
  P.vz = P.vz + (hz * fwd - hx * steer) * 7 * DT
  P.vy = P.vy - G * DT
  local ox, oy, oz = P.x, P.y, P.z
  P.x, P.y, P.z = P.x + P.vx * DT, P.y + P.vy * DT, P.z + P.vz * DT
  P.spin = P.spin + 14 * DT
  -- landing: the surface of the nearest sample, if he is over it and comes towards it
  local j = nearest(P.x, P.y, P.z, P.hint, 30)
  P.hint = j
  if not HOLE[j] and P.air > 3 then
    local rx, ry, rz = P.x - PX[j], P.y - PY[j], P.z - PZ[j]
    local along = rx * TX[j] + ry * TY[j] + rz * TZ[j]
    local d = rx * BX[j] + ry * BY[j] + rz * BZ[j]
    local h = rx * NX[j] + ry * NY[j] + rz * NZ[j]
    local vn = P.vx * NX[j] + P.vy * NY[j] + P.vz * NZ[j]
    if abs(d) < HW + 0.2 and h < RAD and h > -1.2 and vn < 0 then
      P.ground = true
      P.s = max(0, min(NS - 2, j + along))
      P.d = max(-(HW - RAD), min(HW - RAD, d))
      P.v = P.vx * TX[j] + P.vy * TY[j] + P.vz * TZ[j]
      P.vd = (P.vx * BX[j] + P.vy * BY[j] + P.vz * BZ[j]) * 0.5
      P.x, P.y, P.z = place(P.s, P.d, RAD)
      if vn < -14 then burst(P.x, P.y - 0.4, P.z, 6, 2, 3) end
      if not P.rollHeld then P.ball = false end
      return
    elseif abs(d) < HW + 0.3 and h < 0 and h > -1.4 and vn > 0 then
      -- hit the underside: bounce down
      P.vx, P.vy, P.vz = P.vx - 1.6 * vn * NX[j], P.vy - 1.6 * vn * NY[j], P.vz - 1.6 * vn * NZ[j]
      P.x, P.y, P.z = ox, oy, oz
    end
  end
  if P.y < seaY + 0.5 then
    burst(P.x, seaY + 0.5, P.z, 20, 2, 5)
    beep(120, 0.4, 4, 0.5)
    reset(checks[cp + 1] or 0)
    P.hurt = 90
  end
end

-- bounce of a free body against the track plane of its nearest sample (sparks and crates)
local function bounceOnTrack(o)
  local j = nearest(o.x, o.y, o.z, o.j or floor(P.s), 8)
  o.j = j
  if HOLE[j] then return end
  local rx, ry, rz = o.x - PX[j], o.y - PY[j], o.z - PZ[j]
  local d = rx * BX[j] + ry * BY[j] + rz * BZ[j]
  local h = rx * NX[j] + ry * NY[j] + rz * NZ[j]
  if abs(d) < HW and h < 0.3 and h > -1 then
    local vn = o.vx * NX[j] + o.vy * NY[j] + o.vz * NZ[j]
    if vn < 0 then
      local e = 1.6   -- 1 + restitution 0.6
      o.vx, o.vy, o.vz = (o.vx - e * vn * NX[j]) * 0.9, (o.vy - e * vn * NY[j]) * 0.9, (o.vz - e * vn * NZ[j]) * 0.9
      o.x, o.y, o.z = o.x + NX[j] * (0.3 - h), o.y + NY[j] * (0.3 - h), o.z + NZ[j] * (0.3 - h)
      return true
    end
  end
end

local function touch(o, r)
  local dx, dy, dz = P.x - o.x, P.y - o.y, P.z - o.z
  return dx * dx + dy * dy + dz * dz < r * r
end

local function objectsStep()
  local c = floor(P.s / CHUNK)
  local isBall = P.ball or (P.ground and P.rollHeld and abs(P.v) > 3)
  for q = c - 1, c + 1 do
    for _, o in ipairs(buckets[q] or {}) do
      if not o.dead then
        local k = o.kind
        if k == "orb" then
          if touch(o, 1.3) then
            o.dead = true; orbs = orbs + 1
            note(orbs % 2 == 0 and "E6" or "B5", 0.08, 1, 0.3)
            burst(o.x, o.y, o.z, 4, 1, 3)
          end
        elseif k == "bug" then
          o.d = o.d0 + sin(t * 1.5 + o.ph) * 1.6
          o.x, o.y, o.z = place(o.s, o.d, 0)
          if touch(o, 1.1) then
            if isBall then
              o.dead = true
              burst(o.x, o.y + 0.4, o.z, 14, 2, 6)
              beep(180, 0.15, 4, 0.5)
              if not P.ground then
                frameAt(P.s)
                local vn = P.vx * NX[P.hint] + P.vy * NY[P.hint] + P.vz * NZ[P.hint]
                local add = 9 - vn
                P.vx, P.vy, P.vz = P.vx + NX[P.hint] * add, P.vy + NY[P.hint] * add, P.vz + NZ[P.hint] * add
              end
            elseif P.hurt == 0 then
              if orbs > 0 then
                scatter()
                P.hurt = 120
                if P.ground then jump(7); P.v = P.v * 0.3 end
              else
                beep(110, 0.5, 2, 0.5)
                burst(P.x, P.y, P.z, 20, 2, 6)
                reset(checks[cp + 1] or 0)
                P.hurt = 90
              end
            end
          end
        elseif k == "crate" then
          if touch(o, 1.2) then
            o.dead = true
            local sp = sqrt(P.vx * P.vx + P.vy * P.vy + P.vz * P.vz)
            local vx, vy, vz
            if P.ground then frameAt(P.s); vx, vy, vz = ftx * P.v, fty * P.v, ftz * P.v
            else vx, vy, vz = P.vx, P.vy, P.vz end
            flying[#flying + 1] = {x = o.x, y = o.y, z = o.z, vx = vx * 0.9 + (o.x - P.x) * 4, vy = vy * 0.9 + 6 + sp * 0.1,
              vz = vz * 0.9 + (o.z - P.z) * 4, a = 0, va = 6 + (o.d or 0) * 2, life = 200}
            beep(90, 0.12, 4, 0.5)
            if not isBall and P.ground then P.v = P.v * 0.7 end
          end
        elseif k == "boost" then
          if P.ground and abs(P.s - o.s) < 1.6 and abs(P.d - o.d) < 1.8 then
            if P.v < 34 then beep(600, 0.2, 2, 0.4) end
            P.v = max(P.v, 34)
          end
        elseif k == "spring" then
          if touch(o, 1.4) then
            frameAt(o.s)
            if P.ground then takeOff() end
            local tv = P.vx * ftx + P.vy * fty + P.vz * ftz
            P.vx, P.vy, P.vz = ftx * tv + fnx * 22, fty * tv + fny * 22, ftz * tv + fnz * 22
            P.ball, P.air, P.hint = true, 0, floor(o.s)
            o.boing = 20
            note("C5", 0.3, 1, 0.5)
          end
        elseif k == "check" then
          local n = 0
          for qq, s in ipairs(checks) do if s == o.s then n = qq - 1 end end
          if P.s >= o.s and n > cp then
            cp = n
            o.hit = true
            note("G5", 0.15, 1, 0.4) note("C6", 0.25, 1, 0.3)
          end
        elseif k == "goal" then
          if P.s >= o.s and state == "play" then
            state, ending = "goal", 0
            local score = clock
            if not best or score < best then best = score; savedata("best", best) end
            note("C5", 0.15, 0, 0.4) note("E5", 0.15, 0, 0.4) note("G5", 0.4, 0, 0.4)
          end
        end
      end
    end
  end
end

local function freeStep()
  for i = #parts, 1, -1 do
    local p = parts[i]
    p.vy = p.vy - 12 * DT
    p.x, p.y, p.z = p.x + p.vx * DT, p.y + p.vy * DT, p.z + p.vz * DT
    p.life = p.life - 1
    if p.life <= 0 then table.remove(parts, i) end
  end
  for i = #loose, 1, -1 do
    local o = loose[i]
    o.vy = o.vy - G * DT
    o.x, o.y, o.z = o.x + o.vx * DT, o.y + o.vy * DT, o.z + o.vz * DT
    bounceOnTrack(o)
    o.life = o.life - 1
    if o.life < 200 and touch(o, 1.3) then
      orbs = orbs + 1; note("E6", 0.08, 1, 0.3)
      table.remove(loose, i)
    elseif o.life <= 0 or o.y < seaY then table.remove(loose, i) end
  end
  for i = #flying, 1, -1 do
    local o = flying[i]
    o.vy = o.vy - G * DT
    o.x, o.y, o.z = o.x + o.vx * DT, o.y + o.vy * DT, o.z + o.vz * DT
    o.a = o.a + o.va * DT
    if bounceOnTrack(o) then o.va = o.va * 0.7 end
    o.life = o.life - 1
    if o.life <= 0 or o.y < seaY then table.remove(flying, i) end
  end
end

-- ================= camera =================
local function angleTo(a, b, k)
  local d = (b - a + pi) % (2 * pi) - pi
  return a + d * k
end

local function cameraStep()
  local j = P.ground and max(0, min(NS - 1, floor(P.s))) or P.hint
  camHead = angleTo(camHead, HEAD[j], 0.08)
  local hx, hz = sin(camHead), cos(camHead)
  -- behind and above, looking a little ahead
  local ex, ey, ez = P.x - hx * 7.5, P.y + 3.2, P.z - hz * 7.5
  local lx, ly, lz = P.x + hx * 4, P.y + 0.8, P.z + hz * 4
  local w = LOOPW[j]
  if w > 0 then
    -- near a loop: from the side, far enough to see all of it
    local L = loops[LOOP[j]]
    local d = L.r * 2.4 + 5
    local sx, sy, sz = L.cx + L.bx * d * L.side, L.cy + 1, L.cz + L.bz * d * L.side
    w = w * w * (3 - 2 * w)
    ex, ey, ez = ex + (sx - ex) * w, ey + (sy - ey) * w, ez + (sz - ez) * w
    lx, ly, lz = lx + (P.x - lx) * w, ly + (P.y - ly) * w, lz + (P.z - lz) * w
  end
  local k = 0.2
  eye[1], eye[2], eye[3] = eye[1] + (ex - eye[1]) * k, eye[2] + (ey - eye[2]) * k, eye[3] + (ez - eye[3]) * k
  look[1], look[2], look[3] = look[1] + (lx - look[1]) * 0.35, look[2] + (ly - look[2]) * 0.35, look[3] + (lz - look[3]) * 0.35
end

-- ================= game loop =================
function init()
  build()
  spawnObjects()
  buildTrack()
  buildModels()
  best = loaddata("best")
  reset(0)
  camHead = HEAD[0]
end

function update()
  t = t + DT
  if state == "title" then
    if btnp(BTN_A) or btnp(START) then startGame() end
    return
  end
  if btnp(START) then state = "title"; return end
  local up, down = btn(UP), btn(DOWN)
  local steer = (btn(RIGHT) and 1 or 0) - (btn(LEFT) and 1 or 0)
  P.rollHeld = btn(BTN_B)
  if state == "goal" then
    up, down, steer = false, false, 0
    if P.ground then P.v = P.v * 0.96 end
    ending = ending + 1
    if ending > 300 and btnp(BTN_A) then state = "title" end
  else
    clock = clock + DT
  end
  if P.ground then
    if btnp(BTN_A) and state == "play" then
      jump(10.5)
      note("A4", 0.12, 0, 0.3)
    else
      P.ball = P.rollHeld and abs(P.v) > 3
      groundStep(up, down, steer, P.ball)
    end
  end
  if not P.ground then airStep(up, down, steer) end
  if P.hurt > 0 then P.hurt = P.hurt - 1 end
  objectsStep()
  freeStep()
  for _, o in ipairs(objects) do if o.boing and o.boing > 0 then o.boing = o.boing - 1 end end
  cameraStep()
end

-- ================= drawing =================
-- glTurn angles (pitch, yaw, roll) that point +z along T and +y along N
local function eulerOf(tx, ty, tz, nx, ny, nz, bx, bz)
  local p = asin(max(-1, min(1, -ty)))
  local cp = cos(p)
  local h = cp > 0.2 and atan(tx, tz) or atan(-bz, bx)
  local ch, sh, sp = cos(h), sin(h), sin(p)
  local r = atan(-(nx * ch - nz * sh), nx * sh * sp + ny * cp + nz * ch * sp)
  return p, h, r
end

local function drawPlayer()
  if P.hurt > 0 and (P.hurt // 4) % 2 == 0 then return end
  glPush()
  glMove(P.x, P.y - RAD, P.z)
  if P.ground then
    frameAt(P.s)
    local s = P.v < -0.5 and -1 or 1
    glTurn(eulerOf(ftx * s, fty * s, ftz * s, fnx, fny, fnz, fbx * s, fbz * s))
  else
    local h = atan(P.vx, P.vz)
    if P.vx * P.vx + P.vz * P.vz < 1 then h = camHead end
    glTurn(0, h, 0)
  end
  if P.ball then
    glMove(0, RAD, 0)
    glTurn(P.spin, 0, 0)
    glMesh(MESH.ball)
  else
    glMesh(MESH.run[abs(P.v) < 0.3 and 1 or floor(P.anim * 2) % 4 + 1])
  end
  glPop()
end

local function drawShadow()
  local j = P.ground and max(0, min(NS - 1, floor(P.s + 0.5))) or P.hint
  if HOLE[j] then return end
  local rx, ry, rz = P.x - PX[j], P.y - PY[j], P.z - PZ[j]
  local d = rx * BX[j] + ry * BY[j] + rz * BZ[j]
  local h = rx * NX[j] + ry * NY[j] + rz * NZ[j]
  local along = rx * TX[j] + ry * TY[j] + rz * TZ[j]
  if h < 0 or h > 14 or abs(d) > HW then return end
  local x, y, z = place(j + along, d, 0.04)
  local p, hh, r = eulerOf(TX[j], TY[j], TZ[j], NX[j], NY[j], NZ[j], BX[j], BZ[j])
  glPush() glMove(x, y, z) glTurn(p, hh, r)
  local k = 1 - h / 20
  glSize(k, 1, k)
  glMesh(MESH.shadow)
  glPop()
end

local function drawObjects()
  local c = floor((P.ground and P.s or P.hint) / CHUNK)
  for q = c - 2, c + 4 do
    for _, o in ipairs(buckets[q] or {}) do
      if not o.dead then
        local k = o.kind
        if k == "orb" then
          glPush() glMove(o.x, o.y, o.z) glTurn(0, t * 3 + o.s, 0) glMesh(MESH.orb) glPop()
        else
          local j = max(0, min(NS - 1, floor(o.s + 0.5)))
          local p, h, r = eulerOf(TX[j], TY[j], TZ[j], NX[j], NY[j], NZ[j], BX[j], BZ[j])
          local x, y, z = place(o.s, o.d or 0, 0)
          glPush() glMove(x, y, z) glTurn(p, h, r)
          if k == "bug" then
            glTurn(0, sin(t * 3 + o.ph) * 0.5, 0) glMesh(MESH.bug)
          elseif k == "crate" then
            glMove(0, 0.5, 0) glMesh(MESH.crate)
          elseif k == "boost" then
            glMesh(MESH.boost)
          elseif k == "spring" then
            if o.boing and o.boing > 0 then glSize(1, 1 + o.boing / 20, 1) end
            glMesh(MESH.spring)
          elseif k == "check" then
            glMove(-HW - 0.6, 0, 0)
            if o.hit then glTurn(0, t * 4, 0) end
            glMesh(MESH.flag)
          elseif k == "goal" then
            glMesh(MESH.goal)
          end
          glPop()
        end
      end
    end
  end
  for _, o in ipairs(loose) do
    if o.life > 60 or (o.life // 4) % 2 == 0 then
      glPush() glMove(o.x, o.y, o.z) glTurn(0, t * 6, 0) glMesh(MESH.orb) glPop()
    end
  end
  for _, o in ipairs(flying) do
    glPush() glMove(o.x, o.y, o.z) glTurn(o.a, o.a * 0.6, 0) glMesh(MESH.crate) glPop()
  end
end

local function centered(s, y, c, k)
  k = k or 2
  text(s, (SW - #s * 4 * k) // 2, y, c, k)
end

local function clockText(v)
  local m = floor(v / 60)
  return string.format("%d:%05.2f", m, v - m * 60)
end

local function hud()
  rectf(8, 8, 200, 52, 0x00000080)
  text("SPARKS " .. orbs, 16, 14, YELLOW, 3)
  text("TIME " .. clockText(clock), 16, 38, WHITE, 2)
  -- speed bar
  local v = P.ground and abs(P.v) or sqrt(P.vx * P.vx + P.vz * P.vz)
  rectf(SW - 172, SH - 30, 160, 14, 0x00000080)
  local w = floor(min(1, v / MAXV) * 156)
  rectf(SW - 170, SH - 28, w, 10, v > TOP + 2 and 0xFF6040FF or 0x60D0FFFF)
  text(floor(v * 3.6) .. " KM/H", SW - 170, SH - 50, WHITE, 2)
  if state == "goal" then
    rectf(0, 150, SW, 150, 0x000000A0)
    centered("GOAL!", 168, YELLOW, 6)
    centered("TIME " .. clockText(clock) .. "   SPARKS " .. orbs, 228, WHITE, 3)
    if best then centered("BEST " .. clockText(best), 262, CYAN, 2) end
    if ending > 300 then centered("A: TITLE", 282, LIME, 2) end
  end
end

function draw()
  cls(COL.sky)
  glFov(62)
  glCull(false)
  if state == "title" then
    local a = t * 0.2
    local j = 20
    eye = {PX[j] + sin(a) * 14, PY[j] + 5, PZ[j] + cos(a) * 14}
    look = {PX[j], PY[j] + 1, PZ[j]}
  end
  glCam(eye[1], eye[2], eye[3], look[1], look[2], look[3])
  -- far: clouds without fog, sea
  glFog(0, 1, -1)
  glLit(false)
  glPush() glMove(eye[1], 0, eye[3]) glMesh(MESH.clouds) glPop()
  glFog(70, 150, COL.sky)
  glPush() glMove(eye[1], seaY, eye[3]) glSize(320, 1, 320) glPlane(COL.sea) glPop()
  glLit(true)
  glLight(0.4, 1, -0.5)
  glAmbient(0.55)
  -- the track chunks near the camera
  for _, c in ipairs(chunks) do
    local dx, dy, dz = c.x - eye[1], c.y - eye[2], c.z - eye[3]
    local lim = 150 + c.r
    if dx * dx + dy * dy + dz * dz < lim * lim then glMesh(c.mesh) end
  end
  drawObjects()
  if state ~= "title" then drawPlayer() end
  -- particles and the shadow (transparent) go last
  for _, p in ipairs(parts) do glSpr(p.spr, p.x, p.y, p.z, p.size) end
  if state ~= "title" then drawShadow() end
  if state == "title" then
    rectf(0, 120, SW, 130, 0x00000090)
    centered("ROLO RUSH", 140, 0xFF7040FF, 8)
    centered("RUN, ROLL AND LOOP OVER THE SEA", 206, WHITE, 2)
    if best then centered("BEST " .. clockText(best), 230, CYAN, 2) end
    if (t * 2) % 2 < 1.3 then centered("PRESS A", 300, YELLOW, 3) end
    centered("UP RUN  DOWN BRAKE  A JUMP  B ROLL", SH - 30, WHITE, 2)
  else
    hud()
  end
end
