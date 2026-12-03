/* Return64 Native - OpenGL ES 2.0 renderer (see glr.h).
 *
 * How it meets the spec:
 *  - Meshes: each mesh (primitives and glMkMesh) is uploaded once to the GPU. Each vertex carries the normal of its
 *    face and the center of the triangle, so the shader computes light, fog and per-face culling, just
 *    like the software renderer (which computes them per triangle).
 *  - Textures: the whole image goes to the GPU; the shader picks the cell, repeats it and takes the nearest pixel.
 *  - 2D: drawn in software into gpu->fb (transparent layer) and composited over the image when new 3D arrives
 *    or when the frame ends, to respect the order in which the game drew.
 *  - Alpha (RGBA cartridges): textures are RGBA, triangles carry an RGBA color, alpha 0 is discarded and the rest
 *    is blended (SRC_ALPHA, ONE_MINUS_SRC_ALPHA) with depth writes on. The 2D layer holds premultiplied alpha
 *    (see blend() in gpu.c) and is composited with (ONE, ONE_MINUS_SRC_ALPHA). Palette cartridges only have
 *    opaque or fully transparent pixels: they draw with blending off, exactly as before.
 *  - Drawing goes to an offscreen image the size of the game; when the frame ends it is copied to another one,
 *    which is the one shown (a half-finished frame, for lack of cycles, is never seen).
 */
#ifndef NO_SDL
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <stddef.h>
#include "glr.h"

#ifdef __APPLE__
#define GL_SILENCE_DEPRECATION
#include <OpenGL/gl.h>
#include <OpenGL/glext.h>
#define glGenFramebuffers glGenFramebuffersEXT
#define glBindFramebuffer glBindFramebufferEXT
#define glFramebufferTexture2D glFramebufferTexture2DEXT
#define glGenRenderbuffers glGenRenderbuffersEXT
#define glBindRenderbuffer glBindRenderbufferEXT
#define glRenderbufferStorage glRenderbufferStorageEXT
#define glFramebufferRenderbuffer glFramebufferRenderbufferEXT
#define glCheckFramebufferStatus glCheckFramebufferStatusEXT
#define glDeleteFramebuffers glDeleteFramebuffersEXT
#define glDeleteRenderbuffers glDeleteRenderbuffersEXT
#define GLSL_HEAD "#version 120\n"
#define DESKTOP_GL 1
#define CLEAR_DEPTH glClearDepth
#else
#include <GLES2/gl2.h>
#include <GLES2/gl2ext.h>
#define GLSL_HEAD "#version 100\n"
#define DESKTOP_GL 0
#define CLEAR_DEPTH glClearDepthf
#endif
#ifndef GL_DEPTH_COMPONENT24
#define GL_DEPTH_COMPONENT24 0x81A6
#endif

#define NEAR 0.05f        /* the same near plane as the software renderer */
#define FAR 5000.0f       /* software has no far plane: this one is very far back */
#define MESH_SLOTS 2048
#define TEX_SLOTS 1024

/* mesh vertex: 52 bytes (n: face normal; sn: smooth normal of the corner, for glSmooth; lit: vertex light r, g, b
 * of a glMkMesh mesh with a light table, q = 0..255 for 0..2; anim: its animated part) */
typedef struct { float p[3]; int8_t n[4]; int8_t sn[4]; float cen[3]; float uv[2]; uint8_t col[4]; uint8_t lit[4]; uint8_t anim[4]; } Vtx;

/* vertex of a batch of small meshes (already in the world, with the texture cell): 60 bytes */
typedef struct { float p[3]; int8_t n[4]; int8_t sn[4]; float cen[3]; float uv[2]; uint8_t col[4]; float cell[4]; } BVtx;
#define BATCH_MAX_TRIS 64      /* meshes of up to this many triangles are batched */
#define BATCH_VERTS 49152      /* vertices per batch */
typedef struct { float f[29]; const GpuImage *im; int tw, th; } BatchKey;

typedef struct { const void *key; int n, cols, sm, lit; GLuint vbo; } MeshEnt;   /* sm: the buffer has the smooth normals; lit: the vertex light */
typedef struct { const void *key; int w, h; GLuint tex; } TexEnt;

typedef struct {
  GLuint prog;
  GLint aPos, aNrm, aSN, aCen, aUV, aCol, aCell, aLit, aAnim;
  GLint uM0, uM1, uM2, uC0, uC1, uC2, uEye, uR, uU, uF, uProj, uLit, uFog, uOpt, uOver, uFogCol, uTexS;
  GLint uTex, uTexSize, uTexOn, uK;
} Prog3D;

/* slots of the uniform cache of the 3D program */
enum { US_uM0, US_uM1, US_uM2, US_uC0, US_uC1, US_uC2, US_uEye, US_uR, US_uU, US_uF, US_uProj, US_uLit, US_uFog, US_uOpt, US_uOver,
       US_uFogCol, US_uTexS, US_uTexSize, US_uTexOn, US_uK, US_COUNT };

typedef struct {
  Gpu *g;
  int w, h;
  GLuint fbo_draw, tex_draw, rb_depth, fbo_done, tex_done, tex_ov;
  Prog3D p3;
  GLuint pq; GLint pq_aP, pq_aT, pq_uTex, pq_uKey;                                     /* quads: 2D layer, copy, screen */
  GLuint pb; GLint pb_aP, pb_aT, pb_uTex, pb_uTexSize, pb_uFog;                        /* billboards */
  GLuint pl; GLint pl_aPos, pl_uM0, pl_uM1, pl_uM2, pl_uEye, pl_uR, pl_uU, pl_uF, pl_uProj, pl_uColor;   /* lines */
  GLuint vbo_stream, vbo_batch;
  BVtx *bv; size_t bn; BatchKey bkey;   /* batch of small meshes */
  int mode; GLuint cur_prog, cur_tex, tex_blank; GLenum depth; int pq_key, blend;   /* OpenGL state already set */
  float ucache[US_COUNT][4];
  int bound;                       /* 1 if the drawing image is bound */
  MeshEnt meshes[MESH_SLOTS];
  TexEnt texs[TEX_SLOTS];
  Vtx *tmp; size_t tmpcap;
  uint32_t *pack; size_t packcap;   /* area of the 2D layer to upload */
  char info[256];
} Glr;

static Glr *R(Gpu *g) { return (Glr *)g->hwdata; }

