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
local sin, cos = math.sin, math.cos

local function restart()
  player = world:body(start.x, start.y, start.z)
  yaw, pitch = start.yaw or 0, 0
end

function init()
  world = bsp.load(map, {far = 46})
  start = world:entities("info_player_start")[1]
  for _, e in ipairs(world:entities("item_rune")) do
    runes[#runes + 1] = {x = e.x, y = e.y, z = e.z, taken = false}
  end
  total = #runes
  restart()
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
end

local function drawRune(r, t)
  glPush()
  glMove(r.x, r.y + sin(t * 2 + r.x) * 0.1, r.z)
  glTurn(0, t * 1.5, 0)
  glSize(0.35, 0.45, 0.35)
  glPyramid(CYAN)
  glTurn(math.pi, 0, 0)
  glPyramid(SKY)
  glPop()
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
