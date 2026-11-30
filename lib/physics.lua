-- physics.lua: a simple 2D physics engine for Return64
--
-- Usage, in the game:
--   -- include: physics                    (puts the library in the local variable "physics")
--   local world = physics.world()
--   local box = world:box(x, 0, 1, 1, 1)    -- centered at x, resting on y = 0, 1x1, inverse mass 1
--   function update() world:step() end      -- one step per frame
--
-- How it works:
--  * Verlet integration: each point stores its current and previous position, and the velocity is the difference;
--  * rigid boxes: 4 points that, after each correction, go back to their shape ("shape matching");
--  * box-box collisions with separating axes (SAT) and box-ball with the closest point, with friction;
--  * joints: a maximum length between two points (a rope: it only pulls, it never pushes);
--  * sleeping boxes: a box at rest stops moving and, for collisions, becomes fixed until something hits it.
--    That way stacks neither sink nor tilt on their own, and pairs of sleeping boxes are not even computed.
--
-- The ground is the line y = 0. Units are meters; velocities, meters per frame.
--
-- Functions:
--   physics.configure{gravity = -14, friction = 0.5, ...}  changes the constants (see CONFIG, below)
--   physics.world()                    an empty world: world.boxes, world.balls, world.points, world.joints
--   world:box(cx, base, width, height, w)  box resting on y = base. w = inverse mass of each point
--                                          (smaller = heavier; 0 = fixed). Returns the box: b.cx, b.cy
--                                          (center), b.cs, b.sn (cosine and sine of the angle), b.x[1..4], b.y[1..4]
--   world:ball(x, y, radius, w, damping)  ball that collides with the boxes and the ground. Returns {x, y, r, ...}
--   world:point(x, y, w, damping)      loose point (w = 0: fixed, moved by hand by changing p.x and p.y)
--   world:join(a, b, length)           maximum length between two points or balls. Returns {length, active}
--   world:remove(box)                  takes a box out (and wakes the others, which may be left in the air)
--   world:step()                       advances one frame. Returns the speed of the strongest hit of a ball
--   physics.place(p, x, y)             puts a point or a ball at (x, y), at rest
--   physics.wake(box), physics.sleep(box)
--
-- The old Spanish names (fisica.mundo, mundo:caja, ...) still work: see the compatibility block at the end.

local sqrt, abs, min, max = math.sqrt, math.abs, math.min, math.max

-- ================= constants =================
local G = -14 / 3600       -- gravity in meters per frame squared (14 m/s2: a bit livelier than the real one)
local DAMP = 0.998         -- damping of the box velocity on each frame
local ITER = 4             -- correction passes per frame
local FRIC = 0.5           -- friction between boxes (0 = ice, 1 = sticky)
local GROUND_FRIC = 0.55   -- how much horizontal velocity is lost when touching the ground
local STATIC = 0.004       -- below this sliding speed (m per frame) friction stops it completely
local STILL = 0.003        -- a box that moves less than this (m per frame) during SLEEP frames falls asleep
local SLEEP = 40
local WAKE = 0.012         -- a hit faster than this wakes a sleeping box

local M = {}
local World = {}
World.__index = World

-- CONFIG: gravity (m/s2), damping, iterations, friction, ground_friction, static, still, sleep, wake
function M.configure(o)
  if o.gravity then local f = fps(); G = o.gravity / (f * f) end
  DAMP = o.damping or DAMP
  ITER = o.iterations or ITER
  FRIC = o.friction or FRIC
  GROUND_FRIC = o.ground_friction or GROUND_FRIC
  STATIC = o.static or STATIC
  STILL = o.still or STILL
  SLEEP = o.sleep or SLEEP
  WAKE = o.wake or WAKE
end

-- ================= boxes =================
-- A box stores its rest shape (rx, ry: corners relative to the center, counterclockwise)
-- and its 4 current (x, y) and previous (ox, oy) points.
-- we is the "effective" inverse mass: the real one (w) if it is awake and 0 if it sleeps.
local function newBox(cx, base, width, height, w)
  local hw, hh = width / 2, height / 2
  local cy = base + hh + 0.002
  local b = {
    hw = hw, hh = hh, r = sqrt(hw * hw + hh * hh),
    rx = {-hw, hw, hw, -hw}, ry = {-hh, -hh, hh, hh},
    x = {}, y = {}, ox = {}, oy = {},
    cx = cx, cy = cy, cs = 1, sn = 0,
    w = w, we = w, asleep = (w == 0), still = 0,
  }
  for k = 1, 4 do
    b.x[k], b.y[k] = cx + b.rx[k], cy + b.ry[k]
    b.ox[k], b.oy[k] = b.x[k], b.y[k]
  end
  return b