/* ================= shaders ================= */
static const char *VS_3D =
  "attribute vec3 aPos; attribute vec3 aNrm; attribute vec3 aSN; attribute vec3 aCen; attribute vec2 aUV; attribute vec4 aCol; attribute vec4 aCell; attribute vec4 aLit; attribute vec4 aAnim;\n"
  "uniform vec4 uM0, uM1, uM2; uniform vec3 uC0, uC1, uC2; uniform vec2 uK;\n"
  "uniform vec3 uEye, uR, uU, uF; uniform vec4 uProj;\n"
  "uniform vec4 uLit; uniform vec4 uFog; uniform vec4 uOpt; uniform vec4 uOver; uniform vec3 uFogCol; uniform vec2 uTexS; uniform float uTexOn;\n"
  "varying vec4 vCol; varying vec2 vKF; varying vec2 vUV; varying vec4 vCell; varying vec3 vL;\n"
  "vec3 world(vec3 p) { return vec3(dot(uM0.xyz, p) + uM0.w, dot(uM1.xyz, p) + uM1.w, dot(uM2.xyz, p) + uM2.w); }\n"
  "void main() {\n"
  "  vec3 w = world(aPos), c = world(aCen);\n"
  "  vec3 n = vec3(dot(uC0, aNrm), dot(uC1, aNrm), dot(uC2, aNrm));\n"
  "  float side = 1.0;\n"
  "  if (dot(n, uEye - c) <= 0.0) {\n"                           /* face turned away from the camera */
  "    if (uOpt.x > 0.5) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }\n"
  "    n = -n; side = -1.0;\n"
  "  }\n"
  /* glSmooth (uOpt.z): the light of this vertex with its smooth normal, turned around with the face */
  "  if (uOpt.z > 0.5) n = side * vec3(dot(uC0, aSN), dot(uC1, aSN), dot(uC2, aSN));\n"
  "  float k = 1.0;\n"
  "  if (uFog.w > 0.5) { float l = length(n); float d = l > 0.0 ? dot(n, uLit.xyz) / l : 0.0; k = uLit.w + (1.0 - uLit.w) * max(d, 0.0); }\n"
  "  float ft = 0.0;\n"
  "  if (uFog.z > 0.5) ft = clamp((dot(c - uEye, uF) - uFog.x) / (uFog.y - uFog.x), 0.0, 1.0);\n"
  "  vec4 base = uOpt.y > 0.5 ? uOver : aCol;\n"
  /* untextured with alpha 0: the whole triangle is dropped here (a discard would slow down every fragment) */
  "  if (uTexOn < 0.5 && base.a < 0.5 / 255.0) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }\n"
  /* vertex light (uOpt.w): the light of the corner (0..2 per channel) times uK.x plus its animated part times uK.y,
   * instead of glLight and glAmbient */
  "  vec3 L = uOpt.w > 0.5 ? (aLit.rgb * uK.x + aAnim.rgb * uK.y) * (255.0 / 127.5) : vec3(k);\n"
  /* the color is lit (and clamped, the light goes up to 2) per pixel, like the software renderer */
  "  vCol = base;\n"
  "  vL = L;\n"
  "  vKF = vec2(k, ft);\n"
  "  vUV = aUV * uTexS;\n"
  "  vCell = aCell;\n"
  "  vec3 d = w - uEye;\n"
  "  float vz = dot(d, uF);\n"
  "  gl_Position = vec4(dot(d, uR) * uProj.x, dot(d, uU) * uProj.y, vz * uProj.z + uProj.w, vz);\n"
  "}\n";

#define FS_PRECISION \
  "#ifdef GL_ES\n#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n#endif\n"

static const char *FS_3D = FS_PRECISION
  "varying vec4 vCol; varying vec2 vKF; varying vec2 vUV; varying vec4 vCell; varying vec3 vL;\n"
  "uniform sampler2D uTex; uniform vec2 uTexSize; uniform float uTexOn; uniform vec3 uFogCol;\n"
  "void main() {\n"
  "  if (uTexOn < 0.5) { vec3 b = min(vCol.rgb * vL, 1.0); gl_FragColor = vec4(b + (uFogCol - b) * vKF.y, vCol.a); return; }\n"
  "  vec2 t = mod(floor(vUV), vCell.zw);\n"                       /* repeat inside the cell */
  "  vec4 tx = texture2D(uTex, (vCell.xy + t + 0.5) / uTexSize);\n"
  "  if (tx.a < 0.5 / 255.0) discard;\n"                          /* alpha 0: neither color nor depth */
  "  vec3 c = min(tx.rgb * vL, 1.0);\n"
  "  gl_FragColor = vec4(c + (uFogCol - c) * vKF.y, tx.a);\n"
  "}\n";

static const char *VS_QUAD =
  "attribute vec2 aP; attribute vec2 aT; varying vec2 vT;\n"
  "void main() { vT = aT; gl_Position = vec4(aP, 0.0, 1.0); }\n";
static const char *FS_QUAD = FS_PRECISION
  "uniform sampler2D uTex; uniform float uKey; varying vec2 vT;\n"
  /* uKey 0: opaque copy; 1: 2D layer with premultiplied alpha (blended with ONE, ONE_MINUS_SRC_ALPHA) */
  "void main() {\n"
  "  vec4 c = texture2D(uTex, vT);\n"
  "  if (uKey > 0.5) { if (c.a < 0.5 / 255.0) discard; gl_FragColor = c; return; }\n"
  "  gl_FragColor = vec4(c.rgb, 1.0);\n"
  "}\n";

static const char *VS_BILL =
  "attribute vec3 aP; attribute vec2 aT; varying vec2 vT;\n"
  "void main() { vT = aT; gl_Position = vec4(aP, 1.0); }\n";
static const char *FS_BILL = FS_PRECISION
  "uniform sampler2D uTex; uniform vec2 uTexSize; uniform vec4 uFog; varying vec2 vT;\n"
  "void main() {\n"
  "  vec4 c = texture2D(uTex, (floor(vT) + 0.5) / uTexSize);\n"
  "  if (c.a < 0.5 / 255.0) discard;\n"
  "  gl_FragColor = vec4(c.rgb + (uFog.rgb - c.rgb) * uFog.a, c.a);\n"
  "}\n";

static const char *VS_LINE =
  "attribute vec3 aPos; uniform vec4 uM0, uM1, uM2; uniform vec3 uEye, uR, uU, uF; uniform vec4 uProj;\n"
  "void main() {\n"
  "  vec3 d = vec3(dot(uM0.xyz, aPos) + uM0.w, dot(uM1.xyz, aPos) + uM1.w, dot(uM2.xyz, aPos) + uM2.w) - uEye;\n"
  "  float vz = dot(d, uF);\n"
  "  gl_Position = vec4(dot(d, uR) * uProj.x, dot(d, uU) * uProj.y, vz * uProj.z + uProj.w, vz);\n"
  "}\n";
static const char *FS_LINE = FS_PRECISION
  "uniform vec4 uColor; void main() { gl_FragColor = uColor; }\n";

static GLuint compile(GLenum type, const char *src, char *err, size_t errlen) {
  const char *parts[2] = {GLSL_HEAD, src};
  GLuint s = glCreateShader(type);
  glShaderSource(s, 2, parts, NULL);
  glCompileShader(s);
  GLint ok = 0; glGetShaderiv(s, GL_COMPILE_STATUS, &ok);
  if (!ok) {
    char log[512] = ""; glGetShaderInfoLog(s, sizeof log, NULL, log);
    snprintf(err, errlen, "shader: %s", log);
    glDeleteShader(s);
    return 0;
  }
  return s;
}
static GLuint program(const char *vs, const char *fs, char *err, size_t errlen) {
  GLuint v = compile(GL_VERTEX_SHADER, vs, err, errlen); if (!v) return 0;
  GLuint f = compile(GL_FRAGMENT_SHADER, fs, err, errlen); if (!f) { glDeleteShader(v); return 0; }
  GLuint p = glCreateProgram();
  glAttachShader(p, v); glAttachShader(p, f);
  glLinkProgram(p);
  glDeleteShader(v); glDeleteShader(f);
  GLint ok = 0; glGetProgramiv(p, GL_LINK_STATUS, &ok);
  if (!ok) { char log[512] = ""; glGetProgramInfoLog(p, sizeof log, NULL, log); snprintf(err, errlen, "program: %s", log); glDeleteProgram(p); return 0; }
  return p;
}

