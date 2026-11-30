/* Return64 Native - PNG reading (with its own DEFLATE decompressor) and screenshot writing. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "r64n.h"

/* ================= inflate (RFC 1951) ================= */
typedef struct { const uint8_t *src, *end; uint32_t bitbuf; int bitcnt; uint8_t *out; size_t outlen, outcap; int err; } Inf;
typedef struct { uint16_t counts[16], symbols[288]; } Huff;

static int getbit(Inf *s) {
  if (s->bitcnt == 0) {
    if (s->src >= s->end) { s->err = 1; return 0; }
    s->bitbuf = *s->src++; s->bitcnt = 8;
  }
  int b = s->bitbuf & 1; s->bitbuf >>= 1; s->bitcnt--; return b;
}
static uint32_t getbits(Inf *s, int n) { uint32_t v = 0; for (int i = 0; i < n; i++) v |= (uint32_t)getbit(s) << i; return v; }
static void put(Inf *s, uint8_t b) {
  if (s->outlen >= s->outcap) {
    size_t nc = s->outcap ? s->outcap * 2 : 65536;
    uint8_t *n = realloc(s->out, nc);
    if (!n) { s->err = 1; return; }
    s->out = n; s->outcap = nc;
  }
  s->out[s->outlen++] = b;
}
static void build(Huff *h, const uint8_t *lens, int n) {
  uint16_t offs[16];
  memset(h->counts, 0, sizeof h->counts);
  for (int i = 0; i < n; i++) h->counts[lens[i]]++;
  h->counts[0] = 0;
  offs[1] = 0;
  for (int i = 1; i < 15; i++) offs[i + 1] = offs[i] + h->counts[i];
  for (int i = 0; i < n; i++) if (lens[i]) h->symbols[offs[lens[i]]++] = (uint16_t)i;
}
static int decode(Inf *s, const Huff *h) {
  int code = 0, first = 0, index = 0;
  for (int len = 1; len < 16; len++) {
    code |= getbit(s);
    int count = h->counts[len];
    if (code - count < first) return h->symbols[index + (code - first)];
    index += count; first += count; first <<= 1; code <<= 1;
    if (s->err) return -1;
  }
  s->err = 1;
  return -1;
}
static const uint16_t LBASE[29] = {3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258};
static const uint8_t LEXT[29] = {0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0};
static const uint16_t DBASE[30] = {1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577};
static const uint8_t DEXT[30] = {0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13};

static void codes(Inf *s, const Huff *lt, const Huff *dt) {
  for (;;) {
    int sym = decode(s, lt);
    if (s->err || sym < 0) { s->err = 1; return; }
    if (sym < 256) { put(s, (uint8_t)sym); continue; }
    if (sym == 256) return;
    sym -= 257;
    if (sym >= 29) { s->err = 1; return; }
    int len = LBASE[sym] + (int)getbits(s, LEXT[sym]);
    int ds = decode(s, dt);
    if (ds < 0 || ds >= 30) { s->err = 1; return; }
    size_t dist = DBASE[ds] + getbits(s, DEXT[ds]);
    if (dist > s->outlen) { s->err = 1; return; }
    for (int i = 0; i < len; i++) put(s, s->out[s->outlen - dist]);
  }
}
static int inflate_raw(const uint8_t *src, size_t n, uint8_t **out, size_t *outlen) {
  Inf s = { src, src + n, 0, 0, NULL, 0, 0, 0 };
  Huff lt, dt;
  int last;
  do {
    last = getbit(&s);
    int type = (int)getbits(&s, 2);
    if (type == 0) {
      s.bitcnt = 0;
      if (s.end - s.src < 4) return -1;
      unsigned len = s.src[0] | (s.src[1] << 8);
      s.src += 4;
      if ((size_t)(s.end - s.src) < len) return -1;
      for (unsigned i = 0; i < len; i++) put(&s, *s.src++);
    } else if (type == 1) {
      uint8_t l[320];
      for (int i = 0; i < 144; i++) l[i] = 8;
      for (int i = 144; i < 256; i++) l[i] = 9;
      for (int i = 256; i < 280; i++) l[i] = 7;
      for (int i = 280; i < 288; i++) l[i] = 8;
      build(&lt, l, 288);
      for (int i = 0; i < 30; i++) l[i] = 5;
      build(&dt, l, 30);
      codes(&s, &lt, &dt);
    } else if (type == 2) {
      static const uint8_t ORD[19] = {16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15};
      int hlit = (int)getbits(&s, 5) + 257, hdist = (int)getbits(&s, 5) + 1, hclen = (int)getbits(&s, 4) + 4;
      uint8_t l[320] = {0};
      for (int i = 0; i < hclen; i++) l[ORD[i]] = (uint8_t)getbits(&s, 3);
      Huff ct;
      build(&ct, l, 19);
      uint8_t lens[320] = {0};
      for (int i = 0; i < hlit + hdist;) {
        int sym = decode(&s, &ct);
        if (sym < 0 || s.err) return -1;
        if (sym < 16) lens[i++] = (uint8_t)sym;
        else {
          int rep, val = 0;
          if (sym == 16) { if (!i) return -1; val = lens[i - 1]; rep = 3 + (int)getbits(&s, 2); }
          else if (sym == 17) rep = 3 + (int)getbits(&s, 3);
          else rep = 11 + (int)getbits(&s, 7);
          if (i + rep > hlit + hdist) return -1;
          while (rep--) lens[i++] = (uint8_t)val;
        }
      }
      build(&lt, lens, hlit);
      build(&dt, lens + hlit, hdist);
      codes(&s, &lt, &dt);
    } else return -1;
    if (s.err) { free(s.out); return -1; }
  } while (!last);
  *out = s.out; *outlen = s.outlen;
  return 0;
}

