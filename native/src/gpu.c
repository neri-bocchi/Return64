/* Return64 Native - virtual GPU: framebuffer, 2D, sprites, z-buffered triangles, textures and fog.
 * It is the same rasterizer as the web version, ported to C. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include "gpu.h"

#define NEAR 0.05f
/* the rasterizers stay separate functions: inlined into their callers (with -flto) they were ~15% slower */
#define NOINLINE __attribute__((noinline))

static inline uint32_t pack(int r, int g, int b) { return 0xff000000u | ((uint32_t)b << 16) | ((uint32_t)g << 8) | (uint32_t)r; }

/* ================= alpha blending =================
 * s over d. Per channel t = s*a + d*(255 - a) + 128, out = (t + (t >> 8)) >> 8 (exact rounding of /255; the
 * web version uses the same formula). The alpha channel gets a + d_a*(255 - a)/255 with the same rounding
 * (s's alpha lane is computed as 255*a): it stays 255 on the opaque screen and gives premultiplied alpha
 * on the 2D layer of the hardware renderer. Two channels at a time (R and B, G and A): each lane fits in 16 bits. */
static inline uint32_t blend(uint32_t s, uint32_t d) {
  uint32_t a = s >> 24, ia = 255 - a;
  s |= 0xff000000u;
  uint32_t rb = (s & 0x00ff00ffu) * a + (d & 0x00ff00ffu) * ia + 0x00800080u;
  uint32_t ga = ((s >> 8) & 0x00ff00ffu) * a + ((d >> 8) & 0x00ff00ffu) * ia + 0x00800080u;
  rb = ((rb + ((rb >> 8) & 0x00ff00ffu)) >> 8) & 0x00ff00ffu;
  ga = (ga + ((ga >> 8) & 0x00ff00ffu)) & 0xff00ff00u;
  return rb | ga;
}
/* writes a pixel: alpha 255 replaces, 0 leaves it, anything else blends */
static inline void put(uint32_t *p, uint32_t c) {
  uint32_t a = c >> 24;
  if (a == 255) *p = c; else if (a) *p = blend(c, *p);
}

/* ================= 3x5 font ================= */
static int32_t FONT[128];
static void font_init(void) {
  static const char *G[][2] = {
    {" ", "00000"}, {"!", "22202"}, {"\"", "55000"}, {"#", "57575"}, {"$", "36236"}, {"%", "51245"},
    {"&", "25253"}, {"'", "22000"}, {"(", "12221"}, {")", "42224"}, {"*", "05250"}, {"+", "02720"},
    {",", "00024"}, {"-", "00700"}, {".", "00002"}, {"/", "11244"}, {":", "02020"}, {";", "02024"},
    {"<", "12421"}, {"=", "07070"}, {">", "42124"}, {"?", "71302"}, {"@", "25743"}, {"[", "64446"},
    {"\\", "44211"}, {"]", "31113"}, {"^", "25000"}, {"_", "00007"}, {"`", "42000"}, {"{", "32623"},
    {"|", "22222"}, {"}", "62326"}, {"~", "00360"},
    {"0", "75557"}, {"1", "26227"}, {"2", "71747"}, {"3", "71317"}, {"4", "55711"},
    {"5", "74717"}, {"6", "74757"}, {"7", "71122"}, {"8", "75757"}, {"9", "75717"},
    {"A", "25755"}, {"B", "65656"}, {"C", "34443"}, {"D", "65556"}, {"E", "74647"}, {"F", "74644"}, {"G", "34553"},
    {"H", "55755"}, {"I", "72227"}, {"J", "11152"}, {"K", "55655"}, {"L", "44447"}, {"M", "57755"}, {"N", "65555"},
    {"O", "25552"}, {"P", "65644"}, {"Q", "25563"}, {"R", "65655"}, {"S", "34216"}, {"T", "72222"}, {"U", "55557"},
    {"V", "55522"}, {"W", "55775"}, {"X", "55255"}, {"Y", "55222"}, {"Z", "71247"},
  };
  for (int i = 0; i < 128; i++) FONT[i] = -1;
  for (size_t i = 0; i < sizeof G / sizeof G[0]; i++) {
    int bits = 0;
    for (int r = 0; r < 5; r++) bits = (bits << 3) | (G[i][1][r] - '0');
    FONT[(unsigned char)G[i][0][0]] = bits;
  }
  for (int c = 'a'; c <= 'z'; c++) FONT[c] = FONT[c - 32];
}

/* ================= primitive meshes with UV ================= */
typedef struct { float p[5]; } V;          /* x y z u v */
typedef struct { V v[3]; } Tri;
typedef struct { Tri *t; int n, cap; } TriList;
static void tl_add(TriList *l, V a, V b, V c) {
  if (l->n >= l->cap) { l->cap = l->cap ? l->cap * 2 : 64; l->t = realloc(l->t, sizeof(Tri) * l->cap); }
  l->t[l->n].v[0] = a; l->t[l->n].v[1] = b; l->t[l->n].v[2] = c; l->n++;
}
static void tl_quad(TriList *l, V a, V b, V c, V d) { tl_add(l, a, b, c); tl_add(l, a, c, d); }
static V mkv(float x, float y, float z, float u, float v) { V r = {{x, y, z, u, v}}; return r; }
static void normal(const Tri *t, float *n) {
  float ux = t->v[1].p[0] - t->v[0].p[0], uy = t->v[1].p[1] - t->v[0].p[1], uz = t->v[1].p[2] - t->v[0].p[2];
  float vx = t->v[2].p[0] - t->v[0].p[0], vy = t->v[2].p[1] - t->v[0].p[1], vz = t->v[2].p[2] - t->v[0].p[2];
  n[0] = uy * vz - uz * vy; n[1] = uz * vx - ux * vz; n[2] = ux * vy - uy * vx;
}
/* outward normal (convex solids centered on the origin) */
static void convex(TriList *l) {
  int k = 0;
  for (int i = 0; i < l->n; i++) {
    Tri t = l->t[i];
    float n[3]; normal(&t, n);
    if (n[0] * n[0] + n[1] * n[1] + n[2] * n[2] < 1e-12f) continue;
    float cx = t.v[0].p[0] + t.v[1].p[0] + t.v[2].p[0], cy = t.v[0].p[1] + t.v[1].p[1] + t.v[2].p[1], cz = t.v[0].p[2] + t.v[1].p[2] + t.v[2].p[2];
    if (n[0] * cx + n[1] * cy + n[2] * cz < 0) { V tmp = t.v[1]; t.v[1] = t.v[2]; t.v[2] = tmp; }
    l->t[k++] = t;
  }
  l->n = k;
}
static void box_uv(TriList *l) {
  for (int i = 0; i < l->n; i++) {
    float n[3]; normal(&l->t[i], n);
    float ax = fabsf(n[0]), ay = fabsf(n[1]), az = fabsf(n[2]);
    for (int k = 0; k < 3; k++) {
      float *p = l->t[i].v[k].p;
      if (ay >= ax && ay >= az) { p[3] = p[0] + 0.5f; p[4] = n[1] > 0 ? p[2] + 0.5f : 0.5f - p[2]; }
      else if (ax >= az) { p[3] = n[0] > 0 ? p[2] + 0.5f : 0.5f - p[2]; p[4] = 0.5f - p[1]; }
      else { p[3] = n[2] > 0 ? 0.5f - p[0] : p[0] + 0.5f; p[4] = 0.5f - p[1]; }
    }
  }
}
static Mesh to_mesh(TriList *l) {
  Mesh m; m.n = l->n; m.sn = NULL;
  m.t = malloc(sizeof(float) * 9 * l->n); m.uv = malloc(sizeof(float) * 6 * l->n);
  for (int i = 0; i < l->n; i++) for (int k = 0; k < 3; k++) {
    for (int j = 0; j < 3; j++) m.t[i * 9 + k * 3 + j] = l->t[i].v[k].p[j];
    m.uv[i * 6 + k * 2] = l->t[i].v[k].p[3]; m.uv[i * 6 + k * 2 + 1] = l->t[i].v[k].p[4];
  }
  free(l->t);
  return m;
}
static void make_prims(Gpu *g) {
  const float h = 0.5f;
  #define P(x, y, z) mkv((x) * h, (y) * h, (z) * h, 0, 0)
  TriList cube = {0};
  tl_quad(&cube, P(-1, -1, 1), P(1, -1, 1), P(1, 1, 1), P(-1, 1, 1));
  tl_quad(&cube, P(-1, -1, -1), P(-1, 1, -1), P(1, 1, -1), P(1, -1, -1));
  tl_quad(&cube, P(1, -1, -1), P(1, 1, -1), P(1, 1, 1), P(1, -1, 1));
  tl_quad(&cube, P(-1, -1, -1), P(-1, -1, 1), P(-1, 1, 1), P(-1, 1, -1));
  tl_quad(&cube, P(-1, 1, -1), P(-1, 1, 1), P(1, 1, 1), P(1, 1, -1));
  tl_quad(&cube, P(-1, -1, -1), P(1, -1, -1), P(1, -1, 1), P(-1, -1, 1));
  convex(&cube); box_uv(&cube);
  g->prims[PRIM_CUBE] = to_mesh(&cube);

  TriList pyr = {0};
  V B[4] = {P(-1, -1, -1), P(1, -1, -1), P(1, -1, 1), P(-1, -1, 1)};
  for (int i = 0; i < 4; i++) tl_add(&pyr, B[i], B[(i + 1) % 4], mkv(0, h, 0, 0.5f, 0));
  tl_quad(&pyr, B[0], B[1], B[2], B[3]);
  convex(&pyr);
  for (int i = 0; i < pyr.n; i++) {
    float n[3]; normal(&pyr.t[i], n);
    for (int k = 0; k < 3; k++) {
      float *p = pyr.t[i].v[k].p;
      if (n[1] < -0.5f * sqrtf(n[0] * n[0] + n[1] * n[1] + n[2] * n[2])) { p[3] = p[0] + 0.5f; p[4] = 0.5f - p[2]; continue; }
      if (p[1] > 0.4f) { p[3] = 0.5f; p[4] = 0; continue; }
      p[3] = fabsf(n[0]) > fabsf(n[2]) ? (n[0] > 0 ? p[2] + 0.5f : 0.5f - p[2]) : (n[2] > 0 ? 0.5f - p[0] : p[0] + 0.5f);
      p[4] = 1;
    }
  }
  g->prims[PRIM_PYRAMID] = to_mesh(&pyr);

  TriList sph = {0};
  const int RINGS = 6, SEGS = 10;
  for (int r = 0; r < RINGS; r++) for (int s = 0; s < SEGS; s++) {
    V q[4]; int rr[4] = {r, r, r + 1, r + 1}, ss[4] = {s, s + 1, s + 1, s};
    for (int k = 0; k < 4; k++) {
      float th = (float)M_PI * rr[k] / RINGS, ph = 2 * (float)M_PI * ss[k] / SEGS;
      q[k] = mkv(h * sinf(th) * cosf(ph), h * cosf(th), h * sinf(th) * sinf(ph), 1 - (float)ss[k] / SEGS, (float)rr[k] / RINGS);
    }
    if (r == 0) tl_add(&sph, q[0], q[2], q[3]);
    else if (r == RINGS - 1) tl_add(&sph, q[0], q[1], q[2]);
    else tl_quad(&sph, q[0], q[1], q[2], q[3]);
  }
  convex(&sph);
  g->prims[PRIM_SPHERE] = to_mesh(&sph);

  TriList cyl = {0};
  const int CS = 12;
  for (int s = 0; s < CS; s++) {
    float a0 = 2 * (float)M_PI * s / CS, a1 = 2 * (float)M_PI * (s + 1) / CS;
    float u0 = 1 - (float)s / CS, u1 = 1 - (float)(s + 1) / CS;
    float x0 = h * cosf(a0), z0 = h * sinf(a0), x1 = h * cosf(a1), z1 = h * sinf(a1);
    tl_quad(&cyl, mkv(x0, -h, z0, u0, 1), mkv(x1, -h, z1, u1, 1), mkv(x1, h, z1, u1, 0), mkv(x0, h, z0, u0, 0));
    tl_add(&cyl, mkv(0, h, 0, 0.5f, 0.5f), mkv(x0, h, z0, x0 + 0.5f, z0 + 0.5f), mkv(x1, h, z1, x1 + 0.5f, z1 + 0.5f));
    tl_add(&cyl, mkv(0, -h, 0, 0.5f, 0.5f), mkv(x1, -h, z1, x1 + 0.5f, 0.5f - z1), mkv(x0, -h, z0, x0 + 0.5f, 0.5f - z0));
  }
  convex(&cyl);
  g->prims[PRIM_CYL] = to_mesh(&cyl);

  TriList pl = {0};   /* plane: normal +Y, single-sided */
  tl_add(&pl, mkv(-h, 0, -h, 0, 0), mkv(-h, 0, h, 0, 1), mkv(h, 0, h, 1, 1));
  tl_add(&pl, mkv(-h, 0, -h, 0, 0), mkv(h, 0, h, 1, 1), mkv(h, 0, -h, 1, 0));
  g->prims[PRIM_PLANE] = to_mesh(&pl);
  #undef P
}

