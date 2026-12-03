-- title: Fortress 64
-- author: Return64
-- fps: 60
-- res: 640x480
-- Quake-style 3D world: the map (09_fortress/fortress.map, editable with TrenchBroom) is compiled with
--   node tools/map.js examples/09_fortress/fortress.map
-- which builds 09_fortress/map.lua: BSP tree, zones with PVS, baked light with shadows and brushes for collisions.
-- lib/bsp.lua draws only what can be seen and moves the player with Quake-like physics.
--
-- Up/down: walk. Left/right: turn (with B held: strafe). A: jump.
-- X / Y: look up / down. Collect the 4 runes; the lava burns.
--
-- Lights: the map's lights have colors and some flicker, baked by tools/map.js at the vertices of the walls
-- (the console blends that light across each triangle, so it has no steps). The runes take the light of
-- the place where they are (world:lightAt), and the transparent effects go last, from far to near: halos
-- around the lights, soft shadows under the runes and embers rising from the lava.

-- include: bsp
-- include: map

local world, player
local yaw, pitch = 0, 0
local runes, total = {}, 0
local collected, clock, finished = 0, 0, false
local start
local burned = 0
local EYE = 0.6                     -- eye height above the center of the body
local SPEED = 8                     -- m/s when walking
local info = {zones = 0, meshes = 0}
local sin, cos, random = math.sin, math.cos, math.random
local halos, lava, embers = {}, {}, {}
local lavaTint = 1
local shadow                        -- mesh of a soft round shadow (a translucent black disc)
local fx = {}                       -- transparent things to draw this frame, sorted far to near
local EMBERS = 40
local SHADOW = 0x00000070           -- black with alpha 112 of 255

local function restart()
  player = world:body(start.x, start.y, start.z)
  yaw, pitch = start.yaw or 0, 0
end