/* ================= textures ================= */
static void batch_flush(Glr *r);
static GLuint new_tex(int w, int h, const void *rgba) {
  GLuint t; glGenTextures(1, &t);
  glBindTexture(GL_TEXTURE_2D, t);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
  glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
  glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, rgba);
  return t;
}
static size_t hash_ptr(const void *p, size_t n) { uintptr_t v = (uintptr_t)p; v ^= v >> 17; v *= 0x9E3779B97F4A7C15ull; return (size_t)(v >> 7) % n; }

/* texture of an image (its pixels are already RGBA bytes) */
static GLuint image_tex(Glr *r, const GpuImage *im) {
  size_t i = hash_ptr(im->px, TEX_SLOTS);
  for (size_t k = 0; k < TEX_SLOTS; k++, i = (i + 1) % TEX_SLOTS) {
    TexEnt *e = &r->texs[i];
    if (e->key == im->px && e->w == im->w && e->h == im->h) return e->tex;
    if (!e->key) {
      e->key = im->px; e->w = im->w; e->h = im->h; e->tex = new_tex(im->w, im->h, im->px);
      r->cur_tex = e->tex;   /* new_tex left it bound */
      return e->tex;
    }
  }
  return 0;   /* table full: should not happen (64 images + 256 sprites) */
}

void glr_forget(Gpu *g, const void *px) {
  Glr *r = R(g); if (!r) return;
  for (size_t i = 0; i < TEX_SLOTS; i++) if (r->texs[i].key == px) {
    batch_flush(r);                                  /* the batch may be using it */
    if (r->cur_tex == r->texs[i].tex) { glBindTexture(GL_TEXTURE_2D, r->tex_blank); r->cur_tex = r->tex_blank; }
    glDeleteTextures(1, &r->texs[i].tex);
    /* remove from the table and relocate the following ones (open addressing) */
    r->texs[i].key = NULL;
    for (size_t j = (i + 1) % TEX_SLOTS; r->texs[j].key; j = (j + 1) % TEX_SLOTS) {
      TexEnt e = r->texs[j]; r->texs[j].key = NULL;
      size_t h = hash_ptr(e.key, TEX_SLOTS);
      while (r->texs[h].key) h = (h + 1) % TEX_SLOTS;
      r->texs[h] = e;
    }
    return;
  }
}

/* ================= common state ================= */
/* Changing OpenGL state is expensive (especially on small GPUs like the Mali): what is already set
 * is remembered and only what is needed is changed. */
enum { M_NONE, M_MESH, M_BATCH, M_QUAD, M_BILL, M_LINE };

static void attribs(Glr *r, int m, int on) {
  Prog3D *P = &r->p3;
  GLint list[8] = {-1, -1, -1, -1, -1, -1, -1, -1};
  switch (m) {
    case M_MESH: case M_BATCH:
      list[0] = P->aPos; list[1] = P->aNrm; list[2] = P->aCen; list[3] = P->aUV; list[4] = P->aCol; list[6] = P->aSN;
      if (m == M_BATCH) list[5] = P->aCell;
      else { list[5] = P->aAnim; list[7] = P->aLit; }   /* the batch never has vertex light (lit meshes use their buffer) */
      break;
    case M_QUAD: list[0] = r->pq_aP; list[1] = r->pq_aT; break;
    case M_BILL: list[0] = r->pb_aP; list[1] = r->pb_aT; break;
    case M_LINE: list[0] = r->pl_aPos; break;
  }
  for (int i = 0; i < 8; i++) if (list[i] >= 0) { if (on) glEnableVertexAttribArray(list[i]); else glDisableVertexAttribArray(list[i]); }
}
static void set_mode(Glr *r, int m) {
  if (r->mode == m) return;
  attribs(r, r->mode, 0);
  GLuint prog = m == M_MESH || m == M_BATCH ? r->p3.prog : m == M_QUAD ? r->pq : m == M_BILL ? r->pb : m == M_LINE ? r->pl : 0;
  if (prog != r->cur_prog) { glUseProgram(prog); r->cur_prog = prog; }
  attribs(r, m, 1);
  r->mode = m;
}
/* blending: 0 off, 1 alpha (SRC_ALPHA, ONE_MINUS_SRC_ALPHA), 2 premultiplied (ONE, ONE_MINUS_SRC_ALPHA) */
static void blending(Glr *r, int b) {
  if (r->blend == b) return;
  if (!b) glDisable(GL_BLEND);
  else { if (!r->blend) glEnable(GL_BLEND); glBlendFunc(b == 1 ? GL_SRC_ALPHA : GL_ONE, GL_ONE_MINUS_SRC_ALPHA); }
  r->blend = b;
}
/* 3D blends with the alpha of its colors */
static void blend3d(Glr *r) { blending(r, 1); }
/* depth test: 0 = off, or the function (GL_LESS, GL_LEQUAL) */
static void depth(Glr *r, GLenum f) {
  if (r->depth == f) return;
  if (!f) glDisable(GL_DEPTH_TEST);
  else { if (!r->depth) glEnable(GL_DEPTH_TEST); glDepthFunc(f); }
  r->depth = f;
}
static void bind_tex(Glr *r, GLuint t) {
  if (r->cur_tex == t) return;
  glBindTexture(GL_TEXTURE_2D, t);
  r->cur_tex = t;
}
/* uniforms of the 3D program, only if they changed */
static void u4(Glr *r, int slot, GLint loc, float a, float b, float c, float d) {
  float *v = r->ucache[slot];
  if (v[0] == a && v[1] == b && v[2] == c && v[3] == d) return;
  v[0] = a; v[1] = b; v[2] = c; v[3] = d;
  glUniform4f(loc, a, b, c, d);
}
#define U4(r, n, a, b, c, d) u4(r, US_##n, (r)->p3.n, a, b, c, d)
#define U3(r, n, a, b, c) do { float *v_ = (r)->ucache[US_##n]; if (v_[0] != (a) || v_[1] != (b) || v_[2] != (c)) { v_[0] = (a); v_[1] = (b); v_[2] = (c); glUniform3f((r)->p3.n, v_[0], v_[1], v_[2]); } } while (0)
#define U2(r, n, a, b) do { float *v_ = (r)->ucache[US_##n]; if (v_[0] != (a) || v_[1] != (b)) { v_[0] = (a); v_[1] = (b); glUniform2f((r)->p3.n, v_[0], v_[1]); } } while (0)
#define U1(r, n, a) do { float *v_ = (r)->ucache[US_##n]; if (v_[0] != (a)) { v_[0] = (a); glUniform1f((r)->p3.n, v_[0]); } } while (0)

static void use_draw_target(Glr *r) {
  if (r->bound) return;
  glBindFramebuffer(GL_FRAMEBUFFER, r->fbo_draw);
  glViewport(0, 0, r->w, r->h);
  r->bound = 1;
}
static void proj(Glr *r, float *p) {
  Gpu *g = r->g;
  p[0] = g->focal / (g->w / 2.0f); p[1] = g->focal / (g->h / 2.0f);
  p[2] = (FAR + NEAR) / (FAR - NEAR); p[3] = -2 * FAR * NEAR / (FAR - NEAR);
}

static void batch_flush(Glr *r);