/* ================= state ================= */
void gpu_init(Gpu *g, int w, int h) {
  memset(g, 0, sizeof *g);
  if (FONT[0] == 0 && FONT[65] == 0) font_init();
  g->w = w; g->h = h;
  g->fb = calloc((size_t)w * h, 4);
  g->zb = calloc((size_t)w * h, sizeof(float));
  for (int i = 0; i < 64; i++) g->pal32[i] = pal_px(i);
  make_prims(g);
  for (int b = 0; b < GPU_BANDS; b++) { g->band_x0[b] = w; g->band_x1[b] = -1; }
  gpu_reset(g);
}
void gpu_free(Gpu *g) {
  free(g->fb); free(g->zb);
  for (int i = 0; i < PRIM_COUNT; i++) { free(g->prims[i].t); free(g->prims[i].uv); free(g->prims[i].sn); }
  for (int i = 0; i < MAX_IMAGES; i++) free(g->img_idx[i]);
}
void gpu_reset(Gpu *g) {
  gpu_ident(g);
  g->msp = 0; g->ambient = 0.35f; g->lighting = 1; g->culling = 1; g->smooth = 0;
  gpu_light(g, -0.5f, 1, -0.6f);
  g->fog_on = 0;
  gpu_fov(g, 60);
  gpu_cam(g, 0, 2, -6, 0, 0, 0);
  g->tex_on = 0;
  for (int i = 0; i < g->nimages; i++) { g->images[i].cw = g->images[i].w; g->images[i].ch = g->images[i].h; }
}
uint8_t *gpu_palette_index(const uint32_t *px, size_t n) {
  uint8_t *idx = malloc(n ? n : 1);
  for (size_t i = 0; i < n; i++) {
    uint32_t v = px[i];
    if (!v) { idx[i] = TRANSPARENT; continue; }
    int p = px_pal(v);
    if ((v >> 24) != 255 || pal_px(p) != v) { free(idx); return NULL; }
    idx[i] = (uint8_t)p;
  }
  return idx;
}
void gpu_set_images(Gpu *g, const Image *imgs, int n) {
  g->nimages = n;
  for (int i = 0; i < n; i++) {
    g->images[i].w = g->images[i].cw = imgs[i].w; g->images[i].h = g->images[i].ch = imgs[i].h; g->images[i].px = imgs[i].px;
    free(g->img_idx[i]);
    g->images[i].idx = g->img_idx[i] = gpu_palette_index(imgs[i].px, (size_t)imgs[i].w * imgs[i].h);
  }
}
int gpu_default_scale(const Gpu *g) { int k = (int)lroundf(g->h / 300.0f); return k < 1 ? 1 : k; }

/* ================= 2D ================= */
/* with a hardware renderer: records the area a 2D drawing touches, to upload and clear only that */
static void dirty(Gpu *g, float xa, float ya, float xb, float yb) {
  g->dirty2d = 1;
  if (!g->hw) return;
  if (!(xa <= xb)) { float t = xa; xa = xb; xb = t; }
  if (!(ya <= yb)) { float t = ya; ya = yb; yb = t; }
  if (!(xa >= 0)) xa = 0;
  if (!(ya >= 0)) ya = 0;
  if (!(xb <= g->w - 1)) xb = (float)(g->w - 1);
  if (!(yb <= g->h - 1)) yb = (float)(g->h - 1);
  if (!(xa <= xb && ya <= yb)) return;
  int x0 = (int)floorf(xa), x1 = (int)ceilf(xb), b0 = gpu_band((int)floorf(ya)), b1 = gpu_band((int)ceilf(yb));
  for (int b = b0; b <= b1; b++) {
    if (x0 < g->band_x0[b]) g->band_x0[b] = x0;
    if (x1 > g->band_x1[b]) g->band_x1[b] = x1;
  }
}
void gpu_clear_dirty(Gpu *g) {
  for (int b = 0; b < GPU_BANDS; b++) {
    if (g->band_x1[b] >= g->band_x0[b]) {
      int y0 = b * GPU_BAND, y1 = b == GPU_BANDS - 1 ? g->h : y0 + GPU_BAND, x0 = g->band_x0[b], n = g->band_x1[b] - x0 + 1;
      if (y1 > g->h) y1 = g->h;
      for (int y = y0; y < y1; y++) memset(g->fb + (size_t)y * g->w + x0, 0, (size_t)n * 4);
    }
    g->band_x0[b] = g->w; g->band_x1[b] = -1;
  }
  g->dirty2d = 0;
}
void gpu_cls(Gpu *g, uint32_t c) {
  g->tris = 0;
  c |= 0xff000000u;
  if (g->hw) {
    g->hw->cls(g, c);
    gpu_clear_dirty(g);
    return;
  }
  uint32_t v = c; size_t n = (size_t)g->w * g->h;
  for (size_t i = 0; i < n; i++) g->fb[i] = v;
  memset(g->zb, 0, n * sizeof(float));
  g->tris = 0;
}
void gpu_pset(Gpu *g, float x, float y, uint32_t c) {
  dirty(g, x, y, x, y);
  int ix = (int)floorf(x), iy = (int)floorf(y);
  if (ix >= 0 && iy >= 0 && ix < g->w && iy < g->h) put(&g->fb[iy * g->w + ix], c);
}
uint32_t gpu_pget(Gpu *g, float x, float y) {
  int ix = (int)floorf(x), iy = (int)floorf(y);
  if (ix < 0 || iy < 0 || ix >= g->w || iy >= g->h) return 0;
  if (g->hw) { if (g->dirty2d) g->hw->flush2d(g); return g->hw->pget(g, ix, iy) | 0xff000000u; }
  return g->fb[iy * g->w + ix] | 0xff000000u;
}
static void hspan(Gpu *g, int x0, int x1, int y, uint32_t c) {
  if (y < 0 || y >= g->h) return;
  if (x0 > x1) { int t = x0; x0 = x1; x1 = t; }
  if (x0 < 0) x0 = 0;
  if (x1 >= g->w) x1 = g->w - 1;
  uint32_t *p = g->fb + y * g->w, a = c >> 24;
  if (a == 255) for (int x = x0; x <= x1; x++) p[x] = c;
  else if (a) for (int x = x0; x <= x1; x++) p[x] = blend(c, p[x]);
}
void gpu_line(Gpu *g, float x0, float y0, float x1, float y1, uint32_t c) {
  dirty(g, x0, y0, x1, y1);
  float W = g->w - 0.001f, H = g->h - 0.001f, t0 = 0, t1 = 1, dx = x1 - x0, dy = y1 - y0;
  float P[4] = {-dx, dx, -dy, dy}, Q[4] = {x0, W - x0, y0, H - y0};
  for (int i = 0; i < 4; i++) {
    if (P[i] == 0) { if (Q[i] < 0) return; continue; }
    float r = Q[i] / P[i];
    if (P[i] < 0) { if (r > t1) return; if (r > t0) t0 = r; } else { if (r < t0) return; if (r < t1) t1 = r; }
  }
  int ax = (int)floorf(x0 + dx * t0), ay = (int)floorf(y0 + dy * t0), bx = (int)floorf(x0 + dx * t1), by = (int)floorf(y0 + dy * t1);
  uint32_t cc = c;
  int sx = ax < bx ? 1 : -1, sy = ay < by ? 1 : -1, ddx = abs(bx - ax), ddy = -abs(by - ay), err = ddx + ddy;
  for (int guard = 0; guard < 4096; guard++) {
    if (ax >= 0 && ay >= 0 && ax < g->w && ay < g->h) put(&g->fb[ay * g->w + ax], cc);
    if (ax == bx && ay == by) break;
    int e2 = 2 * err;
    if (e2 >= ddy) { err += ddy; ax += sx; }
    if (e2 <= ddx) { err += ddx; ay += sy; }
  }
}
/* Translucent shapes blend each of their pixels once: where the opaque algorithm draws a pixel twice (the
 * spans of a filled circle, the points where the octants of a circle meet, a rectangle 1 pixel wide or high)
 * the copy is skipped. Opaque shapes are drawn exactly as before. */
void gpu_rect(Gpu *g, float fx, float fy, float fw, float fh, uint32_t c, int fill) {
  dirty(g, fx, fy, fx + fw, fy + fh);
  int x = (int)floorf(fx), y = (int)floorf(fy), w = (int)floorf(fw), h = (int)floorf(fh);
  if (w <= 0 || h <= 0) return;
  uint32_t cc = c;
  int once = (c >> 24) != 255;
  if (fill) { for (int yy = y; yy < y + h; yy++) hspan(g, x, x + w - 1, yy, cc); return; }
  hspan(g, x, x + w - 1, y, cc);
  if (!(once && h == 1)) hspan(g, x, x + w - 1, y + h - 1, cc);
  for (int yy = y + 1; yy < y + h - 1; yy++) {
    if (yy < 0 || yy >= g->h) continue;
    if (x >= 0 && x < g->w) put(&g->fb[yy * g->w + x], cc);
    int xr = x + w - 1;
    if (xr >= 0 && xr < g->w && !(once && w == 1)) put(&g->fb[yy * g->w + xr], cc);
  }
}
void gpu_circ(Gpu *g, float fcx, float fcy, float fr, uint32_t c, int fill) {
  dirty(g, fcx - fabsf(fr) - 1, fcy - fabsf(fr) - 1, fcx + fabsf(fr) + 1, fcy + fabsf(fr) + 1);
  int cx = (int)floorf(fcx), cy = (int)floorf(fcy), r = (int)floorf(fabsf(fr));
  if (r > 4096) r = 4096;
  uint32_t cc = c;
  int x = r, y = 0, d = 1 - r;
  if ((c >> 24) != 255) {
    if (!(c >> 24)) return;
    if (fill) {
      /* each row once, with the widest span the opaque algorithm draws on it (they are all centered) */
      static int half[4097];
      for (int i = 0; i <= r; i++) half[i] = -1;
      while (x >= y) {
        if (x > half[y]) half[y] = x;
        if (y > half[x]) half[x] = y;
        y++;
        if (d < 0) d += 2 * y + 1; else { x--; d += 2 * (y - x) + 1; }
      }
      for (int i = 0; i <= r; i++) {
        if (half[i] < 0) continue;
        hspan(g, cx - half[i], cx + half[i], cy + i, cc);
        if (i) hspan(g, cx - half[i], cx + half[i], cy - i, cc);
      }
      return;
    }
    while (x >= y) {     /* the 8 points of the step, skipping the repeated ones */
      int P[8][2] = {{cx + x, cy + y}, {cx - x, cy + y}, {cx + x, cy - y}, {cx - x, cy - y},
                     {cx + y, cy + x}, {cx - y, cy + x}, {cx + y, cy - x}, {cx - y, cy - x}};
      for (int i = 0; i < 8; i++) {
        int qx = P[i][0], qy = P[i][1], dup = 0;
        for (int j = 0; j < i && !dup; j++) dup = P[j][0] == qx && P[j][1] == qy;
        if (!dup && qx >= 0 && qy >= 0 && qx < g->w && qy < g->h) put(&g->fb[qy * g->w + qx], cc);
      }
      y++;
      if (d < 0) d += 2 * y + 1; else { x--; d += 2 * (y - x) + 1; }
    }
    return;
  }
  #define PL(px, py) do { int qx = (px), qy = (py); if (qx >= 0 && qy >= 0 && qx < g->w && qy < g->h) g->fb[qy * g->w + qx] = cc; } while (0)
  while (x >= y) {
    if (fill) { hspan(g, cx - x, cx + x, cy + y, cc); hspan(g, cx - x, cx + x, cy - y, cc); hspan(g, cx - y, cx + y, cy + x, cc); hspan(g, cx - y, cx + y, cy - x, cc); }
    else { PL(cx + x, cy + y); PL(cx - x, cy + y); PL(cx + x, cy - y); PL(cx - x, cy - y); PL(cx + y, cy + x); PL(cx - y, cy + x); PL(cx + y, cy - x); PL(cx - y, cy - x); }
    y++;
    if (d < 0) d += 2 * y + 1; else { x--; d += 2 * (y - x) + 1; }
  }
  #undef PL
}

