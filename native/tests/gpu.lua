-- title: GPU
-- virtual GPU budget: 100000 triangles per frame (the CPU does not pay per triangle).
-- A mesh of 20000 triangles drawn 4 times (80000) fits; with A, 6 times (120000) and the frame lasts 2.
local M
function init()
  local d = {}
  for i = 0, 19999 do
    local x, y = (i % 200) * 0.01, (i // 200) * 0.01
    local t = {x, y, 0, x, y + 0.01, 0, x + 0.01, y, 0, 12}
    for k = 1, 10 do d[#d + 1] = t[k] end
  end
  M = glMkMesh(d)
end
local n = 0
function update() n = n + 1 end
function draw()
  cls(BLACK)
  glCam(1, 1, -3, 1, 1, 0)
  for i = 1, btn(BTN_A) and 6 or 4 do glMesh(M) end
  print("frame " .. n)
end
