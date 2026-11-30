-- title: Dungeon 64
-- author: Return64
-- fps: 60
-- res: 640x480
-- First-person shooter POC in 90s style, with original PNG art
-- (folder 05_dungeon/: weapon.png, items.png, textures.png).
-- Walls, floor and ceiling use perspective-correct textures.
-- Up/down: walk. Left/right: turn (with B held: strafe).
-- A (Z / Space): shoot. Kill every zombie in the dungeon.
-- The zombies (Z on the map) are an imported 3D model (05_dungeon/zombie.glb) with its walk cycle:
-- building the cartridge bakes it into 16 frames of 2231 triangles, and glModel builds one mesh per frame.
-- On very slow phones you can drop to "-- res: 320x240": the HUD adapts by itself.

local CELL, HEIGHT, EYE = 2, 2.4, 1.1
local VIEW = 18                           -- maximum draw distance
local ZOMBIES = 100                       -- total zombies: the Z on the map and the rest at random spots
local MAP = {
  "################",
  "#P..#.....#....#",
  "#...#..Z..#..Z.#",
  "#...#.....#.Z..#",
  "#.......+......#",
  "##.####.####.###",
  "#.....#....#...#",
  "#..Z..#.a..#.Z.#",
  "#.....#....#...#",
  "###.#####.##.Z.#",
  "#....Z....#....#",
  "#..+..Z...#..a.#",
  "#..............#",
  "#####.#####.Z..#",
  "#a......Z...Z..#",
  "################",
}

local WEAPON, OBJ, TEX
local ZOMBIE                     -- glMesh ids of each frame of the walk cycle
local walls, visible = {}, {}
local enemies, items = {}, {}
local plr, state, t = nil, "play", 0
local fire, cooldown, hit = 0, 0, 0
local alive = 0

local sqrt, atan, sin, cos, random = math.sqrt, math.atan, math.sin, math.cos, math.random
local function center(c, f) return (c - 0.5) * CELL, (f - 0.5) * CELL end

local function wall(x, z)
  local c, f = x // CELL + 1, z // CELL + 1
  local row = walls[f]
  if not row then return true end
  local m = row[c]
  return m == nil or m
end

-- line of sight: steps half a meter at a time looking for walls (walls are 2 wide)
local function canSee(x1, z1, x2, z2)
  local dx, dz = x2 - x1, z2 - z1
  local n = math.ceil(sqrt(dx * dx + dz * dz) / 0.5)
  for i = 1, n - 1 do
    if wall(x1 + dx * i / n, z1 + dz * i / n) then return false end
  end
  return true
end

-- move with collision (radius r), axis by axis to slide along walls.
-- Only the edge in the direction of movement is checked: the other one was already free.
local function move(o, dx, dz, r)
  if dx ~= 0 then
    local x = o.x + dx + (dx > 0 and r or -r)
    if not (wall(x, o.z - r) or wall(x, o.z + r)) then o.x = o.x + dx end
  end
  if dz ~= 0 then
    local z = o.z + dz + (dz > 0 and r or -r)
    if not (wall(o.x - r, z) or wall(o.x + r, z)) then o.z = o.z + dz end
  end
end