static void hw_cls(Gpu *g, uint32_t c) {
  Glr *r = R(g);
  r->bn = 0;                 /* what was batched would be erased anyway */
  use_draw_target(r);
  glClearColor((c & 255) / 255.0f, ((c >> 8) & 255) / 255.0f, ((c >> 16) & 255) / 255.0f, 1);
  glDepthMask(GL_TRUE);
  CLEAR_DEPTH(1);
  glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
}

/* draws a textured quad: pos in NDC (x0,y0)-(x1,y1), texture coords (s0,t0)-(s1,t1) */
static void quad(Glr *r, GLuint tex, int key, float x0, float y0, float x1, float y1, float s0, float t0, float s1, float t1) {
  float v[16] = {x0, y0, s0, t0, x1, y0, s1, t0, x0, y1, s0, t1, x1, y1, s1, t1};
  set_mode(r, M_QUAD);
  glBindBuffer(GL_ARRAY_BUFFER, r->vbo_stream);
  glBufferData(GL_ARRAY_BUFFER, sizeof v, v, GL_STREAM_DRAW);
  glVertexAttribPointer(r->pq_aP, 2, GL_FLOAT, GL_FALSE, 16, (void *)0);
  glVertexAttribPointer(r->pq_aT, 2, GL_FLOAT, GL_FALSE, 16, (void *)8);
  bind_tex(r, tex);
  if (r->pq_key != key) { glUniform1f(r->pq_uKey, (float)key); r->pq_key = key; }
  depth(r, 0);
  blending(r, 0);
  glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
}

/* composites the 2D layer (gpu->fb, row 0 at the top) over the image and clears it. Only uploads and composites
 * the drawn areas (a small HUD does not force moving the whole screen, which is expensive on the board) */
static void hw_flush2d(Gpu *g) {
  Glr *r = R(g);
  batch_flush(r);
  float v[GPU_BANDS * 24]; int nv = 0;
  for (int b = 0; b < GPU_BANDS; b++) {
    if (g->band_x1[b] < g->band_x0[b]) continue;
    /* merge consecutive bands into a single rectangle */
    int x0 = g->band_x0[b], x1 = g->band_x1[b], e = b;
    while (e + 1 < GPU_BANDS && g->band_x1[e + 1] >= g->band_x0[e + 1]) {
      e++;
      if (g->band_x0[e] < x0) x0 = g->band_x0[e];
      if (g->band_x1[e] > x1) x1 = g->band_x1[e];
    }
    int y0 = b * GPU_BAND, y1 = e == GPU_BANDS - 1 ? r->h : (e + 1) * GPU_BAND;
    if (y1 > r->h) y1 = r->h;
    int ww = x1 - x0 + 1, hh = y1 - y0;
    if (ww > 0 && hh > 0) {
      /* OpenGL ES 2 cannot upload part of a row: the rectangle is packed first */
      if ((size_t)ww * hh > r->packcap) { r->packcap = (size_t)ww * hh; r->pack = realloc(r->pack, r->packcap * 4); }
      for (int y = 0; y < hh; y++) memcpy(r->pack + (size_t)y * ww, g->fb + (size_t)(y0 + y) * r->w + x0, (size_t)ww * 4);
      use_draw_target(r);
      bind_tex(r, r->tex_ov);
      glPixelStorei(GL_UNPACK_ALIGNMENT, 4);
      glTexSubImage2D(GL_TEXTURE_2D, 0, x0, y0, ww, hh, GL_RGBA, GL_UNSIGNED_BYTE, r->pack);
      float X0 = 2.0f * x0 / r->w - 1, X1 = 2.0f * (x1 + 1) / r->w - 1, Y0 = 1 - 2.0f * y0 / r->h, Y1 = 1 - 2.0f * y1 / r->h;
      float S0 = (float)x0 / r->w, S1 = (float)(x1 + 1) / r->w, T0 = (float)y0 / r->h, T1 = (float)y1 / r->h;
      float q[24] = {X0, Y0, S0, T0, X1, Y0, S1, T0, X0, Y1, S0, T1, X1, Y0, S1, T0, X1, Y1, S1, T1, X0, Y1, S0, T1};
      memcpy(v + nv * 4, q, sizeof q); nv += 6;
    }
    b = e;
  }
  if (nv) {
    set_mode(r, M_QUAD);
    glBindBuffer(GL_ARRAY_BUFFER, r->vbo_stream);
    glBufferData(GL_ARRAY_BUFFER, (GLsizeiptr)(nv * 16), v, GL_STREAM_DRAW);
    glVertexAttribPointer(r->pq_aP, 2, GL_FLOAT, GL_FALSE, 16, (void *)0);
    glVertexAttribPointer(r->pq_aT, 2, GL_FLOAT, GL_FALSE, 16, (void *)8);
    bind_tex(r, r->tex_ov);
    if (r->pq_key != 1) { glUniform1f(r->pq_uKey, 1.0f); r->pq_key = 1; }
    depth(r, 0);
    blending(r, 2);
    glDrawArrays(GL_TRIANGLES, 0, nv);
  }
  gpu_clear_dirty(g);
}

static uint32_t hw_pget(Gpu *g, int x, int y) {
  Glr *r = R(g);
  batch_flush(r);
  use_draw_target(r);
  uint8_t p[4] = {0};
  glReadPixels(x, r->h - 1 - y, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, p);
  return px_make(p[0], p[1], p[2], 255);
}