end

local function wake(b)
  if b.asleep and b.w > 0 then
    b.asleep, b.we, b.still = false, b.w, 0
    for k = 1, 4 do b.ox[k], b.oy[k] = b.x[k], b.y[k] end
  end
end

local function sleep(b)
  b.asleep, b.we = true, 0
  for k = 1, 4 do b.ox[k], b.oy[k] = b.x[k], b.y[k] end
end

-- speed of a box: the larger one of two opposite corners (so rotation counts too)
local function speed(b)
  local x, y, ox, oy = b.x, b.y, b.ox, b.oy
  local ax, ay, cx, cy = x[1] - ox[1], y[1] - oy[1], x[3] - ox[3], y[3] - oy[3]
  return sqrt(max(ax * ax + ay * ay, cx * cx + cy * cy))
end

-- Brings the box back to its rigid shape: the center is the average of the points and the angle is the one that
-- best aligns the rest shape with the current points (it comes from summing dot and cross products, no trigonometry).
local function fit(b)
  local x, y, rx, ry = b.x, b.y, b.rx, b.ry
  local cx = (x[1] + x[2] + x[3] + x[4]) * 0.25
  local cy = (y[1] + y[2] + y[3] + y[4]) * 0.25
  local d, c = 0, 0
  for k = 1, 4 do
    local qx, qy = x[k] - cx, y[k] - cy
    d = d + rx[k] * qx + ry[k] * qy
    c = c + rx[k] * qy - ry[k] * qx
  end
  local l = sqrt(d * d + c * c)
  local cs, sn = d / l, c / l
  for k = 1, 4 do
    x[k] = cx + cs * rx[k] - sn * ry[k]
    y[k] = cy + sn * rx[k] + cs * ry[k]
  end
  b.cx, b.cy, b.cs, b.sn = cx, cy, cs, sn
end

-- Pushes point k of V out of face (i1, i2) of F. n points from F towards V.
-- Splits the correction according to the masses, and on the face according to where the point lands (t), like a lever.
local function separate(F, i1, i2, V, k, nx, ny, depth, t)
  local wF, wV = F.we, V.we
  local sum = wF + wV
  if sum == 0 then return end
  local lam = 1 / (t * t + (1 - t) * (1 - t))
  local kv, kf = depth * wV / sum, depth * wF / sum * lam
  local Vx, Vy, Fx, Fy = V.x, V.y, F.x, F.y
  Vx[k], Vy[k] = Vx[k] + nx * kv, Vy[k] + ny * kv
  Fx[i1], Fy[i1] = Fx[i1] - nx * kf * (1 - t), Fy[i1] - ny * kf * (1 - t)
  Fx[i2], Fy[i2] = Fx[i2] - nx * kf * t, Fy[i2] - ny * kf * t
  -- friction: slows the relative velocity along the face (by moving the previous positions)
  local tx, ty = -ny, nx
  local Fox, Foy = F.ox, F.oy
  local evx = (Fx[i1] - Fox[i1]) * (1 - t) + (Fx[i2] - Fox[i2]) * t
  local evy = (Fy[i1] - Foy[i1]) * (1 - t) + (Fy[i2] - Foy[i2]) * t
  local rel = (Vx[k] - V.ox[k] - evx) * tx + (Vy[k] - V.oy[k] - evy) * ty
  -- static friction: if it slides very slowly, it stops completely (otherwise stacks "walk")
  if rel > STATIC or rel < -STATIC then rel = rel * FRIC end
  V.ox[k], V.oy[k] = V.ox[k] + tx * rel * wV / sum, V.oy[k] + ty * rel * wV / sum
  local ef = rel * wF / sum * lam
  Fox[i1], Foy[i1] = Fox[i1] - tx * ef * (1 - t), Foy[i1] - ty * ef * (1 - t)
  Fox[i2], Foy[i2] = Fox[i2] - tx * ef * t, Foy[i2] - ty * ef * t
end

-- The face of F that looks towards n: its two points and the distance from the center to that face
local function face(F, nx, ny)
  local du, dv = nx * F.cs + ny * F.sn, -nx * F.sn + ny * F.cs
  if abs(du) > abs(dv) then
    if du > 0 then return 2, 3, F.hw else return 4, 1, F.hw end
  else
    if dv > 0 then return 3, 4, F.hh else return 1, 2, F.hh end
  end
