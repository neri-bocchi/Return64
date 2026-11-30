-- title: Meshes
-- glMkMesh limits: 20000 triangles per mesh, 512 meshes and 64 MB of VRAM
local function mesh(n)
  local d = {}
  for i = 0, n - 1 do
    local x, y = (i % 200) * 0.01, (i // 200) * 0.01
    local t = {x, y, 0, x + 0.01, y, 0, x, y + 0.01, 0, 12}
    for k = 1, 10 do d[#d + 1] = t[k] end
  end
  return d
end
local function err(f, ...)
  local ok, e = pcall(f, ...)
  return ok and "no error" or tostring(e):gsub("^.-:%d+: ", "")
end
function init()
  local big = mesh(20000)
  print("20000 triangles: mesh " .. glMkMesh(big))
  print("20001 triangles: " .. err(glMkMesh, mesh(20001)))
  local n = 1
  while pcall(glMkMesh, big) do n = n + 1 end
  print("big meshes: " .. n)
  print(err(glMkMesh, big))
  local small = mesh(1)
  while pcall(glMkMesh, small) do n = n + 1 end
  print("meshes in total: " .. n)
  print(err(glMkMesh, small))
end
function draw() cls(BLACK) end
