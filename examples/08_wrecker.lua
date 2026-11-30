-- title: Wrecker
-- author: Return64
-- A crane with a wrecking ball: knock the red boxes to the ground before time runs out.
-- Left/right move the crane trolley (the ball swings by itself), up/down raise and lower the cable.
-- A releases the ball (it comes back by itself after 3 seconds). START restarts the level.
--
-- The physics (rigid boxes, collisions, the ball and the rope) lives in the library lib/physics.lua:
-- include: physics

local min, max, atan, floor = math.min, math.max, math.atan, math.floor
local DEPTH = 1.0          -- depth of the boxes when drawn

-- ================= game constants =================
local RAIL_Y = 12          -- height of the crane rail
local RAIL_A, RAIL_B = -1, 28
local SEGS = 6             -- rope segments
local RADIUS = 0.6         -- ball radius
local TIME = 60            -- seconds per level

-- box kinds: color, inverse mass of each point (smaller = heavier)
local KINDS = {
  wood    = {c = BROWN, edge = rgb(85, 0, 0), w = 1.0},
  plank   = {c = ORANGE, edge = BROWN, w = 1.2},
  stone   = {c = GRAY, edge = rgb(85, 85, 85), w = 0.3},
  red     = {c = RED, edge = YELLOW, w = 1.0},
  base    = {c = rgb(85, 85, 170), edge = rgb(0, 0, 85), w = 0},   -- fixed: it never moves
}

-- levels: {x of the center, y of the base, width, height, kind}
local LEVELS = {
  {name = "WARM-UP", boxes = {
    {14, 0, 1, 1, "wood"}, {14, 1, 1, 1, "wood"}, {14, 2, 1, 1, "wood"}, {14, 3, 0.9, 0.9, "red"},
    {19, 0, 1, 1, "wood"}, {19, 1, 1, 1, "wood"}, {19, 2, 0.9, 0.9, "red"},
  }},
  {name = "PYRAMID", boxes = {
    {13.5, 0, 1, 1, "wood"}, {14.55, 0, 1, 1, "wood"}, {15.6, 0, 1, 1, "wood"}, {16.65, 0, 1, 1, "wood"},
    {14.05, 1, 1, 1, "wood"}, {15.1, 1, 1, 1, "red"}, {16.15, 1, 1, 1, "wood"},
    {14.6, 2, 1, 1, "wood"}, {15.65, 2, 1, 1, "wood"},
    {15.1, 3, 0.9, 0.9, "red"},
  }},
  {name = "THE BRIDGE", boxes = {
    {13, 0, 1, 1, "stone"}, {13, 1, 1, 1, "stone"}, {13, 2, 1, 1, "stone"},
    {17, 0, 1, 1, "stone"}, {17, 1, 1, 1, "stone"}, {17, 2, 1, 1, "stone"},
    {15, 3, 5.4, 0.4, "plank"},
    {14, 3.4, 0.9, 0.9, "red"}, {15, 3.4, 1, 1, "wood"}, {16, 3.4, 0.9, 0.9, "red"},
    {15, 4.4, 0.9, 0.9, "red"},
  }},
  {name = "THE TOWER", boxes = {
    {21, 0, 3, 3, "base"},
    {15.5, 0, 1, 1, "stone"}, {15.5, 1, 1, 1, "stone"}, {15.5, 2, 1, 1, "stone"}, {15.5, 3, 1, 1, "stone"},
    {20.5, 3, 1, 1, "wood"}, {21.6, 3, 1, 1, "wood"}, {21, 4, 2.4, 0.4, "plank"},
    {20.5, 4.4, 1, 1, "red"}, {21.6, 4.4, 1, 1, "wood"}, {21, 5.4, 2.4, 0.4, "plank"},
    {21, 5.8, 0.9, 0.9, "red"}, {21, 6.7, 1, 1, "wood"}, {21, 7.7, 0.9, 0.9, "red"},
  }},
}

-- ================= state =================
local world                -- the physics world: boxes, rope and ball
local rope = {}            -- rope points: rope[0] is the hook (fixed, moved by the trolley)
local links = {}           -- joints between the rope points
local ball, hitch          -- the ball and the joint that hangs it from the tip of the rope
local hooked = true        -- the ball hangs from the rope
local released = 0         -- frames since the ball was released
local trolley = {x = 2, v = 0}
local cable = 7            -- rope length
local dust = {}            -- decorative particles
local level, score, record = 1, 0, 0
local state = "title"      -- "title" | "intro" | "play" | "cleared" | "timeup" | "over"
local clock, wait, hit, reds = 0, 0, 0, 0
local buildScenery         -- defined with the drawing code, further below

