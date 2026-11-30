-- cpuuse() and gpuuse(): how much the frame has used so far
local n = 0
function update()
  n = n + 1
  local a = cpuuse()
  local s = 0
  for i = 1, 2000 do s = s + i end
  local b = cpuuse()
  if n == 3 then
    print(string.format("cpu rises %s, measures the loop %s", tostring(b > a), tostring(b - a > 0.01 and b - a < 0.2)))
  end
end
function draw()
  cls()
  local g0 = gpuuse()
  for i = 1, 10 do glCube(RED) end
  if n == 3 then print(string.format("gpu %d triangles", math.floor((gpuuse() - g0) * 100000 + 0.5))) end
  -- backward compatibility: the old Spanish names still work
  if n == 3 then print(string.format("compat %s %s", tostring(usocpu() > 0), tostring(usogpu() > 0))) end
end
