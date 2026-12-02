-- title: Sound Board
-- author: Return64
-- Recorded sounds: the .wav files of the 11_sound folder travel inside the cartridge.
-- LEFT/RIGHT pick a pad, UP/DOWN change the speed, A plays, B plays at a random pitch,
-- START turns the music loop on and off. (The .wav files are made by examples/tools/sfx.js.)

local PADS = {
  {name = "jump",  label = "JUMP",  color = 0x55AAFFFF},
  {name = "coin",  label = "COIN",  color = 0xFFDD33FF},
  {name = "boom",  label = "BOOM",  color = 0xFF5533FF},
  {name = "laser", label = "LASER", color = 0xCC55FFFF},
}
local sel, speed = 1, 1
local music              -- handle of the music loop (nil = off)
local log = {}           -- last sounds played
local t = 0

function init()
  for _, p in ipairs(PADS) do p.id = sound(p.name); p.flash = 0 end   -- ids: faster than names
end

local function play(p, sp)
  local h = sfx(p.id, 1, sp)
  p.flash = 1
  table.insert(log, 1, string.format("sfx(\"%s\", 1, %.2f)  -> handle %d", p.name, sp, h))
  if #log > 6 then table.remove(log) end
end

function update()
  t = t + 1 / 60
  if btnp(LEFT) then sel = (sel - 2) % #PADS + 1 end
  if btnp(RIGHT) then sel = sel % #PADS + 1 end
  if btnp(UP) then speed = math.min(2, speed + 0.25) end
  if btnp(DOWN) then speed = math.max(0.5, speed - 0.25) end
  if btnp(BTN_A) then play(PADS[sel], speed) end
  if btnp(BTN_B) then play(PADS[sel], 0.5 + math.random() * 1.5) end
  if btnp(START) then
    if music then sfxstop(music); music = nil
    else music = sfx("loop", 0.8, 1, true) end
  end
  for _, p in ipairs(PADS) do p.flash = math.max(0, p.flash - 0.05) end
end

local function shade(c, k)       -- darker version of a 0xRRGGBBAA color
  local r, g, b = (c >> 24) & 255, (c >> 16) & 255, (c >> 8) & 255
  return rgb(r * k, g * k, b * k)
end

function draw()
  cls(0x101624FF)
  text("SOUND BOARD", 40, 30, WHITE, 4)
  text(".wav files inside the cartridge", 42, 72, GRAY)

  -- pads
  for i, p in ipairs(PADS) do
    local x, y, w, h = 40 + (i - 1) * 145, 120, 125, 125
    local lift = p.flash * 8
    rectf(x, y + 8, w, h, shade(p.color, 0.3))
    rectf(x, y + 8 - lift, w, h, shade(p.color, 0.45 + 0.55 * p.flash))
    if i == sel then rect(x - 4, y + 4 - lift, w + 8, h + 8, WHITE) end
    local tw = text(p.label, 0, -100, WHITE, 3)
    text(p.label, x + (w - tw) // 2, y + 60 - lift, WHITE, 3)
  end

  -- speed and music
  text(string.format("speed %.2f", speed), 40, 280, CREAM, 3)
  for k = 0, 6 do
    local v = 0.5 + k * 0.25
    rectf(250 + k * 22, 284, 16, 14, v <= speed + 0.001 and ORANGE or 0x333A4AFF)
  end
  local beat = music and math.abs(math.sin(t * math.pi * 2)) or 0
  rectf(430, 276, 170, 32, music and rgb(40 + beat * 60, 120 + beat * 100, 60) or 0x333A4AFF)
  text(music and "MUSIC ON" or "MUSIC OFF", 445, 282, WHITE, 3)

  -- log
  for i, s in ipairs(log) do text(s, 40, 320 + i * 18, i == 1 and WHITE or GRAY) end
  text("LEFT/RIGHT pad  UP/DOWN speed  A play  B random  START music", 40, 452, LGRAY)
end