function init()
  world = bsp.load(map, {far = 46})
  start = world:entities("info_player_start")[1]
  for _, e in ipairs(world:entities("item_rune")) do
    -- the floor under the rune, for its shadow
    local fr = world:trace(e.x, e.y, e.z, e.x, e.y - 10, e.z)
    runes[#runes + 1] = {x = e.x, y = e.y, z = e.z, floor = e.y - 10 * fr + 0.02, taken = false}
  end
  total = #runes
  -- halos: one per light, bigger for the strong ones; the lava lights also tint the embers
  local lavaTops = world:surfaces("*lava")
  for _, e in ipairs(world:entities("light")) do
    local power = tonumber(e.light) or 300
    halos[#halos + 1] = {x = e.x, y = e.y, z = e.z, size = 0.6 + power / 160, tint = e.tint, style = e.lstyle,
                         zone = world:zone(e.x, e.y, e.z)}
  end
  for _, b in ipairs(lavaTops) do
    lava[#lava + 1] = b
    b.zone = world:zone((b[1] + b[4]) / 2, b[5] + 0.5, (b[3] + b[6]) / 2)   -- the zone just above the lava
    local cx, cz = (b[1] + b[4]) / 2, (b[3] + b[6]) / 2
    local best = 1e9
    for _, h in ipairs(halos) do
      local d = (h.x - cx) ^ 2 + (h.z - cz) ^ 2 + (h.y - b[5]) ^ 2
      if d < best then best, lavaTint = d, h.tint end
    end
  end
  -- shadow: a disc of 16 triangles with radius 1, facing up
  local d = {}
  for i = 0, 15 do
    local a1, a2 = i * math.pi / 8, (i + 1) * math.pi / 8
    for _, v in ipairs({0, 0, 0, cos(a2), 0, sin(a2), cos(a1), 0, sin(a1), SHADOW}) do d[#d + 1] = v end
  end
  shadow = glMkMesh(d)
  for i = 1, EMBERS do embers[i] = {life = random() * 2} end
  restart()
end

-- true if any lava surface was drawn in the last frame
local function lavaSeen()
  for _, b in ipairs(lava) do if world:zoneDrawn(b.zone) then return true end end
  return false
end

-- an ember starts on a random spot of a random lava surface
local function newEmber(e)
  local b = lava[random(#lava)]
  e.x, e.z = b[1] + random() * (b[4] - b[1]), b[3] + random() * (b[6] - b[3])
  e.y, e.vy = b[5], 0.5 + random() * 0.8
  e.max = 1.5 + random() * 1.5
  e.life = e.max
  e.phase = random() * 6.28
end

function update()
  if finished then
    if btnp(START) or btnp(BTN_A) then
      for _, r in ipairs(runes) do r.taken = false end
      collected, clock, finished = 0, 0, false
      restart()
    end
    return
  end
  clock = clock + 1 / 60
  -- turn and look
  local strafe = 0
  if btn(BTN_B) then
    if btn(LEFT) then strafe = -1 end
    if btn(RIGHT) then strafe = 1 end
  else
    if btn(LEFT) then yaw = yaw + 0.045 end
    if btn(RIGHT) then yaw = yaw - 0.045 end
  end
  if btn(BTN_X) then pitch = math.min(1.2, pitch + 0.03) end
  if btn(BTN_Y) then pitch = math.max(-1.2, pitch - 0.03) end
  local forward = 0
  if btn(UP) then forward = 1 end
  if btn(DOWN) then forward = -1 end
  -- yaw 0 looks towards +x; right is (sin, -cos)
  local fx, fz = cos(yaw), sin(yaw)
  local wx = (fx * forward + fz * strafe) * SPEED
  local wz = (fz * forward - fx * strafe) * SPEED
  local l = math.sqrt(wx * wx + wz * wz)
  if l > SPEED then wx, wz = wx / l * SPEED, wz / l * SPEED end
  local jumps = player.onground and btnp(BTN_A)
  world:move(player, wx, wz, jumps)
  if jumps then beep(220, 0.08, 1, 0.3) end
  -- runes
  for _, r in ipairs(runes) do
    if not r.taken then
      local dx, dy, dz = r.x - player.x, r.y - player.y, r.z - player.z
      if dx * dx + dy * dy + dz * dz < 1.2 then
        r.taken = true
        collected = collected + 1
        note("E5", 0.08, 3); note("B5", 0.2, 3)
        if collected == total then finished = true; note("C6", 0.6, 1) end
      end
    end
  end
  -- lava: back to the start
  if world:touching(player) == "*lava" then
    burned = 30
    beep(80, 0.4, 4, 0.5)
    restart()
  end
  if burned > 0 then burned = burned - 1 end
  -- embers rise, sway and shrink (only while some lava is in view)
  if lavaSeen() then
    for _, e in ipairs(embers) do
      e.life = e.life - 1 / 60
      if e.life <= 0 or not e.x then newEmber(e) end
      e.y = e.y + e.vy / 60
      e.x = e.x + sin(e.life * 3 + e.phase) * 0.004
    end
  end
end

-- the rune takes the light of its place (with a faint glow of its own, so it never disappears in the dark)
local function lit(r, g, b, lr, lg, lb)
  return rgb(r * (0.35 + 0.65 * lr), g * (0.35 + 0.65 * lg), b * (0.35 + 0.65 * lb))
end
local function drawRune(r, t)
  local lr, lg, lb = world:lightAt(r.x, r.y, r.z)
  glPush()
  glMove(r.x, r.y + sin(t * 2 + r.x) * 0.1, r.z)
  glTurn(0, t * 1.5, 0)
  glSize(0.35, 0.45, 0.35)
  glPyramid(lit(0, 255, 255, lr, lg, lb))
  glTurn(math.pi, 0, 0)
  glPyramid(lit(85, 170, 255, lr, lg, lb))
  glPop()
end

-- transparent effects, collected with their distance to the camera and drawn far to near
local function addFx(kind, o, x, y, z, ex, ey, ez)
  local n = #fx + 1
  local f = fx[n] or {}
  fx[n] = f
  f.kind, f.o, f.d = kind, o, (x - ex) ^ 2 + (y - ey) ^ 2 + (z - ez) ^ 2
end
local function farFirst(a, b) return a.d > b.d end
local function drawFx(ex, ey, ez)
  glCull(false)
  -- embers first and unsorted: they are tiny, and the halos sorted below blend over them
  if lavaSeen() then
    for _, e in ipairs(embers) do
      if e.x then world:glow(e.x, e.y, e.z, 0.35 * e.life / e.max + 0.1, lavaTint) end
    end
  end
  -- halos of the lights in view and shadows of the runes, far to near
  for i = #fx, 1, -1 do fx[i] = nil end
  for _, h in ipairs(halos) do if world:zoneDrawn(h.zone) then addFx(1, h, h.x, h.y, h.z, ex, ey, ez) end end
  for _, r in ipairs(runes) do if not r.taken then addFx(2, r, r.x, r.floor, r.z, ex, ey, ez) end end
  table.sort(fx, farFirst)
  for _, f in ipairs(fx) do
    local o = f.o
    if f.kind == 1 then
      local k = o.style and o.style > 0 and (0.8 + 0.2 * world:style(o.style)) or 1
      world:glow(o.x, o.y, o.z, o.size * k, o.tint)
    else
      glPush() glMove(o.x, o.floor, o.z) glSize(0.4) glMesh(shadow) glPop()
    end
  end
  glCull(true)
end

function draw()
  cls(BLACK)
  local ex, ey, ez = player.x, player.y + EYE, player.z
  local cp = cos(pitch)
  local tx, ty, tz = ex + cos(yaw) * cp, ey + sin(pitch), ez + sin(yaw) * cp
  glCam(ex, ey, ez, tx, ty, tz)
  glFog(22, 46, BLACK)
  info.zones, info.meshes = world:draw(ex, ey, ez, tx, ty, tz)
  local t = time()
  glAmbient(0.6)
  for _, r in ipairs(runes) do if not r.taken then drawRune(r, t) end end
  glAmbient(0.35)
  drawFx(ex, ey, ez)
  glFog(0, 0, -1)
  -- HUD
  if burned > 0 then rectf(0, 0, SW, SH, burned % 4 < 2 and RED or DRED) end
  line(SW / 2 - 6, SH / 2, SW / 2 + 6, SH / 2, WHITE)
  line(SW / 2, SH / 2 - 6, SW / 2, SH / 2 + 6, WHITE)
  text("RUNES " .. collected .. "/" .. total, 8, 8, CYAN)
  text(string.format("%d:%02d", clock // 60, math.floor(clock % 60)), SW - 60, 8, WHITE)
  text("ZONE " .. world:zone(player.x, player.y, player.z) .. "  " .. info.zones .. " ZONES  " .. info.meshes .. " MESHES", 8, SH - 16, GRAY)
  if finished then
    rectf(SW / 2 - 150, SH / 2 - 40, 300, 80, DBLUE)
    text("YOU GOT THE 4 RUNES!", SW / 2 - 120, SH / 2 - 24, YELLOW, 2)
    text(string.format("TIME %d:%02d - A TO PLAY AGAIN", clock // 60, math.floor(clock % 60)), SW / 2 - 120, SH / 2 + 8, WHITE)
  end
end