/* ================= meshes ================= */
static Vtx *tmp_verts(Glr *r, size_t n) {
  if (n > r->tmpcap) { r->tmpcap = n * 2; r->tmp = realloc(r->tmp, r->tmpcap * sizeof(Vtx)); }
  return r->tmp;
}
static void face_normal(const float *a, const float *b, const float *c, float *n) {
  float ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  n[0] = uy * vz - uz * vy; n[1] = uz * vx - ux * vz; n[2] = ux * vy - uy * vx;
  float l = sqrtf(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]); if (l > 0) { n[0] /= l; n[1] /= l; n[2] /= l; }
}
static inline void set_col(uint8_t *o, uint32_t c) { o[0] = (uint8_t)c; o[1] = (uint8_t)(c >> 8); o[2] = (uint8_t)(c >> 16); o[3] = (uint8_t)(c >> 24); }
static void fill_verts(Glr *r, Vtx *out, const float *t, const float *uv, int n, const uint32_t *colors, const float *sn, const uint8_t *light,
                       const uint8_t *anim) {
  for (int i = 0; i < n; i++) {
    const float *a = t + i * 9, *b = a + 3, *c = a + 6;
    float nn[3]; face_normal(a, b, c, nn);
    float cen[3] = {(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3};
    uint32_t pc = colors ? colors[i] : r->g->pal32[63];
    for (int k = 0; k < 3; k++) {
      Vtx *v = &out[i * 3 + k];
      memcpy(v->p, a + k * 3, sizeof v->p);
      v->n[0] = (int8_t)lroundf(nn[0] * 127); v->n[1] = (int8_t)lroundf(nn[1] * 127); v->n[2] = (int8_t)lroundf(nn[2] * 127); v->n[3] = 0;
      const float *q = sn && !isnan(sn[i * 9]) ? sn + i * 9 + k * 3 : nn;   /* NaN: a flat triangle */
      v->sn[0] = (int8_t)lroundf(q[0] * 127); v->sn[1] = (int8_t)lroundf(q[1] * 127); v->sn[2] = (int8_t)lroundf(q[2] * 127); v->sn[3] = 0;
      memcpy(v->cen, cen, sizeof cen);
      v->uv[0] = uv ? uv[i * 6 + k * 2] : 0; v->uv[1] = uv ? uv[i * 6 + k * 2 + 1] : 0;
      set_col(v->col, pc);
      if (light) { v->lit[0] = light[i * 9 + k * 3]; v->lit[1] = light[i * 9 + k * 3 + 1]; v->lit[2] = light[i * 9 + k * 3 + 2]; }
      else v->lit[0] = v->lit[1] = v->lit[2] = 0;
      v->lit[3] = 0;
      if (anim) { v->anim[0] = anim[i * 9 + k * 3]; v->anim[1] = anim[i * 9 + k * 3 + 1]; v->anim[2] = anim[i * 9 + k * 3 + 2]; }
      else v->anim[0] = v->anim[1] = v->anim[2] = 0;
      v->anim[3] = 0;
    }
  }
}
/* VBO of a fixed mesh (primitives and glMkMesh do not change after creation); NULL if it must be streamed */
static MeshEnt *mesh_vbo(Glr *r, const float *t, const float *uv, int n, const uint32_t *colors, const float *sn, const uint8_t *light,
                         const uint8_t *anim) {
  size_t i = hash_ptr(t, MESH_SLOTS);
  for (size_t k = 0; k < MESH_SLOTS; k++, i = (i + 1) % MESH_SLOTS) {
    MeshEnt *e = &r->meshes[i];
    if (e->key == t && e->n == n && e->cols == (colors != NULL)) {
      if (sn && !e->sm) {   /* first time drawn with glSmooth: the buffer gets the smooth normals */
        Vtx *v = tmp_verts(r, (size_t)n * 3);
        fill_verts(r, v, t, uv, n, colors, sn, light, anim);
        glBindBuffer(GL_ARRAY_BUFFER, e->vbo);
        glBufferData(GL_ARRAY_BUFFER, (GLsizeiptr)(sizeof(Vtx) * n * 3), v, GL_STATIC_DRAW);
        e->sm = 1;
      }
      return e;
    }
    if (!e->key) {
      Vtx *v = tmp_verts(r, (size_t)n * 3);
      fill_verts(r, v, t, uv, n, colors, sn, light, anim);
      glGenBuffers(1, &e->vbo);
      glBindBuffer(GL_ARRAY_BUFFER, e->vbo);
      glBufferData(GL_ARRAY_BUFFER, (GLsizeiptr)(sizeof(Vtx) * n * 3), v, GL_STATIC_DRAW);
      e->key = t; e->n = n; e->cols = colors != NULL; e->sm = sn != NULL; e->lit = light != NULL;
      return e;
    }
  }
  return NULL;
}

/* What all the triangles of one batched draw share: camera, light, fog, culling and
 * texture. The model matrix, the color and the texture cell go in each vertex. */
static void make_key(Gpu *g, int tex, BatchKey *k) {
  memset(k, 0, sizeof *k);
  float p[4]; proj(R(g), p);
  float v[] = {g->ex, g->ey, g->ez, g->rx, g->ry, g->rz, g->ux, g->uy, g->uz, g->fx, g->fy, g->fz, p[0], p[1], p[2], p[3],
               g->lx, g->ly, g->lz, g->ambient, g->fog_near, g->fog_far, g->fog_on ? 1.0f : 0.0f, g->lighting ? 1.0f : 0.0f,
               g->fog_r / 255.0f, g->fog_g / 255.0f, g->fog_b / 255.0f, g->culling ? 1.0f : 0.0f, g->smooth && g->lighting ? 1.0f : 0.0f};
  memcpy(k->f, v, sizeof v);
  if (tex) { k->im = g->tex; k->tw = g->tex->w; k->th = g->tex->h; }
}
/* uniforms derived from the key */
static void key_uniforms(Glr *r, const BatchKey *k) {
  const float *f = k->f;
  U3(r, uEye, f[0], f[1], f[2]); U3(r, uR, f[3], f[4], f[5]); U3(r, uU, f[6], f[7], f[8]); U3(r, uF, f[9], f[10], f[11]);
  U4(r, uProj, f[12], f[13], f[14], f[15]);
  U4(r, uLit, f[16], f[17], f[18], f[19]);
  U4(r, uFog, f[20], f[21], f[22], f[23]);
  U3(r, uFogCol, f[24], f[25], f[26]);
  U1(r, uTexOn, k->im ? 1.0f : 0.0f);
  if (k->im) {
    glActiveTexture(GL_TEXTURE0);
    bind_tex(r, image_tex(r, k->im));
    U2(r, uTexSize, (float)k->tw, (float)k->th);
  }
}

/* draws what was batched */
static void batch_flush(Glr *r) {
  if (!r->bn) return;
  use_draw_target(r);
  set_mode(r, M_BATCH);
  key_uniforms(r, &r->bkey);
  U4(r, uM0, 1, 0, 0, 0); U4(r, uM1, 0, 1, 0, 0); U4(r, uM2, 0, 0, 1, 0);
  U3(r, uC0, 1, 0, 0); U3(r, uC1, 0, 1, 0); U3(r, uC2, 0, 0, 1);
  U4(r, uOpt, r->bkey.f[27], 0, r->bkey.f[28], 0);
  U2(r, uTexS, 1, 1);
  glBindBuffer(GL_ARRAY_BUFFER, r->vbo_batch);
  glBufferData(GL_ARRAY_BUFFER, (GLsizeiptr)(sizeof(BVtx) * r->bn), r->bv, GL_STREAM_DRAW);
  Prog3D *P = &r->p3;
  glVertexAttribPointer(P->aPos, 3, GL_FLOAT, GL_FALSE, sizeof(BVtx), (void *)offsetof(BVtx, p));
  glVertexAttribPointer(P->aNrm, 3, GL_BYTE, GL_TRUE, sizeof(BVtx), (void *)offsetof(BVtx, n));
  glVertexAttribPointer(P->aSN, 3, GL_BYTE, GL_TRUE, sizeof(BVtx), (void *)offsetof(BVtx, sn));
  glVertexAttribPointer(P->aCen, 3, GL_FLOAT, GL_FALSE, sizeof(BVtx), (void *)offsetof(BVtx, cen));
  glVertexAttribPointer(P->aUV, 2, GL_FLOAT, GL_FALSE, sizeof(BVtx), (void *)offsetof(BVtx, uv));
  glVertexAttribPointer(P->aCol, 4, GL_UNSIGNED_BYTE, GL_TRUE, sizeof(BVtx), (void *)offsetof(BVtx, col));
  if (P->aCell >= 0) glVertexAttribPointer(P->aCell, 4, GL_FLOAT, GL_FALSE, sizeof(BVtx), (void *)offsetof(BVtx, cell));
  depth(r, GL_LESS);
  blend3d(r);
  glDrawArrays(GL_TRIANGLES, 0, (GLsizei)r->bn);
  r->bn = 0;
}

/* adds a small mesh to the batch, already transformed to the world (as the shader does with big meshes) */
static void batch_add(Glr *r, const BatchKey *k, const float *t, const float *uv, int n, uint32_t c, const uint32_t *colors, const float *sn) {
  Gpu *g = r->g;
  if (r->bn && (memcmp(k, &r->bkey, sizeof *k) || r->bn + (size_t)n * 3 > BATCH_VERTS)) batch_flush(r);
  if (!r->bn) r->bkey = *k;
  const float *m = g->m;
  float a0 = m[0], a1 = m[1], a2 = m[2], b0 = m[4], b1 = m[5], b2 = m[6], c0 = m[8], c1 = m[9], c2 = m[10];
  float C[9] = {b1 * c2 - b2 * c1, b2 * c0 - b0 * c2, b0 * c1 - b1 * c0,
                c1 * a2 - c2 * a1, c2 * a0 - c0 * a2, c0 * a1 - c1 * a0,
                a1 * b2 - a2 * b1, a2 * b0 - a0 * b2, a0 * b1 - a1 * b0};
  int tex = k->im != NULL;
  float su = tex ? g->trw * g->tru : 0, sv = tex ? g->trh * g->trv : 0;
  float cell[4] = {(float)g->trx, (float)g->try_, (float)g->trw, (float)g->trh};
  BVtx *out = r->bv + r->bn;
  for (int i = 0; i < n; i++) {
    const float *p = t + i * 9;
    float w[9];
    for (int q = 0; q < 3; q++) {
      float x = p[q * 3], y = p[q * 3 + 1], z = p[q * 3 + 2];
      w[q * 3] = m[0] * x + m[1] * y + m[2] * z + m[3];
      w[q * 3 + 1] = m[4] * x + m[5] * y + m[6] * z + m[7];
      w[q * 3 + 2] = m[8] * x + m[9] * y + m[10] * z + m[11];
    }
    float nl[3]; face_normal(p, p + 3, p + 6, nl);
    float nw[3] = {C[0] * nl[0] + C[1] * nl[1] + C[2] * nl[2], C[3] * nl[0] + C[4] * nl[1] + C[5] * nl[2], C[6] * nl[0] + C[7] * nl[1] + C[8] * nl[2]};
    float l = sqrtf(nw[0] * nw[0] + nw[1] * nw[1] + nw[2] * nw[2]); if (l > 0) { nw[0] /= l; nw[1] /= l; nw[2] /= l; }
    float cen[3] = {(w[0] + w[3] + w[6]) / 3, (w[1] + w[4] + w[7]) / 3, (w[2] + w[5] + w[8]) / 3};
    uint32_t pc = colors ? colors[i] : c;
    for (int q = 0; q < 3; q++, out++) {
      memcpy(out->p, w + q * 3, sizeof out->p);
      out->n[0] = (int8_t)lroundf(nw[0] * 127); out->n[1] = (int8_t)lroundf(nw[1] * 127); out->n[2] = (int8_t)lroundf(nw[2] * 127); out->n[3] = 0;
      float sw[3] = {nw[0], nw[1], nw[2]};   /* smooth normal to the world (without them: the face normal) */
      if (sn && !isnan(sn[i * 9])) {         /* NaN: a flat triangle */
        const float *s0 = sn + i * 9 + q * 3;
        sw[0] = C[0] * s0[0] + C[1] * s0[1] + C[2] * s0[2]; sw[1] = C[3] * s0[0] + C[4] * s0[1] + C[5] * s0[2]; sw[2] = C[6] * s0[0] + C[7] * s0[1] + C[8] * s0[2];
        float sl = sqrtf(sw[0] * sw[0] + sw[1] * sw[1] + sw[2] * sw[2]); if (sl > 0) { sw[0] /= sl; sw[1] /= sl; sw[2] /= sl; }
      }
      out->sn[0] = (int8_t)lroundf(sw[0] * 127); out->sn[1] = (int8_t)lroundf(sw[1] * 127); out->sn[2] = (int8_t)lroundf(sw[2] * 127); out->sn[3] = 0;
      memcpy(out->cen, cen, sizeof cen);
      out->uv[0] = uv ? uv[i * 6 + q * 2] * su : 0; out->uv[1] = uv ? uv[i * 6 + q * 2 + 1] * sv : 0;
      set_col(out->col, pc);
      memcpy(out->cell, cell, sizeof cell);
    }
  }
  r->bn += (size_t)n * 3;
}

static void hw_tris(Gpu *g, const float *t, const float *uv, int n, uint32_t c, const uint32_t *colors, const float *sn,
                    const uint8_t *light, const uint8_t *anim, float lk) {
  if (n <= 0) return;
  Glr *r = R(g);
  int tex = uv && g->tex_on && g->tex;
  BatchKey k; make_key(g, tex, &k);
  /* small meshes (floors, walls, cubes) are batched and drawn at once */
  /* (meshes with vertex light always use their own buffer: it keeps the light of each corner) */
  if (n <= BATCH_MAX_TRIS && !light) { batch_add(r, &k, t, uv, n, c, colors, sn); return; }
  batch_flush(r);
  MeshEnt *e = mesh_vbo(r, t, uv, n, colors, light ? NULL : sn, light, anim);
  if (!e && light) return;   /* table full: should not happen */
  if (!e) {   /* table full: should not happen; drawn in pieces in batches */
    for (int i = 0; i < n; i += BATCH_MAX_TRIS) {
      int q = n - i < BATCH_MAX_TRIS ? n - i : BATCH_MAX_TRIS;
      batch_add(r, &k, t + i * 9, uv ? uv + i * 6 : NULL, q, c, colors ? colors + i : NULL, sn ? sn + i * 9 : NULL);
    }
    return;
  }
  use_draw_target(r);
  set_mode(r, M_MESH);
  Prog3D *P = &r->p3;
  key_uniforms(r, &k);
  /* model matrix and its cofactor matrix (takes the normals to the world, with the right sign) */
  const float *m = g->m;
  float a0 = m[0], a1 = m[1], a2 = m[2], b0 = m[4], b1 = m[5], b2 = m[6], c0 = m[8], c1 = m[9], c2 = m[10];
  U4(r, uM0, m[0], m[1], m[2], m[3]); U4(r, uM1, m[4], m[5], m[6], m[7]); U4(r, uM2, m[8], m[9], m[10], m[11]);
  U3(r, uC0, b1 * c2 - b2 * c1, b2 * c0 - b0 * c2, b0 * c1 - b1 * c0);
  U3(r, uC1, c1 * a2 - c2 * a1, c2 * a0 - c0 * a2, c0 * a1 - c1 * a0);
  U3(r, uC2, a1 * b2 - a2 * b1, a2 * b0 - a0 * b2, a0 * b1 - a1 * b0);
  U4(r, uOpt, k.f[27], colors ? 0.0f : 1.0f, light ? 0.0f : k.f[28], light ? 1.0f : 0.0f);
  if (light) U2(r, uK, anim ? 1.0f : lk, anim ? lk : 0.0f);
  U4(r, uOver, (c & 255) / 255.0f, ((c >> 8) & 255) / 255.0f, ((c >> 16) & 255) / 255.0f, (c >> 24) / 255.0f);
  if (tex) {
    U2(r, uTexS, g->trw * g->tru, g->trh * g->trv);
    if (P->aCell >= 0) glVertexAttrib4f(P->aCell, (float)g->trx, (float)g->try_, (float)g->trw, (float)g->trh);
  }
  glBindBuffer(GL_ARRAY_BUFFER, e->vbo);
  glVertexAttribPointer(P->aPos, 3, GL_FLOAT, GL_FALSE, sizeof(Vtx), (void *)offsetof(Vtx, p));
  glVertexAttribPointer(P->aNrm, 3, GL_BYTE, GL_TRUE, sizeof(Vtx), (void *)offsetof(Vtx, n));
  glVertexAttribPointer(P->aSN, 3, GL_BYTE, GL_TRUE, sizeof(Vtx), (void *)offsetof(Vtx, sn));
  glVertexAttribPointer(P->aCen, 3, GL_FLOAT, GL_FALSE, sizeof(Vtx), (void *)offsetof(Vtx, cen));
  glVertexAttribPointer(P->aUV, 2, GL_FLOAT, GL_FALSE, sizeof(Vtx), (void *)offsetof(Vtx, uv));
  glVertexAttribPointer(P->aCol, 4, GL_UNSIGNED_BYTE, GL_TRUE, sizeof(Vtx), (void *)offsetof(Vtx, col));
  if (P->aLit >= 0) glVertexAttribPointer(P->aLit, 4, GL_UNSIGNED_BYTE, GL_TRUE, sizeof(Vtx), (void *)offsetof(Vtx, lit));
  if (P->aAnim >= 0) glVertexAttribPointer(P->aAnim, 4, GL_UNSIGNED_BYTE, GL_TRUE, sizeof(Vtx), (void *)offsetof(Vtx, anim));
  depth(r, GL_LESS);
  blend3d(r);
  glDrawArrays(GL_TRIANGLES, 0, n * 3);
}

static void hw_line3(Gpu *g, const float *a, const float *b, uint32_t c) {
  Glr *r = R(g);
  batch_flush(r);
  use_draw_target(r);
  set_mode(r, M_LINE);
  const float *m = g->m;
  glUniform4f(r->pl_uM0, m[0], m[1], m[2], m[3]); glUniform4f(r->pl_uM1, m[4], m[5], m[6], m[7]); glUniform4f(r->pl_uM2, m[8], m[9], m[10], m[11]);
  glUniform3f(r->pl_uEye, g->ex, g->ey, g->ez);
  glUniform3f(r->pl_uR, g->rx, g->ry, g->rz); glUniform3f(r->pl_uU, g->ux, g->uy, g->uz); glUniform3f(r->pl_uF, g->fx, g->fy, g->fz);
  float p[4]; proj(r, p); glUniform4f(r->pl_uProj, p[0], p[1], p[2], p[3]);
  glUniform4f(r->pl_uColor, (c & 255) / 255.0f, ((c >> 8) & 255) / 255.0f, ((c >> 16) & 255) / 255.0f, (c >> 24) / 255.0f);
  float v[6] = {a[0], a[1], a[2], b[0], b[1], b[2]};
  glBindBuffer(GL_ARRAY_BUFFER, r->vbo_stream);
  glBufferData(GL_ARRAY_BUFFER, sizeof v, v, GL_STREAM_DRAW);
  glVertexAttribPointer(r->pl_aPos, 3, GL_FLOAT, GL_FALSE, 12, (void *)0);
  depth(r, GL_LEQUAL);
  blend3d(r);
  glDrawArrays(GL_LINES, 0, 2);
}

static void hw_billboard(Gpu *g, const GpuImage *im, int rx, int ry, int rw, int rh, int x0, int y0, int x1, int y1, float vz, float ft) {
  Glr *r = R(g);
  batch_flush(r);
  use_draw_target(r);
  float p[4]; proj(r, p);
  float z = p[2] + p[3] / vz;                                   /* the same depth as a mesh at vz */
  float X0 = 2.0f * x0 / r->w - 1, X1 = 2.0f * x1 / r->w - 1, Y0 = 1 - 2.0f * y0 / r->h, Y1 = 1 - 2.0f * y1 / r->h;
  /* like the software renderer: pixel x takes column rx + (x - x0) * rw / width (without the half pixel) */
  float du = (float)rw / (x1 - x0), dv = (float)rh / (y1 - y0);
  float s0 = rx - 0.5f * du, s1 = rx + rw - 0.5f * du, t0 = ry - 0.5f * dv, t1 = ry + rh - 0.5f * dv;
  float v[20] = {X0, Y0, z, s0, t0, X1, Y0, z, s1, t0, X0, Y1, z, s0, t1, X1, Y1, z, s1, t1};
  set_mode(r, M_BILL);
  glBindBuffer(GL_ARRAY_BUFFER, r->vbo_stream);
  glBufferData(GL_ARRAY_BUFFER, sizeof v, v, GL_STREAM_DRAW);
  glVertexAttribPointer(r->pb_aP, 3, GL_FLOAT, GL_FALSE, 20, (void *)0);
  glVertexAttribPointer(r->pb_aT, 2, GL_FLOAT, GL_FALSE, 20, (void *)12);
  glActiveTexture(GL_TEXTURE0); bind_tex(r, image_tex(r, im));
  glUniform2f(r->pb_uTexSize, (float)im->w, (float)im->h);
  glUniform4f(r->pb_uFog, g->fog_r / 255.0f, g->fog_g / 255.0f, g->fog_b / 255.0f, ft);
  depth(r, GL_LESS);
  blend3d(r);
  glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
}

static const GpuHw HW = {hw_cls, hw_flush2d, hw_tris, hw_line3, hw_billboard, hw_pget, glr_forget};

/* ================= finished image and screen ================= */
void glr_end_frame(Gpu *g) {
  Glr *r = R(g); if (!r) return;
  batch_flush(r);
  if (g->dirty2d) hw_flush2d(g);
  glBindFramebuffer(GL_FRAMEBUFFER, r->fbo_done);
  glViewport(0, 0, r->w, r->h);
  r->bound = 0;
  quad(r, r->tex_draw, 0, -1, -1, 1, 1, 0, 0, 1, 1);
  /* the drawing image cannot stay bound while the next frame draws into it (WebGL drops those draws) */
  bind_tex(r, r->tex_blank);
}

void glr_present(Gpu *g, int win_w, int win_h) {
  Glr *r = R(g); if (!r) return;
  glBindFramebuffer(GL_FRAMEBUFFER, 0);
  r->bound = 0;
  glViewport(0, 0, win_w, win_h);
  glClearColor(0, 0, 0, 1);
  glClear(GL_COLOR_BUFFER_BIT);
  /* keep the game's aspect ratio, with black bars */
  float sx = (float)win_w / r->w, sy = (float)win_h / r->h, s = sx < sy ? sx : sy;
  int vw = (int)(r->w * s), vh = (int)(r->h * s);
  glViewport((win_w - vw) / 2, (win_h - vh) / 2, vw, vh);
  quad(r, r->tex_done, 0, -1, -1, 1, 1, 0, 0, 1, 1);
}

void glr_read(Gpu *g, uint32_t *out) {
  Glr *r = R(g); if (!r) return;
  glBindFramebuffer(GL_FRAMEBUFFER, r->fbo_done);
  r->bound = 0;
  glPixelStorei(GL_PACK_ALIGNMENT, 4);
  uint32_t *tmp = malloc((size_t)r->w * r->h * 4);
  glReadPixels(0, 0, r->w, r->h, GL_RGBA, GL_UNSIGNED_BYTE, tmp);
  for (int y = 0; y < r->h; y++) memcpy(out + (size_t)y * r->w, tmp + (size_t)(r->h - 1 - y) * r->w, (size_t)r->w * 4);
  free(tmp);
}

const char *glr_info(Gpu *g) { Glr *r = R(g); return r ? r->info : "software"; }
void glr_finish(Gpu *g) { (void)g; glFinish(); }

/* ================= attach and detach ================= */
static int target(GLuint *fbo, GLuint *tex, int w, int h, GLuint depth, GLenum attach) {
  *tex = new_tex(w, h, NULL);
  glGenFramebuffers(1, fbo);
  glBindFramebuffer(GL_FRAMEBUFFER, *fbo);
  glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, *tex, 0);
  if (depth) glFramebufferRenderbuffer(GL_FRAMEBUFFER, attach, GL_RENDERBUFFER, depth);
  return glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE ? 0 : -1;
}

