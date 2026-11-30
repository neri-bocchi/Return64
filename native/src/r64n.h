/* Return64 Native - shared definitions.
 *
 * Virtual hardware
 *   CPU   R64 (see CPU.md): official Lua 5.3 translated to R64 ASM, 12 MHz clock (12 million cycles per second)
 *         (200,000 per frame at 60 fps). If a frame goes over, the game slows down.
 *   RAM   16 MB for the Lua program (real limit: going over gives "not enough memory")
 *   VRAM  64 MB for images, textures and meshes
 *   ROM   .r64 cartridge: v4 with R64 ASM, or v3 with the Lua code (the web version's)
 *   GPU   up to 640x480, 64 colors, z-buffered triangles, textures, fog, sprites and text
 */
#ifndef R64N_H
#define R64N_H

#include <stdint.h>
#include <stddef.h>

#define R64N_VERSION "0.2.0"

#define SCREEN_W 640           /* default and maximum resolution */
#define SCREEN_H 480
#define FPS 60
#define MAX_MESHES 512                    /* glMkMesh meshes */
#define MAX_MESH_TRIS 20000               /* triangles per mesh */
#define CPU_HZ 12000000u                   /* R64 CPU clock: cycles per second */
#define GPU_TRIS_FRAME 100000u            /* virtual GPU: triangles per frame (at 60 fps); if it goes over, the frame lasts longer */
#define RAM_LIMIT (16u * 1024 * 1024)
#define VRAM_LIMIT (64u * 1024 * 1024)    /* cartridge images and glMkMesh meshes */
/* VRAM taken by a mesh: 9 floats + 1 color per triangle, and 6 more floats if it has UV */
#define MESH_BYTES(n, uv) ((size_t)(n) * (37 + ((uv) ? 24 : 0)))

/* ---------------- .r64 cartridge (format shared with the web version) ----------------
 *  "R64" 0x1A, u8 version (2, 3 or 4), u8 fps, u16 width, u16 height
 *  str title, str author                (str = u16 length + UTF-8)
 *  lstr program: v2/v3 Lua code as text; v4 R64 ASM (see CPU.md and r64asm.c), without the source code
 *  [version 3] u16 #images { str name, u16 width, u16 height, u32 bytes, RLE (repeats, value) }
 *  [u16 #models { ... }]  only if there are models (see Model)
 *  u32 CRC32 of everything above
 * Images are indices into the 64-color palette (255 = transparent).
 */
#define MAX_IMAGES 64
#define IMG_MAX_SIDE 1024
#define TRANSPARENT 255

typedef struct { char name[33]; int w, h; uint8_t *px; } Image;

/* 3D models converted from .glb (see model.c and src/model.js). They go after the images, only if there are any:
 *  u16 #models { str name, u8 flags (1 = UV), str image ("" no texture), u16 frames, u32 vertices,
 *                u32 triangles, f32 min[3], f32 size[3], u16 positions[frames*vertices*3],
 *                indices[triangles*3] (u16 if there are up to 65536 vertices, otherwise u32), u8 colors[triangles],
 *                [u16 uv[triangles*6]] } */
#define MAX_MODELS 64
#define MODEL_FRAMES 16        /* frames an animation is baked into */
#define MODEL_MAX_FRAMES 64
#define MODEL_MAX_TRIS MAX_MESH_TRIS
typedef struct {
  char name[33], image[33];
  int frames, nv, nt;
  float min[3], size[3];
  uint16_t *pos; uint32_t *idx; uint8_t *cols; uint16_t *uv;
} Model;

typedef struct {
  char title[128], author[128];
  int fps, w, h;
  char *src; size_t srclen;     /* Lua code (v2/v3 cartridges or built from .lua) */
  uint8_t *obj; size_t objlen;  /* R64 ASM (v4 cartridges) */
  int nimages; Image images[MAX_IMAGES];
  int nmodels; Model models[MAX_MODELS];
} Cart;

/* cart.c */
int cart_from_source(Cart *c, const char *src_path, const char *img_dir, char *err, size_t errlen);
int cart_save(const Cart *c, const char *path, char *err, size_t errlen);
int cart_load(Cart *c, const char *path, char *err, size_t errlen);
void cart_free(Cart *c);
uint32_t crc32_buf(const uint8_t *b, size_t n, uint32_t c);

/* model.c */
int glb_convert(const uint8_t *data, size_t len, const char *name, Model *out, Image *tex, int *has_texture,
                char *warnings, size_t wlen, char *err, size_t errlen);
void model_free(Model *m);
void model_frame(const Model *m, int f, double scale, double rotate, float *t);

/* jpeg.c */
int jpeg_decode(const uint8_t *data, size_t len, int *w, int *h, uint8_t **rgba, char *err, size_t errlen);

/* png.c */
int png_decode(const uint8_t *data, size_t len, int *w, int *h, uint8_t **rgba, char *err, size_t errlen);
int png_write(const char *path, int w, int h, const uint8_t *rgba);

/* palette: 64 colors, index = r*16 + g*4 + b, each channel 0..3 */
static inline void pal_rgb(int i, int *r, int *g, int *b) { *r = ((i >> 4) & 3) * 85; *g = ((i >> 2) & 3) * 85; *b = (i & 3) * 85; }

#endif