/* ================= light and fog of texels =================
 * The same per-channel formula as flat triangles, (int)(r*k + (fog - r*k)*ft), for each texel value; alpha is
 * kept. A small cache per triangle (64 entries keyed by the texel) avoids recomputing repeated texels. */
static void lit_begin(Gpu *g, float k, float ft) {
  /* the cache stays valid while light, fog amount and fog color are the same (walls facing the same way) */
  uint32_t fog = (uint32_t)g->fog_r | ((uint32_t)g->fog_g << 8) | ((uint32_t)g->fog_b << 16);
  if (k == g->lit_k && ft == g->lit_ft && fog == g->lit_fog) return;
  g->lit_k = k; g->lit_ft = ft; g->lit_fog = fog;
  memset(g->lit_key, 0, sizeof g->lit_key);      /* key 0 (transparent) is never looked up: empty */
}
NOINLINE static uint32_t lit_miss(Gpu *g, uint32_t t, unsigned h) {
  float k = g->lit_k, ft = g->lit_ft;
  float r = (float)(t & 255) * k, gg = (float)((t >> 8) & 255) * k, b = (float)((t >> 16) & 255) * k;
  uint32_t v = (pack((int)(r + (g->fog_r - r) * ft), (int)(gg + (g->fog_g - gg) * ft), (int)(b + (g->fog_b - b) * ft)) & 0xffffffu) | (t & 0xff000000u);
  g->lit_key[h] = t; g->lit_val[h] = v;
  return v;
}
static inline uint32_t lit_texel(Gpu *g, uint32_t t) {
  unsigned h = (t * 0x9E3779B1u) >> 26;
  return g->lit_key[h] == t ? g->lit_val[h] : lit_miss(g, t, h);
}

/* ================= rasterizers ================= */
NOINLINE static void raster(Gpu *g, float x0, float y0, float w0, float x1, float y1, float w1, float x2, float y2, float w2, uint32_t c, int noz) {
  float t;
  if (!(c >> 24)) return;                 /* alpha 0: nothing is written (neither color nor depth) */
  const int opaque = (c >> 24) == 255;
  #define SW3(a, b) do { t = a; a = b; b = t; } while (0)
  if (y1 < y0) { SW3(x0, x1); SW3(y0, y1); SW3(w0, w1); }
  if (y2 < y0) { SW3(x0, x2); SW3(y0, y2); SW3(w0, w2); }
  if (y2 < y1) { SW3(x1, x2); SW3(y1, y2); SW3(w1, w2); }
  const int W = g->w, H = g->h;
  if (y2 < 0 || y0 >= H) return;
  float dy02 = y2 - y0;
  if (!(dy02 > 0)) return;
  int ys = (int)ceilf(y0 - 0.5f), ye = (int)ceilf(y2 - 0.5f);
  if (ys < 0) ys = 0;
  if (ye > H) ye = H;
  float dy01 = y1 - y0, dy12 = y2 - y1;
  for (int y = ys; y < ye; y++) {
    float yc = y + 0.5f, ta = (yc - y0) / dy02;
    float xa = x0 + (x2 - x0) * ta, wa = w0 + (w2 - w0) * ta, xb, wb;
    if (yc < y1) { float s = dy01 > 0 ? (yc - y0) / dy01 : 0; xb = x0 + (x1 - x0) * s; wb = w0 + (w1 - w0) * s; }
    else { float s = dy12 > 0 ? (yc - y1) / dy12 : 1; xb = x1 + (x2 - x1) * s; wb = w1 + (w2 - w1) * s; }
    if (xa > xb) { SW3(xa, xb); SW3(wa, wb); }
    int xs = (int)ceilf(xa - 0.5f), xe = (int)ceilf(xb - 0.5f);
    if (xs < 0) xs = 0;
    if (xe > W) xe = W;
    if (xs >= xe) continue;
    uint32_t *fb = g->fb + y * W; float *zb = g->zb + y * W;
    if (noz) {
      if (opaque) for (int x = xs; x < xe; x++) fb[x] = c;
      else for (int x = xs; x < xe; x++) fb[x] = blend(c, fb[x]);
      continue;
    }
    float span = xb - xa, dw = span > 0 ? (wb - wa) / span : 0, w = wa + (xs + 0.5f - xa) * dw;
    if (opaque) { for (int x = xs; x < xe; x++, w += dw) if (w > zb[x]) { zb[x] = w; fb[x] = c; } }
    else for (int x = xs; x < xe; x++, w += dw) if (w > zb[x]) { zb[x] = w; fb[x] = blend(c, fb[x]); }
  }
}

/* Textured: each vertex x, y, w (=1/z), u*w, v*w. Perspective-correct every 16 pixels. */
NOINLINE static void raster_tex(Gpu *g, float x0, float y0, float w0, float s0, float t0, float x1, float y1, float w1, float s1, float t1,
                       float x2, float y2, float w2, float s2, float t2) {
  float t;
  if (y1 < y0) { SW3(x0, x1); SW3(y0, y1); SW3(w0, w1); SW3(s0, s1); SW3(t0, t1); }
  if (y2 < y0) { SW3(x0, x2); SW3(y0, y2); SW3(w0, w2); SW3(s0, s2); SW3(t0, t2); }
  if (y2 < y1) { SW3(x1, x2); SW3(y1, y2); SW3(w1, w2); SW3(s1, s2); SW3(t1, t2); }
  const int W = g->w, H = g->h;
  if (y2 < 0 || y0 >= H) return;
  float dy02 = y2 - y0;
  if (!(dy02 > 0)) return;
  const GpuImage *im = g->tex;
  const uint32_t *px = im->px;
  const uint8_t *ix = im->idx;            /* palette image: the 64-color table of the triangle (textable) */
  const uint32_t *tbl = g->textable;
  const int iw = im->w, rx = g->trx, ry = g->try_, rw = g->trw, rh = g->trh, pow2 = g->tpow2, mw = rw - 1, mh = rh - 1;
  /* other images: light and fog of the triangle none (texels as they are) or per texel value (cached) */
  const int lit = !(g->lit_k == 1.0f && g->lit_ft == 0.0f);
  uint32_t last_t = 0, last_v = 0;        /* the last texel lit (0 is transparent: never looked up) */
  int ys = (int)ceilf(y0 - 0.5f), ye = (int)ceilf(y2 - 0.5f);
  if (ys < 0) ys = 0;
  if (ye > H) ye = H;
  float dy01 = y1 - y0, dy12 = y2 - y1;
  for (int y = ys; y < ye; y++) {
    float yc = y + 0.5f, ta = (yc - y0) / dy02;
    float xa = x0 + (x2 - x0) * ta, wa = w0 + (w2 - w0) * ta, sa = s0 + (s2 - s0) * ta, qa = t0 + (t2 - t0) * ta, xb, wb, sb, qb;
    if (yc < y1) { float k = dy01 > 0 ? (yc - y0) / dy01 : 0; xb = x0 + (x1 - x0) * k; wb = w0 + (w1 - w0) * k; sb = s0 + (s1 - s0) * k; qb = t0 + (t1 - t0) * k; }
    else { float k = dy12 > 0 ? (yc - y1) / dy12 : 1; xb = x1 + (x2 - x1) * k; wb = w1 + (w2 - w1) * k; sb = s1 + (s2 - s1) * k; qb = t1 + (t2 - t1) * k; }
    if (xa > xb) { SW3(xa, xb); SW3(wa, wb); SW3(sa, sb); SW3(qa, qb); }
    int xs = (int)ceilf(xa - 0.5f), xe = (int)ceilf(xb - 0.5f);
    if (xs < 0) xs = 0;
    if (xe > W) xe = W;
    if (xs >= xe) continue;
    float span = xb - xa, inv = span > 0 ? 1 / span : 0;
    float dw = (wb - wa) * inv, ds = (sb - sa) * inv, dq = (qb - qa) * inv, off = xs + 0.5f - xa;
    float w = wa + off * dw, ss = sa + off * ds, tt = qa + off * dq;
    uint32_t *fb = g->fb + y * W; float *zb = g->zb + y * W;
    float u0 = ss / w, v0 = tt / w;
    for (int x = xs; x < xe;) {
      int n = xe - x < 16 ? xe - x : 16;
      float w1n = w + dw * n, s1n = ss + ds * n, t1n = tt + dq * n, u1 = s1n / w1n, v1 = t1n / w1n;
      float du = (u1 - u0) / n, dv = (v1 - v0) / n, u = u0, v = v0, ww = w;
      if (ix) for (int e = x + n; x < e; x++, u += du, v += dv, ww += dw) {
        if (ww > zb[x]) {
          int tu = (int)floorf(u), tv = (int)floorf(v);
          if (pow2) { tu &= mw; tv &= mh; } else { tu %= rw; if (tu < 0) tu += rw; tv %= rh; if (tv < 0) tv += rh; }
          uint8_t c = ix[(ry + tv) * iw + rx + tu];
          if (c != TRANSPARENT) { zb[x] = ww; fb[x] = tbl[c & 63]; }
        }
      }
      else for (int e = x + n; x < e; x++, u += du, v += dv, ww += dw) {
        if (ww > zb[x]) {
          int tu = (int)floorf(u), tv = (int)floorf(v);
          if (pow2) { tu &= mw; tv &= mh; } else { tu %= rw; if (tu < 0) tu += rw; tv %= rh; if (tv < 0) tv += rh; }
          uint32_t c = px[(ry + tv) * iw + rx + tu];
          if (!(c >> 24)) continue;      /* alpha 0: neither color nor depth */
          if (lit) { if (c != last_t) { last_t = c; last_v = lit_texel(g, c); } c = last_v; }
          zb[x] = ww;
          fb[x] = (c >> 24) == 255 ? c : blend(c, fb[x]);
        }
      }
      w = w1n; ss = s1n; tt = t1n; u0 = u1; v0 = v1;
    }
  }
}
/* ================= Gouraud (glSmooth) =================
 * The light k of each vertex is interpolated across the triangle and each pixel gets the same formula as the
 * flat triangles with its own k: (int)(r*k + (fog - r*k)*ft). Untextured: k linear on the screen. */