/* ================= PNG ================= */
static uint32_t be32(const uint8_t *p) { return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | p[3]; }

int png_decode(const uint8_t *d, size_t len, int *pw, int *ph, uint8_t **prgba, char *err, size_t errlen) {
  static const uint8_t SIG[8] = {137, 80, 78, 71, 13, 10, 26, 10};
  if (len < 8 || memcmp(d, SIG, 8)) { snprintf(err, errlen, "not a PNG file"); return -1; }
  size_t p = 8;
  uint32_t w = 0, h = 0; int depth = 0, ctype = 0, inter = 0;
  const uint8_t *pal = NULL, *trns = NULL; size_t trnslen = 0;
  uint8_t *idat = NULL; size_t idatlen = 0;
  while (p + 8 <= len) {
    uint32_t cl = be32(d + p);
    const uint8_t *type = d + p + 4, *data = d + p + 8;
    if (p + 12 + cl > len) break;
    if (!memcmp(type, "IHDR", 4)) { w = be32(data); h = be32(data + 4); depth = data[8]; ctype = data[9]; inter = data[12]; }
    else if (!memcmp(type, "PLTE", 4)) pal = data;
    else if (!memcmp(type, "tRNS", 4)) { trns = data; trnslen = cl; }
    else if (!memcmp(type, "IDAT", 4)) {
      uint8_t *n = realloc(idat, idatlen + cl);
      if (!n) { free(idat); snprintf(err, errlen, "out of memory"); return -1; }
      idat = n; memcpy(idat + idatlen, data, cl); idatlen += cl;
    } else if (!memcmp(type, "IEND", 4)) break;
    p += 12 + cl;
  }
  if (!w || !h || w > 4096 || h > 4096) { free(idat); snprintf(err, errlen, "PNG with invalid size"); return -1; }
  if (inter) { free(idat); snprintf(err, errlen, "interlaced PNG not supported: save it without interlacing"); return -1; }
  int chans = ctype == 0 ? 1 : ctype == 2 ? 3 : ctype == 3 ? 1 : ctype == 4 ? 2 : ctype == 6 ? 4 : 0;
  if (!chans || (depth != 8 && !(depth < 8 && (ctype == 0 || ctype == 3)) && depth != 16)) {
    free(idat); snprintf(err, errlen, "unsupported PNG format (type %d, %d bits)", ctype, depth); return -1;
  }
  if (idatlen < 6) { free(idat); snprintf(err, errlen, "PNG without data"); return -1; }
  uint8_t *raw; size_t rawlen;
  if (inflate_raw(idat + 2, idatlen - 2, &raw, &rawlen)) { free(idat); snprintf(err, errlen, "PNG with corrupt data"); return -1; }
  free(idat);
  size_t stride = ((size_t)w * chans * depth + 7) / 8;
  int bpp = (chans * depth + 7) / 8;
  if (rawlen < (stride + 1) * h) { free(raw); snprintf(err, errlen, "incomplete PNG"); return -1; }
  uint8_t *img = calloc(stride * h, 1), *prev = calloc(stride, 1);
  for (uint32_t y = 0; y < h; y++) {
    int f = raw[y * (stride + 1)];
    const uint8_t *line = raw + y * (stride + 1) + 1;
    uint8_t *out = img + y * stride;
    for (size_t i = 0; i < stride; i++) {
      int a = i >= (size_t)bpp ? out[i - bpp] : 0, b = prev[i], c = i >= (size_t)bpp ? prev[i - bpp] : 0, v = line[i];
      if (f == 1) v += a;
      else if (f == 2) v += b;
      else if (f == 3) v += (a + b) >> 1;
      else if (f == 4) { int pp = a + b - c, pa = abs(pp - a), pb = abs(pp - b), pc = abs(pp - c); v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c); }
      out[i] = (uint8_t)v;
    }
    memcpy(prev, out, stride);
  }
  free(prev); free(raw);
  uint8_t *rgba = malloc((size_t)w * h * 4);
  for (uint32_t y = 0; y < h; y++) for (uint32_t x = 0; x < w; x++) {
    const uint8_t *row = img + y * stride;
    uint8_t *o = rgba + ((size_t)y * w + x) * 4;
    #define SAMPLE(i) (depth == 8 ? row[i] : depth == 16 ? row[(i) * 2] : (uint8_t)((row[(i) * depth / 8] >> (8 - depth - ((i) * depth) % 8)) & ((1 << depth) - 1)))
    if (ctype == 3) {
      int k = SAMPLE(x);
      o[0] = pal ? pal[k * 3] : 0; o[1] = pal ? pal[k * 3 + 1] : 0; o[2] = pal ? pal[k * 3 + 2] : 0;
      o[3] = trns && (size_t)k < trnslen ? trns[k] : 255;
    } else if (ctype == 0 || ctype == 4) {
      int g = SAMPLE(x * chans);
      if (depth < 8) g = g * 255 / ((1 << depth) - 1);
      o[0] = o[1] = o[2] = (uint8_t)g;
      o[3] = ctype == 4 ? SAMPLE(x * 2 + 1) : 255;
    } else {
      o[0] = SAMPLE(x * chans); o[1] = SAMPLE(x * chans + 1); o[2] = SAMPLE(x * chans + 2);
      o[3] = ctype == 6 ? SAMPLE(x * 4 + 3) : 255;
    }
    #undef SAMPLE
  }
  free(img);
  *pw = (int)w; *ph = (int)h; *prgba = rgba;
  return 0;
}

