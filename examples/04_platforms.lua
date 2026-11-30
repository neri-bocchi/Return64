-- title: Platforms
-- author: Return64
-- PNG image example: the sprite sheets live in the 04_platforms/ folder
-- (hero.png and blocks.png) and travel inside the ROM.
-- Arrows to move, A (Z / Space) or up to jump. Collect all the coins.

local SC = 2             -- sprites are 16 px; drawn at double size
local T = 16 * SC        -- size of a tile on screen (32 px: 20x15 tiles in 640x480)
local OX, OY = 0, 0      -- map margin on screen
local SOLID = {["#"] = 1, ["="] = 2, B = 3}   -- map character -> cell of blocks.png

local MAP = {
  "                    ",
  "                    ",
  "     o o            ",
  "    BBBBB      o    ",
  "              BBB   ",
  "  o                 ",
  " BBB     o o        ",
  "        BBBB     o  ",
  "                BBB ",
  "     o              ",
  "    BBB      o      ",
  "            BBB     ",
  "   o     @       o  ",
  "####################",
  "====================",
}

local HERO, BLOCKS
local cells, coins = {}, {}
local plr = {x = 0, y = 0, vx = 0, vy = 0, ground = false, left = false}
local PW, PH = 20, 30    -- player collision box (pixels)
local collected, t = 0, 0

function init()
  HERO = image("hero")
  BLOCKS = image("blocks")
  grid(HERO, 16, 16)
  grid(BLOCKS, 16, 16)
  for row, line in ipairs(MAP) do
    cells[row] = {}
    for col = 1, #line do
      local ch = line:sub(col, col)
      local x, y = OX + (col - 1) * T, OY + (row - 1) * T
      if ch == "o" then
        coins[#coins + 1] = {x = x + T / 2, y = y + T / 2, alive = true}
        ch = " "
      elseif ch == "@" then
        plr.x, plr.y = x + 6, y + 2
        ch = " "
      end
      cells[row][col] = ch
    end
  end
end

local function solid(px, py)
  local col = math.floor((px - OX) / T) + 1
  local row = math.floor((py - OY) / T) + 1
  local f = cells[row]
  if not f then return row > #cells end    -- above the map there is sky; below, floor
  local c = f[col]
  if c == nil then return true end           -- side edges
  return SOLID[c] ~= nil
end

local function hits(x, y)
  return solid(x, y) or solid(x + PW - 1, y) or solid(x, y + PH - 1) or solid(x + PW - 1, y + PH - 1)
      or solid(x, y + PH / 2) or solid(x + PW - 1, y + PH / 2)
end

function update()
  t = t + 1
  local ax = 0
  if btn(LEFT) then ax = -1; plr.left = true end
  if btn(RIGHT) then ax = 1; plr.left = false end
  plr.vx = ax * 3
  if plr.ground and (btnp(BTN_A) or btnp(UP)) then
    plr.vy = -10.5
    note("E5", 0.06, 0, 0.3)
  end
  plr.vy = math.min(plr.vy + 0.5, 10)

  -- X axis
  local nx = plr.x + plr.vx
  if not hits(nx, plr.y) then plr.x = nx end
  -- Y axis: on collision, approach pixel by pixel
  plr.ground = false
  local ny = plr.y + plr.vy
  if hits(plr.x, ny) then
    local step = plr.vy > 0 and 1 or -1
    while not hits(plr.x, plr.y + step) do plr.y = plr.y + step end
    if plr.vy > 0 then plr.ground = true end
    plr.vy = 0
  else
    plr.y = ny
  end

  -- coins
  for _, m in ipairs(coins) do
    local dx, dy = m.x - (plr.x + PW / 2), m.y - (plr.y + PH / 2)
    if m.alive and dx * dx + dy * dy < 20 * 20 then
      m.alive = false
      collected = collected + 1
      note("B5", 0.05, 1, 0.4)
      note("E6", 0.12, 1, 0.4)
    end
  end
end

function draw()
  cls(rgb(85, 170, 255))

  -- clouds (cell 6), with parallax
  for i = 0, 3 do
    local x = (i * 260 - t * 0.5) % (SW + 200) - 100
    tile(BLOCKS, 6, x, 30 + (i % 2) * 60, 3)
  end

  -- map
  for row = 1, #cells do
    for col = 1, #cells[row] do
      local n = SOLID[cells[row][col]]
      if n then tile(BLOCKS, n, OX + (col - 1) * T, OY + (row - 1) * T, SC) end
    end
  end

  -- spinning coins (cells 4 and 5)
  local frm = (t // 12) % 2 == 0 and 4 or 5
  for _, m in ipairs(coins) do
    if m.alive then tile(BLOCKS, frm, m.x - T / 2, m.y - T / 2, SC) end
  end

  -- player: 1 idle, 2-3 walking, 4 jumping. The art faces right: mirror it when going left.
  local f = 1
  if not plr.ground then f = 4
  elseif plr.vx ~= 0 then f = 2 + (t // 8) % 2 end
  tile(HERO, f, plr.x - 6, plr.y - 2, SC, plr.left)

  -- HUD: sspr draws a stretched crop of the image (the coin, at 32x32)
  sspr(BLOCKS, 48, 0, 16, 16, SW - 130, 6, 32, 32)
  text("x " .. collected .. "/" .. #coins, SW - 92, 14, WHITE, 3)
  if collected == #coins then
    local s = "ALL THE COINS!"
    text(s, (SW - #s * 16) / 2, 60, YELLOW, 4)
  end
end