NOINLINE static void raster_smooth(Gpu *g, float x0, float y0, float w0, float k0, float x1, float y1, float w1, float k1,
                                   float x2, float y2, float w2, float k2, uint32_t c, float ft) {
  float t;
  if (!(c >> 24)) return;
  const int opaque = (c >> 24) == 255;
  if (y1 < y0) { SW3(x0, x1); SW3(y0, y1); SW3(w0, w1); SW3(k0, k1); }
  if (y2 < y0) { SW3(x0, x2); SW3(y0, y2); SW3(w0, w2); SW3(k0, k2); }
  if (y2 < y1) { SW3(x1, x2); SW3(y1, y2); SW3(w1, w2); SW3(k1, k2); }
  const int W = g->w, H = g->h;
  if (y2 < 0 || y0 >= H) return;
  float dy02 = y2 - y0;
  if (!(dy02 > 0)) return;
  const float cr = (float)(c & 255), cg = (float)((c >> 8) & 255), cb = (float)((c >> 16) & 255);
  const float fr = (float)g->fog_r, fg = (float)g->fog_g, fb_ = (float)g->fog_b;
  const uint32_t ca = c & 0xff000000u;
  int ys = (int)ceilf(y0 - 0.5f), ye = (int)ceilf(y2 - 0.5f);
  if (ys < 0) ys = 0;
  if (ye > H) ye = H;
  float dy01 = y1 - y0, dy12 = y2 - y1;
  for (int y = ys; y < ye; y++) {
    float yc = y + 0.5f, ta = (yc - y0) / dy02;
    float xa = x0 + (x2 - x0) * ta, wa = w0 + (w2 - w0) * ta, ka = k0 + (k2 - k0) * ta, xb, wb, kb;
    if (yc < y1) { float q = dy01 > 0 ? (yc - y0) / dy01 : 0; xb = x0 + (x1 - x0) * q; wb = w0 + (w1 - w0) * q; kb = k0 + (k1 - k0) * q; }
    else { float q = dy12 > 0 ? (yc - y1) / dy12 : 1; xb = x1 + (x2 - x1) * q; wb = w1 + (w2 - w1) * q; kb = k1 + (k2 - k1) * q; }
    if (xa > xb) { SW3(xa, xb); SW3(wa, wb); SW3(ka, kb); }
    int xs = (int)ceilf(xa - 0.5f), xe = (int)ceilf(xb - 0.5f);
    if (xs < 0) xs = 0;
    if (xe > W) xe = W;
    if (xs >= xe) continue;
    uint32_t *fb = g->fb + y * W; float *zb = g->zb + y * W;
    float span = xb - xa, dw = span > 0 ? (wb - wa) / span : 0, dk = span > 0 ? (kb - ka) / span : 0;
    float off = xs + 0.5f - xa, w = wa + off * dw, k = ka + off * dk;
    for (int x = xs; x < xe; x++, w += dw, k += dk) {
      if (!(w > zb[x])) continue;
      float r = cr * k, gg = cg * k, b = cb * k;
      uint32_t p = (pack((int)(r + (fr - r) * ft), (int)(gg + (fg - gg) * ft), (int)(b + (fb_ - b) * ft)) & 0xffffffu) | ca;
      zb[x] = w;
      fb[x] = opaque ? p : blend(p, fb[x]);
    }
  }
}

/* Textured Gouraud: each vertex x, y, w, u*w, v*w, k*w; k is perspective-correct like u and v (every 16 pixels) */
NOINLINE static void raster_tex_smooth(Gpu *g, const float *A, const float *B, const float *C, float ft) {
  float t;
  float x0 = A[0], y0 = A[1], w0 = A[2], s0 = A[3], t0 = A[4], k0 = A[5];
  float x1 = B[0], y1 = B[1], w1 = B[2], s1 = B[3], t1 = B[4], k1 = B[5];
  float x2 = C[0], y2 = C[1], w2 = C[2], s2 = C[3], t2 = C[4], k2 = C[5];
  if (y1 < y0) { SW3(x0, x1); SW3(y0, y1); SW3(w0, w1); SW3(s0, s1); SW3(t0, t1); SW3(k0, k1); }
  if (y2 < y0) { SW3(x0, x2); SW3(y0, y2); SW3(w0, w2); SW3(s0, s2); SW3(t0, t2); SW3(k0, k2); }
  if (y2 < y1) { SW3(x1, x2); SW3(y1, y2); SW3(w1, w2); SW3(s1, s2); SW3(t1, t2); SW3(k1, k2); }
  const int W = g->w, H = g->h;
  if (y2 < 0 || y0 >= H) return;
  float dy02 = y2 - y0;
  if (!(dy02 > 0)) return;
  const GpuImage *im = g->tex;
  const uint32_t *px = im->px;
  const int iw = im->w, rx = g->trx, ry = g->try_, rw = g->trw, rh = g->trh, pow2 = g->tpow2, mw = rw - 1, mh = rh - 1;
  const float fr = (float)g->fog_r, fg = (float)g->fog_g, fb_ = (float)g->fog_b;
  int ys = (int)ceilf(y0 - 0.5f), ye = (int)ceilf(y2 - 0.5f);
  if (ys < 0) ys = 0;
  if (ye > H) ye = H;
  float dy01 = y1 - y0, dy12 = y2 - y1;
  for (int y = ys; y < ye; y++) {
    float yc = y + 0.5f, ta = (yc - y0) / dy02;
    float xa = x0 + (x2 - x0) * ta, wa = w0 + (w2 - w0) * ta, sa = s0 + (s2 - s0) * ta, qa = t0 + (t2 - t0) * ta, ka = k0 + (k2 - k0) * ta;
    float xb, wb, sb, qb, kb;
    if (yc < y1) { float q = dy01 > 0 ? (yc - y0) / dy01 : 0; xb = x0 + (x1 - x0) * q; wb = w0 + (w1 - w0) * q; sb = s0 + (s1 - s0) * q; qb = t0 + (t1 - t0) * q; kb = k0 + (k1 - k0) * q; }
    else { float q = dy12 > 0 ? (yc - y1) / dy12 : 1; xb = x1 + (x2 - x1) * q; wb = w1 + (w2 - w1) * q; sb = s1 + (s2 - s1) * q; qb = t1 + (t2 - t1) * q; kb = k1 + (k2 - k1) * q; }
    if (xa > xb) { SW3(xa, xb); SW3(wa, wb); SW3(sa, sb); SW3(qa, qb); SW3(ka, kb); }
    int xs = (int)ceilf(xa - 0.5f), xe = (int)ceilf(xb - 0.5f);
    if (xs < 0) xs = 0;
    if (xe > W) xe = W;
    if (xs >= xe) continue;
    float span = xb - xa, inv = span > 0 ? 1 / span : 0;
    float dw = (wb - wa) * inv, ds = (sb - sa) * inv, dq = (qb - qa) * inv, dkq = (kb - ka) * inv, off = xs + 0.5f - xa;
    float w = wa + off * dw, ss = sa + off * ds, tt = qa + off * dq, kk = ka + off * dkq;
    uint32_t *fb = g->fb + y * W; float *zb = g->zb + y * W;
    float u0 = ss / w, v0 = tt / w, l0 = kk / w;
    for (int x = xs; x < xe;) {
      int n = xe - x < 16 ? xe - x : 16;
      float w1n = w + dw * n, s1n = ss + ds * n, t1n = tt + dq * n, k1n = kk + dkq * n;
      float u1 = s1n / w1n, v1 = t1n / w1n, l1 = k1n / w1n;
      float du = (u1 - u0) / n, dv = (v1 - v0) / n, dl = (l1 - l0) / n, u = u0, v = v0, l = l0, ww = w;
      for (int e = x + n; x < e; x++, u += du, v += dv, l += dl, ww += dw) {
        if (!(ww > zb[x])) continue;
        int tu = (int)floorf(u), tv = (int)floorf(v);
        if (pow2) { tu &= mw; tv &= mh; } else { tu %= rw; if (tu < 0) tu += rw; tv %= rh; if (tv < 0) tv += rh; }
        uint32_t c = px[(ry + tv) * iw + rx + tu];
        if (!(c >> 24)) continue;        /* alpha 0: neither color nor depth */
        float r = (float)(c & 255) * l, gg = (float)((c >> 8) & 255) * l, b = (float)((c >> 16) & 255) * l;
        c = (pack((int)(r + (fr - r) * ft), (int)(gg + (fg - gg) * ft), (int)(b + (fb_ - b) * ft)) & 0xffffffu) | (c & 0xff000000u);
        zb[x] = ww;
        fb[x] = (c >> 24) == 255 ? c : blend(c, fb[x]);
      }
      w = w1n; ss = s1n; tt = t1n; kk = k1n; u0 = u1; v0 = v1; l0 = l1;
    }
  }
}
/* ================= vertex light (glMkMesh with a light table) =================
 * Like Gouraud but with three lights (r, g, b) that may go up to 2 (each channel is clamped to 255 before the fog):
 * per channel v = min(255, base * l); (int)(v + (fog - v) * ft). Untextured: the lights linear on the screen.
 * Each vertex: x, y, w, lr, lg, lb */
NOINLINE static void raster_vlit(Gpu *g, const float *A, const float *B, const float *C, uint32_t c, float ft) {
  float t;
  if (!(c >> 24)) return;
  const int opaque = (c >> 24) == 255;
  float x0 = A[0], y0 = A[1], w0 = A[2], r0 = A[3], g0 = A[4], b0 = A[5];
  float x1 = B[0], y1 = B[1], w1 = B[2], r1 = B[3], g1 = B[4], b1 = B[5];
  float x2 = C[0], y2 = C[1], w2 = C[2], r2 = C[3], g2 = C[4], b2 = C[5];
  if (y1 < y0) { SW3(x0, x1); SW3(y0, y1); SW3(w0, w1); SW3(r0, r1); SW3(g0, g1); SW3(b0, b1); }
  if (y2 < y0) { SW3(x0, x2); SW3(y0, y2); SW3(w0, w2); SW3(r0, r2); SW3(g0, g2); SW3(b0, b2); }
  if (y2 < y1) { SW3(x1, x2); SW3(y1, y2); SW3(w1, w2); SW3(r1, r2); SW3(g1, g2); SW3(b1, b2); }
  const int W = g->w, H = g->h;
  if (y2 < 0 || y0 >= H) return;
  float dy02 = y2 - y0;
  if (!(dy02 > 0)) return;
  const float cr = (float)(c & 255), cg = (float)((c >> 8) & 255), cb = (float)((c >> 16) & 255);
  const float fr = (float)g->fog_r, fg = (float)g->fog_g, fb_ = (float)g->fog_b;
  const uint32_t ca = c & 0xff000000u;
  int ys = (int)ceilf(y0 - 0.5f), ye = (int)ceilf(y2 - 0.5f);
  if (ys < 0) ys = 0;
  if (ye > H) ye = H;
  float dy01 = y1 - y0, dy12 = y2 - y1;
  for (int y = ys; y < ye; y++) {
    float yc = y + 0.5f, ta = (yc - y0) / dy02;
    float xa = x0 + (x2 - x0) * ta, wa = w0 + (w2 - w0) * ta, ra = r0 + (r2 - r0) * ta, ga = g0 + (g2 - g0) * ta, ba = b0 + (b2 - b0) * ta;
    float xb, wb, rb, gb, bb;
    if (yc < y1) { float q = dy01 > 0 ? (yc - y0) / dy01 : 0; xb = x0 + (x1 - x0) * q; wb = w0 + (w1 - w0) * q; rb = r0 + (r1 - r0) * q; gb = g0 + (g1 - g0) * q; bb = b0 + (b1 - b0) * q; }
    else { float q = dy12 > 0 ? (yc - y1) / dy12 : 1; xb = x1 + (x2 - x1) * q; wb = w1 + (w2 - w1) * q; rb = r1 + (r2 - r1) * q; gb = g1 + (g2 - g1) * q; bb = b1 + (b2 - b1) * q; }
    if (xa > xb) { SW3(xa, xb); SW3(wa, wb); SW3(ra, rb); SW3(ga, gb); SW3(ba, bb); }
    int xs = (int)ceilf(xa - 0.5f), xe = (int)ceilf(xb - 0.5f);
    if (xs < 0) xs = 0;
    if (xe > W) xe = W;
    if (xs >= xe) continue;
    uint32_t *fb = g->fb + y * W; float *zb = g->zb + y * W;
    float span = xb - xa, inv = span > 0 ? 1 / span : 0;
    float dw = (wb - wa) * inv, dr = (rb - ra) * inv, dg = (gb - ga) * inv, db = (bb - ba) * inv, off = xs + 0.5f - xa;
    float w = wa + off * dw, lr = ra + off * dr, lg = ga + off * dg, lb = ba + off * db;
    for (int x = xs; x < xe; x++, w += dw, lr += dr, lg += dg, lb += db) {
      if (!(w > zb[x])) continue;
      float r = cr * lr, gg = cg * lg, b = cb * lb;
      if (r > 255) r = 255;
      if (gg > 255) gg = 255;
      if (b > 255) b = 255;
      uint32_t p = (pack((int)(r + (fr - r) * ft), (int)(gg + (fg - gg) * ft), (int)(b + (fb_ - b) * ft)) & 0xffffffu) | ca;
      zb[x] = w;
      fb[x] = opaque ? p : blend(p, fb[x]);
    }
  }
}