-- ================= game =================
local function hookBall()
  local p = rope[SEGS]
  physics.place(ball, p.x, p.y - cable / (SEGS + 1))
  hooked, released = true, 0
end

-- one physics step: the hook follows the trolley and the rope takes the cable length
local function step()
  rope[0].x, rope[0].y = trolley.x, RAIL_Y
  local len = cable / (SEGS + 1)
  for _, u in ipairs(links) do u.length = len end
  hitch.length, hitch.active = len, hooked
  return world:step()
end

local function startLevel(n)
  level = n
  world, dust = physics.world(), {}
  reds = 0
  for _, d in ipairs(LEVELS[n].boxes) do
    local t = KINDS[d[5]]
    local b = world:box(d[1], d[2], d[3], d[4], t.w)
    b.kind, b.c, b.edge = d[5], t.c, t.edge
    physics.sleep(b)                 -- stacks start at rest: they wake up when hit
    if d[5] == "red" then reds = reds + 1 end
  end
  trolley.x, trolley.v, cable = 2, 0, 7
  -- the rope: a chain of points joined with a maximum length, and the ball hanging from the tip
  for i = 0, SEGS do
    rope[i] = world:point(trolley.x, RAIL_Y - cable * i / (SEGS + 1), i == 0 and 0 or 1, 0.985)
    if i > 0 then links[i] = world:join(rope[i - 1], rope[i], cable / (SEGS + 1)) end
  end
  ball = world:ball(trolley.x, RAIL_Y - cable, RADIUS, 0.12, 0.999)
  hitch = world:join(rope[SEGS], ball, cable / (SEGS + 1))
  hooked, released = true, 0
  clock = TIME * 60
  state, wait = "intro", 90
end

local function burst(b)
  for _ = 1, 14 do
    dust[#dust + 1] = {x = b.cx, y = b.cy + 0.3, z = (math.random() - 0.5) * 0.6,
      vx = (math.random() - 0.5) * 0.15, vy = math.random() * 0.15 + 0.05, vz = (math.random() - 0.5) * 0.1,
      life = 40 + math.random(20), c = (math.random() < 0.5) and YELLOW or RED}
  end
end

-- red boxes that touch the ground (or fly far away) count and disappear
local function checkBoxes()
  local boxes = world.boxes
  for i = #boxes, 1, -1 do
    local b = boxes[i]
    local bottom = min(b.y[1], b.y[2], b.y[3], b.y[4])
    if b.kind == "red" and bottom < 0.02 then
      world:remove(b)
      burst(b)
      reds = reds - 1
      score = score + 100
      note("E5", 0.08, 1) note("A5", 0.15, 3)
    elseif b.cx < -15 or b.cx > 45 then
      world:remove(b)
      if b.kind == "red" then reds = reds - 1; score = score + 100 end
    end
  end
end

local function controls()
  local accel = 0.012
  if btn(LEFT) then trolley.v = trolley.v - accel end
  if btn(RIGHT) then trolley.v = trolley.v + accel end
  trolley.v = trolley.v * 0.94
  trolley.x = trolley.x + trolley.v
  if trolley.x < RAIL_A then trolley.x, trolley.v = RAIL_A, 0 end
  if trolley.x > RAIL_B then trolley.x, trolley.v = RAIL_B, 0 end
  if btn(UP) then cable = max(2.5, cable - 0.06) end
  if btn(DOWN) then cable = min(RAIL_Y - 0.8, cable + 0.06) end
  if hooked and btnp(BTN_A) then
    hooked = false
    beep(200, 0.08, 2, 0.4)
  end
  if btnp(START) then startLevel(level) end
end

function init()
  record = floor(loaddata("record") or 0)
  buildScenery()
  startLevel(1)
  state = "title"
end

