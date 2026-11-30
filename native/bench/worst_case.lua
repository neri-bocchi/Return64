-- title: Bench: combined worst case
-- colors: palette
-- For r64n bench: everything together, like a demanding game: ~96,000 triangles in big meshes, the CPU
-- full of logic (BENCH iterations) and a text HUD on top.
BENCH_CPU = true   -- r64n bench calibrates with the cycles only (the triangles are already fixed)
local MESH
function init()
  local t = {}
  for i = 0, 999 do
    local x, y = i % 40 * 0.5 - 10, i // 40 * 0.5 - 6
    local c = i % 63 + 1
    local a, b, d, e = {x, y, 0}, {x + 0.4, y, 0}, {x + 0.4, y + 0.4, 0}, {x, y + 0.4, 0}
    for _, tri in ipairs({{a, e, d}, {a, d, b}}) do
      for _, p in ipairs(tri) do t[#t + 1] = p[1]; t[#t + 1] = p[2]; t[#t + 1] = p[3] end
      t[#t + 1] = c
    end
  end
  MESH = glMkMesh(t)
end
local ents = {}
for i = 1, 300 do ents[i] = {x = i, y = 0, vx = 1, vy = 0.5} end
function update()
  local n = BENCH or 1
  for k = 1, n do
    local e = ents[k % 300 + 1]
    e.x, e.y = e.x + e.vx, e.y + e.vy
    if e.x > 600 then e.vx = -e.vx end
  end
end
function draw()
  cls(1)
  glCam(0, 0, -20, 0, 0, 0)
  glCull(false)
  glFog(15, 40, 1)
  local t = frame() * 0.01
  for i = 1, 48 do
    glPush() glMove(0, 0, i * 0.3) glTurn(0, 0, t + i * 0.2) glMesh(MESH) glPop()
  end
  for i = 0, 20 do text("SCORE 000000  LIVES 3  LEVEL 1  TIME 99", 8, 8 + i * 22, 63, 2) end
end
