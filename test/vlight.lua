-- title: Vertex light test
-- author: Return64
-- Light per vertex test shared by the web (test/run.js) and the native test suites: glMkMesh with a light table
-- (r, g, b per corner, 0 to 2), untextured and textured, an overbright corner, fog, a brightness of 0.5 in glMesh,
-- a lit mesh that ignores glLight/glAmbient/glSmooth, and meshes with an animated light table (glMkMesh's 4th
-- argument) drawn at brightness 0, 1, 2 and 0.3 (textured). Everything is static:
--   node cli/r64.js run test/vlight.lua --frames 1 --png test/vlight.png
-- Image: test/vlight/checker.png (8x8, 3 colors + holes).

local C, GRID, TEXQ, BRIGHT, ANIM, ANIMT

-- a quad (two triangles) from (x0, y0) to (x1, y1) at depth z, facing the camera (-z)
local function quad(d, uv, lt, x0, y0, x1, y1, z, col, l00, l10, l11, l01)
  for _, v in ipairs({x0, y0, z, x0, y1, z, x1, y1, z, col, x0, y0, z, x1, y1, z, x1, y0, z, col}) do d[#d + 1] = v end
  if uv then for _, v in ipairs({0, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0}) do uv[#uv + 1] = v end end
  for _, l in ipairs({l00, l01, l11, l00, l11, l10}) do for k = 1, 3 do lt[#lt + 1] = l[k] end end
end

function init()
  C = image("checker")
  -- 6 x 4 grid, white, with a light that goes from red (left) to blue (right) and darker at the bottom
  local d, lt = {}, {}
  local function L(i, j) local x, y = i / 6, j / 4 return {(1 - x) * 1.2 * y, 0.3 * y, x * 1.2 * y + 0.1} end
  for i = 0, 5 do
    for j = 0, 3 do
      local x0, y0 = -3 + i * 0.5, -1 + j * 0.5
      quad(d, nil, lt, x0, y0, x0 + 0.5, y0 + 0.5, 0, WHITE, L(i, j), L(i + 1, j), L(i + 1, j + 1), L(i, j + 1))
    end
  end
  GRID = glMkMesh(d, nil, lt)
  -- a textured quad with a warm corner, a cold one, a dark one and an overbright one (2 = double)
  local d2, uv2, lt2 = {}, {}, {}
  quad(d2, uv2, lt2, 0.5, -1, 2.5, 1, 0, WHITE, {1, 0.6, 0.3}, {0.3, 0.6, 1}, {2, 2, 2}, {0.1, 0.1, 0.1})
  TEXQ = glMkMesh(d2, uv2, lt2)
  -- a small grey quad with an overbright yellow light, drawn twice: at brightness 1 and 0.5
  local d3, lt3 = {}, {}
  quad(d3, nil, lt3, 0, 0, 0.8, 0.8, 0, 0x808080FF, {2, 2, 0}, {2, 1.5, 0}, {1, 1, 0}, {1.5, 2, 0.5})
  BRIGHT = glMkMesh(d3, nil, lt3)
  -- steady light (cold, dim) plus an animated warm light that is strong on the left corners and gone on the right
  local d4, uv4, lt4, an4 = {}, {}, {}, {}
  quad(d4, uv4, lt4, 0, 0, 0.8, 0.8, 0, 0xC0C0C0FF, {0.3, 0.3, 0.5}, {0.4, 0.4, 0.6}, {0.2, 0.3, 0.4}, {0.3, 0.3, 0.5})
  quad({}, nil, an4, 0, 0, 0.8, 0.8, 0, 0, {1.2, 0.7, 0.1}, {0, 0, 0}, {0, 0, 0}, {0.9, 0.5, 0})
  ANIM = glMkMesh(d4, nil, lt4, an4)
  ANIMT = glMkMesh(d4, uv4, lt4, an4)
end

function draw()
  cls(rgb(20, 30, 50))
  glCam(0, 0.4, -6, 0, 0, 0)
  glFov(60)
  -- none of these apply to meshes with light per vertex
  glLight(1, -1, 0) glAmbient(0.1) glSmooth(true)
  glMesh(GRID)
  glTexture(C) glTexRepeat(2, 2)
  glMesh(TEXQ)
  glTexture(nil)
  glPush() glMove(-2.8, 1.3, 0) glMesh(BRIGHT) glPop()
  glPush() glMove(-1.8, 1.3, 0) glMesh(BRIGHT, nil, 0.5) glPop()
  -- animated light: off, normal, double; and textured at 0.3
  for i, k in ipairs({0, 1, 2}) do glPush() glMove(-3.6 + i, -2.2, 0) glMesh(ANIM, nil, k) glPop() end
  glTexture(C) glPush() glMove(0.6, -2.2, 0) glMesh(ANIMT, nil, 0.3) glPop() glTexture(nil)
  -- fog: the same grid far behind, half into the fog
  glFog(8, 26, rgb(60, 70, 90))
  glPush() glMove(1, 2.6, 10) glSize(1.5) glMesh(GRID) glPop()
  glFog(0, 0, -1)
  glSmooth(false)
end
