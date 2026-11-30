-- title: Bench: GPU big meshes
-- colors: palette
-- For r64n bench: the triangle budget filled with meshes of 2000 triangles (glMkMesh),
-- small and spread over the screen: measures how many triangles per second the GPU processes.
local MESH
function init()
  local t = {}
  for i = 0, 999 do                      -- 1000 small squares = 2000 triangles, in a 40x25 grid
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
function draw()
  cls(1)
  glCam(0, 0, -20, 0, 0, 0)
  glCull(false)
  local t = frame() * 0.01
  for i = 1, BENCH or 1 do
    glPush() glMove(0, 0, i * 0.3) glTurn(0, 0, t + i * 0.2) glMesh(MESH) glPop()
  end
end