/* Textured vertex light: each vertex x, y, w, u*w, v*w, lr*w, lg*w, lb*w; the lights are perspective-correct like
 * u and v (every 16 pixels) */
NOINLINE static void raster_tex_vlit(Gpu *g, const float *A, const float *B, const float *C, float ft) {
  const float *P[3] = {A, B, C}, *q_;
  if (P[1][1] < P[0][1]) { q_ = P[0]; P[0] = P[1]; P[1] = q_; }
  if (P[2][1] < P[0][1]) { q_ = P[0]; P[0] = P[2]; P[2] = q_; }
  if (P[2][1] < P[1][1]) { q_ = P[1]; P[1] = P[2]; P[2] = q_; }
  const float *V0 = P[0], *V1 = P[1], *V2 = P[2];
  const float y0 = V0[1], y1 = V1[1], y2 = V2[1];
  const int W = g->w, H = g->h;
  if (y2 < 0 || y0 >= H) return;
  float dy02 = y2 - y0;
  if (!(dy02 > 0)) return;
  const GpuImage *im = g->tex;
  const uint32_t *px = im->px;
  const int iw = im->w, rx = g->trx, ry = g->try_, rw = g->trw, rh = g->trh, pow2 = g->tpow2, mw = rw - 1, mh = rh - 1;
  const float fr = (float)g->fog_r, fg = (float)g->fog_g, fb_ = (float)g->fog_b;
  int ys = (int)ceilf(y0 - 0.5f), ye = (int)ceilf(y2 - 0.5f);
  if (ys < 0) ys = 0;
  if (ye > H) ye = H;
  float dy01 = y1 - y0, dy12 = y2 - y1;
  for (int y = ys; y < ye; y++) {
    float yc = y + 0.5f, ta = (yc - y0) / dy02;
    float a[8], b[8];                     /* x, (y), w, s, t, lr*w, lg*w, lb*w at both ends of the row */
    for (int j = 0; j < 8; j++) a[j] = V0[j] + (V2[j] - V0[j]) * ta;
    if (yc < y1) { float q = dy01 > 0 ? (yc - y0) / dy01 : 0; for (int j = 0; j < 8; j++) b[j] = V0[j] + (V1[j] - V0[j]) * q; }
    else { float q = dy12 > 0 ? (yc - y1) / dy12 : 1; for (int j = 0; j < 8; j++) b[j] = V1[j] + (V2[j] - V1[j]) * q; }
    if (a[0] > b[0]) for (int j = 0; j < 8; j++) { float t = a[j]; a[j] = b[j]; b[j] = t; }
    int xs = (int)ceilf(a[0] - 0.5f), xe = (int)ceilf(b[0] - 0.5f);
    if (xs < 0) xs = 0;
    if (xe > W) xe = W;
    if (xs >= xe) continue;
    float span = b[0] - a[0], inv = span > 0 ? 1 / span : 0, off = xs + 0.5f - a[0];
    float dw = (b[2] - a[2]) * inv, ds = (b[3] - a[3]) * inv, dq = (b[4] - a[4]) * inv;
    float dR = (b[5] - a[5]) * inv, dG = (b[6] - a[6]) * inv, dB = (b[7] - a[7]) * inv;
    float w = a[2] + off * dw, ss = a[3] + off * ds, tt = a[4] + off * dq, RR = a[5] + off * dR, GG = a[6] + off * dG, BB = a[7] + off * dB;
    uint32_t *fb = g->fb + y * W; float *zb = g->zb + y * W;
    float u0 = ss / w, v0 = tt / w, r0 = RR / w, g0 = GG / w, b0 = BB / w;
    for (int x = xs; x < xe;) {
      int n = xe - x < 16 ? xe - x : 16;
      float w1n = w + dw * n, s1n = ss + ds * n, t1n = tt + dq * n, R1n = RR + dR * n, G1n = GG + dG * n, B1n = BB + dB * n;
      float u1 = s1n / w1n, v1 = t1n / w1n, r1 = R1n / w1n, g1 = G1n / w1n, b1 = B1n / w1n;
      float du = (u1 - u0) / n, dv = (v1 - v0) / n, dlr = (r1 - r0) / n, dlg = (g1 - g0) / n, dlb = (b1 - b0) / n;
      float u = u0, v = v0, lr = r0, lg = g0, lb = b0, ww = w;
      for (int e = x + n; x < e; x++, u += du, v += dv, lr += dlr, lg += dlg, lb += dlb, ww += dw) {
        if (!(ww > zb[x])) continue;
        int tu = (int)floorf(u), tv = (int)floorf(v);
        if (pow2) { tu &= mw; tv &= mh; } else { tu %= rw; if (tu < 0) tu += rw; tv %= rh; if (tv < 0) tv += rh; }
        uint32_t c = px[(ry + tv) * iw + rx + tu];
        if (!(c >> 24)) continue;        /* alpha 0: neither color nor depth */
        float r = (float)(c & 255) * lr, gg = (float)((c >> 8) & 255) * lg, bl = (float)((c >> 16) & 255) * lb;
        if (r > 255) r = 255;
        if (gg > 255) gg = 255;
        if (bl > 255) bl = 255;
        c = (pack((int)(r + (fr - r) * ft), (int)(gg + (fg - gg) * ft), (int)(bl + (fb_ - bl) * ft)) & 0xffffffu) | (c & 0xff000000u);
        zb[x] = ww;
        fb[x] = (c >> 24) == 255 ? c : blend(c, fb[x]);
      }
      w = w1n; ss = s1n; tt = t1n; RR = R1n; GG = G1n; BB = B1n; u0 = u1; v0 = v1; r0 = r1; g0 = g1; b0 = b1;
    }
  }
}
#undef SW3

/* ================= smooth normals (glSmooth) ================= */
static inline uint32_t fbits(float x) { x += 0.0f; uint32_t u; memcpy(&u, &x, 4); return u; }   /* -0 counts as 0 */
float *gpu_smooth_normals(const float *t, int n) {
  int nc = n * 3;
  double *fn = malloc(sizeof(double) * 3 * (size_t)(n ? n : 1));
  float *out = malloc(sizeof(float) * 9 * (size_t)(n ? n : 1));
  int *grp = malloc(sizeof(int) * (size_t)(nc ? nc : 1)), *rep = malloc(sizeof(int) * (size_t)(nc ? nc : 1));
  size_t cap = 16; while (cap < (size_t)nc * 2) cap <<= 1;
  int *slot = malloc(sizeof(int) * cap);
  if (!fn || !out || !grp || !rep || !slot) { free(fn); free(out); free(grp); free(rep); free(slot); return NULL; }
  for (int i = 0; i < n; i++) {             /* face normals */
    const float *a = t + i * 9, *b = a + 3, *c = a + 6;
    double ux = (double)b[0] - a[0], uy = (double)b[1] - a[1], uz = (double)b[2] - a[2], vx = (double)c[0] - a[0], vy = (double)c[1] - a[1], vz = (double)c[2] - a[2];
    double x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = sqrt(x * x + y * y + z * z);
    if (l > 0) { x /= l; y /= l; z /= l; } else x = y = z = 0;
    fn[i * 3] = x; fn[i * 3 + 1] = y; fn[i * 3 + 2] = z;
  }
  for (size_t i = 0; i < cap; i++) slot[i] = -1;
  int ng = 0;
  for (int c = 0; c < nc; c++) {            /* corners with the same position: one group */
    const float *p = t + c * 3;
    uint32_t h = fbits(p[0]) * 0x9E3779B1u ^ fbits(p[1]) * 0x85EBCA77u ^ fbits(p[2]) * 0xC2B2AE3Du;
    size_t k = (h ^ (h >> 15)) & (cap - 1);
    for (;; k = (k + 1) & (cap - 1)) {
      if (slot[k] < 0) { slot[k] = ng; rep[ng++] = c; grp[c] = slot[k]; break; }
      const float *q = t + rep[slot[k]] * 3;
      if (q[0] == p[0] && q[1] == p[1] && q[2] == p[2]) { grp[c] = slot[k]; break; }
    }
  }
  /* the corners of each group, in a single list */
  int *start = calloc((size_t)ng + 1, sizeof(int)), *list = malloc(sizeof(int) * (size_t)(nc ? nc : 1)), *fill = malloc(sizeof(int) * (size_t)(ng ? ng : 1));
  for (int c = 0; c < nc; c++) start[grp[c] + 1]++;
  for (int g2 = 0; g2 < ng; g2++) { start[g2 + 1] += start[g2]; fill[g2] = start[g2]; }
  for (int c = 0; c < nc; c++) list[fill[grp[c]]++] = c;
  int snapped = 0;
  for (int c = 0; c < nc; c++) {
    const double *fi = fn + (c / 3) * 3;
    double sx = 0, sy = 0, sz = 0;
    for (int e = start[grp[c]]; e < start[grp[c] + 1]; e++) {   /* every corner at that position */
      const double *fj = fn + (list[e] / 3) * 3;
      if (fi[0] * fj[0] + fi[1] * fj[1] + fi[2] * fj[2] >= 0.5) { sx += fj[0]; sy += fj[1]; sz += fj[2]; }
    }
    double l = sqrt(sx * sx + sy * sy + sz * sz);
    if (l > 0) { sx /= l; sy /= l; sz /= l; }
    /* (almost) the face normal: exactly the face normal, so hard edges look the same as without glSmooth */
    if (!(l > 0) || sx * fi[0] + sy * fi[1] + sz * fi[2] > 0.999999) { sx = fi[0]; sy = fi[1]; sz = fi[2]; snapped++; }
    out[c * 3] = (float)sx; out[c * 3 + 1] = (float)sy; out[c * 3 + 2] = (float)sz;
    /* the 3 corners took the face normal: the triangle is flat (NaN marks it; it is drawn by the flat path) */
    if (c % 3 == 2) { if (snapped == 3) out[c * 3 - 6] = NAN; snapped = 0; }
  }
  free(fn); free(grp); free(rep); free(slot); free(start); free(list); free(fill);
  return out;
}

void gpu_tri2d(Gpu *g, float x0, float y0, float x1, float y1, float x2, float y2, uint32_t c) {
  dirty(g, fminf(x0, fminf(x1, x2)), fminf(y0, fminf(y1, y2)), fmaxf(x0, fmaxf(x1, x2)), fmaxf(y0, fmaxf(y1, y2)));
  raster(g, x0, y0, INFINITY, x1, y1, INFINITY, x2, y2, INFINITY, c, 1);
}

/* next character of a UTF-8 text (invalid bytes count as '?') */
static uint32_t utf8_next(const char **ps) {
  const unsigned char *s = (const unsigned char *)*ps;
  uint32_t c = s[0];
  int n = c < 0x80 ? 0 : (c & 0xE0) == 0xC0 ? 1 : (c & 0xF0) == 0xE0 ? 2 : (c & 0xF8) == 0xF0 ? 3 : -1;
  if (n < 0) { *ps += 1; return '?'; }
  if (n == 0) { *ps += 1; return c; }
  c &= 0x3F >> n;
  for (int i = 1; i <= n; i++) {
    if ((s[i] & 0xC0) != 0x80) { *ps += i; return '?'; }
    c = (c << 6) | (s[i] & 0x3F);
  }
  *ps += n + 1;
  return c;
}