function update()
  if hit > 0 then hit = hit - 1 end
  for i = #dust, 1, -1 do
    local p = dust[i]
    p.x, p.y, p.z = p.x + p.vx, p.y + p.vy, p.z + p.vz
    p.vy = p.vy - 0.008
    p.life = p.life - 1
    if p.life <= 0 or p.y < 0 then table.remove(dust, i) end
  end

  if state == "title" then
    -- in the background, the trolley goes back and forth by itself
    trolley.x = 6 + math.sin(frame() / 70) * 5
    step()
    if btnp(BTN_A) or btnp(START) then score = 0; startLevel(1) end
    return
  end
  if state == "intro" then
    wait = wait - 1
    step()
    if wait <= 0 then state = "play" end
    return
  end
  if state == "over" then
    step()
    if btnp(BTN_A) or btnp(START) then state = "title"; startLevel(1); state = "title" end
    return
  end

  if state == "play" then
    controls()
    clock = clock - 1
  else
    trolley.v = trolley.v * 0.9
    trolley.x = trolley.x + trolley.v
  end

  local strong = step()
  if strong > 0.05 and hit == 0 then
    beep(90 + strong * 300, 0.07, 4, min(1, strong * 4))
    hit = 6
  end

  -- a released ball comes back to the hook
  if not hooked then
    released = released + 1
    if released > 180 then hookBall() end
  end

  if state == "play" then
    checkBoxes()
    if reds <= 0 then
      local extra = floor(clock / 60) * 10
      score = score + extra
      state, wait = "cleared", 60
      note("C5", 0.1, 3) note("G5", 0.3, 3)
    elseif clock <= 0 then
      state, wait = "timeup", 60
      beep(150, 0.5, 2)
    end
  elseif state == "cleared" or state == "timeup" then
    if wait > 0 then wait = wait - 1
    elseif btnp(BTN_A) or btnp(START) then
      if state == "timeup" then
        if score > record then record = score; savedata("record", record) end
        score = 0
        startLevel(1)
      elseif level < #LEVELS then
        startLevel(level + 1)
      else
        if score > record then record = score; savedata("record", record) end
        state = "over"
      end
    end
  end
end

-- ================= drawing =================
local function centered(s, y, c, k)
  local w = text(s, -9999, -9999, c, k)
  text(s, (SW - w) / 2, y, c, k)
end

local function box3d(x, y, z, sx, sy, sz, c)
  glPush() glMove(x, y, z) glSize(sx, sy, sz) glCube(c) glPop()
end

-- The fixed scenery (floor, grass, buildings and crane) is built only once as a mesh: drawing it costs
-- one glMesh per frame instead of dozens of calls
local SCENERY
local function tri(t, a, b, c, col)
  local n = #t
  t[n + 1], t[n + 2], t[n + 3] = a[1], a[2], a[3]
  t[n + 4], t[n + 5], t[n + 6] = b[1], b[2], b[3]
  t[n + 7], t[n + 8], t[n + 9] = c[1], c[2], c[3]
  t[n + 10] = col
end
local function quad(t, a, b, c, d, col) tri(t, a, b, c, col) tri(t, a, c, d, col) end
local function block(t, x0, y0, z0, x1, y1, z1, col)
  local A, B, C, D = {x0, y0, z0}, {x1, y0, z0}, {x1, y0, z1}, {x0, y0, z1}
  local E, F, H, I = {x0, y1, z0}, {x1, y1, z0}, {x1, y1, z1}, {x0, y1, z1}
  quad(t, A, B, F, E, col) quad(t, C, D, I, H, col)
  quad(t, B, C, H, F, col) quad(t, D, A, E, I, col)
  quad(t, E, I, H, F, col)
end

function buildScenery()   -- declared above (init uses it)
  local t = {}
  -- floor in 4 m tiles (with giant planes the fog looks different on each triangle)
  for i = 0, 19 do
    local x0 = -26 + i * 4
    for j = 0, 10 do
      local z0 = -12 + j * 4
      local col = j < 8 and rgb(170, 85, 0) or DGREEN
      quad(t, {x0, 0, z0}, {x0, 0, z0 + 4}, {x0 + 4, 0, z0 + 4}, {x0 + 4, 0, z0}, col)
    end
  end
  -- background buildings
  for i = 0, 9 do
    local h, x, z = 6 + (i * 7) % 9, -14 + i * 5, 34 + (i % 3) * 2
    block(t, x, 0, z, x + 4, h, z + 3, (i % 2 == 0) and LGRAY or rgb(170, 170, 255))
  end
  -- the crane: tower, jib and counterweight
  block(t, -3.35, 0, 0.85, -2.65, 14.5, 1.55, YELLOW)
  block(t, -5, RAIL_Y + 0.17, 0.95, 29, RAIL_Y + 0.52, 1.45, YELLOW)
  block(t, -6.5, RAIL_Y - 0.5, 0.6, -4.5, RAIL_Y + 0.7, 1.8, GRAY)
  SCENERY = glMkMesh(t)
end

local function scenery()
  cls(SKY)
  glFog(30, 70, SKY)
  glMesh(SCENERY)
  box3d(trolley.x, RAIL_Y + 0.05, 0, 0.9, 0.4, 0.6, ORANGE)   -- the trolley
  glLine(-3, 14.5, 1.2, 14, RAIL_Y + 0.55, 1.2, YELLOW)   -- tie rods
  glLine(-3, 14.5, 1.2, -6, RAIL_Y + 0.75, 1.2, YELLOW)
end

