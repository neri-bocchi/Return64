/* Return64 Native - shared definitions.
 *
 * Virtual hardware
 *   CPU   R64 (see CPU.md): official Lua 5.3 translated to R64 ASM, 12 MHz clock (12 million cycles per second)
 *         (200,000 per frame at 60 fps). If a frame goes over, the game slows down.
 *   RAM   16 MB for the Lua program (real limit: going over gives "not enough memory")
 *   VRAM  64 MB for images, textures and meshes
 *   ROM   .r64 cartridge: v6 with R64 ASM, or v5 with the Lua code (the web version's); up to 16 MB
 *         (v4/v3: the same with the old 64-color palette, see "color modes" below)
 *   GPU   up to 640x480, 32-bit color 0xRRGGBBAA with alpha blending, z-buffered triangles, textures, fog,
 *         sprites and text
 *
 * Color modes (chosen by the cartridge version):
 *   RGBA     v5 (Lua code) and v6 (R64 ASM): colors are 0xRRGGBBAA. The default for new sources.
 *   LEGACY   v2, v3 (Lua code) and v4 (R64 ASM): colors are indices of the 64-color palette, exactly as
 *            before color v2. Sources with the meta line "-- colors: palette" build in this mode.
 * Inside the console everything is a 32-bit pixel (see Pixels below) in both modes.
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
#define ROM_MAX_BYTES (16u * 1024 * 1024) /* maximum size of a cartridge (larger ones do not build or load) */
/* VRAM taken by a mesh: 9 floats + 1 color per triangle (1 byte with the palette, 4 in RGBA), and 6 more
 * floats if it has UV. Images: 1 byte per pixel with the palette, 4 in RGBA */
#define MESH_BYTES(n, uv, rgba) ((size_t)(n) * ((rgba) ? 40 : 37) + ((uv) ? (size_t)(n) * 24 : 0))
#define IMG_BYTES(npx, rgba) ((size_t)(npx) * ((rgba) ? 4 : 1))

/* ---------------- .r64 cartridge (format shared with the web version) ----------------
 *  "R64" 0x1A, u8 version (2 to 6), u8 fps, u16 width, u16 height
 *  str title, str author                (str = u16 length + UTF-8)
 *  lstr program: v2/v3/v5 Lua code as text; v4/v6 R64 ASM (see CPU.md and r64asm.c), without the source code
 *  [version 3+] u16 #images { str name, u16 width, u16 height, u32 bytes, RLE }
 *       v3/v4: RLE of palette indices (repeats 1-255, index 0-63 or 255 = transparent)
 *       v5/v6: RLE32 (repeats 1-255, R, G, B, A)
 *  [u16 #models { ... }]  only if there are models or sounds (see Model)
 *  [u16 #sounds { ... }]  only if there are sounds (see Sound)
 *  u32 CRC32 of everything above
 */
#define MAX_IMAGES 64
#define IMG_MAX_SIDE 1024
#define TRANSPARENT 255        /* transparent palette index (v3/v4 images, .glb atlases) */

/* Pixels: in memory (images, sprites, framebuffer) a color is a uint32_t with R in the low byte:
 * R | G << 8 | B << 16 | A << 24 (the bytes R, G, B, A on a little-endian machine). Fully transparent = 0. */
static inline uint32_t px_make(uint32_t r, uint32_t g, uint32_t b, uint32_t a) { return r | (g << 8) | (b << 16) | (a << 24); }
/* 0xRRGGBBAA (the Lua API's RGBA colors) <-> pixel */
static inline uint32_t px_from_rgba(uint32_t c) { return (c >> 24) | ((c >> 8) & 0xff00u) | ((c << 8) & 0xff0000u) | (c << 24); }
static inline uint32_t px_to_rgba(uint32_t p) { return ((p & 255u) << 24) | ((p & 0xff00u) << 8) | ((p >> 8) & 0xff00u) | (p >> 24); }

typedef struct { char name[33]; int w, h; uint32_t *px; } Image;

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

/* Recorded sounds (.wav of the game folder, see src/sound.js). They go after the models, only if there are any
 * (with a models section before them, even if it is empty):
 *  u16 #sounds { str name, u32 rate (Hz), u8 bits (8 or 16), u32 #samples, data: mono, 8-bit unsigned or 16-bit signed } */
#define MAX_SOUNDS 64
#define SND_MIN_RATE 4000
#define SND_MAX_RATE 48000
#define SND_MAX_BYTES (8u * 1024 * 1024)   /* sample data of all the sounds, as stored */
typedef struct { char name[33]; int rate, bits; uint32_t n; int16_t *pcm; } Sound;   /* pcm: always 16-bit in memory */

typedef struct {
  char title[128], author[128];
  int fps, w, h;
  int rgba;                     /* color mode: 1 RGBA (v5/v6), 0 LEGACY palette (v2-v4) */
  char *src; size_t srclen;     /* Lua code (v2/v3 cartridges or built from .lua) */
  uint8_t *obj; size_t objlen;  /* R64 ASM (v4 cartridges) */
  int nimages; Image images[MAX_IMAGES];
  int nmodels; Model models[MAX_MODELS];
  int nsounds; Sound sounds[MAX_SOUNDS];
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

/* wav.c: .wav -> mono sound (PCM 8/16/24/32 or float, any channels; over 48000 Hz resampled to 48000) */
int wav_decode(const uint8_t *data, size_t len, Sound *out, char *err, size_t errlen);

/* jpeg.c */
int jpeg_decode(const uint8_t *data, size_t len, int *w, int *h, uint8_t **rgba, char *err, size_t errlen);

/* png.c */
int png_decode(const uint8_t *data, size_t len, int *w, int *h, uint8_t **rgba, char *err, size_t errlen);
int png_write(const char *path, int w, int h, const uint8_t *rgba);

/* palette: 64 colors, index = r*16 + g*4 + b, each channel 0..3 */
static inline void pal_rgb(int i, int *r, int *g, int *b) { *r = ((i >> 4) & 3) * 85; *g = ((i >> 2) & 3) * 85; *b = (i & 3) * 85; }
/* palette index (0-63, or TRANSPARENT) -> pixel, and back (exact for palette colors) */
static inline uint32_t pal_px(int i) {
  if (i == TRANSPARENT) return 0;
  int r, g, b; pal_rgb(i, &r, &g, &b); return px_make((uint32_t)r, (uint32_t)g, (uint32_t)b, 255);
}
static inline int px_pal(uint32_t p) {
  if (!(p >> 24)) return TRANSPARENT;
  int r = p & 255, g = (p >> 8) & 255, b = (p >> 16) & 255;
  return ((r + 42) / 85 << 4) | ((g + 42) / 85 << 2) | ((b + 42) / 85);
}

#endif