int gpu_font(Gpu *g, int id, int cw, int ch, int first, int gap, int mono, char *err) {
  if (id <= 0) { g->font_id = 0; return 0; }
  const GpuImage *im = gpu_img(g, id, err);
  if (!im) return -1;
  if (cw < 1 || ch < 1 || cw > 64 || ch > 64 || cw > im->w || ch > im->h) {
    snprintf(err, 160, "font: each letter must be between 1x1 and 64x64 and fit in the image (%dx%d)", im->w, im->h);
    return -1;
  }
  if (first < 0 || first > 255) { snprintf(err, 160, "font: the first character must be from 0 to 255"); return -1; }
  int cols = im->w / cw, n = cols * (im->h / ch);
  if (n > 256 - first) n = 256 - first;
  for (int i = 0; i < n; i++) {          /* real width of each letter: up to its last painted column */
    int ox = (i % cols) * cw, oy = (i / cols) * ch, w = 0;
    for (int y = 0; y < ch; y++)
      for (int x = cw - 1; x >= w; x--)
        if (im->px[(oy + y) * im->w + ox + x] >> 24) { w = x + 1; break; }
    g->font_w[i] = (uint8_t)w;
  }
  g->font_id = id; g->font_cw = cw; g->font_ch = ch; g->font_first = first;
  g->font_gap = gap < 0 ? 0 : gap > 16 ? 16 : gap; g->font_mono = mono; g->font_n = n;
  return 0;
}

/* letter of a custom font: returns how much it advances. With tint, each pixel takes the RGB of c and
 * alpha = pixel alpha * c alpha / 255 (t = a*ca + 128, (t + (t >> 8)) >> 8) */
static int font_glyph(Gpu *g, uint32_t cp, int x, int y, uint32_t c, int tint, int sc) {
  const GpuImage *im = &g->images[g->font_id - 1];
  int i = (int)cp - g->font_first;
  if (i < 0 || i >= g->font_n || (!g->font_w[i] && cp != ' ')) {   /* not in the sheet: '?' or nothing */
    i = '?' - g->font_first;
    if (i < 0 || i >= g->font_n || !g->font_w[i]) return (g->font_cw + g->font_gap) * sc;
  }
  int cw = g->font_cw, ch = g->font_ch, cols = im->w / cw, ox = (i % cols) * cw, oy = (i / cols) * ch;
  int adv = g->font_mono || cp == ' ' ? cw : g->font_w[i];
  if (cp == ' ' && !g->font_mono && !g->font_w[i]) adv = (cw + 1) / 2;
  if (x < g->w && y < g->h && x + cw * sc > 0 && y + ch * sc > 0)
    for (int py = 0; py < ch * sc; py++) {
      int yy = y + py;
      if (yy < 0 || yy >= g->h) continue;
      const uint32_t *row = im->px + (oy + py / sc) * im->w + ox;
      for (int px = 0; px < cw * sc; px++) {
        uint32_t v = row[px / sc];
        int xx = x + px;
        if (!(v >> 24) || xx < 0 || xx >= g->w) continue;
        if (tint) {
          uint32_t t = (v >> 24) * (c >> 24) + 128;
          v = (c & 0xffffffu) | (((t + (t >> 8)) >> 8) << 24);
        }
        put(&g->fb[yy * g->w + xx], v);
      }
    }
  return (adv + g->font_gap) * sc;
}

int gpu_text(Gpu *g, const char *s, float fx, float fy, uint32_t c, int tint, int scale) {
  int custom = g->font_id > 0 && g->font_id <= g->nimages;
  int sc = scale <= 0 ? (custom ? 1 : gpu_default_scale(g)) : scale > 16 ? 16 : scale;
  int x = (int)floorf(fx), y = (int)floorf(fy), cx = x, maxw = 0;
  int line = custom ? (g->font_ch + g->font_gap) * sc : 6 * sc;
  uint32_t cc = c;
  while (*s) {
    uint32_t cp = utf8_next(&s);
    if (cp == '\n') { if (cx - x > maxw) maxw = cx - x; cx = x; y += line; continue; }
    if (custom) { cx += font_glyph(g, cp, cx, y, c, tint, sc); continue; }
    int bits = cp < 128 ? FONT[cp] : -1;
    if (bits < 0) bits = FONT['?'];
    if (bits && cx > -4 * sc && cx < g->w && y > -6 * sc && y < g->h) {
      for (int r = 0; r < 5 * sc; r++) {
        int py = y + r;
        if (py < 0 || py >= g->h) continue;
        int row = (bits >> ((4 - r / sc) * 3)) & 7;
        if (!row) continue;
        for (int k = 0; k < 3 * sc; k++) if (row & (4 >> (k / sc))) { int qx = cx + k; if (qx >= 0 && qx < g->w) put(&g->fb[py * g->w + qx], cc); }
      }
    }
    cx += 4 * sc;
  }
  dirty(g, fx - sc, fy, (float)(x + (cx - x > maxw ? cx - x : maxw) + 4 * sc), (float)(y + line));
  return cx - x > maxw ? cx - x : maxw;
}

/* ================= images ================= */
const GpuImage *gpu_img(Gpu *g, int id, char *err) {
  if (id < 1 || id > g->nimages) { snprintf(err, 160, "no such image: %d (the cartridge has %d)", id, g->nimages); return NULL; }
  return &g->images[id - 1];
}
int gpu_grid(Gpu *g, int id, int cw, int ch, char *err) {
  const GpuImage *ci = gpu_img(g, id, err); if (!ci) return -1;
  GpuImage *im = &g->images[id - 1];
  if (ch <= 0) ch = cw;
  if (cw < 1 || ch < 1 || cw > im->w || ch > im->h) { snprintf(err, 160, "grid: %dx%d cells do not fit in image %d (%dx%d)", cw, ch, id, im->w, im->h); return -1; }
  im->cw = cw; im->ch = ch;
  return 0;
}
static int cell(const GpuImage *im, int n, int *sx, int *sy, char *err) {
  int cols = im->w / im->cw, rows = im->h / im->ch, i = n - 1;
  if (i < 0 || i >= cols * rows) { snprintf(err, 160, "cell %d out of range (the image has %d)", n, cols * rows); return -1; }
  *sx = (i % cols) * im->cw; *sy = (i / cols) * im->ch;
  return 0;
}
NOINLINE void gpu_draw_region(Gpu *g, const GpuImage *im, int sx, int sy, int sw, int sh, float fdx, float fdy, float fdw, float fdh, int flip) {
  dirty(g, fdx, fdy, fdx + fabsf(fdw) + 1, fdy + fabsf(fdh) + 1);
  int dx = (int)floorf(fdx), dy = (int)floorf(fdy), dw = (int)lroundf(fdw), dh = (int)lroundf(fdh);
  if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0 || dw > 8192 || dh > 8192) return;
  int x0 = dx < 0 ? 0 : dx, x1 = dx + dw > g->w ? g->w : dx + dw, y0 = dy < 0 ? 0 : dy, y1 = dy + dh > g->h ? g->h : dy + dh;
  if (x0 >= x1 || y0 >= y1) return;
  int cols[8192];
  for (int x = x0; x < x1; x++) {
    int u = (int)((long)(x - dx) * sw / dw);
    if (flip) u = sw - 1 - u;
    u += sx;
    cols[x - x0] = u >= 0 && u < im->w ? u : -1;
  }
  for (int y = y0; y < y1; y++) {
    int v = sy + (int)((long)(y - dy) * sh / dh);
    if (v < 0 || v >= im->h) continue;
    const uint32_t *row = im->px + v * im->w;
    uint32_t *o = g->fb + y * g->w;
    for (int x = x0; x < x1; x++) { int u = cols[x - x0]; if (u < 0) continue; put(&o[x], row[u]); }
  }
}
int gpu_blit(Gpu *g, int id, float x, float y, int scale, int flip, char *err) {
  const GpuImage *im = gpu_img(g, id, err); if (!im) return -1;
  int sc = scale < 1 ? 1 : scale > 16 ? 16 : scale;
  gpu_draw_region(g, im, 0, 0, im->w, im->h, x, y, (float)im->w * sc, (float)im->h * sc, flip);
  return 0;
}
int gpu_tile(Gpu *g, int id, int n, float x, float y, int scale, int flip, char *err) {
  const GpuImage *im = gpu_img(g, id, err); if (!im) return -1;
  int sx, sy; if (cell(im, n, &sx, &sy, err)) return -1;
  int sc = scale < 1 ? 1 : scale > 16 ? 16 : scale;
  gpu_draw_region(g, im, sx, sy, im->cw, im->ch, x, y, (float)im->cw * sc, (float)im->ch * sc, flip);
  return 0;
}
int gpu_sspr(Gpu *g, int id, float sx, float sy, float sw, float sh, float x, float y, float dw, float dh, int flip, char *err) {
  const GpuImage *im = gpu_img(g, id, err); if (!im) return -1;
  gpu_draw_region(g, im, (int)sx, (int)sy, (int)sw, (int)sh, x, y, dw, dh, flip);
  return 0;
}

/* ================= 3D ================= */
void gpu_fov(Gpu *g, float deg) {
  if (deg < 10) deg = 10;
  if (deg > 150) deg = 150;
  g->focal = (g->h / 2.0f) / tanf(deg * (float)M_PI / 360.0f);
}
void gpu_cam(Gpu *g, float ex, float ey, float ez, float tx, float ty, float tz) {
  float fx = tx - ex, fy = ty - ey, fz = tz - ez, l = sqrtf(fx * fx + fy * fy + fz * fz);
  if (l < 1e-9f) { fx = 0; fy = 0; fz = 1; l = 1; }
  fx /= l; fy /= l; fz /= l;
  float ux = 0, uy = 1, uz = 0;
  if (fabsf(fy) > 0.999f) { uy = 0; uz = 1; }
  float rx = uy * fz - uz * fy, ry = uz * fx - ux * fz, rz = ux * fy - uy * fx;
  l = sqrtf(rx * rx + ry * ry + rz * rz); rx /= l; ry /= l; rz /= l;
  g->ex = ex; g->ey = ey; g->ez = ez; g->rx = rx; g->ry = ry; g->rz = rz;
  g->ux = fy * rz - fz * ry; g->uy = fz * rx - fx * rz; g->uz = fx * ry - fy * rx;
  g->fx = fx; g->fy = fy; g->fz = fz;
}
void gpu_light(Gpu *g, float x, float y, float z) {
  float l = sqrtf(x * x + y * y + z * z); if (l == 0) l = 1;
  g->lx = x / l; g->ly = y / l; g->lz = z / l;
}
void gpu_fog(Gpu *g, float n, float f, int on, uint32_t c) {
  if (!on) { g->fog_on = 0; return; }
  g->fog_on = 1; g->fog_near = n; g->fog_far = f > n + 0.001f ? f : n + 0.001f;
  g->fog_r = (int)(c & 255); g->fog_g = (int)((c >> 8) & 255); g->fog_b = (int)((c >> 16) & 255);
}
void gpu_ident(Gpu *g) { static const float I[12] = {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0}; memcpy(g->m, I, sizeof I); }
int gpu_mpush(Gpu *g) { if (g->msp >= 32) return -1; memcpy(g->mstack[g->msp++], g->m, sizeof g->m); return 0; }
void gpu_mpop(Gpu *g) { if (g->msp > 0) memcpy(g->m, g->mstack[--g->msp], sizeof g->m); }
void gpu_move(Gpu *g, float x, float y, float z) {
  float *m = g->m;
  m[3] += m[0] * x + m[1] * y + m[2] * z; m[7] += m[4] * x + m[5] * y + m[6] * z; m[11] += m[8] * x + m[9] * y + m[10] * z;
}
static void mul3(Gpu *g, float a00, float a01, float a02, float a10, float a11, float a12, float a20, float a21, float a22) {
  for (int r = 0; r < 3; r++) {
    float *m = g->m + r * 4, b0 = m[0], b1 = m[1], b2 = m[2];
    m[0] = b0 * a00 + b1 * a10 + b2 * a20; m[1] = b0 * a01 + b1 * a11 + b2 * a21; m[2] = b0 * a02 + b1 * a12 + b2 * a22;
  }
}
void gpu_turn(Gpu *g, float ax, float ay, float az) {
  if (ay != 0) { float c = cosf(ay), s = sinf(ay); mul3(g, c, 0, s, 0, 1, 0, -s, 0, c); }
  if (ax != 0) { float c = cosf(ax), s = sinf(ax); mul3(g, 1, 0, 0, 0, c, -s, 0, s, c); }
  if (az != 0) { float c = cosf(az), s = sinf(az); mul3(g, c, -s, 0, s, c, 0, 0, 0, 1); }
}
void gpu_size(Gpu *g, float sx, float sy, float sz) { mul3(g, sx, 0, 0, 0, sy, 0, 0, 0, sz); }

