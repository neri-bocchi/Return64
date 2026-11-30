-- title: Star Tunnel
-- author: Return64
-- Complete game: dodge the blocks. Arrows/WASD or the touch d-pad to move.
-- A (Z / Space) or START (Enter) to begin.

local BACKGROUND = 0x000055FF   -- very dark blue
local COLORS = {RED, ORANGE, MAGENTA, YELLOW}
local SPARK = {YELLOW, ORANGE, RED}

local state = "title"    -- "title" | "play" | "over"
local ship = {x = 0, y = 0, vx = 0, vy = 0, tilt = 0}
local obst, sparks = {}, {}
local speed, dist, score, record, next_row, shake = 0, 0, 0, 0, 0, 0
local ship_model

local function lerp(a, b, t) return a + (b - a) * t end
local function clamp(v, a, b) return math.max(a, math.min(b, v)) end

-- appends a triangle to the list (clockwise vertices as seen from outside)
local function add(t, p1, p2, p3, c)
  for _, v in ipairs({p1, p2, p3}) do
    t[#t + 1] = v[1]
    t[#t + 1] = v[2]
    t[#t + 1] = v[3]
  end
  t[#t + 1] = c
end

function init()
  record = loaddata("record") or 0
  -- ship: nose towards +z
  local n = {0, 0, 1.2}
  local l = {-0.9, -0.1, -0.6}
  local r = {0.9, -0.1, -0.6}
  local a = {0, 0.35, -0.5}
  local b = {0, -0.25, -0.5}
  local tris = {}
  add(tris, n, a, l, LGRAY)
  add(tris, n, r, a, WHITE)
  add(tris, n, l, b, GRAY)
  add(tris, n, b, r, GRAY)
  add(tris, l, a, b, ORANGE)
  add(tris, a, r, b, ORANGE)
  ship_model = glMkMesh(tris)
end

local function restart()
  ship = {x = 0, y = 0, vx = 0, vy = 0, tilt = 0}
  obst, sparks = {}, {}
  speed, dist, score, next_row = 0.25, 0, 0, 10
  state = "play"
  note("C5", 0.08)
  note("G5", 0.12, 0, 0.4)
end

local function crash()
  state = "over"
  shake = 20
  beep(120, 0.5, 4, 0.8)
  beep(60, 0.6, 0, 0.5)
  for _ = 1, 30 do
    sparks[#sparks + 1] = {
      x = ship.x, y = ship.y, z = 0,
      vx = math.random() * 0.4 - 0.2, vy = math.random() * 0.4 - 0.1, vz = math.random() * 0.4 - 0.2,
      life = math.random(30, 60),
    }
  end
  if score > record then
    record = score
    savedata("record", record)
  end
end

local function update_sparks()
  for i = #sparks, 1, -1 do
    local c = sparks[i]
    c.x, c.y, c.z = c.x + c.vx, c.y + c.vy, c.z + c.vz
    c.vy = c.vy - 0.01
    c.life = c.life - 1
    if c.life <= 0 then table.remove(sparks, i) end
  end
end

function update()
  if shake > 0 then shake = shake - 1 end
  update_sparks()
  if state ~= "play" then
    if btnp(BTN_A) or btnp(START) then restart() end
    return
  end

  -- control with inertia
  local ax, ay = 0, 0
  if btn(LEFT) then ax = ax - 1 end
  if btn(RIGHT) then ax = ax + 1 end
  if btn(UP) then ay = ay + 1 end
  if btn(DOWN) then ay = ay - 1 end
  ship.vx = lerp(ship.vx, ax * 0.12, 0.2)
  ship.vy = lerp(ship.vy, ay * 0.09, 0.2)
  ship.x = clamp(ship.x + ship.vx, -3, 3)
  ship.y = clamp(ship.y + ship.vy, -1.4, 1.6)
  ship.tilt = lerp(ship.tilt, -ax * 0.5, 0.15)

  speed = math.min(0.25 + dist / 2500, 0.9)
  dist = dist + speed
  score = math.floor(dist)

  -- spawn a row of obstacles, always leaving a gap
  next_row = next_row - speed
  if next_row <= 0 then
    local gap = math.random(0, 6)
    for i = 0, 6 do
      if i ~= gap and math.random() < 0.45 then
        obst[#obst + 1] = {
          x = -3 + i, y = math.random(-1, 1) * 1.3, z = 60,
          c = COLORS[math.random(#COLORS)], spin = math.random() * math.pi * 2,
        }
      end
    end
    next_row = math.max(3, 9 - dist / 300)
  end

  -- move and collide
  for i = #obst, 1, -1 do
    local o = obst[i]
    o.z = o.z - speed
    o.spin = o.spin + 0.03
    if math.abs(o.z) < 0.8 and math.abs(o.x - ship.x) < 0.85 and math.abs(o.y - ship.y) < 0.7 then
      crash()
      return
    end
    if o.z < -6 then table.remove(obst, i) end
  end
end

local function draw_floor()
  -- moving stripes give a sense of speed
  glLit(false)
  local off = dist % 4
  for k = 0, 15 do
    local z = k * 4 - off
    glPush() glMove(0, -2.2, z + 1) glSize(8, 1, 2) glPlane(TEAL) glPop()
    glPush() glMove(0, -2.2, z + 3) glSize(8, 1, 2) glPlane(DBLUE) glPop()
  end
  glLit(true)
  -- side rails
  glLine(-4, -2.1, -5, -4, -2.1, 60, CYAN)
  glLine(4, -2.1, -5, 4, -2.1, 60, CYAN)
end

local function centered(s, y, c, k)
  text(s, (SW - #s * 4 * k) / 2, y, c, k)
end

local function hud()
  if state == "title" then
    centered("STAR TUNNEL", 100, YELLOW, 6)
    centered("DODGE THE BLOCKS", 180, WHITE, 3)
    if frame() % 60 < 40 then centered("PRESS A OR START", 376, CYAN, 3) end
    centered("RECORD " .. record, 436, LGRAY, 2)
  elseif state == "play" then
    text("SCORE " .. score, 12, 12, WHITE, 3)
    text("RECORD " .. record, 12, 38, LGRAY)
    local s = math.floor(speed * 100) .. " KM/S"
    text(s, SW - #s * 12 - 12, 12, CYAN, 3)
  else
    centered("YOU CRASHED", 130, RED, 6)
    centered("SCORE " .. score, 212, WHITE, 4)
    if score >= record and score > 0 then centered("NEW RECORD!", 262, YELLOW, 3) end
    if frame() % 60 < 40 then centered("A TO RETRY", 336, CYAN, 3) end
  end
end

function draw()
  cls(BACKGROUND)
  glFog(25, 60, BACKGROUND)
  local sx = 0
  if shake > 0 then sx = (math.random() - 0.5) * shake * 0.03 end
  glCam(ship.x * 0.6 + sx, ship.y * 0.5 + 2.4, -5.5, ship.x * 0.3, ship.y * 0.3 - 0.4, 8)

  draw_floor()

  for _, o in ipairs(obst) do
    glPush()
    glMove(o.x, o.y, o.z)
    glTurn(0, o.spin, 0)
    glSize(0.9)
    glCube(o.c)
    glPop()
  end

  if state ~= "over" then
    glPush()
    glMove(ship.x, ship.y, 0)
    glTurn(-ship.vy * 2, 0, ship.tilt)
    glMesh(ship_model)
    glPop()
  end

  for _, c in ipairs(sparks) do
    glLine(c.x, c.y, c.z, c.x - c.vx, c.y - c.vy, c.z - c.vz, SPARK[c.life % 3 + 1])
  end

  hud()
end
