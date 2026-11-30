-- title: Colors
-- RGBA cartridges (color v2): constants, rgb(), pget, colors that wrap around, alpha blending in 2D,
-- images, sprites, text and 3D, glFog(-1) and the images of tests/colors/ (glass.png has alpha).
-- The output must match tests/colors.expected.
local function hex(v) return math.type(v) == "integer" and string.format("%08X", v) or tostring(v) end
local function px(x, y) return hex(pget(x, y)) end

function init()
  print("constants", hex(BLACK), hex(DBLUE), hex(BLUE), hex(DGREEN), hex(TEAL), hex(GREEN), hex(CYAN))
  print("constants", hex(GRAY), hex(SKY), hex(DRED), hex(PURPLE), hex(BROWN), hex(LGRAY), hex(LIME))
  print("constants", hex(RED), hex(MAGENTA), hex(ORANGE), hex(PINK), hex(YELLOW), hex(CREAM), hex(WHITE), hex(TRANSPARENT))
  print("rgb", hex(rgb(255, 0, 0)), hex(rgb(1, 2, 3)), hex(rgb(300, -5, 12.7, 128)), hex(rgb(0, 0, 0, 0)), hex(rgb()), math.type(rgb(255, 255, 255)))
  -- sprites: a table gives RGBA colors (not a number: transparent); without a table, digit k is the color k
  sprdef(1, 4, "0123", {0xFF000080, 0x00FF00FF, TRANSPARENT})
  sprdef(2, 2, "1f")   -- 0x00000001 and 0x0000000F: almost transparent black
  print("image", imgsize("glass"))
end

local done = false
function draw()
  if done then return end
  done = true
  -- 2D
  cls(RED) print("cls", px(0, 0), px(-1, 0), px(SW, 0))
  cls(0x00FF0000) print("cls ignores alpha", px(0, 0))
  cls(BLACK) rectf(0, 0, 10, 10, 0x0000FF80) print("blue 50% over black", px(5, 5))
  cls(RED) rectf(0, 0, 10, 10, 0x0000FF80) print("blue 50% over red", px(5, 5))
  rectf(0, 0, 10, 10, TRANSPARENT) print("transparent", px(5, 5))
  rectf(0, 0, 10, 10, 0xFFFFFF01) print("almost transparent", px(5, 5))
  rectf(0, 0, 10, 10, 0x000000FE) print("almost opaque", px(5, 5))
  cls(BLACK)
  pset(20, 20, -1) pset(21, 20, 0x1FF0000FF) pset(22, 20, 4278190335.7) pset(23, 20, -65281)
  print("wrap", px(20, 20), px(21, 20), px(22, 20), px(23, 20))
  line(0, 30, 9, 30, 0xFFFFFF80) circf(50, 50, 5, 0x00FF0040) tri(100, 100, 110, 100, 100, 110, 0xFF00FFC0)
  print("line circf tri", px(5, 30), px(50, 50), px(102, 102))
  text("A", 200, 200, 0xFFFFFF40, 1) print("text", px(201, 200), px(200, 200))
  -- sprites and images
  cls(WHITE) spr(2, 0, 2) local w1, w2 = px(0, 2), px(1, 2)
  cls(BLACK) spr(1, 0, 0)
  print("sprdef", px(0, 0), px(1, 0), px(2, 0), px(3, 0), w1, w2)
  -- RGBA, not a number (nil, strings, NaN): the call's default color; +-inf: 0 (transparent)
  if TRANSPARENT then
    cls(BLACK) pset(0, 0) pset(1, 0, "red") pset(2, 0, 0/0) rectf(3, 0, 1, 1, 1/0) text("I", 10, 0)
    print("defaults", px(0, 0), px(1, 0), px(2, 0), px(3, 0), px(11, 0))
  end
  cls(WHITE) blit("glass", 0, 0)
  print("blit", px(0, 0), px(4, 0), px(8, 0), px(12, 0), px(4, 4), px(12, 4))
  -- custom font from the same image: tint keeps the RGB of the color and multiplies the alpha
  cls(BLACK) font("glass", 4, 4, 65)
  text("B", 0, 0) text("B", 10, 0, 0xFF0000FF) text("B", 20, 0, 0xFF000080) text("C", 30, 0, 0xFF000080)
  font()
  print("font", px(0, 0), px(10, 0), px(20, 0), px(30, 0))
  -- 3D: alpha from the color, light and fog only change the RGB
  cls(BLACK) glLit(false) glCam(0, 0, -3, 0, 0, 0)
  glCube(0xFF000080) print("cube 50%", px(320, 240))
  glCube(0x0000FFFF) print("opaque cube behind the translucent one (depth written)", px(320, 240))
  cls(BLACK) glCube(TRANSPARENT) glCube(0x00FF00FF) print("transparent cube writes no depth", px(320, 240))
  cls(BLACK) glFog(0.1, 2, WHITE) glCube(RED) local fogged = pget(320, 240)
  glFog(0.1, 2, -1) cls(BLACK) glCube(RED) print("glFog(-1) turns it off", hex(fogged) ~= px(320, 240), px(320, 240))
  glFog(0.1, 2, -0.5) cls(BLACK) glCube(RED) print("glFog(-0.5) too", px(320, 240))
  glFog(0.1, 2, 0xFFFFFF00) cls(BLACK) glCube(RED) print("fog ignores alpha", hex(fogged) == px(320, 240))
  glFog()
  cls(BLACK) glTexture("glass") glCube() glTexture(nil)
  print("textured cube", px(320, 240))
  glLit(true)
  -- glMkMesh with RGBA colors per triangle and glMesh with a color
  cls(BLACK) glLit(false)
  local m = glMkMesh({-1, -1, 0, -1, 1, 0, 1, 1, 0, 0x00FF0080, -1, -1, 0, 1, 1, 0, 1, -1, 0, 0x00FF0080})
  glMesh(m) print("glMkMesh", px(320, 240))
  glMesh(m, 0xFFFFFFFF) print("glMesh with a color", px(320, 240))
end