int gpu_texture(Gpu *g, int id, int n, char *err) {
  if (id <= 0) { g->tex_on = 0; return 0; }
  const GpuImage *im = gpu_img(g, id, err); if (!im) return -1;
  int rx = 0, ry = 0, rw = im->w, rh = im->h;
  if (n > 0) { if (cell(im, n, &rx, &ry, err)) return -1; rw = im->cw; rh = im->ch; }
  g->tex = im; g->trx = rx; g->try_ = ry; g->trw = rw; g->trh = rh; g->tex_on = 1;
  g->tpow2 = !(rw & (rw - 1)) && !(rh & (rh - 1));
  g->tru = g->trv = 1;
  return 0;
}
void gpu_texrepeat(Gpu *g, float u, float v) { g->tru = u; g->trv = v; }

/* triangle in world coordinates: light, camera, near clipping and raster */
NOINLINE static void tri_world(Gpu *g, float ax, float ay, float az, float bx, float by, float bz, float cx, float cy, float cz, uint32_t c, const float *uv, const float *wn) {
  float ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
  float nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  float facing = nx * (g->ex - ax) + ny * (g->ey - ay) + nz * (g->ez - az), side = 1;
  if (facing <= 0) { if (g->culling) return; nx = -nx; ny = -ny; nz = -nz; side = -1; }
  float V[3][6];
  float P[3][3] = {{ax, ay, az}, {bx, by, bz}, {cx, cy, cz}};
  int nin = 0;
  for (int i = 0; i < 3; i++) {
    float dx = P[i][0] - g->ex, dy = P[i][1] - g->ey, dz = P[i][2] - g->ez;
    V[i][0] = dx * g->rx + dy * g->ry + dz * g->rz;
    V[i][1] = dx * g->ux + dy * g->uy + dz * g->uz;
    V[i][2] = dx * g->fx + dy * g->fy + dz * g->fz;
    if (V[i][2] >= NEAR) nin++;
  }
  if (!nin) return;
  if (g->fog_on && V[0][2] > g->fog_far && V[1][2] > g->fog_far && V[2][2] > g->fog_far) return;
  float k = 1, ft = 0;
  if (g->lighting) {
    float nl = sqrtf(nx * nx + ny * ny + nz * nz); if (nl == 0) nl = 1;
    float d = (nx * g->lx + ny * g->ly + nz * g->lz) / nl;
    if (d < 0) d = 0;
    k = g->ambient + (1 - g->ambient) * d;
  }
  if (g->fog_on) {
    ft = ((V[0][2] + V[1][2] + V[2][2]) / 3 - g->fog_near) / (g->fog_far - g->fog_near);
    ft = ft < 0 ? 0 : ft > 1 ? 1 : ft;
  }
  int tex = uv && g->tex_on;
  /* Gouraud: the light of each vertex with its smooth normal (turned around with the face if it is seen from behind) */
  const int sm = wn && g->lighting;
  if (sm) for (int i = 0; i < 3; i++) {
    float d = side * (wn[i * 3] * g->lx + wn[i * 3 + 1] * g->ly + wn[i * 3 + 2] * g->lz);
    if (d < 0) d = 0;
    V[i][5] = g->ambient + (1 - g->ambient) * d;
  } else for (int i = 0; i < 3; i++) V[i][5] = 1;
  uint32_t cc = 0;
  if (tex && sm) {
    float su = g->trw * g->tru, sv = g->trh * g->trv;
    for (int i = 0; i < 3; i++) { V[i][3] = uv[i * 2] * su; V[i][4] = uv[i * 2 + 1] * sv; }
  } else if (sm) {
    if (!(c >> 24)) { g->tris++; return; }
    for (int i = 0; i < 3; i++) V[i][3] = V[i][4] = 0;
  } else if (tex) {
    if (g->tex->idx)                      /* palette image: light and fog of the 64 colors */
      for (int i = 0; i < 64; i++) {
        uint32_t p = g->pal32[i];
        float r = (float)(p & 255) * k, gg = (float)((p >> 8) & 255) * k, b = (float)((p >> 16) & 255) * k;
        g->textable[i] = pack((int)(r + (g->fog_r - r) * ft), (int)(gg + (g->fog_g - gg) * ft), (int)(b + (g->fog_b - b) * ft));
      }
    else lit_begin(g, k, ft);             /* other textures: light and fog per texel (alpha from the texel) */
    float su = g->trw * g->tru, sv = g->trh * g->trv;
    for (int i = 0; i < 3; i++) { V[i][3] = uv[i * 2] * su; V[i][4] = uv[i * 2 + 1] * sv; }
  } else {                                /* flat color: light and fog change the RGB, alpha from the color */
    if (!(c >> 24)) { g->tris++; return; }   /* alpha 0: nothing is drawn (it still counts) */
    int cr = (int)(c & 255), cg = (int)((c >> 8) & 255), cb = (int)((c >> 16) & 255);
    float r = cr * k, gg = cg * k, b = cb * k;
    cc = (pack((int)(r + (g->fog_r - r) * ft), (int)(gg + (g->fog_g - gg) * ft), (int)(b + (g->fog_b - b) * ft)) & 0xffffffu) | (c & 0xff000000u);
    for (int i = 0; i < 3; i++) V[i][3] = V[i][4] = 0;
  }
  g->tris++;
  float f = g->focal, hw = g->w / 2.0f, hh = g->h / 2.0f;
  float out[4][6]; int n = 0;
  if (nin == 3) { memcpy(out, V, sizeof V); n = 3; }
  else {
    for (int i = 0; i < 3; i++) {
      float *A = V[i], *B = V[(i + 1) % 3];
      int ain = A[2] >= NEAR, bin = B[2] >= NEAR;
      if (ain) memcpy(out[n++], A, sizeof(float) * 6);
      if (ain != bin) {
        float t = (NEAR - A[2]) / (B[2] - A[2]);
        for (int j = 0; j < 6; j++) out[n][j] = A[j] + (B[j] - A[j]) * t;
        out[n][2] = NEAR; n++;
      }
    }
  }
  float S[4][6];
  for (int i = 0; i < n; i++) {
    float w = 1 / out[i][2];
    S[i][0] = hw + out[i][0] * f * w; S[i][1] = hh - out[i][1] * f * w; S[i][2] = w; S[i][3] = out[i][3] * w; S[i][4] = out[i][4] * w;
    S[i][5] = tex ? out[i][5] * w : out[i][5];   /* k: perspective-correct with a texture, linear on the screen without */
  }
  for (int i = 1; i + 1 < n; i++) {
    float *A = S[0], *B = S[i], *C = S[i + 1];
    if (sm && tex) raster_tex_smooth(g, A, B, C, ft);
    else if (sm) raster_smooth(g, A[0], A[1], A[2], A[5], B[0], B[1], B[2], B[5], C[0], C[1], C[2], C[5], c, ft);
    else if (tex) raster_tex(g, A[0], A[1], A[2], A[3], A[4], B[0], B[1], B[2], B[3], B[4], C[0], C[1], C[2], C[3], C[4]);
    else raster(g, A[0], A[1], A[2], B[0], B[1], B[2], C[0], C[1], C[2], cc, 0);
  }
}

/* triangle with vertex light (lt: r, g, b of each corner, already times k), in world coordinates */
NOINLINE static void tri_world_lit(Gpu *g, const float *P, uint32_t c, const float *uv, const float *lt) {
  float ux = P[3] - P[0], uy = P[4] - P[1], uz = P[5] - P[2], vx = P[6] - P[0], vy = P[7] - P[1], vz = P[8] - P[2];
  float nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  float facing = nx * (g->ex - P[0]) + ny * (g->ey - P[1]) + nz * (g->ez - P[2]);
  if (facing <= 0 && g->culling) return;
  float V[3][8];
  int nin = 0;
  for (int i = 0; i < 3; i++) {
    float dx = P[i * 3] - g->ex, dy = P[i * 3 + 1] - g->ey, dz = P[i * 3 + 2] - g->ez;
    V[i][0] = dx * g->rx + dy * g->ry + dz * g->rz;
    V[i][1] = dx * g->ux + dy * g->uy + dz * g->uz;
    V[i][2] = dx * g->fx + dy * g->fy + dz * g->fz;
    if (V[i][2] >= NEAR) nin++;
  }
  if (!nin) return;
  if (g->fog_on && V[0][2] > g->fog_far && V[1][2] > g->fog_far && V[2][2] > g->fog_far) return;
  float ft = 0;
  if (g->fog_on) {
    ft = ((V[0][2] + V[1][2] + V[2][2]) / 3 - g->fog_near) / (g->fog_far - g->fog_near);
    ft = ft < 0 ? 0 : ft > 1 ? 1 : ft;
  }
  int tex = uv && g->tex_on;
  if (!tex && !(c >> 24)) { g->tris++; return; }   /* alpha 0: nothing is drawn (it still counts) */
  float su = tex ? g->trw * g->tru : 0, sv = tex ? g->trh * g->trv : 0;
  for (int i = 0; i < 3; i++) {
    V[i][3] = tex ? uv[i * 2] * su : 0; V[i][4] = tex ? uv[i * 2 + 1] * sv : 0;
    V[i][5] = lt[i * 3]; V[i][6] = lt[i * 3 + 1]; V[i][7] = lt[i * 3 + 2];
  }
  g->tris++;
  float f = g->focal, hw = g->w / 2.0f, hh = g->h / 2.0f;
  float out[4][8]; int n = 0;
  if (nin == 3) { memcpy(out, V, sizeof V); n = 3; }
  else {
    for (int i = 0; i < 3; i++) {
      float *A = V[i], *B = V[(i + 1) % 3];
      int ain = A[2] >= NEAR, bin = B[2] >= NEAR;
      if (ain) memcpy(out[n++], A, sizeof(float) * 8);
      if (ain != bin) {
        float t = (NEAR - A[2]) / (B[2] - A[2]);
        for (int j = 0; j < 8; j++) out[n][j] = A[j] + (B[j] - A[j]) * t;
        out[n][2] = NEAR; n++;
      }
    }
  }
  float S[4][8];
  for (int i = 0; i < n; i++) {
    float w = 1 / out[i][2];
    S[i][0] = hw + out[i][0] * f * w; S[i][1] = hh - out[i][1] * f * w; S[i][2] = w;
    if (tex) {   /* the lights perspective-correct with a texture, linear on the screen without */
      S[i][3] = out[i][3] * w; S[i][4] = out[i][4] * w;
      S[i][5] = out[i][5] * w; S[i][6] = out[i][6] * w; S[i][7] = out[i][7] * w;
    } else { S[i][3] = out[i][5]; S[i][4] = out[i][6]; S[i][5] = out[i][7]; }
  }
  for (int i = 1; i + 1 < n; i++) {
    if (tex) raster_tex_vlit(g, S[0], S[i], S[i + 1], ft);
    else raster_vlit(g, S[0], S[i], S[i + 1], c, ft);
  }
}

