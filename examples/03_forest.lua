-- title: Gem Forest
-- author: Return64
-- First-person exploration. Up/down: walk. Left/right: turn.
-- Collect the 8 gems as fast as you can. Shows glSpr (billboards) and a 2D minimap.

local px, pz, ang, step = 0, -8, 0, 0
local trees, gems = {}, {}
local collected, time, best, won, t = 0, 0, 0, false, 0
local TREE = 1

local function dist(x1, y1, x2, y2)
  return math.sqrt((x2 - x1) ^ 2 + (y2 - y1) ^ 2)
end

function init()
  math.randomseed(7)
  -- tree: each character picks a color from the palette (0 = the first one)
  sprdef(TREE, 8, [[
    ...00...
    ..0310..
    .013110.
    ..0110..
    .031110.
    01111110
    ..0110..
    .031110.
    01111110
    00000000
    ...22...
    ...22...
  ]], {DGREEN, GREEN, BROWN, LIME})
  for _ = 1, 70 do
    local x, z = math.random() * 56 - 28, math.random() * 56 - 28
    if dist(x, z, 0, 0) > 5 then
      trees[#trees + 1] = {x = x, z = z, t = 1.6 + math.random() * 1.2}
    end
  end
  local cols = {CYAN, MAGENTA, YELLOW, LIME}
  for i = 1, 8 do
    local a = i * math.pi * 2 / 8
    local r = 8 + math.random() * 16
    gems[i] = {x = math.cos(a) * r, z = math.sin(a) * r, alive = true, c = cols[i % 4 + 1]}
  end
  best = loaddata("best") or 0
end

local function free(x, z)
  for _, a in ipairs(trees) do
    if dist(x, z, a.x, a.z) < 0.45 then return false end
  end
  -- cabin in the center (3x3 square)
  return not (math.abs(x) < 1.8 and math.abs(z) < 1.8)
end

local function win()
  won = true
  if best == 0 or time < best then
    best = time
    savedata("best", best)
  end
  note("C5", 0.1, 3)
  note("G5", 0.3, 3, 0.5)
end

local function restart()
  for _, g in ipairs(gems) do g.alive = true end
  collected, time, won = 0, 0, false
  px, pz, ang = 0, -8, 0
end

function update()
  t = t + 1 / 60
  if won then
    if btnp(START) or btnp(BTN_A) then restart() end
    return
  end
  time = time + 1 / 60
  if btn(LEFT) then ang = ang - 0.04 end
  if btn(RIGHT) then ang = ang + 0.04 end
  local v = 0
  if btn(UP) then v = 0.09 end
  if btn(DOWN) then v = -0.06 end
  if v ~= 0 then
    local nx = math.max(-29, math.min(29, px + math.sin(ang) * v))
    local nz = math.max(-29, math.min(29, pz + math.cos(ang) * v))
    if free(nx, nz) then
      px, pz = nx, nz
      step = step + math.abs(v)
    end
  end
  for _, g in ipairs(gems) do
    if g.alive and dist(px, pz, g.x, g.z) < 1 then
      g.alive = false
      collected = collected + 1
      note("E5", 0.08, 1)
      note("B5", 0.15, 1, 0.4)
      if collected == #gems then win() end
    end
  end
end

local function minimap()
  local k = 2                       -- pixels per world unit
  local mx, my = SW - 74, 74
  rectf(mx - 60, my - 60, 121, 121, BLACK)
  rect(mx - 62, my - 62, 125, 125, LGRAY)
  for _, a in ipairs(trees) do rectf(mx + a.x * k - 1, my - a.z * k - 1, 2, 2, GREEN) end
  rectf(mx - 3, my - 3, 7, 7, BROWN)
  for _, g in ipairs(gems) do
    if g.alive then rectf(mx + g.x * k - 2, my - g.z * k - 2, 4, 4, g.c) end
  end
  local x, y = mx + px * k, my - pz * k
  circf(x, y, 3, WHITE)
  line(x, y, x + math.sin(ang) * 12, y - math.cos(ang) * 12, WHITE)
end

function draw()
  cls(SKY)
  glFog(8, 26, SKY)
  local bob = math.sin(step * 3) * 0.05
  glCam(px, 1 + bob, pz, px + math.sin(ang), 1 + bob, pz + math.cos(ang))

  -- tiled ground (fog is computed per triangle, so it fades out better)
  for i = -5, 4 do
    for j = -5, 4 do
      local bx, bz = i * 6 + 3, j * 6 + 3
      if dist(bx, bz, px, pz) < 32 then
        glPush()
        glMove(bx, 0, bz)
        glSize(6, 1, 6)
        glPlane((i + j) % 2 == 0 and DGREEN or rgb(0, 170, 85))
        glPop()
      end
    end
  end

  -- cabin
  glPush()
  glMove(0, 0.75, 0)
  glSize(3, 1.5, 3)
  glCube(BROWN)
  glPop()
  glPush()
  glMove(0, 2, 0)
  glTurn(0, math.pi / 4, 0)
  glSize(4.2, 1, 4.2)
  glPyramid(DRED)
  glPop()

  -- gems (spinning octahedra)
  for _, g in ipairs(gems) do
    if g.alive then
      glPush()
      glMove(g.x, 0.8 + math.sin(t * 3 + g.x) * 0.15, g.z)
      glTurn(0, t * 2, 0)
      glSize(0.4, 0.5, 0.4)
      glMove(0, 0.5, 0)
      glPyramid(g.c)
      glMove(0, -1, 0)
      glTurn(math.pi, 0, 0)
      glPyramid(g.c)
      glPop()
    end
  end

  -- trees: sprites that always face the camera
  for _, a in ipairs(trees) do glSpr(TREE, a.x, a.t * 0.75, a.z, a.t) end

  minimap()
  text("GEMS " .. collected .. "/" .. #gems, 12, 12, WHITE, 3)
  text(string.format("TIME %.1f", time), 12, 38, WHITE, 3)
  if best > 0 then text(string.format("BEST %.1f", best), 12, 64, YELLOW, 3) end
  if won then
    rectf(SW / 2 - 220, SH / 2 - 55, 440, 110, BLACK)
    rect(SW / 2 - 220, SH / 2 - 55, 440, 110, YELLOW)
    local s = string.format("YOU WON IN %.1f S", time)
    text(s, (SW - #s * 20) / 2, SH / 2 - 35, YELLOW, 5)
    local s2 = "START TO PLAY AGAIN"
    text(s2, (SW - #s2 * 8) / 2, SH / 2 + 25, WHITE)
  end
end
