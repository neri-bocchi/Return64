-- title: Alpha test
-- author: Return64
-- Color v2 test shared by the web (test/run.js) and the native test suites: an RGBA cartridge that goes
-- through every blending path (2D shapes, text, images, sprites, custom font with tint, flat and textured
-- 3D triangles with light and fog, lines, billboards, meshes). Everything is static and deterministic:
-- after 30 frames the screen must be byte-identical to test/alpha.png in every software renderer.
--   node cli/r64.js run test/alpha.lua --frames 30 --png test/alpha.png
-- Images: test/alpha/glass.png (16x16, gradient with many alphas) and checker.png (8x8, 3 colors + holes).

local G, C, mesh

function init()
  print(rgb(255, 128, 0), rgb(255, 128, 0, 64), rgb(-5, 300, 1.9, 0.5), rgb(1, 2, 3, 4) == 0x01020304)
  print(WHITE, BLACK, RED, TRANSPARENT, SKY)
  G = image("glass")
  C = image("checker")
  grid(G, 8)
  sprdef(1, 4, "0123 1230 2301 3012", {0xFF000080, 0x00FF00C0, 0x0000FF40, TRANSPARENT})
  sprdef(2, 4, "0.0. .0.0 0.0. .0.0", {0xFFFFFFFF})
  sprdef(3, 2, "01 10", {0xFFFF0080, 0x00FFFFFF})
  -- a mesh with per-triangle RGBA colors (one opaque, one translucent, one invisible)
  mesh = glMkMesh({
    -1, 0, 0,  0, 1, 0,  1, 0, 0,  0xFF4080FF,
    -1, 0, 0,  1, 0, 0,  0, -1, 0, 0x40FF4090,
    0, 1, 0,  1, 1, 0,  1, 0, 0,   0xFFFFFF00,
  })
end

function draw()
  cls(rgb(20, 40, 60))
  -- background stripes to blend over
  for i = 0, 15 do rectf(i * 40, 0, 20, 480, rgb(i * 16, 255 - i * 16, 128)) end
  rectf(0, 250, 640, 230, rgb(30, 30, 50))

  -- 3D first (light and fog), then the 2D layer blends over it
  glCam(0, 2, -7, 0, 0.3, 0)
  glFov(60)
  glLit(true)
  glAmbient(0.3)
  glLight(-0.5, 1, -0.6)
  glFog(5, 14, rgb(60, 60, 100))
  glPush() glMove(-2.5, 0, 0) glTurn(0.4, 0.6, 0) glCube(0xFF8000FF) glPop()
  glPush() glMove(-1.4, 0.3, -1.5) glTurn(0.3, 0.2, 0) glCube(0x00FFFF80) glPop()
  glPush() glMove(-0.2, -0.2, -2) glSphere(0xFFFFFF60) glPop()
  glTexture(G)
  glPush() glMove(1.6, 0.2, 0) glTurn(0.5, 0.8, 0) glSize(1.5) glCube() glPop()
  glTexture(C)
  glTexRepeat(4, 4)
  glPush() glMove(0, -1, 6) glSize(14, 1, 16) glPlane() glPop()
  glTexRepeat(1, 1)
  glPush() glMove(3, 0.5, 3) glTurn(0, 0.7, 0) glSize(1.4) glPyramid() glPop()
  glTexture(G, 3)
  glTriT(-3, 2.5, 1, 0, 0,  -1, 2.5, 1, 1, 0,  -2, 1, 1, 0.5, 1)
  glTexture(nil)
  glTri(-1, 2.2, -0.5,  2, 2.6, 2,  0.5, 0.4, 1,  0xFF000070)
  glLine(-4, -0.5, -1, 4, 1.5, 3, 0xFFFFFF80)
  glLine(-4, 1.5, -1, 4, -0.5, 3, RED)
  glSpr(1, -3, 1.5, 4, 1.2)
  glSpr(3, 3.5, 2, 9, 1.5)
  glTile(G, 2, 0, 2.2, 3, 1)
  glTile(G, 1, 4, 2.5, 11, 2)
  glPush() glMove(2.5, -0.3, -2) glSize(0.8) glMesh(mesh) glPop()
  glPush() glMove(3.6, -0.3, -2.3) glSize(0.8) glMesh(mesh, 0xFFFFFF50) glPop()
  glFog(-1)
  glLit(false)
  glPush() glMove(0, -0.8, -3.5) glSize(0.6) glCube(0x8080FFA0) glPop()

  -- 2D shapes
  rectf(10, 10, 100, 60, 0xFF000080)
  rectf(60, 40, 100, 60, 0x0000FFC0)
  rectf(80, 20, 20, 20, 0xFFFFFF00)          -- invisible
  rect(10, 110, 100, 40, 0xFFFF0060)
  rect(120, 110, 1, 40, 0xFFFFFF80)          -- 1 wide and 1 tall: each pixel once
  rect(125, 110, 40, 1, 0xFFFFFF80)
  line(10, 160, 200, 230, 0xFFFFFF80)
  line(10, 230, 200, 160, 0x00FF00A0)
  circ(260, 60, 40, 0xFFFFFF90)
  circf(260, 60, 25, 0xFF00FF70)
  circf(330, 60, 30, 0x00FFFF40)
  circ(330, 60, 0, 0xFFFFFF80)
  tri(300, 120, 400, 130, 340, 220, 0xFFAA0080)
  for i = 0, 7 do pset(420 + i * 2, 20, rgb(255, 255, 255, i * 36)) end
  print_once()

  -- text
  text("ALPHA TEXT", 420, 30, 0xFFFFFF80)
  text("SOLID", 420, 46, YELLOW, 3)
  text("HIDDEN", 420, 70, TRANSPARENT)
  text("HALF", 520, 70, 0x00000080, 2)

  -- images and sprites
  blit(G, 420, 90, 4)
  blit("glass", 490, 90, 2, true)
  sspr(G, 4, 4, 8, 8, 530, 90, 64, 32)
  tile(G, 4, 600, 90, 2)
  blit(C, 530, 130, 3)
  spr(1, 420, 160, 8)
  spr(2, 460, 160, 8)
  spr(3, 500, 160, 10)

  -- custom font from the glass image (4x4 letters from "A"): its own colors, then tinted
  font(G, 4, 4, 65, 1)
  text("ABCDEFGH", 10, 240, nil, 3)
  text("ABCDEFGH", 10, 256, 0x00FF00C0, 3)
  text("IJKLMNOP", 10, 272, 0xFFFFFF40, 3)
  font()

end

local printed = false
function print_once()
  if printed then return end
  printed = true
  print(pget(5, 5), pget(15, 15), pget(-1, 0), pget(422, 20))
end
