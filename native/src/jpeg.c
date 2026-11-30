/* Return64 Native - baseline JPEG reader (textures of .glb models). Same algorithm as cli/jpeg.js.
 * If the image is 1024x1024 or larger it returns it shrunk 8 times using only the average of each block
 * (the DC coefficient): textures are reduced to 128 px at most anyway, so the IDCT is not needed. */
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include <math.h>
#include "r64n.h"

static const uint8_t ZZ[64] = {0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21,
  28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63};

typedef struct { int maxcode[18], mincode[17], valptr[17]; uint8_t syms[256]; int ok; } Huff;
typedef struct { int id, h, v, tq, bw, bh, pw, ph, pred; uint8_t *px; Huff *dc, *ac; } Comp;
typedef struct {
  const uint8_t *b; size_t n, p;
  uint32_t bits; int nbits, ended;
  int err;
} Bits;

static void huff_build(Huff *t, const uint8_t *counts, const uint8_t *syms, int n) {
  int code = 0, k = 0;
  memset(t, 0, sizeof *t);
  for (int l = 1; l <= 16; l++) {
    t->valptr[l] = k; t->mincode[l] = code;
    code += counts[l - 1]; k += counts[l - 1];
    t->maxcode[l] = counts[l - 1] ? code - 1 : -1;
    code <<= 1;
  }
  t->maxcode[17] = 0x7fffffff;
  memcpy(t->syms, syms, (size_t)(n > 256 ? 256 : n));
  t->ok = 1;
}

static int rbyte(Bits *s) {
  if (s->ended || s->p >= s->n) return 0;
  uint8_t v = s->b[s->p];
  if (v == 0xFF) {
    if (s->p + 1 < s->n && s->b[s->p + 1] == 0) { s->p += 2; return 0xFF; }
    s->ended = 1; return 0;
  }
  s->p++;
  return v;
}
static inline int rbit(Bits *s) {
  if (!s->nbits) { s->bits = (uint32_t)rbyte(s); s->nbits = 8; }
  s->nbits--;
  return (int)((s->bits >> s->nbits) & 1);
}
static int receive(Bits *s, int n) { int v = 0; for (int i = 0; i < n; i++) v = (v << 1) | rbit(s); return v; }
static int ext(int v, int n) { return v < (1 << (n - 1)) ? v - (1 << n) + 1 : v; }
static int huff(Bits *s, const Huff *t) {
  int code = rbit(s), l = 1;
  while (code > t->maxcode[l]) { code = (code << 1) | rbit(s); l++; if (l > 16) { s->err = 1; return 0; } }
  int i = t->valptr[l] + code - t->mincode[l];
  return i >= 0 && i < 256 ? t->syms[i] : 0;
}

static double COS[64];
static void decode_block(Bits *s, Comp *c, const int *q, int bx, int by, int dc_only) {
  double coef[64] = {0}, tmp[64];
  int t = huff(s, c->dc);
  c->pred += t ? ext(receive(s, t), t) : 0;
  coef[0] = (double)c->pred * q[0];
  int ac = 0;
  for (int k = 1; k < 64;) {
    int rs = huff(s, c->ac), r = rs >> 4, sz = rs & 15;
    if (!sz) { if (r != 15) break; k += 16; continue; }
    k += r;
    if (k > 63) break;
    coef[ZZ[k]] = (double)ext(receive(s, sz), sz) * q[k];
    ac = 1;
    k++;
  }
  if (bx >= c->bw || by >= c->bh) return;
  if (dc_only) { long v = lround(coef[0] / 8 + 128); c->px[by * c->pw + bx] = (uint8_t)(v < 0 ? 0 : v > 255 ? 255 : v); return; }
  uint8_t *o0 = c->px + (size_t)by * 8 * c->pw + bx * 8;
  if (!ac) {
    long v = lround(coef[0] / 8 + 128); v = v < 0 ? 0 : v > 255 ? 255 : v;
    for (int y = 0; y < 8; y++) memset(o0 + y * c->pw, (int)v, 8);
    return;
  }
  for (int y = 0; y < 8; y++) for (int x = 0; x < 8; x++) {
    double sum = 0;
    for (int u = 0; u < 8; u++) sum += COS[x * 8 + u] * coef[y * 8 + u];
    tmp[y * 8 + x] = sum;
  }
  for (int x = 0; x < 8; x++) for (int y = 0; y < 8; y++) {
    double sum = 0;
    for (int v = 0; v < 8; v++) sum += COS[y * 8 + v] * tmp[v * 8 + x];
    long r = lround(sum + 128);
    o0[y * c->pw + x] = (uint8_t)(r < 0 ? 0 : r > 255 ? 255 : r);
  }
}

