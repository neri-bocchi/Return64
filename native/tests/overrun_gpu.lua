-- goes over the GPU budget (120,000 triangles) without going over the CPU: with --strict it is an error at the glMesh line
local mesh
function init()
  local d = {}
  for i = 1, 3000 do for _, v in ipairs({0,0,0, 1,0,0, 0,1,0, 63}) do d[#d + 1] = v end end
  mesh = glMkMesh(d)
end
function draw() for i = 1, 40 do glMesh(mesh) end end
