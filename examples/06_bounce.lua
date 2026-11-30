-- title: Bounce
-- author: Return64
-- Paddle tennis for 1 or 2 players. First to reach 7 wins.
-- Player 1: up/down arrows (or W/S) or joystick 1.
-- Player 2: joystick 2, or the I / K keys on the same keyboard.
-- On the title screen: A (Z / Space) against the console, B (X) for 2 players.

local PADDLE_W, PADDLE_H, BALL = 12, 80, 10
local WIN = 7
local PLAYER_SPEED, CPU_SPEED = 7, 5.2

local state = "title"     -- "title" | "serve" | "play" | "over"
local player, cpu, ball
local score = {0, 0}
local wait, flash, winner = 0, 0, 0
local two = false         -- true: the right paddle belongs to player 2

local function clamp(v, a, b) return math.max(a, math.min(b, v)) end

-- draws centered text: first measures it by drawing it off screen (text returns the width)
local function centered(s, y, c, k)
  local w = text(s, -9999, -9999, c, k)
  text(s, (SW - w) / 2, y, c, k)
end

-- titles and scoreboard with the cartridge's own font (06_bounce/letters.png: 8x12 letters starting at space)
local function big(s, x, y, k)
  font("letters", 8, 12)
  if x then text(s, x, y, nil, k) else centered(s, y, nil, k) end   -- no color: the image's own colors
  font()
end

local function serve(towards)
  ball = {x = SW / 2 - BALL / 2, y = SH / 2 - BALL / 2, vx = 0, vy = 0, dir = towards}
  state, wait = "serve", 60
end

local function start()
  score = {0, 0}
  player = {x = 24, y = SH / 2 - PADDLE_H / 2}
  cpu = {x = SW - 24 - PADDLE_W, y = SH / 2 - PADDLE_H / 2}
  serve(math.random() < 0.5 and -1 or 1)
end

local function hits(p)
  return ball.x < p.x + PADDLE_W and ball.x + BALL > p.x and
         ball.y < p.y + PADDLE_H and ball.y + BALL > p.y
end

-- the ball leaves at an angle that depends on where it hit the paddle, and each hit speeds it up
local function hit(p, side)
  local center = (ball.y + BALL / 2 - (p.y + PADDLE_H / 2)) / (PADDLE_H / 2)
  local speed = math.min(math.sqrt(ball.vx ^ 2 + ball.vy ^ 2) * 1.06, 16)
  local ang = clamp(center, -1, 1) * 1.0
  ball.vx = math.cos(ang) * speed * side
  ball.vy = math.sin(ang) * speed
  ball.x = side > 0 and p.x + PADDLE_W or p.x - BALL
  flash = 6
  beep(side > 0 and 520 or 440, 0.05, 0)
end

local function point(who)
  score[who] = score[who] + 1
  beep(who == 1 and 660 or 180, 0.25, who == 1 and 3 or 2)
  if score[who] >= WIN then
    state, winner, wait = "over", who, 90
  else
    serve(who == 1 and 1 or -1)
  end
end

function init()
  start()
  state, wait = "title", 0
end

function update()
  if flash > 0 then flash = flash - 1 end

  if state == "title" or state == "over" then
    if wait > 0 then wait = wait - 1
    elseif btnp(BTN_A) or btnp(START) then two = false; start()
    elseif btnp(BTN_B) or btnp(BTN_A, 2) or btnp(START, 2) then two = true; start() end
    return
  end

  -- your paddle
  if btn(UP) then player.y = player.y - PLAYER_SPEED end
  if btn(DOWN) then player.y = player.y + PLAYER_SPEED end
  player.y = clamp(player.y, 0, SH - PADDLE_H)

  if two then
    -- player 2: their joystick or the I / K keys
    if btn(UP, 2) or key("i") then cpu.y = cpu.y - PLAYER_SPEED end
    if btn(DOWN, 2) or key("k") then cpu.y = cpu.y + PLAYER_SPEED end
  else
    -- the console follows the ball, with limited speed (so it can be beaten)
    local goal = ball.vx > 0 and ball.y + BALL / 2 or SH / 2
    local dy = goal - (cpu.y + PADDLE_H / 2)
    if math.abs(dy) > 10 then cpu.y = cpu.y + clamp(dy, -CPU_SPEED, CPU_SPEED) end
  end
  cpu.y = clamp(cpu.y, 0, SH - PADDLE_H)

  if state == "serve" then
    wait = wait - 1
    if wait <= 0 then
      local ang = (math.random() - 0.5) * 0.8
      ball.vx, ball.vy = math.cos(ang) * 6 * ball.dir, math.sin(ang) * 6
      state = "play"
    end
    return
  end

  -- the ball
  ball.x = ball.x + ball.vx
  ball.y = ball.y + ball.vy
  if ball.y < 0 then ball.y, ball.vy = 0, -ball.vy; beep(300, 0.03, 1) end
  if ball.y > SH - BALL then ball.y, ball.vy = SH - BALL, -ball.vy; beep(300, 0.03, 1) end
  if ball.vx < 0 and hits(player) then hit(player, 1) end
  if ball.vx > 0 and hits(cpu) then hit(cpu, -1) end
  if ball.x < -BALL then point(2) end
  if ball.x > SW then point(1) end
end

local function court()
  cls(BLACK)
  if state == "title" then return end
  for y = 0, SH, 30 do rectf(SW / 2 - 2, y + 8, 4, 14, GRAY) end
  big(tostring(score[1]), SW / 2 - 80, 24, 4)
  big(tostring(score[2]), SW / 2 + 52, 24, 4)
end

function draw()
  court()
  if state == "title" then
    big("BOUNCE", nil, 140, 7)
    centered("A: VS THE CONSOLE     B: 2 PLAYERS", 260, WHITE, 3)
    centered("PLAYER 1: UP / DOWN      PLAYER 2: I / K", 300, LGRAY, 2)
    centered(pads() >= 2 and pads() .. " JOYSTICKS: JOYSTICK 2 IS PLAYER 2"
             or "(OR PLUG IN A SECOND JOYSTICK)", 322, GRAY, 2)
    centered("FIRST TO REACH " .. WIN .. " WINS", 360, LGRAY, 2)
    if frame() % 60 < 40 then centered("PRESS A OR B TO START", 400, CYAN, 3) end
    return
  end

  rectf(player.x, player.y, PADDLE_W, PADDLE_H, CYAN)
  rectf(cpu.x, cpu.y, PADDLE_W, PADDLE_H, ORANGE)
  if state ~= "over" and (state ~= "serve" or wait % 20 < 12) then
    rectf(ball.x, ball.y, BALL, BALL, flash > 0 and YELLOW or WHITE)
  end

  if state == "over" then
    rectf(SW / 2 - 220, 170, 440, 140, DBLUE)
    if two then big("PLAYER " .. winner .. " WINS", nil, 190, 3)
    elseif winner == 1 then big("YOU WON!", nil, 190, 4)
    else centered("THE CONSOLE WINS", 195, RED, 6) end
    centered(score[1] .. " TO " .. score[2], 250, WHITE, 3)
    if wait == 0 and frame() % 60 < 40 then centered("A: VS THE CONSOLE   B: 2 PLAYERS", 280, CYAN, 2) end
  end
end