static void restart(Bits *s, Comp **sc, int ns) {
  s->bits = 0; s->nbits = 0; s->ended = 0;
  while (s->p + 1 < s->n && !(s->b[s->p] == 0xFF && s->b[s->p + 1] >= 0xD0 && s->b[s->p + 1] <= 0xD7)) s->p++;
  s->p += 2;
  for (int i = 0; i < ns; i++) sc[i]->pred = 0;
}

int jpeg_decode(const uint8_t *b, size_t n, int *ow, int *oh, uint8_t **orgba, char *err, size_t errlen) {
  *orgba = NULL;
  if (!COS[0]) for (int x = 0; x < 8; x++) for (int u = 0; u < 8; u++) COS[x * 8 + u] = (u ? 1 : sqrt(0.5)) * cos((2 * x + 1) * u * M_PI / 16) / 2;
  if (n < 4 || b[0] != 0xFF || b[1] != 0xD8) { snprintf(err, errlen, "not a JPEG"); return -1; }
  int qt[4][64]; int qok[4] = {0};
  Huff *dcT = calloc(4, sizeof(Huff)), *acT = calloc(4, sizeof(Huff));
  Comp comps[3]; int nc = 0;
  memset(comps, 0, sizeof comps);
  int w = 0, h = 0, restart_interval = 0, hmax = 1, vmax = 1, mx = 0, my = 0, dc_only = 0, rc = -1;
  size_t p = 2;
#define U16(o) ((b[(o)] << 8) | b[(o) + 1])
#define FAIL(...) do { snprintf(err, errlen, __VA_ARGS__); goto done; } while (0)
  for (;;) {
    while (p < n && b[p] != 0xFF) p++;
    while (p < n && b[p] == 0xFF) p++;
    if (p >= n) FAIL("truncated JPEG");
    int m = b[p++];
    if (m == 0xD9) break;
    if (m == 0xD8 || (m >= 0xD0 && m <= 0xD7) || m == 0x01) continue;
    if (p + 2 > n) FAIL("truncated JPEG");
    size_t len = (size_t)U16(p), seg_end = p + len;
    if (seg_end > n || len < 2) FAIL("truncated JPEG");
    if (m == 0xDB) {
      size_t q = p + 2;
      while (q < seg_end) {
        int pq = b[q] >> 4, tq = b[q] & 3; q++;
        if (q + (pq ? 128 : 64) > seg_end) FAIL("corrupt JPEG");
        for (int i = 0; i < 64; i++) qt[tq][i] = pq ? U16(q + i * 2) : b[q + i];
        qok[tq] = 1;
        q += pq ? 128 : 64;
      }
    } else if (m == 0xC0 || m == 0xC1) {
      if (len < 8 || b[p + 2] != 8) FAIL("12-bit JPEG not supported");
      h = U16(p + 3); w = U16(p + 5); nc = b[p + 7];
      if (!w || !h || (nc != 1 && nc != 3) || len < 8 + 3 * (size_t)nc) FAIL("JPEG with unsupported format");
      dc_only = w >= 1024 && h >= 1024;
      for (int i = 0; i < nc; i++) {
        size_t o = p + 8 + i * 3;
        comps[i].id = b[o]; comps[i].h = b[o + 1] >> 4; comps[i].v = b[o + 1] & 15; comps[i].tq = b[o + 2] & 3;
        if (comps[i].h < 1) comps[i].h = 1;
        if (comps[i].v < 1) comps[i].v = 1;
        if (comps[i].h > 4 || comps[i].v > 4) FAIL("corrupt JPEG");
        if (comps[i].h > hmax) hmax = comps[i].h;
        if (comps[i].v > vmax) vmax = comps[i].v;
      }
      mx = (w + 8 * hmax - 1) / (8 * hmax); my = (h + 8 * vmax - 1) / (8 * vmax);
      for (int i = 0; i < nc; i++) {
        Comp *c = &comps[i];
        c->bw = mx * c->h; c->bh = my * c->v;
        c->pw = dc_only ? c->bw : c->bw * 8; c->ph = dc_only ? c->bh : c->bh * 8;
        c->px = calloc((size_t)c->pw * c->ph, 1);
        if (!c->px) FAIL("JPEG too large");
      }
    } else if (m >= 0xC2 && m <= 0xCF && m != 0xC4 && m != 0xC8 && m != 0xCC) {
      FAIL("progressive or arithmetic-coded JPEG: not supported (save it as baseline JPEG or PNG)");
    } else if (m == 0xC4) {
      size_t q = p + 2;
      while (q + 17 <= seg_end) {
        int tc = b[q] >> 4, th = b[q] & 3, cnt = 0;
        for (int i = 0; i < 16; i++) cnt += b[q + 1 + i];
        if (cnt > 256 || q + 17 + cnt > seg_end) FAIL("corrupt JPEG (huffman)");
        huff_build(tc ? &acT[th] : &dcT[th], b + q + 1, b + q + 17, cnt);
        q += 17 + (size_t)cnt;
      }
    } else if (m == 0xDD) {
      restart_interval = U16(p + 2);
    } else if (m == 0xDA) {
      if (!nc) FAIL("JPEG without header");
      int ns = b[p + 2];
      Comp *sc[3];
      if (ns < 1 || ns > nc) FAIL("corrupt JPEG");
      for (int i = 0; i < ns; i++) {
        Comp *c = NULL;
        for (int k = 0; k < nc; k++) if (comps[k].id == b[p + 3 + i * 2]) c = &comps[k];
        if (!c) FAIL("corrupt JPEG");
        c->dc = &dcT[b[p + 4 + i * 2] >> 4 & 3]; c->ac = &acT[b[p + 4 + i * 2] & 3];
        if (!c->dc->ok || !c->ac->ok || !qok[c->tq]) FAIL("corrupt JPEG (tables)");
        c->pred = 0;
        sc[i] = c;
      }
      Bits s = {b, n, seg_end, 0, 0, 0, 0};
      int cnt = 0;
      if (ns > 1) {
        for (int y = 0; y < my; y++) for (int x = 0; x < mx; x++) {
          if (restart_interval && cnt && cnt % restart_interval == 0) restart(&s, sc, ns);
          for (int i = 0; i < ns; i++) for (int v = 0; v < sc[i]->v; v++) for (int u = 0; u < sc[i]->h; u++)
            decode_block(&s, sc[i], qt[sc[i]->tq], x * sc[i]->h + u, y * sc[i]->v + v, dc_only);
          cnt++;
          if (s.err) FAIL("corrupt JPEG (huffman)");
        }
      } else {
        Comp *c = sc[0];
        int bw = ((w * c->h + hmax - 1) / hmax + 7) / 8, bh = ((h * c->v + vmax - 1) / vmax + 7) / 8;
        for (int y = 0; y < bh; y++) for (int x = 0; x < bw; x++) {
          if (restart_interval && cnt && cnt % restart_interval == 0) restart(&s, sc, ns);
          decode_block(&s, c, qt[c->tq], x, y, dc_only);
          cnt++;
          if (s.err) FAIL("corrupt JPEG (huffman)");
        }
      }
      p = s.p;
      while (p + 1 < n && !(b[p] == 0xFF && b[p + 1] != 0 && !(b[p + 1] >= 0xD0 && b[p + 1] <= 0xD7))) p++;
      continue;
    }
    p = seg_end;
  }
  if (!nc) FAIL("JPEG without image");
  {
    int W = dc_only ? (w + 7) / 8 : w, H = dc_only ? (h + 7) / 8 : h;
    uint8_t *rgba = malloc((size_t)W * H * 4);
    if (!rgba) FAIL("out of memory");
    for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) {
      int v3[3];
      for (int i = 0; i < nc; i++) {
        Comp *c = &comps[i];
        int yy = y * c->v / vmax, xx = x * c->h / hmax;
        if (yy >= c->ph) yy = c->ph - 1;
        if (xx >= c->pw) xx = c->pw - 1;
        v3[i] = c->px[(size_t)yy * c->pw + xx];
      }
      uint8_t *o = rgba + ((size_t)y * W + x) * 4;
      if (nc == 1) o[0] = o[1] = o[2] = (uint8_t)v3[0];
      else {
        double Y = v3[0], cb = v3[1] - 128, cr = v3[2] - 128;
        double r = Y + 1.402 * cr, g = Y - 0.344136 * cb - 0.714136 * cr, bb = Y + 1.772 * cb;
        o[0] = (uint8_t)(r < 0 ? 0 : r > 255 ? 255 : lround(r));
        o[1] = (uint8_t)(g < 0 ? 0 : g > 255 ? 255 : lround(g));
        o[2] = (uint8_t)(bb < 0 ? 0 : bb > 255 ? 255 : lround(bb));
      }
      o[3] = 255;
    }
    *ow = W; *oh = H; *orgba = rgba;
    rc = 0;
  }
done:
  for (int i = 0; i < 3; i++) free(comps[i].px);
  free(dcT); free(acT);
  return rc;
#undef U16
#undef FAIL
}