/* Writing with uncompressed DEFLATE blocks (simple and dependency-free) */
static void wbe32(FILE *f, uint32_t v) { uint8_t b[4] = {v >> 24, v >> 16, v >> 8, v}; fwrite(b, 1, 4, f); }
static void chunk(FILE *f, const char *type, const uint8_t *data, uint32_t len) {
  wbe32(f, len);
  uint32_t c = crc32_buf((const uint8_t *)type, 4, 0);
  if (len) c = crc32_buf(data, len, c);
  fwrite(type, 1, 4, f);
  if (len) fwrite(data, 1, len, f);
  wbe32(f, c);
}
int png_write(const char *path, int w, int h, const uint8_t *rgba) {
  FILE *f = fopen(path, "wb");
  if (!f) return -1;
  static const uint8_t SIG[8] = {137, 80, 78, 71, 13, 10, 26, 10};
  fwrite(SIG, 1, 8, f);
  uint8_t ihdr[13] = {w >> 24, w >> 16, w >> 8, w, h >> 24, h >> 16, h >> 8, h, 8, 6, 0, 0, 0};
  chunk(f, "IHDR", ihdr, 13);
  size_t rawlen = (size_t)(w * 4 + 1) * h;
  uint8_t *raw = malloc(rawlen);
  for (int y = 0; y < h; y++) {
    raw[(size_t)y * (w * 4 + 1)] = 0;
    memcpy(raw + (size_t)y * (w * 4 + 1) + 1, rgba + (size_t)y * w * 4, (size_t)w * 4);
  }
  size_t nblocks = (rawlen + 65534) / 65535;
  size_t zlen = 2 + rawlen + nblocks * 5 + 4;
  uint8_t *z = malloc(zlen), *q = z;
  *q++ = 0x78; *q++ = 0x01;
  uint32_t a = 1, b = 0;
  for (size_t i = 0; i < rawlen; i++) { a = (a + raw[i]) % 65521; b = (b + a) % 65521; }
  for (size_t off = 0; off < rawlen; off += 65535) {
    size_t n = rawlen - off < 65535 ? rawlen - off : 65535;
    *q++ = off + n >= rawlen;
    *q++ = n & 255; *q++ = n >> 8; *q++ = ~n & 255; *q++ = (~n >> 8) & 255;
    memcpy(q, raw + off, n); q += n;
  }
  uint32_t ad = (b << 16) | a;
  *q++ = ad >> 24; *q++ = ad >> 16; *q++ = ad >> 8; *q++ = ad;
  chunk(f, "IDAT", z, (uint32_t)(q - z));
  chunk(f, "IEND", NULL, 0);
  free(raw); free(z);
  fclose(f);
  return 0;
}
