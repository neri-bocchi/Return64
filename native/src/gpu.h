/* Return64 Native - virtual GPU (software rasterizer) */
#ifndef GPU_H
#define GPU_H
#include "r64n.h"

enum { PRIM_CUBE, PRIM_PLANE, PRIM_PYRAMID, PRIM_SPHERE, PRIM_CYL, PRIM_COUNT };

#define GPU_BAND 16
#define GPU_BANDS 32

/* px: pixels (see r64n.h), 0 = transparent. idx: the same image as palette indices (TRANSPARENT = 255) when every
 * pixel is an opaque palette color or transparent (.glb atlases, images drawn with the 64 base colors...), else NULL: textured
 * triangles and billboards of those images take the fast path (light and fog of 64 colors per triangle) */
typedef struct { int w, h, cw, ch; const uint32_t *px; const uint8_t *idx; } GpuImage;
typedef struct { float *t, *uv, *sn; int n; } Mesh;   /* n triangles: t 9 floats, uv 6 and smooth normals sn 9 per triangle */

struct Gpu;
/* Colors: every color the GPU receives is a pixel (R | G << 8 | B << 16 | A << 24, see r64n.h); the console
 * converts the cartridge's 0xRRGGBBAA colors. Alpha 0 draws nothing, 255 replaces and
 * anything else blends: t = s*a + d*(255 - a) + 128, out = (t + (t >> 8)) >> 8 per channel.
 *
 * Hardware renderer (OpenGL ES, see glr.c). If attached, 3D goes to the real GPU and 2D is still drawn
 * in software into fb, which becomes a transparent layer (premultiplied alpha) composited in order. */
typedef struct GpuHw {
  void (*cls)(struct Gpu *g, uint32_t c);
  void (*flush2d)(struct Gpu *g);                 /* composites the 2D layer over the image and clears it */
  /* sn: smooth normals of the corners (9 per triangle, model space) when glSmooth is on, else NULL */
  /* light: vertex light of a glMkMesh mesh (9 bytes per triangle, q / 127.5 = 0..2), times lk; NULL = none.
   * anim: its animated part (the same) or NULL; with it the light is light + anim * lk */
  void (*tris)(struct Gpu *g, const float *t, const float *uv, int n, uint32_t c, const uint32_t *colors, const float *sn,
               const uint8_t *light, const uint8_t *anim, float lk);
  void (*line3)(struct Gpu *g, const float *a, const float *b, uint32_t c);     /* in model coordinates */
  /* rectangle in pixels already computed by the console, at depth vz, with fog ft */
  void (*billboard)(struct Gpu *g, const GpuImage *im, int rx, int ry, int rw, int rh, int x0, int y0, int x1, int y1, float vz, float ft);
  uint32_t (*pget)(struct Gpu *g, int x, int y);  /* the composited pixel (alpha 255) */
  void (*forget)(struct Gpu *g, const void *px);  /* an image (sprite) changed: discard its copy on the GPU */
} GpuHw;

typedef struct Gpu {
  int w, h;
  uint32_t *fb;
  float *zb;
  uint32_t pal32[64];             /* the 64-color palette as pixels */
  float m[12], mstack[32][12]; int msp;
  float ambient; int lighting, culling, smooth;   /* smooth: glSmooth (Gouraud: light per vertex) */
  float lx, ly, lz;
  int fog_on; float fog_near, fog_far; int fog_r, fog_g, fog_b;
  float focal;
  float ex, ey, ez, rx, ry, rz, ux, uy, uz, fx, fy, fz;
  GpuImage images[MAX_IMAGES]; int nimages;
  int tex_on; const GpuImage *tex; int trx, try_, trw, trh, tpow2; float tru, trv;
  uint32_t textable[64];           /* light and fog of the 64 palette colors (textures with idx) */
  uint8_t *img_idx[MAX_IMAGES];    /* the idx of the cartridge images (owned) */
  /* lighting and fog of other texels: a small cache for the current light and fog (key = texel, 0 = empty) */
  uint32_t lit_key[64], lit_val[64], lit_fog;
  float lit_k, lit_ft;
  Mesh prims[PRIM_COUNT];
  long tris;   /* statistic: triangles drawn in the frame */
  long sent;   /* triangles sent to the GPU (counted by the console per frame, cls does not reset them) */
  /* custom font (font): font_id 0 = the console's 3x5 font */
  int font_id, font_cw, font_ch, font_first, font_gap, font_mono, font_n;
  uint8_t font_w[256];
  const GpuHw *hw; void *hwdata;   /* hardware renderer (NULL: everything in software) */
  int dirty2d;                     /* with hw: the 2D layer has something drawn */
  /* with hw: for each band of GPU_BAND rows, the columns of the 2D layer that may have something
   * (x1 < x0: nothing). Outside of that fb is 0, so only what was drawn is uploaded and cleared */
  int band_x0[GPU_BANDS], band_x1[GPU_BANDS];
} Gpu;