end

-- F provides the face and V the corners that get into it. All the corners over the face are corrected (not just
-- the deepest one): a box lying flat touches with two corners, and correcting only one makes it rock.
-- Corners outside the length of the face do not count (the reversed call takes them).
local function resolve(F, V, nx, ny)
  local i1, i2, off = face(F, nx, ny)
  local plane = F.cx * nx + F.cy * ny + off
  local Vx, Vy, Fx, Fy = V.x, V.y, F.x, F.y
  local ax, ay = Fx[i1], Fy[i1]
  local ex, ey = Fx[i2] - ax, Fy[i2] - ay
  local ee = ex * ex + ey * ey
  -- first the 4 corners are measured and then they are corrected
  local p1, p2, p3, p4 = plane - (Vx[1] * nx + Vy[1] * ny), plane - (Vx[2] * nx + Vy[2] * ny),
                         plane - (Vx[3] * nx + Vy[3] * ny), plane - (Vx[4] * nx + Vy[4] * ny)
  local t1, t2, t3, t4 = 0, 0, 0, 0
  if p1 > 0 then t1 = ((Vx[1] - ax) * ex + (Vy[1] - ay) * ey) / ee; if t1 < -0.02 or t1 > 1.02 then p1 = 0 end end
  if p2 > 0 then t2 = ((Vx[2] - ax) * ex + (Vy[2] - ay) * ey) / ee; if t2 < -0.02 or t2 > 1.02 then p2 = 0 end end
  if p3 > 0 then t3 = ((Vx[3] - ax) * ex + (Vy[3] - ay) * ey) / ee; if t3 < -0.02 or t3 > 1.02 then p3 = 0 end end
  if p4 > 0 then t4 = ((Vx[4] - ax) * ex + (Vy[4] - ay) * ey) / ee; if t4 < -0.02 or t4 > 1.02 then p4 = 0 end end
  if p1 > 0 then separate(F, i1, i2, V, 1, nx, ny, p1, t1 < 0 and 0 or t1 > 1 and 1 or t1) end
  if p2 > 0 then separate(F, i1, i2, V, 2, nx, ny, p2, t2 < 0 and 0 or t2 > 1 and 1 or t2) end
  if p3 > 0 then separate(F, i1, i2, V, 3, nx, ny, p3, t3 < 0 and 0 or t3 > 1 and 1 or t3) end
  if p4 > 0 then separate(F, i1, i2, V, 4, nx, ny, p4, t4 < 0 and 0 or t4 > 1 and 1 or t4) end
end

-- Collision between two boxes: tries the 4 possible axes (the sides of each one). If they do not
-- overlap on any of them, they do not collide. Otherwise they are separated along the axis of least overlap.
local function collideBoxes(A, B)
  local dx, dy = B.cx - A.cx, B.cy - A.cy
  local rr = A.r + B.r
  if dx * dx + dy * dy >= rr * rr then return end
  if A.asleep and not B.asleep and B.w > 0 and speed(B) > WAKE then wake(A) end
  if B.asleep and not A.asleep and A.w > 0 and speed(A) > WAKE then wake(B) end
  local c = A.cs * B.cs + A.sn * B.sn          -- uA . uB
  local s = A.sn * B.cs - A.cs * B.sn          -- uA . vB
  if c < 0 then c = -c end
  if s < 0 then s = -s end
  -- axis uA
  local ax, ay = A.cs, A.sn
  local d = dx * ax + dy * ay
  local ov = A.hw + B.hw * c + B.hh * s - (d < 0 and -d or d)
  if ov <= 0 then return end
  local best, nx, ny, fromA = ov, (d < 0 and -ax or ax), (d < 0 and -ay or ay), true
  -- axis vA
  ax, ay = -A.sn, A.cs
  d = dx * ax + dy * ay
  ov = A.hh + B.hw * s + B.hh * c - (d < 0 and -d or d)
  if ov <= 0 then return end
  if ov < best then best, nx, ny, fromA = ov, (d < 0 and -ax or ax), (d < 0 and -ay or ay), true end
  -- axis uB
  ax, ay = B.cs, B.sn
  d = dx * ax + dy * ay
  ov = A.hw * c + A.hh * s + B.hw - (d < 0 and -d or d)
  if ov <= 0 then return end
  if ov < best then best, nx, ny, fromA = ov, (d < 0 and -ax or ax), (d < 0 and -ay or ay), false end
  -- axis vB
  ax, ay = -B.sn, B.cs
  d = dx * ax + dy * ay
  ov = A.hw * s + A.hh * c + B.hh - (d < 0 and -d or d)
  if ov <= 0 then return end
  if ov < best then best, nx, ny, fromA = ov, (d < 0 and -ax or ax), (d < 0 and -ay or ay), false end
  -- n points from A towards B
  -- first the corners of one against the face of the other, then the other way round (a plank resting on a box
  -- touches with the corners of the box, not with its own)
  if fromA then resolve(A, B, nx, ny); resolve(B, A, -nx, -ny)
  else resolve(B, A, -nx, -ny); resolve(A, B, nx, ny) end