void gpu_draw_lit(Gpu *g, const float *t, const float *uv, int n, uint32_t c, const uint32_t *colors, const uint8_t *light,
                  const uint8_t *anim, float k) {
  const float *m = g->m;
  g->sent += n;
  if (g->hw) { if (g->dirty2d) g->hw->flush2d(g); g->hw->tris(g, t, uv, n, c, colors, NULL, light, anim, k); return; }
  /* corner light = q * (k / 127.5), or q / 127.5 + a * (k / 127.5) with an animated part, as in the web version */
  const float s = (anim ? 1 : k) / 127.5f, sa = k / 127.5f;
  for (int i = 0; i < n; i++) {
    const float *p = t + i * 9;
    float w[9], lt[9];
    for (int q = 0; q < 3; q++) {
      float x = p[q * 3], y = p[q * 3 + 1], z = p[q * 3 + 2];
      w[q * 3] = m[0] * x + m[1] * y + m[2] * z + m[3];
      w[q * 3 + 1] = m[4] * x + m[5] * y + m[6] * z + m[7];
      w[q * 3 + 2] = m[8] * x + m[9] * y + m[10] * z + m[11];
    }
    if (anim) for (int j = 0; j < 9; j++) lt[j] = light[i * 9 + j] * s + anim[i * 9 + j] * sa;
    else for (int j = 0; j < 9; j++) lt[j] = light[i * 9 + j] * s;
    tri_world_lit(g, w, colors ? colors[i] : c, uv ? uv + i * 6 : NULL, lt);
  }
}

void gpu_draw(Gpu *g, const float *t, const float *uv, int n, uint32_t c, const uint32_t *colors, float **sn) {
  const float *m = g->m;
  g->sent += n;
  /* glSmooth: the smooth normals of the mesh, computed once (a loose triangle has its face normal: nothing changes) */
  const float *smn = NULL;
  if (g->smooth && g->lighting && sn && n > 0) { if (!*sn) *sn = gpu_smooth_normals(t, n); smn = *sn; }
  if (g->hw) { if (g->dirty2d) g->hw->flush2d(g); g->hw->tris(g, t, uv, n, c, colors, smn, NULL, NULL, 1); return; }
  /* normals to the world: the cofactor matrix of the model matrix (keeps them perpendicular when scaled) */
  float C[9] = {0};
  if (smn) {
    float a0 = m[0], a1 = m[1], a2 = m[2], b0 = m[4], b1 = m[5], b2 = m[6], c0 = m[8], c1 = m[9], c2 = m[10];
    C[0] = b1 * c2 - b2 * c1; C[1] = b2 * c0 - b0 * c2; C[2] = b0 * c1 - b1 * c0;
    C[3] = c1 * a2 - c2 * a1; C[4] = c2 * a0 - c0 * a2; C[5] = c0 * a1 - c1 * a0;
    C[6] = a1 * b2 - a2 * b1; C[7] = a2 * b0 - a0 * b2; C[8] = a0 * b1 - a1 * b0;
  }
  for (int i = 0; i < n; i++) {
    const float *p = t + i * 9;
    float w[9];
    for (int k = 0; k < 3; k++) {
      float x = p[k * 3], y = p[k * 3 + 1], z = p[k * 3 + 2];
      w[k * 3] = m[0] * x + m[1] * y + m[2] * z + m[3];
      w[k * 3 + 1] = m[4] * x + m[5] * y + m[6] * z + m[7];
      w[k * 3 + 2] = m[8] * x + m[9] * y + m[10] * z + m[11];
    }
    float wn[9];
    const int flat = !smn || isnan(smn[i * 9]);   /* a triangle whose corners all have its face normal */
    if (!flat) for (int k = 0; k < 3; k++) {
      const float *q = smn + i * 9 + k * 3;
      float x = C[0] * q[0] + C[1] * q[1] + C[2] * q[2], y = C[3] * q[0] + C[4] * q[1] + C[5] * q[2], z = C[6] * q[0] + C[7] * q[1] + C[8] * q[2];
      float l = sqrtf(x * x + y * y + z * z); if (l > 0) { x /= l; y /= l; z /= l; }
      wn[k * 3] = x; wn[k * 3 + 1] = y; wn[k * 3 + 2] = z;
    }
    tri_world(g, w[0], w[1], w[2], w[3], w[4], w[5], w[6], w[7], w[8], colors ? colors[i] : c, uv ? uv + i * 6 : NULL, flat ? NULL : wn);
  }
}
void gpu_prim(Gpu *g, int kind, uint32_t c) { if (kind >= 0 && kind < PRIM_COUNT) gpu_draw(g, g->prims[kind].t, g->prims[kind].uv, g->prims[kind].n, c, NULL, &g->prims[kind].sn); }
void gpu_tri3(Gpu *g, const float *v, uint32_t c, const float *uv) { gpu_draw(g, v, uv, 1, c, NULL, NULL); }

static void to_view(Gpu *g, float x, float y, float z, float *v) {
  const float *m = g->m;
  float wx = m[0] * x + m[1] * y + m[2] * z + m[3], wy = m[4] * x + m[5] * y + m[6] * z + m[7], wz = m[8] * x + m[9] * y + m[10] * z + m[11];
  float dx = wx - g->ex, dy = wy - g->ey, dz = wz - g->ez;
  v[0] = dx * g->rx + dy * g->ry + dz * g->rz; v[1] = dx * g->ux + dy * g->uy + dz * g->uz; v[2] = dx * g->fx + dy * g->fy + dz * g->fz;
}
int gpu_proj(Gpu *g, float x, float y, float z, float *o) {
  float v[3]; to_view(g, x, y, z, v);
  if (v[2] < NEAR) return 0;
  o[0] = g->w / 2.0f + v[0] * g->focal / v[2]; o[1] = g->h / 2.0f - v[1] * g->focal / v[2]; o[2] = v[2];
  return 1;
}
void gpu_line3(Gpu *g, float x0, float y0, float z0, float x1, float y1, float z1, uint32_t c) {
  g->sent += 1;
  if (!(c >> 24)) return;                 /* alpha 0: nothing is drawn */
  if (g->hw) {
    float p[3] = {x0, y0, z0}, q[3] = {x1, y1, z1};
    if (g->dirty2d) g->hw->flush2d(g);
    g->hw->line3(g, p, q, c);
    return;
  }
  float a[3], b[3]; to_view(g, x0, y0, z0, a); to_view(g, x1, y1, z1, b);
  if (a[2] < NEAR && b[2] < NEAR) return;
  if (a[2] < NEAR || b[2] < NEAR) {
    if (a[2] < NEAR) { float t[3]; memcpy(t, a, sizeof t); memcpy(a, b, sizeof t); memcpy(b, t, sizeof t); }
    float t = (NEAR - a[2]) / (b[2] - a[2]);
    b[0] = a[0] + (b[0] - a[0]) * t; b[1] = a[1] + (b[1] - a[1]) * t; b[2] = NEAR;
  }
  float f = g->focal, hw = g->w / 2.0f, hh = g->h / 2.0f;
  float ax = hw + a[0] * f / a[2], ay = hh - a[1] * f / a[2], aw = 1 / a[2], bx = hw + b[0] * f / b[2], by = hh - b[1] * f / b[2], bw = 1 / b[2];
  int steps = (int)ceilf(fmaxf(fabsf(bx - ax), fabsf(by - ay))) + 1;
  if (steps > 2048) steps = 2048;
  uint32_t cc = c;
  int once = (c >> 24) != 255, px = -1, py = -1;   /* translucent: a pixel the previous step drew is not blended again */
  for (int i = 0; i < steps; i++) {
    float t = steps > 1 ? (float)i / (steps - 1) : 0;
    int qx = (int)floorf(ax + (bx - ax) * t), qy = (int)floorf(ay + (by - ay) * t);
    if (once) { if (qx == px && qy == py) continue; px = qx; py = qy; }
    if (qx < 0 || qy < 0 || qx >= g->w || qy >= g->h) continue;
    float w = aw + (bw - aw) * t; int k = qy * g->w + qx;
    if (w >= g->zb[k]) { g->zb[k] = w; put(&g->fb[k], cc); }
  }
}
int gpu_tile3(Gpu *g, int id, int n, float x, float y, float z, float size, char *err) {
  const GpuImage *im = gpu_img(g, id, err); if (!im) return -1;
  int rx, ry; if (cell(im, n, &rx, &ry, err)) return -1;
  gpu_billboard(g, im, rx, ry, im->cw, im->ch, x, y, z, size);
  return 0;
}
void gpu_billboard(Gpu *g, const GpuImage *im, int rx, int ry, int rw, int rh, float x, float y, float z, float size) {
  g->sent += 2;
  float v[3]; to_view(g, x, y, z, v);
  if (v[2] < NEAR || (g->fog_on && v[2] > g->fog_far)) return;
  float f = g->focal / v[2], sw = size * f, sh = sw * rh / rw;
  if (sw < 0.5f || sw > 4096) return;
  float cx = g->w / 2.0f + v[0] * f, cy = g->h / 2.0f - v[1] * f;
  int x0 = (int)lroundf(cx - sw / 2), y0 = (int)lroundf(cy - sh / 2), x1 = (int)lroundf(cx + sw / 2), y1 = (int)lroundf(cy + sh / 2);
  if (x1 <= x0 || y1 <= y0) return;
  float w = 1 / v[2], ft = 0;
  if (g->fog_on) { ft = (v[2] - g->fog_near) / (g->fog_far - g->fog_near); ft = ft < 0 ? 0 : ft > 1 ? 1 : ft; }
  if (g->hw) {
    if (g->dirty2d) g->hw->flush2d(g);
    g->hw->billboard(g, im, rx, ry, rw, rh, x0, y0, x1, y1, v[2], ft);
    return;
  }
  if (im->idx) {                         /* palette image: fog of the 64 colors */
    uint32_t cache[64];
    for (int k = 0; k < 64; k++) {
      uint32_t p = g->pal32[k];
      float r = (float)(p & 255), gg = (float)((p >> 8) & 255), b = (float)((p >> 16) & 255);
      cache[k] = pack((int)(r + (g->fog_r - r) * ft), (int)(gg + (g->fog_g - gg) * ft), (int)(b + (g->fog_b - b) * ft));
    }
    for (int py = y0 < 0 ? 0 : y0; py < (y1 > g->h ? g->h : y1); py++) {
      int sy = ry + (int)((long)(py - y0) * rh / (y1 - y0)); if (sy >= ry + rh) sy = ry + rh - 1;
      for (int qx = x0 < 0 ? 0 : x0; qx < (x1 > g->w ? g->w : x1); qx++) {
        int sx = rx + (int)((long)(qx - x0) * rw / (x1 - x0)); if (sx >= rx + rw) sx = rx + rw - 1;
        uint8_t c = im->idx[sy * im->w + sx];
        if (c == TRANSPARENT) continue;
        int kk = py * g->w + qx;
        if (w > g->zb[kk]) { g->zb[kk] = w; g->fb[kk] = cache[c & 63]; }
      }
    }
    return;
  }
  /* fog per texel value (the same as a texture with k = 1: r*1 is exact) */
  lit_begin(g, 1.0f, ft);
  const int lit = ft != 0.0f;
  uint32_t last_t = 0, last_v = 0;
  for (int py = y0 < 0 ? 0 : y0; py < (y1 > g->h ? g->h : y1); py++) {
    int sy = ry + (int)((long)(py - y0) * rh / (y1 - y0)); if (sy >= ry + rh) sy = ry + rh - 1;
    for (int qx = x0 < 0 ? 0 : x0; qx < (x1 > g->w ? g->w : x1); qx++) {
      int sx = rx + (int)((long)(qx - x0) * rw / (x1 - x0)); if (sx >= rx + rw) sx = rx + rw - 1;
      uint32_t c = im->px[sy * im->w + sx];
      if (!(c >> 24)) continue;
      int kk = py * g->w + qx;
      if (w > g->zb[kk]) {
        g->zb[kk] = w;
        if (lit) { if (c != last_t) { last_t = c; last_v = lit_texel(g, c); } c = last_v; }
        put(&g->fb[kk], c);
      }
    }
  }
}