void gpu_init(Gpu *g, int w, int h);
/* with hw: zeroes what was drawn on the 2D layer and marks it empty */
void gpu_clear_dirty(Gpu *g);
/* band of a row (the last one gathers the rest if the screen is very tall) */
static inline int gpu_band(int y) { int b = y / GPU_BAND; return b < GPU_BANDS ? b : GPU_BANDS - 1; }
void gpu_free(Gpu *g);
void gpu_reset(Gpu *g);
void gpu_set_images(Gpu *g, const Image *imgs, int n);
/* palette indices of an image if all its pixels are opaque palette colors or transparent (malloc), else NULL */
uint8_t *gpu_palette_index(const uint32_t *px, size_t n);
int gpu_default_scale(const Gpu *g);

void gpu_cls(Gpu *g, uint32_t c);          /* only the RGB of c: the screen is always opaque */
void gpu_pset(Gpu *g, float x, float y, uint32_t c);
uint32_t gpu_pget(Gpu *g, float x, float y);   /* screen pixel (alpha 255), 0 outside the screen */
void gpu_line(Gpu *g, float x0, float y0, float x1, float y1, uint32_t c);
void gpu_rect(Gpu *g, float x, float y, float w, float h, uint32_t c, int fill);
void gpu_circ(Gpu *g, float cx, float cy, float r, uint32_t c, int fill);
void gpu_tri2d(Gpu *g, float x0, float y0, float x1, float y1, float x2, float y2, uint32_t c);
/* UTF-8 text in color c. tint = 0 (no color given): a custom font uses the image colors (the console's, c) */
int gpu_text(Gpu *g, const char *s, float x, float y, uint32_t c, int tint, int scale);
/* selects a custom font: an image with a grid of cw x ch letters in order starting at character 'first' */
int gpu_font(Gpu *g, int id, int cw, int ch, int first, int gap, int mono, char *err);

const GpuImage *gpu_img(Gpu *g, int id, char *err);
int gpu_grid(Gpu *g, int id, int cw, int ch, char *err);
int gpu_blit(Gpu *g, int id, float x, float y, int scale, int flip, char *err);
int gpu_tile(Gpu *g, int id, int n, float x, float y, int scale, int flip, char *err);
int gpu_sspr(Gpu *g, int id, float sx, float sy, float sw, float sh, float x, float y, float dw, float dh, int flip, char *err);
int gpu_tile3(Gpu *g, int id, int n, float x, float y, float z, float size, char *err);
int gpu_texture(Gpu *g, int id, int cell, char *err);
void gpu_texrepeat(Gpu *g, float u, float v);

void gpu_cam(Gpu *g, float ex, float ey, float ez, float tx, float ty, float tz);
void gpu_fov(Gpu *g, float deg);
void gpu_light(Gpu *g, float x, float y, float z);
void gpu_fog(Gpu *g, float n, float f, int on, uint32_t c);   /* only the RGB of c */
void gpu_ident(Gpu *g);
int gpu_mpush(Gpu *g);
void gpu_mpop(Gpu *g);
void gpu_move(Gpu *g, float x, float y, float z);
void gpu_turn(Gpu *g, float ax, float ay, float az);
void gpu_size(Gpu *g, float sx, float sy, float sz);
void gpu_prim(Gpu *g, int kind, uint32_t c);
void gpu_tri3(Gpu *g, const float *v, uint32_t c, const float *uv);
void gpu_line3(Gpu *g, float x0, float y0, float z0, float x1, float y1, float z1, uint32_t c);
/* mesh: t with 9 floats per triangle, optional uv (6 per triangle), colors per triangle or a single one.
 * sn: where the mesh keeps its smooth normals (computed the first time it is drawn with glSmooth, owned by the
 * mesh); NULL for a loose triangle (its smooth normals are its face normal) */
void gpu_draw(Gpu *g, const float *t, const float *uv, int n, uint32_t c, const uint32_t *colors, float **sn);
/* smooth normals of the corners of a mesh (9 floats per triangle, malloc): the face normals of the triangles that
 * share each corner's position, if they differ by less than 60 degrees from its own (sharper edges stay hard) */
float *gpu_smooth_normals(const float *t, int n);
/* mesh with vertex light (baked light, glMkMesh with a light table): light has r, g, b of each corner (9 bytes per
 * triangle, value = q / 127.5, 0..2) and k multiplies it; with anim (its animated part, the same format) the light is
 * light + anim * k. glLit, glLight, glAmbient and glSmooth do not apply; fog does.
 * Per channel: v = min(255, base * L); v += (fog - v) * ft */
void gpu_draw_lit(Gpu *g, const float *t, const float *uv, int n, uint32_t c, const uint32_t *colors, const uint8_t *light,
                  const uint8_t *anim, float k);
/* direct drawing of an image region (sprites) and billboards */
void gpu_draw_region(Gpu *g, const GpuImage *im, int sx, int sy, int sw, int sh, float x, float y, float dw, float dh, int flip);
void gpu_billboard(Gpu *g, const GpuImage *im, int rx, int ry, int rw, int rh, float x, float y, float z, float size);
int gpu_proj(Gpu *g, float x, float y, float z, float *out3);

#endif