end

-- Ball-box collision: the point of the box closest to the center of the ball
local function collideBall(P, b)
  local R = P.r
  local dx, dy = P.x - b.cx, P.y - b.cy
  local rr = R + b.r
  if dx * dx + dy * dy >= rr * rr then return 0 end
  local cs, sn, hw, hh = b.cs, b.sn, b.hw, b.hh
  local lx, ly = dx * cs + dy * sn, -dx * sn + dy * cs        -- the ball seen from the box
  local qx, qy = max(-hw, min(hw, lx)), max(-hh, min(hh, ly))
  local nlx, nly, depth
  if qx == lx and qy == ly then
    -- the center ended up inside: it leaves through the closest side
    if hw - abs(lx) < hh - abs(ly) then
      nlx, nly, depth = (lx < 0 and -1 or 1), 0, hw - abs(lx) + R
    else
      nlx, nly, depth = 0, (ly < 0 and -1 or 1), hh - abs(ly) + R
    end
  else
    local ex, ey = lx - qx, ly - qy
    local dist = sqrt(ex * ex + ey * ey)
    if dist >= R then return 0 end
    nlx, nly, depth = ex / dist, ey / dist, R - dist
  end
  local nx, ny = nlx * cs - nly * sn, nlx * sn + nly * cs   -- from the box towards the ball, in world space
  local vel = abs((P.x - P.ox) * nx + (P.y - P.oy) * ny)
  if b.asleep and vel > WAKE * 0.5 then wake(b) end
  local i1, i2 = face(b, nx, ny)
  local Fx, Fy = b.x, b.y
  local ex, ey = Fx[i2] - Fx[i1], Fy[i2] - Fy[i1]
  local t = ((P.x - Fx[i1]) * ex + (P.y - Fy[i1]) * ey) / (ex * ex + ey * ey)
  if t < 0 then t = 0 elseif t > 1 then t = 1 end
  separate(b, i1, i2, P.view, 1, nx, ny, depth, t)
  return vel
end

-- ================= points, balls and joints =================
local function movePoint(p)
  local damp = p.damping
  local vx, vy = (p.x - p.ox) * damp, (p.y - p.oy) * damp
  p.ox, p.oy = p.x, p.y
  p.x, p.y = p.x + vx, p.y + vy + G
end

-- the ball has a one-point box "view" so that separate() treats it the same as the boxes
local function toView(P)
  local v = P.view
  v.x[1], v.y[1], v.ox[1], v.oy[1] = P.x, P.y, P.ox, P.oy
end
local function fromView(P)
  local v = P.view
  P.x, P.y, P.ox, P.oy = v.x[1], v.y[1], v.ox[1], v.oy[1]
end

local function tighten(a, b, length)
  local dx, dy = b.x - a.x, b.y - a.y
  local d = sqrt(dx * dx + dy * dy)
  if d <= length then return end                -- a rope only pulls, it never pushes
  local s = a.w + b.w
  if s == 0 then return end
  local k = (d - length) / (d * s)
  a.x, a.y = a.x + dx * k * a.w, a.y + dy * k * a.w
  b.x, b.y = b.x - dx * k * b.w, b.y - dy * k * b.w
end

function M.place(p, x, y)
  p.x, p.y, p.ox, p.oy = x, y, x, y
end

-- ================= the world =================
function M.world()
  return setmetatable({boxes = {}, balls = {}, points = {}, joints = {}}, World)
end