local function newZombie(x, z)
  enemies[#enemies + 1] = {x = x, z = z, hp = 3, hurt = 0, attack = 0, hunt = false, death = 0,
                           dir = math.random(0, 3) * math.pi / 2, walk = math.random() * #ZOMBIE,
                           pace = 0.75 + math.random() * 0.5,   -- each one walks at its own pace (0.75 to 1.25)
                           groan = random(120, 400), seen = false, turn = #enemies % 4,
                           sight = #enemies % 8 + 1, near = false}
end

local function start()
  enemies, items, visible = {}, {}, {}
  plr = {x = 0, z = 0, ang = 0, hp = 100, ammo = 30, step = 0}
  state, fire, cooldown, hit = "play", 0, 0, 0
  for f, line in ipairs(MAP) do
    walls[f] = {}
    for c = 1, #line do
      local ch = line:sub(c, c)
      local x, z = center(c, f)
      walls[f][c] = ch == "#"
      if ch == "P" then plr.x, plr.z, plr.ang = x, z, math.pi / 4
      elseif ch == "Z" then newZombie(x, z)
      elseif ch == "+" then items[#items + 1] = {x = x, z = z, kind = 1}
      elseif ch == "a" then items[#items + 1] = {x = x, z = z, kind = 2}
      end
    end
  end
  -- fill up to ZOMBIES on random free cells, far from the player
  local free = {}
  for f = 1, #MAP do
    for c = 1, #MAP[f] do
      local x, z = center(c, f)
      if not walls[f][c] and (x - plr.x) ^ 2 + (z - plr.z) ^ 2 > 64 then free[#free + 1] = {x, z} end
    end
  end
  while #enemies < ZOMBIES do
    local l = free[math.random(#free)]
    newZombie(l[1] + math.random() * 1.2 - 0.6, l[2] + math.random() * 1.2 - 0.6)
  end
  -- only the walls that touch a corridor need to be drawn
  for f = 1, #MAP do
    for c = 1, #MAP[f] do
      if walls[f][c] then
        local function floor(ff, cc) return walls[ff] and walls[ff][cc] == false end
        if floor(f - 1, c) or floor(f + 1, c) or floor(f, c - 1) or floor(f, c + 1) then
          visible[#visible + 1] = {c = c, f = f}
        end
      end
    end
  end
  alive = #enemies
end

function init()
  WEAPON = image("weapon")
  OBJ = image("items")
  TEX = image("textures")
  grid(WEAPON, 64, 48)  -- 1 idle, 2 firing
  grid(OBJ, 16, 16)     -- 1 medkit, 2 battery
  grid(TEX, 32, 32)     -- 1 stone, 2 mossy stone, 3 floor, 4 ceiling
  ZOMBIE = glModel("zombie", {height = 1.9})
  start()
end

local function shoot()
  if plr.ammo <= 0 then beep(80, 0.05, 0, 0.3) return end
  plr.ammo = plr.ammo - 1
  fire, cooldown = 6, 16
  beep(880, 0.08, 2, 0.35)
  beep(220, 0.12, 4, 0.25)
  -- instant hit: the closest living zombie near the crosshair
  local fx, fz = math.sin(plr.ang), math.cos(plr.ang)
  -- first the ones in the line of fire, sorted by distance; then the wall check, closest first
  local inLine = {}
  for _, e in ipairs(enemies) do
    if e.hp > 0 then
      local dx, dz = e.x - plr.x, e.z - plr.z
      local ahead = dx * fx + dz * fz
      if ahead > 0 and math.abs(dx * fz - dz * fx) < 0.55 then e.ahead = ahead; inLine[#inLine + 1] = e end
    end
  end
  table.sort(inLine, function(a, b) return a.ahead < b.ahead end)
  local best
  for _, e in ipairs(inLine) do
    if canSee(plr.x, plr.z, e.x, e.z) then best = e break end
  end
  if best then
    best.hp = best.hp - 1
    best.hurt = 8
    best.attack = 0
    best.hunt = true
    if best.hp <= 0 then
      alive = alive - 1
      note("C2", 0.4, 4, 0.5)
      if alive == 0 then state = "won"; note("C5", 0.15, 3); note("G5", 0.4, 3, 0.5) end
    else
      note("F2", 0.1, 1, 0.4)
    end
  end
end

-- Zombie: wanders around; when it sees you it shambles after you and bites.
-- k is the number of frames this call stands for: 1 if it is near (4 cells), 4 if it is far (it thinks 1 out of
-- every 4 frames and moves 4 times as much, so it moves just as fast but uses a quarter of the CPU).
local function updateZombie(e, k)
  local dx, dz = plr.x - e.x, plr.z - e.z
  local d = sqrt(dx * dx + dz * dz)
  e.near = d < 8
  -- line of sight every 8 frames (spread among the zombies): used by the AI and for drawing
  e.sight = e.sight - k
  if e.sight <= 0 then e.sight = 8; e.seen = d < VIEW - 2 and canSee(e.x, e.z, plr.x, plr.z) end
  -- groan every now and then
  e.groan = e.groan - k
  if e.groan <= 0 then
    e.groan = random(240, 600)
    if d < 10 then note(e.hunt and "D2" or "A1", 0.5, 1, 0.25 * (1 - d / 10)) end
  end
  if not e.hunt and d < 12 and e.seen then
    e.hunt = true
    note("E2", 0.4, 1, 0.35)
  end
  if e.hurt > 0 then return end
  if not e.hunt then
    -- wander straight ahead and turn 90 degrees on collision
    local x0, z0 = e.x, e.z
    local v = 0.006 * k * e.pace
    move(e, sin(e.dir) * v, cos(e.dir) * v, 0.35)
    if math.abs(e.x - x0) + math.abs(e.z - z0) < 0.4 * v then e.dir = e.dir + math.pi / 2 end
    e.walk = e.walk + 0.12 * k * e.pace
    return
  end
  -- turn little by little towards the player
  local turn = (atan(dx, dz) - e.dir + math.pi) % (2 * math.pi) - math.pi
  local g = 0.05 * k
  e.dir = e.dir + (turn > g and g or turn < -g and -g or turn)
  if d > 1.2 and e.attack == 0 then
    local v = 0.013 * k * e.pace / d
    move(e, dx * v, dz * v, 0.35)
    e.walk = e.walk + 0.2 * k * e.pace
  else
    -- bite: leans back, lunges and comes back
    e.attack = e.attack + 1
    if e.attack == 34 then
      beep(70, 0.15, 4, 0.4)
      if d < 1.5 then
        plr.hp = plr.hp - 10
        hit = 12
        beep(110, 0.15, 0, 0.5)
        if plr.hp <= 0 then plr.hp = 0; state = "dead"; note("C2", 0.8, 0, 0.6) end
      end
    end
    if e.attack >= 60 then e.attack = 0 end
  end
end

function update()
  t = t + 1
  if hit > 0 then hit = hit - 1 end
  if fire > 0 then fire = fire - 1 end
  if cooldown > 0 then cooldown = cooldown - 1 end
  for _, e in ipairs(enemies) do
    if e.hp <= 0 and t % 8 == e.turn * 2 then   -- the fallen are also drawn only when visible
      local dx, dz = plr.x - e.x, plr.z - e.z
      e.seen = dx * dx + dz * dz < (VIEW - 2) ^ 2 and canSee(e.x, e.z, plr.x, plr.z)
    end
    if e.hp <= 0 and e.death < 30 then e.death = e.death + 1 end
    if e.hurt > 0 then e.hurt = e.hurt - 1 end
  end
  if state ~= "play" then
    if btnp(START) or btnp(BTN_A) then start() end
    return
  end

  -- movement
  local fx, fz = math.sin(plr.ang), math.cos(plr.ang)
  local fwd, side = 0, 0
  if btn(UP) then fwd = 0.07 end
  if btn(DOWN) then fwd = -0.05 end
  if btn(BTN_B) then
    if btn(LEFT) then side = -0.05 end
    if btn(RIGHT) then side = 0.05 end
  else
    if btn(LEFT) then plr.ang = plr.ang - 0.045 end
    if btn(RIGHT) then plr.ang = plr.ang + 0.045 end
  end
  if fwd ~= 0 or side ~= 0 then
    move(plr, fx * fwd + fz * side, fz * fwd - fx * side, 0.3)
    plr.step = plr.step + 0.15
  end

  if btn(BTN_A) and cooldown == 0 then shoot() end
  -- nearby zombies think every frame; distant ones, in quarters (each on its own turn)
  local turn = t % 4
  for _, e in ipairs(enemies) do
    if e.hp > 0 then
      if e.near or e.attack > 0 then updateZombie(e, 1)
      elseif e.turn == turn then updateZombie(e, 4) end
    end
  end

  -- items
  for i = #items, 1, -1 do
    local o = items[i]
    local dx, dz = o.x - plr.x, o.z - plr.z
    if dx * dx + dz * dz < 0.8 then
      if o.kind == 1 and plr.hp < 100 then
        plr.hp = math.min(100, plr.hp + 25)
        table.remove(items, i)
        note("E5", 0.1, 3, 0.4)
      elseif o.kind == 2 then
        plr.ammo = plr.ammo + 15
        table.remove(items, i)
        note("A5", 0.1, 3, 0.4)
      end
    end
  end
end

-- is the point (x, z) inside what the camera sees?
local function inView(x, z, fx, fz)
  local dx, dz = x - plr.x, z - plr.z
  local ahead = dx * fx + dz * fz
  return ahead > -CELL and dx * dx + dz * dz < VIEW * VIEW and math.abs(dx * fz - dz * fx) < ahead * 0.9 + 3
end

local function drawWorld(fx, fz)
  -- textured walls (some with moss)
  for _, w in ipairs(visible) do
    local x, z = center(w.c, w.f)
    if inView(x, z, fx, fz) then
      glTexture(TEX, (w.c * 7 + w.f * 3) % 5 == 0 and 2 or 1)
      glPush()
      glMove(x, HEIGHT / 2, z)
      glSize(CELL, HEIGHT, CELL)
      glCube()
      glPop()
    end
  end
  -- floor and ceiling
  for f = 1, #walls do
    for c = 1, #walls[f] do
      if not walls[f][c] then
        local x, z = center(c, f)
        if inView(x, z, fx, fz) then
          glPush()
          glMove(x, 0, z)
          glSize(CELL, 1, CELL)
          glTexture(TEX, 3)
          glPlane()
          glMove(0, HEIGHT, 0)
          glTurn(math.pi, 0, 0)
          glTexture(TEX, 4)
          glPlane()
          glPop()
        end
      end
    end
  end
  glTexture(nil)
end

-- ---------- Zombie: each frame of the walk cycle is a mesh; the whole body leans forward to bite ----------
local function drawZombie(e)
  glPush()
  glMove(e.x, 0, e.z)
  glTurn(0, e.dir, 0)
  if e.hp <= 0 then
    -- falls on its back, pivoting on its heels
    local k = e.death / 30
    glMove(0, 0.1 * k, 0)
    glTurn(-k * k * math.pi / 2, 0, 0)
  else
    local lean, a = 0, e.attack
    if a > 0 then
      if a < 30 then lean = -0.15 * a / 30
      elseif a < 38 then local k = (a - 30) / 8; lean = -0.15 + k * 0.5; glMove(0, 0, 0.3 * k)
      else local k = (a - 38) / 22; lean = 0.35 * (1 - k); glMove(0, 0, 0.3 * (1 - k)) end
    end
    if e.hurt > 0 then lean = -0.3 * e.hurt / 8 end   -- the shot pushes it backwards
    glTurn(lean, 0, 0)
  end
  local mesh = ZOMBIE[1 + math.floor(e.walk) % #ZOMBIE]
  if e.hurt > 0 and e.hurt % 4 < 2 then glMesh(mesh, WHITE) else glMesh(mesh) end
  glPop()
end

local function centered(t, y, c, k)
  text(t, (SW - #t * 4 * k) / 2, y, c, k)
end

local function drawHUD()
  local k = SH // 160                  -- HUD scale: 3 at 640x480, 1 at 320x240
  local bar = 9 * k + 4                -- height of the bottom bar
  -- weapon sways while walking
  local bx = math.sin(plr.step) * 3 * k
  local by = math.abs(math.cos(plr.step)) * 2.5 * k
  tile(WEAPON, fire > 0 and 2 or 1, SW / 2 - 32 * k + bx, SH - bar - 45 * k + by, k)
  -- crosshair
  line(SW / 2 - 2 * k, SH / 2, SW / 2 + 2 * k, SH / 2, LIME)
  line(SW / 2, SH / 2 - 2 * k, SW / 2, SH / 2 + 2 * k, LIME)
  -- bottom bar
  local ty = SH - bar + 2 + k
  rectf(0, SH - bar, SW, bar, BLACK)
  sspr(OBJ, 0, 0, 16, 16, 2 * k, SH - bar + 2, 8 * k, 8 * k)
  text(plr.hp, 12 * k, ty, plr.hp > 30 and WHITE or RED, k)
  sspr(OBJ, 16, 0, 16, 16, 45 * k, SH - bar + 2, 8 * k, 8 * k)
  text(plr.ammo, 55 * k, ty, CYAN, k)
  local s = "ZOMBIES " .. alive
  text(s, SW - #s * 4 * k - 2 * k, ty, LIME, k)
  -- damage: red border
  if hit > 0 then
    local g = (hit // 3 + 1) * k
    for i = 0, g do rect(i, i, SW - i * 2, SH - bar - i * 2, RED) end
  end
  if state == "dead" then
    centered("YOU DIED", SH / 3, RED, 3 * k)
    centered("A TO RETRY", SH / 3 + 24 * k, WHITE, k)
  elseif state == "won" then
    centered("DUNGEON CLEARED", SH / 3, YELLOW, 2 * k)
    centered("A TO PLAY AGAIN", SH / 3 + 20 * k, WHITE, k)
  end
end

function draw()
  cls(BLACK)
  glFog(4, VIEW - 2, BLACK)
  local fx, fz = math.sin(plr.ang), math.cos(plr.ang)
  local bob = math.sin(plr.step * 2) * 0.03
  glCam(plr.x, EYE + bob, plr.z, plr.x + fx, EYE + bob, plr.z + fz)

  drawWorld(fx, fz)

  for _, e in ipairs(enemies) do
    if e.seen and inView(e.x, e.z, fx, fz) then drawZombie(e) end
  end
  -- floating items
  for _, o in ipairs(items) do
    if inView(o.x, o.z, fx, fz) then
      glTile(OBJ, o.kind, o.x, 0.4 + math.sin(t * 0.08 + o.x) * 0.06, o.z, 0.6)
    end
  end

  drawHUD()
end
