-- title: Include
-- include: sample
print(sample.sum(2, 3))
print(sample.text)
print((sample.newline:gsub("\n", "|")))
print((sample.long:gsub("\n", "|")))
print(sample.odd)
print(sample.idx, sample.after)
local ok, e = pcall(function() error("here") end)
print(e)
