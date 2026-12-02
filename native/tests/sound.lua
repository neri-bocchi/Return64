-- title: Sound test
-- recorded sounds: the .wav files of tests/sound (same output on the web)
local music
function init()
  print(sound("coin"), sound("float"), sound("hi_rate"), sound("jump"), sound("nothing"))
  music = sfx("jump", 0.5, 1, true)
  print(music, sfx(sound("coin")), sfx("hi_rate", nil, 2), sfx(4, 0))
  sfxstop(music)
  sfxstop()
  print((pcall(sfx, "nothing")), (pcall(sfx, 9)), (pcall(sfx)))
end
function draw() cls() end