function World:box(cx, base, width, height, w)
  local b = newBox(cx, base, width, height, w or 1)
  self.boxes[#self.boxes + 1] = b
  return b
end

function World:point(x, y, w, damping)
  local p = {x = x, y = y, ox = x, oy = y, w = w or 1, damping = damping or 0.99}
  self.points[#self.points + 1] = p
  return p
end

function World:ball(x, y, radius, w, damping)
  w = w or 0.1
  local P = {x = x, y = y, ox = x, oy = y, r = radius or 0.5, w = w, damping = damping or 0.999}
  P.view = {x = {x}, y = {y}, ox = {x}, oy = {y}, we = w}
  self.balls[#self.balls + 1] = P
  return P
end

function World:join(a, b, length)
  local u = {a = a, b = b, length = length, active = true}
  self.joints[#self.joints + 1] = u
  return u
end

function World:remove(box)
  local boxes = self.boxes
  for i = #boxes, 1, -1 do
    if boxes[i] == box then table.remove(boxes, i) end
  end
  for _, o in ipairs(boxes) do wake(o) end
end

function World:step()
  local boxes, balls, points, joints = self.boxes, self.balls, self.points, self.joints
  -- 1. integrate (Verlet)
  for _, b in ipairs(boxes) do
    if b.we > 0 then
      local x, y, ox, oy = b.x, b.y, b.ox, b.oy
      for k = 1, 4 do
        local vx, vy = (x[k] - ox[k]) * DAMP, (y[k] - oy[k]) * DAMP
        ox[k], oy[k] = x[k], y[k]
        x[k], y[k] = x[k] + vx, y[k] + vy + G
      end
      fit(b)
    end
  end
  for _, p in ipairs(points) do if p.w > 0 then movePoint(p) end end
  for _, P in ipairs(balls) do movePoint(P) end

  -- 2. correct several times: joints, collisions, ground and rigid shape
  local strongest = 0
  local n = #boxes
  for _ = 1, ITER do
    for _, u in ipairs(joints) do
      if u.active then tighten(u.a, u.b, u.length) end
    end
    for i = 1, n - 1 do
      local A = boxes[i]
      for j = i + 1, n do
        local B = boxes[j]
        if A.we + B.we > 0 then collideBoxes(A, B) end
      end
    end
    for _, P in ipairs(balls) do
      toView(P)
      for i = 1, n do
        local v = collideBall(P, boxes[i])
        if v > strongest then strongest = v end
        fromView(P)
      end
      if P.y < P.r then P.y = P.r; P.ox = P.x - (P.x - P.ox) * 0.9 end
    end
    for _, b in ipairs(boxes) do
      if b.we > 0 then
        local x, y, ox = b.x, b.y, b.ox
        for k = 1, 4 do
          if y[k] < 0 then
            y[k] = 0
            local vx = x[k] - ox[k]
            if vx < STATIC and vx > -STATIC then ox[k] = x[k] else ox[k] = x[k] - vx * (1 - GROUND_FRIC) end
          end
        end
        fit(b)
      end
    end
  end
  -- 3. the ones that stayed still for a while fall asleep
  for _, b in ipairs(boxes) do
    if b.we > 0 then
      if speed(b) < STILL then
        b.still = b.still + 1
        if b.still > SLEEP then sleep(b) end
      else
        b.still = 0
      end
    end
  end
  return strongest
end

M.wake = wake
M.sleep = sleep

-- Backward compatibility: Spanish names from v0.2 (do not use in new code)
do
  World.caja, World.bola, World.punto = World.box, World.ball, World.point
  World.unir, World.quitar, World.paso = World.join, World.remove, World.step
  M.colocar, M.despertar, M.dormir = M.place, M.wake, M.sleep
  local KEYS = {gravedad = "gravity", amortiguacion = "damping", iteraciones = "iterations", friccion = "friction",
                friccion_piso = "ground_friction", estatica = "static", quieta = "still", dormir = "sleep",
                despierta = "wake"}
  function M.configurar(o)
    local t = {}
    for k, v in pairs(o) do t[KEYS[k] or k] = v end
    M.configure(t)
  end
  -- world.cajas, world.bolas, ... are the same tables as world.boxes, world.balls, ...
  local newWorld = M.world
  function M.world()
    local w = newWorld()
    w.cajas, w.bolas, w.puntos, w.uniones = w.boxes, w.balls, w.points, w.joints
    return w
  end
  M.mundo = M.world
  -- joint.largo and joint.activa read and write joint.length and joint.active
  local JOINT = {
    __index = function(u, k)
      if k == "largo" then return rawget(u, "length") elseif k == "activa" then return rawget(u, "active") end
    end,
    __newindex = function(u, k, v)
      if k == "largo" then k = "length" elseif k == "activa" then k = "active" end
      rawset(u, k, v)
    end,
  }
  local join = World.join
  function World:join(a, b, length)
    return setmetatable(join(self, a, b, length), JOINT)
  end
  World.unir = World.join
end

return M