local function drawBox(b)
  glPush()
  glMove(b.cx, b.cy, 0)
  glTurn(0, 0, atan(b.sn, b.cs))
  glSize(b.hw * 2, b.hh * 2, DEPTH)
  glCube(b.c)
  glPop()
  -- edges on the front face (and a cross on the red ones)
  local x, y, z, c = b.x, b.y, -DEPTH / 2 - 0.02, b.edge
  for k = 1, 4 do
    local j = k % 4 + 1
    glLine(x[k], y[k], z, x[j], y[j], z, c)
  end
  if b.kind == "red" then
    glLine(x[1], y[1], z, x[3], y[3], z, c)
    glLine(x[2], y[2], z, x[4], y[4], z, c)
  end
end

local function drawWorld()
  local camx = 12 + (trolley.x - 12) * 0.35
  glCam(camx, 6, -18.5, camx, 5, 0)
  glFov(52)
  glLight(-0.4, 1, -0.6)
  glAmbient(0.45)
  scenery()
  for _, b in ipairs(world.boxes) do drawBox(b) end
  -- rope
  local z = 0
  for i = 1, SEGS do
    local a, b = rope[i - 1], rope[i]
    glLine(a.x, a.y, z, b.x, b.y, z, BLACK)
  end
  if hooked then glLine(rope[SEGS].x, rope[SEGS].y, z, ball.x, ball.y, z, BLACK) end
  box3d(rope[SEGS].x, rope[SEGS].y, 0, 0.25, 0.25, 0.25, DGREEN)
  -- ball and its shadow
  glPush() glMove(ball.x, ball.y, 0) glSize(RADIUS * 2) glSphere(rgb(85, 85, 85)) glPop()
  local s = max(0.2, 1.3 - ball.y * 0.08)
  glPush() glMove(ball.x, 0.02, 0) glSize(s, 1, s * 0.8) glPlane(rgb(85, 0, 0)) glPop()
  for _, p in ipairs(dust) do box3d(p.x, p.y, p.z, 0.15, 0.15, 0.15, p.c) end
end

local function hud()
  local k = 2
  text("LEVEL " .. level .. ": " .. LEVELS[level].name, 8, 8, BLACK, k)
  text("SCORE " .. score, SW - 8 - text("SCORE " .. score, -9999, -9999, BLACK, k), 8, BLACK, k)
  local sec = math.ceil(clock / 60)
  centered(string.format("%d", sec), 8, sec <= 10 and (frame() % 30 < 15 and RED or BLACK) or BLACK, 4)
  text("RED BOXES: " .. reds, 8, SH - 20, RED, k)
  if not hooked then text("BALL RELEASED", SW - 140, SH - 20, BLACK, k) end
end

local function banner(y, h)
  rectf(SW / 2 - 230, y, 460, h, DBLUE)
  rect(SW / 2 - 230, y, 460, h, WHITE)
end

function draw()
  drawWorld()
  if state == "title" then
    banner(120, 230)
    centered("WRECKER", 140, YELLOW, 7)
    centered("KNOCK THE RED BOXES TO THE GROUND", 200, WHITE, 2)
    centered("LEFT / RIGHT: MOVE THE CRANE", 230, LGRAY, 2)
    centered("UP / DOWN: RAISE AND LOWER THE CABLE", 250, LGRAY, 2)
    centered("A: RELEASE THE BALL     START: RESTART", 270, LGRAY, 2)
    centered("RECORD: " .. record, 300, CYAN, 2)
    if frame() % 60 < 40 then centered("PRESS A TO START", 325, WHITE, 2) end
    return
  end
  if state == "over" then
    banner(150, 150)
    centered("JOB DONE!", 170, YELLOW, 4)
    centered("SCORE: " .. score .. "   RECORD: " .. record, 220, WHITE, 2)
    if frame() % 60 < 40 then centered("PRESS A", 260, CYAN, 2) end
    return
  end
  hud()
  if state == "intro" then
    banner(180, 80)
    centered("LEVEL " .. level, 192, WHITE, 3)
    centered(LEVELS[level].name, 222, YELLOW, 3)
  elseif state == "cleared" then
    banner(180, 100)
    centered("LEVEL CLEARED!", 192, YELLOW, 4)
    centered("TIME BONUS: +" .. floor(clock / 60) * 10, 236, WHITE, 2)
    if wait == 0 and frame() % 60 < 40 then centered("PRESS A", 256, CYAN, 2) end
  elseif state == "timeup" then
    banner(180, 100)
    centered("OUT OF TIME", 192, RED, 4)
    centered("SCORE: " .. score, 236, WHITE, 2)
    if wait == 0 and frame() % 60 < 40 then centered("A: START OVER", 256, CYAN, 2) end
  end
end
