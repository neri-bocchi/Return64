-- title: Bench: GPU alpha fill
-- For r64n bench: like gpu_fill, but the planes are translucent (alpha 128): every pixel of every plane is
-- blended with the one behind it (back to front). Measures the blending fill rate of the GPU.
function draw()
  cls(0x000055FF)
  glCam(0, 0, -5, 0, 0, 0)
  glCull(false)
  local n = BENCH or 1
  for i = n, 1, -1 do
    glPush() glMove(0, 0, i * 0.01) glTurn(-90, 0, 0) glSize(40) glPlane((i * 2654435761) % 0x1000000 * 256 + 128) glPop()
  end
end