int glr_attach(Gpu *g, char *err, size_t errlen) {
  Glr *r = calloc(1, sizeof *r);
  r->g = g; r->w = g->w; r->h = g->h;
  Prog3D *P = &r->p3;
  if (!(P->prog = program(VS_3D, FS_3D, err, errlen)) || !(r->pq = program(VS_QUAD, FS_QUAD, err, errlen)) ||
      !(r->pb = program(VS_BILL, FS_BILL, err, errlen)) || !(r->pl = program(VS_LINE, FS_LINE, err, errlen))) { free(r); return -1; }
  #define A(n) P->n = glGetAttribLocation(P->prog, #n)
  #define U(n) P->n = glGetUniformLocation(P->prog, #n)
  A(aPos); A(aNrm); A(aSN); A(aCen); A(aUV); A(aCol); A(aCell); A(aLit); A(aAnim);
  U(uM0); U(uM1); U(uM2); U(uC0); U(uC1); U(uC2); U(uEye); U(uR); U(uU); U(uF); U(uProj); U(uLit); U(uFog); U(uOpt);
  U(uOver); U(uFogCol); U(uTexS); U(uTex); U(uTexSize); U(uTexOn); U(uK);
  #undef A
  #undef U
  r->pq_aP = glGetAttribLocation(r->pq, "aP"); r->pq_aT = glGetAttribLocation(r->pq, "aT");
  r->pq_uTex = glGetUniformLocation(r->pq, "uTex"); r->pq_uKey = glGetUniformLocation(r->pq, "uKey");
  r->pb_aP = glGetAttribLocation(r->pb, "aP"); r->pb_aT = glGetAttribLocation(r->pb, "aT");
  r->pb_uTex = glGetUniformLocation(r->pb, "uTex"); r->pb_uTexSize = glGetUniformLocation(r->pb, "uTexSize"); r->pb_uFog = glGetUniformLocation(r->pb, "uFog");
  r->pl_aPos = glGetAttribLocation(r->pl, "aPos");
  #define L(n) r->pl_##n = glGetUniformLocation(r->pl, #n)
  L(uM0); L(uM1); L(uM2); L(uEye); L(uR); L(uU); L(uF); L(uProj); L(uColor);
  #undef L

  /* 24-bit depth if possible: with 16 distant surfaces flicker */
  const char *ext = (const char *)glGetString(GL_EXTENSIONS);
  glGenRenderbuffers(1, &r->rb_depth);
  glBindRenderbuffer(GL_RENDERBUFFER, r->rb_depth);
#ifdef __EMSCRIPTEN__
  /* WebGL 1 has no 24-bit depth renderbuffer, but DEPTH_STENCIL is always there and has 24 bits almost everywhere */
  int d24 = 1;
  GLenum depth_attach = 0x821A;   /* GL_DEPTH_STENCIL_ATTACHMENT */
  glRenderbufferStorage(GL_RENDERBUFFER, 0x84F9 /* GL_DEPTH_STENCIL */, r->w, r->h);
#else
  int d24 = DESKTOP_GL || (ext && strstr(ext, "GL_OES_depth24"));
  GLenum depth_attach = GL_DEPTH_ATTACHMENT;
  glRenderbufferStorage(GL_RENDERBUFFER, d24 ? GL_DEPTH_COMPONENT24 : GL_DEPTH_COMPONENT16, r->w, r->h);
#endif
  (void)ext;
  if (target(&r->fbo_draw, &r->tex_draw, r->w, r->h, r->rb_depth, depth_attach) || target(&r->fbo_done, &r->tex_done, r->w, r->h, 0, 0)) {
    snprintf(err, errlen, "could not create the offscreen image (framebuffer)");
    free(r); return -1;
  }
  r->tex_ov = new_tex(r->w, r->h, NULL);
  glGenBuffers(1, &r->vbo_stream); glGenBuffers(1, &r->vbo_batch);
  r->bv = malloc(sizeof(BVtx) * BATCH_VERTS);
  /* known state: the uniform cache starts invalid (NaN is never equal to anything) */
  for (int i = 0; i < US_COUNT; i++) for (int j = 0; j < 4; j++) r->ucache[i][j] = NAN;
  r->pq_key = -1;
  glUseProgram(P->prog); glUniform1i(P->uTex, 0);
  glUseProgram(r->pq); glUniform1i(r->pq_uTex, 0);
  glUseProgram(r->pb); glUniform1i(r->pb_uTex, 0);
  glUseProgram(0);
  glActiveTexture(GL_TEXTURE0);
  glDepthMask(GL_TRUE); glDisable(GL_DEPTH_TEST); glDisable(GL_BLEND);
  /* there is always a texture bound (even if unused): some drivers warn if the unit is empty */
  { static const uint8_t blanco[4] = {255, 255, 255, 255}; r->tex_blank = new_tex(1, 1, blanco); r->cur_tex = r->tex_blank; }
  snprintf(r->info, sizeof r->info, "%s - %s (depth %d bits)", (const char *)glGetString(GL_RENDERER), (const char *)glGetString(GL_VERSION), d24 ? 24 : 16);

  g->hw = &HW; g->hwdata = r;
  memset(g->fb, 0, (size_t)g->w * g->h * 4);   /* fb becomes the transparent 2D layer */
  g->dirty2d = 0;
  for (int b = 0; b < GPU_BANDS; b++) { g->band_x0[b] = g->w; g->band_x1[b] = -1; }
  hw_cls(g, 0);
  glBindFramebuffer(GL_FRAMEBUFFER, r->fbo_done);
  glClearColor(0, 0, 0, 1); glClear(GL_COLOR_BUFFER_BIT);
  r->bound = 0;
  return 0;
}

void glr_detach(Gpu *g) {
  Glr *r = R(g); if (!r) return;
  for (size_t i = 0; i < MESH_SLOTS; i++) if (r->meshes[i].key) glDeleteBuffers(1, &r->meshes[i].vbo);
  for (size_t i = 0; i < TEX_SLOTS; i++) if (r->texs[i].key) glDeleteTextures(1, &r->texs[i].tex);
  glDeleteBuffers(1, &r->vbo_stream); glDeleteBuffers(1, &r->vbo_batch);
  free(r->bv);
  GLuint tx[4] = {r->tex_draw, r->tex_done, r->tex_ov, r->tex_blank}; glDeleteTextures(4, tx);
  glDeleteFramebuffers(1, &r->fbo_draw); glDeleteFramebuffers(1, &r->fbo_done); glDeleteRenderbuffers(1, &r->rb_depth);
  glDeleteProgram(r->p3.prog); glDeleteProgram(r->pq); glDeleteProgram(r->pb); glDeleteProgram(r->pl);
  free(r->tmp); free(r->pack); free(r);
  g->hw = NULL; g->hwdata = NULL; g->dirty2d = 0;
}
#endif
