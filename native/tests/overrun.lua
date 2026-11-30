-- goes over the CPU budget: with --strict it is an error at the line of the loop
function update()
  local s = 0
  for i = 1, 100000 do s = s + i end
end
function draw() cls() end
