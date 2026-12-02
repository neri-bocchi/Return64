/* Return64 Native - .r64 cartridges (same format as the web version) */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <ctype.h>
#include <dirent.h>
#include <strings.h>
#include "r64n.h"
#include "lua.h"
#include "lauxlib.h"

static const uint8_t MAGIC[4] = {0x52, 0x36, 0x34, 0x1a};

uint32_t crc32_buf(const uint8_t *b, size_t n, uint32_t c) {
  static uint32_t T[256];
  if (!T[1]) for (uint32_t i = 0; i < 256; i++) { uint32_t x = i; for (int k = 0; k < 8; k++) x = x & 1 ? 0xedb88320u ^ (x >> 1) : x >> 1; T[i] = x; }
  c = ~c;
  for (size_t i = 0; i < n; i++) c = T[(c ^ b[i]) & 255] ^ (c >> 8);
  return ~c;
}

void cart_free(Cart *c) {
  free(c->src);
  free(c->obj);
  for (int i = 0; i < c->nimages; i++) free(c->images[i].px);
  for (int i = 0; i < c->nmodels; i++) model_free(&c->models[i]);
  for (int i = 0; i < c->nsounds; i++) free(c->sounds[i].pcm);
  memset(c, 0, sizeof *c);
}

/* ---------------- writing ---------------- */
typedef struct { uint8_t *b; size_t n, cap; } Buf;
static void bput(Buf *b, const void *d, size_t n) {
  if (b->n + n > b->cap) { b->cap = (b->n + n) * 2 + 1024; b->b = realloc(b->b, b->cap); }
  memcpy(b->b + b->n, d, n); b->n += n;
}
static void bu8(Buf *b, uint32_t v) { uint8_t x = (uint8_t)v; bput(b, &x, 1); }
static void bu16(Buf *b, uint32_t v) { uint8_t x[2] = {v, v >> 8}; bput(b, x, 2); }
static void bu32(Buf *b, uint32_t v) { uint8_t x[4] = {v, v >> 8, v >> 16, v >> 24}; bput(b, x, 4); }
static void bstr(Buf *b, const char *s) { size_t n = strlen(s); bu16(b, (uint32_t)n); bput(b, s, n); }
static void bf32(Buf *b, float f) { uint32_t u; memcpy(&u, &f, 4); bu32(b, u); }

int cart_save(const Cart *c, const char *path, char *err, size_t errlen) {
  Buf b = {0};
  bput(&b, MAGIC, 4);
  bu8(&b, c->obj ? (c->rgba ? 6 : 4) : (c->rgba ? 5 : 3)); bu8(&b, (uint32_t)c->fps); bu16(&b, (uint32_t)c->w); bu16(&b, (uint32_t)c->h);
  bstr(&b, c->title); bstr(&b, c->author);
  if (c->obj) { bu32(&b, (uint32_t)c->objlen); bput(&b, c->obj, c->objlen); }
  else { bu32(&b, (uint32_t)c->srclen); bput(&b, c->src, c->srclen); }
  bu16(&b, (uint32_t)c->nimages);
  for (int i = 0; i < c->nimages; i++) {
    const Image *im = &c->images[i];
    Buf r = {0};
    size_t n = (size_t)im->w * im->h;
    for (size_t k = 0; k < n;) {
      uint32_t v = im->px[k]; uint8_t cnt = 1;
      while (cnt < 255 && k + cnt < n && im->px[k + cnt] == v) cnt++;
      if (c->rgba) {        /* RLE32: repeats, R, G, B, A */
        uint8_t run[5] = {cnt, (uint8_t)v, (uint8_t)(v >> 8), (uint8_t)(v >> 16), (uint8_t)(v >> 24)};
        bput(&r, run, 5);
      } else {              /* palette indices (the images of a palette cartridge only have palette colors) */
        uint8_t pair[2] = {cnt, (uint8_t)px_pal(v)};
        bput(&r, pair, 2);
      }
      k += cnt;
    }
    bstr(&b, im->name); bu16(&b, (uint32_t)im->w); bu16(&b, (uint32_t)im->h); bu32(&b, (uint32_t)r.n); bput(&b, r.b, r.n);
    free(r.b);
  }
  if (c->nmodels || c->nsounds) {
    bu16(&b, (uint32_t)c->nmodels);
    for (int i = 0; i < c->nmodels; i++) {
      const Model *m = &c->models[i];
      bstr(&b, m->name); bu8(&b, m->uv ? 1 : 0); bstr(&b, m->image); bu16(&b, (uint32_t)m->frames);
      bu32(&b, (uint32_t)m->nv); bu32(&b, (uint32_t)m->nt);
      for (int k = 0; k < 3; k++) bf32(&b, m->min[k]);
      for (int k = 0; k < 3; k++) bf32(&b, m->size[k]);
      for (size_t k = 0; k < (size_t)m->frames * m->nv * 3; k++) bu16(&b, m->pos[k]);
      for (size_t k = 0; k < (size_t)m->nt * 3; k++) { if (m->nv <= 65536) bu16(&b, m->idx[k]); else bu32(&b, m->idx[k]); }
      bput(&b, m->cols, (size_t)m->nt);
      if (m->uv) for (size_t k = 0; k < (size_t)m->nt * 6; k++) bu16(&b, m->uv[k]);
    }
  }
  if (c->nsounds) {
    bu16(&b, (uint32_t)c->nsounds);
    for (int i = 0; i < c->nsounds; i++) {
      const Sound *s = &c->sounds[i];
      bstr(&b, s->name); bu32(&b, (uint32_t)s->rate); bu8(&b, (uint32_t)s->bits); bu32(&b, s->n);
      for (uint32_t k = 0; k < s->n; k++) {
        if (s->bits == 8) bu8(&b, (uint32_t)((s->pcm[k] >> 8) + 128));
        else bu16(&b, (uint16_t)s->pcm[k]);
      }
    }
  }
  bu32(&b, crc32_buf(b.b, b.n, 0));
  FILE *f = fopen(path, "wb");
  if (!f) { snprintf(err, errlen, "could not write %s", path); free(b.b); return -1; }
  fwrite(b.b, 1, b.n, f);
  fclose(f);
  free(b.b);
  return 0;
}

/* ---------------- reading ---------------- */
typedef struct { const uint8_t *p, *end; int bad; } Rd;
static int need(Rd *r, size_t n) { if ((size_t)(r->end - r->p) < n) { r->bad = 1; return 0; } return 1; }
static uint32_t ru8(Rd *r) { if (!need(r, 1)) return 0; return *r->p++; }
static uint32_t ru16(Rd *r) { if (!need(r, 2)) return 0; uint32_t v = r->p[0] | (r->p[1] << 8); r->p += 2; return v; }
static uint32_t ru32(Rd *r) { if (!need(r, 4)) return 0; uint32_t v = r->p[0] | (r->p[1] << 8) | (r->p[2] << 16) | ((uint32_t)r->p[3] << 24); r->p += 4; return v; }
static void rstr(Rd *r, char *out, size_t cap) {
  uint32_t n = ru16(r);
  if (!need(r, n)) { out[0] = 0; return; }
  size_t k = n < cap - 1 ? n : cap - 1;
  memcpy(out, r->p, k); out[k] = 0; r->p += n;
}

static int valid_name(const char *s) {
  if (!*s || strlen(s) > 32) return 0;
  for (; *s; s++) if (!(islower((unsigned char)*s) || isdigit((unsigned char)*s) || *s == '_')) return 0;
  return 1;
}

int cart_load(Cart *c, const char *path, char *err, size_t errlen) {
  memset(c, 0, sizeof *c);
  FILE *f = fopen(path, "rb");
  if (!f) { snprintf(err, errlen, "could not open %s", path); return -1; }
  fseek(f, 0, SEEK_END);
  long len = ftell(f);
  fseek(f, 0, SEEK_SET);
  if (len < 16 || len > (long)ROM_MAX_BYTES) { fclose(f); snprintf(err, errlen, "invalid ROM file"); return -1; }
  uint8_t *d = malloc((size_t)len);
  if (fread(d, 1, (size_t)len, f) != (size_t)len) { fclose(f); free(d); snprintf(err, errlen, "read error"); return -1; }
  fclose(f);
  if (memcmp(d, MAGIC, 4)) { free(d); snprintf(err, errlen, "not a Return64 ROM"); return -1; }
  uint32_t stored = d[len - 4] | (d[len - 3] << 8) | (d[len - 2] << 16) | ((uint32_t)d[len - 1] << 24);
  if (crc32_buf(d, (size_t)len - 4, 0) != stored) { free(d); snprintf(err, errlen, "corrupt ROM (invalid checksum)"); return -1; }
  Rd r = {d + 4, d + len - 4, 0};
  uint32_t ver = ru8(&r);
  if (ver == 1) { free(d); snprintf(err, errlen, "this ROM is from the first version of Return64 (R64Script): rebuild it from its source code"); return -1; }
  if (ver < 2 || ver > 6) { free(d); snprintf(err, errlen, "unsupported ROM version: %u", ver); return -1; }
  c->fps = ru8(&r) == 30 ? 30 : 60;
  c->w = (int)ru16(&r); c->h = (int)ru16(&r);
  rstr(&r, c->title, sizeof c->title); rstr(&r, c->author, sizeof c->author);
  uint32_t sl = ru32(&r);
  if (r.bad || !need(&r, sl) || c->w < 64 || c->h < 64 || c->w > SCREEN_W || c->h > SCREEN_H) { free(d); snprintf(err, errlen, "invalid ROM (header or resolution %dx%d)", c->w, c->h); return -1; }
  c->rgba = ver >= 5;
  if (ver == 4 || ver == 6) { c->obj = malloc(sl + 1); memcpy(c->obj, r.p, sl); c->objlen = sl; }
  else { c->src = malloc(sl + 1); memcpy(c->src, r.p, sl); c->src[sl] = 0; c->srclen = sl; }
  r.p += sl;
  if (ver >= 3) {
    uint32_t n = ru16(&r);
    if (n > MAX_IMAGES) r.bad = 1;
    for (uint32_t i = 0; i < n && !r.bad; i++) {
      Image *im = &c->images[c->nimages];
      rstr(&r, im->name, sizeof im->name);
      im->w = (int)ru16(&r); im->h = (int)ru16(&r);
      uint32_t bl = ru32(&r);
      if (r.bad || !need(&r, bl) || !valid_name(im->name) || im->w < 1 || im->h < 1 || im->w > IMG_MAX_SIDE || im->h > IMG_MAX_SIDE) { r.bad = 1; break; }
      size_t tot = (size_t)im->w * im->h, o = 0;
      im->px = malloc(tot * sizeof(uint32_t));
      c->nimages++;
      if (c->rgba) {        /* RLE32 (fully transparent pixels become 0) */
        for (uint32_t k = 0; k + 4 < bl; k += 5) {
          const uint8_t *q = r.p + k;
          uint32_t cnt = q[0], v = q[4] ? px_make(q[1], q[2], q[3], q[4]) : 0;
          if (!cnt || o + cnt > tot) { r.bad = 1; break; }
          for (uint32_t j = 0; j < cnt; j++) im->px[o++] = v;
        }
        if (o != tot || bl % 5) r.bad = 1;
      } else {              /* palette indices, converted to pixels */
        for (uint32_t k = 0; k + 1 < bl; k += 2) {
          uint8_t cnt = r.p[k], v = r.p[k + 1];
          if (!cnt || o + cnt > tot || (v > 63 && v != TRANSPARENT)) { r.bad = 1; break; }
          uint32_t pv = pal_px(v);
          for (uint32_t j = 0; j < cnt; j++) im->px[o++] = pv;
        }
        if (o != tot || (bl & 1)) r.bad = 1;
      }
      r.p += bl;
    }
  }
  if (r.bad) { free(d); cart_free(c); snprintf(err, errlen, "corrupt ROM (images)"); return -1; }
  if (ver >= 3 && r.p < r.end) {
    uint32_t n = ru16(&r);
    if (n > MAX_MODELS) r.bad = 1;
    for (uint32_t i = 0; i < n && !r.bad; i++) {
      Model *m = &c->models[c->nmodels];
      memset(m, 0, sizeof *m);
      rstr(&r, m->name, sizeof m->name);
      uint32_t fl = ru8(&r);
      rstr(&r, m->image, sizeof m->image);
      m->frames = (int)ru16(&r); m->nv = (int)ru32(&r); m->nt = (int)ru32(&r);
      if (r.bad || !valid_name(m->name) || m->frames < 1 || m->frames > MODEL_MAX_FRAMES || m->nt < 1 || m->nt > MODEL_MAX_TRIS ||
          m->nv < 3 || m->nv > m->nt * 3) { r.bad = 1; break; }
      for (int k = 0; k < 6; k++) { uint32_t u = ru32(&r); float f; memcpy(&f, &u, 4); if (k < 3) m->min[k] = f; else m->size[k - 3] = f; }
      size_t np = (size_t)m->frames * m->nv * 3, ni = (size_t)m->nt * 3;
      int short_idx = m->nv <= 65536;
      if (!need(&r, np * 2 + ni * (short_idx ? 2 : 4) + (size_t)m->nt + ((fl & 1) ? (size_t)m->nt * 12 : 0))) break;
      c->nmodels++;
      m->pos = malloc(np * 2); m->idx = malloc(ni * 4); m->cols = malloc((size_t)m->nt);
      for (size_t k = 0; k < np; k++) m->pos[k] = (uint16_t)ru16(&r);
      for (size_t k = 0; k < ni; k++) { m->idx[k] = short_idx ? ru16(&r) : ru32(&r); if (m->idx[k] >= (uint32_t)m->nv) r.bad = 1; }
      memcpy(m->cols, r.p, (size_t)m->nt); r.p += m->nt;
      for (int k = 0; k < m->nt; k++) if (m->cols[k] > 63) r.bad = 1;
      if (fl & 1) { m->uv = malloc((size_t)m->nt * 12); for (size_t k = 0; k < (size_t)m->nt * 6; k++) m->uv[k] = (uint16_t)ru16(&r); }
      if (m->image[0]) {
        int ok = 0;
        for (int k = 0; k < c->nimages; k++) if (!strcmp(c->images[k].name, m->image)) ok = 1;
        if (!ok) r.bad = 1;
      }
    }
  }
  if (r.bad) { free(d); cart_free(c); snprintf(err, errlen, "corrupt ROM (models)"); return -1; }
  if (ver >= 3 && r.p < r.end) {
    uint32_t n = ru16(&r);
    size_t total = 0;
    if (n > MAX_SOUNDS) r.bad = 1;
    for (uint32_t i = 0; i < n && !r.bad; i++) {
      Sound *s = &c->sounds[c->nsounds];
      memset(s, 0, sizeof *s);
      rstr(&r, s->name, sizeof s->name);
      s->rate = (int)ru32(&r); s->bits = (int)ru8(&r); s->n = ru32(&r);
      if (r.bad || !valid_name(s->name) || s->rate < SND_MIN_RATE || s->rate > SND_MAX_RATE || (s->bits != 8 && s->bits != 16) ||
          s->n < 1 || s->n > SND_MAX_BYTES) { r.bad = 1; break; }
      size_t nb = (size_t)s->n * (size_t)(s->bits / 8);
      total += nb;
      if (total > SND_MAX_BYTES || !need(&r, nb)) { r.bad = 1; break; }
      for (int k = 0; k < c->nsounds; k++) if (!strcmp(c->sounds[k].name, s->name)) r.bad = 1;
      if (r.bad) break;
      s->pcm = malloc((size_t)s->n * sizeof(int16_t));
      c->nsounds++;
      for (uint32_t k = 0; k < s->n; k++) s->pcm[k] = s->bits == 8 ? (int16_t)(((int)ru8(&r) - 128) * 256) : (int16_t)ru16(&r);
    }
  }
  if (!r.bad && r.p != r.end) r.bad = 1;   /* nothing may follow the last section */
  free(d);
  if (r.bad) { cart_free(c); snprintf(err, errlen, "corrupt ROM (sounds)"); return -1; }
  return 0;
}

/* ---------------- from source code ---------------- */
static int parse_meta(Cart *c, char *err, size_t errlen) {
  const char *p = c->src;
  int line = 1, colors_seen = 0;
  c->rgba = 1;
  while (*p) {
    const char *eol = strchr(p, '\n'); if (!eol) eol = p + strlen(p);
    const char *q = p; while (q < eol && isspace((unsigned char)*q)) q++;
    if (q + 2 < eol && q[0] == '-' && q[1] == '-') {
      q += 2; while (q < eol && isspace((unsigned char)*q)) q++;
      static const char *KEYS[] = {"title:", "author:", "fps:", "res:", "colors:"};
      for (int k = 0; k < 5; k++) {
        size_t kl = strlen(KEYS[k]);
        if ((size_t)(eol - q) <= kl || strncasecmp(q, KEYS[k], kl)) continue;
        const char *v = q + kl; while (v < eol && isspace((unsigned char)*v)) v++;
        const char *e = eol; while (e > v && isspace((unsigned char)e[-1])) e--;
        char buf[128]; size_t n = (size_t)(e - v) < 127 ? (size_t)(e - v) : 127; memcpy(buf, v, n); buf[n] = 0;
        if (k == 0 && !c->title[0]) snprintf(c->title, sizeof c->title, "%s", buf);
        if (k == 1 && !c->author[0]) snprintf(c->author, sizeof c->author, "%s", buf);
        if (k == 2) c->fps = atoi(buf) == 30 ? 30 : 60;
        if (k == 3) { int w = 0, h = 0; if (sscanf(buf, "%dx%d", &w, &h) == 2 || sscanf(buf, "%dX%d", &w, &h) == 2) { c->w = w; c->h = h; } else c->w = -1; }
        if (k == 4 && !colors_seen) {   /* color mode: "palette" (v3/v4 cartridge, 64 colors) or "rgba" (the default) */
          colors_seen = 1;
          if (!strcmp(buf, "palette")) c->rgba = 0;
          else if (!strcmp(buf, "rgba")) c->rgba = 1;
          else { snprintf(err, errlen, "line %d: invalid colors '%s' (use palette or rgba)", line, buf); return -1; }
        }
      }
    }
    p = *eol ? eol + 1 : eol;
    line++;
  }
  return 0;
}

static void image_name(const char *file, char *out) {
  int k = 0;
  size_t n = strlen(file);
  const char *dot = strrchr(file, '.');
  if (dot) n = (size_t)(dot - file);
  for (size_t i = 0; i < n && k < 32; i++) {
    unsigned char ch = (unsigned char)tolower((unsigned char)file[i]);
    if (isalnum(ch)) out[k++] = (char)ch;
    else if (k && out[k - 1] != '_') out[k++] = '_';
  }
  while (k && out[k - 1] == '_') k--;
  out[k] = 0;
  if (!k) strcpy(out, "image");
}

/* ---------------- libraries: "-- include: name" (same as R64.include in src/compiler.js) ----------------
 * The line is replaced by  local name = (function(...) <lib/name.lua on a single line> end)()
 * On a single line so the game's line numbers do not change: comments are removed, line breaks
 * become spaces and long strings [[...]] become quoted strings. */
static char *read_text(const char *path, size_t *len) {
  FILE *f = fopen(path, "rb");
  if (!f) return NULL;
  fseek(f, 0, SEEK_END); long n = ftell(f); fseek(f, 0, SEEK_SET);
  char *b = malloc((size_t)n + 1);
  size_t got = fread(b, 1, (size_t)n, f); fclose(f);
  b[got] = 0; if (len) *len = got;
  return b;
}
static char *find_lib(const char *src_path, const char *name, char *where, size_t wl) {
  char base[1024], dir[1024];
  snprintf(base, sizeof base, "%s", src_path); char *dot = strrchr(base, '.'); if (dot) *dot = 0;
  snprintf(dir, sizeof dir, "%s", src_path); char *sl = strrchr(dir, '/'); if (sl) *sl = 0; else strcpy(dir, ".");
  char cand[3][1200];
  snprintf(cand[0], sizeof cand[0], "%s/%s.lua", base, name);
  snprintf(cand[1], sizeof cand[1], "%s/lib/%s.lua", dir, name);
  snprintf(cand[2], sizeof cand[2], "%s/../lib/%s.lua", dir, name);
  for (int i = 0; i < 3; i++) { char *t = read_text(cand[i], NULL); if (t) { snprintf(where, wl, "%s", cand[i]); return t; } }
  return NULL;
}
static int long_level(const char *s, size_t j, size_t n) {
  if (j >= n || s[j] != '[') return -1;
  size_t k = j + 1; int l = 0;
  while (k < n && s[k] == '=') { k++; l++; }
  return (k < n && s[k] == '[') ? l : -1;
}
static long long_close(const char *s, size_t from, size_t n, int l) {
  for (size_t k = from; k + (size_t)l + 1 < n; k++) {
    if (s[k] != ']') continue;
    int ok = 1; for (int q = 1; q <= l; q++) if (s[k + q] != '=') { ok = 0; break; }
    if (ok && s[k + l + 1] == ']') return (long)k;
  }
  return -1;
}
static int one_line(const char *s, size_t n, const char *name, Buf *o, char *err, size_t errlen) {
  size_t i = 0; int line = 1;
  while (i < n) {
    char c = s[i];
    if (c == '-' && i + 1 < n && s[i + 1] == '-') {
      int l = long_level(s, i + 2, n);
      if (l >= 0) {
        long endpos = long_close(s, i, n, l);
        if (endpos < 0) { snprintf(err, errlen, "%s.lua: unfinished long comment (line %d)", name, line); return -1; }
        for (size_t k = i; k < (size_t)endpos; k++) if (s[k] == '\n') line++;
        i = (size_t)endpos + l + 2;
      } else while (i < n && s[i] != '\n') i++;
      bput(o, " ", 1);
    } else if (c == '"' || c == '\'') {
      bput(o, &c, 1); i++;
      while (i < n && s[i] != c) {
        if (s[i] == '\\') {
          bput(o, "\\", 1); i++;
          if (i < n && s[i] == '\r') { i++; if (i < n && s[i] == '\n') i++; bput(o, "n", 1); line++; continue; }
          if (i < n && s[i] == '\n') { i++; bput(o, "n", 1); line++; continue; }
        } else if (s[i] == '\n') { snprintf(err, errlen, "%s.lua: unfinished string (line %d)", name, line); return -1; }
        if (i < n) { bput(o, &s[i], 1); i++; }
      }
      bput(o, &c, 1); i++;
    } else if (c == '[' && long_level(s, i, n) >= 0) {
      int l = long_level(s, i, n);
      long endpos = long_close(s, i, n, l);
      if (endpos < 0) { snprintf(err, errlen, "%s.lua: unfinished long string (line %d)", name, line); return -1; }
      size_t k = i + l + 2;
      if (k < (size_t)endpos && s[k] == '\r') k++;
      if (k < (size_t)endpos && s[k] == '\n') k++;
      bput(o, "\"", 1);
      for (; k < (size_t)endpos; k++) {
        char ch = s[k];
        if (ch == '\\') bput(o, "\\\\", 2);
        else if (ch == '"') bput(o, "\\\"", 2);
        else if (ch == '\r') bput(o, "\\r", 2);
        else if (ch == '\n') { bput(o, "\\n", 2); line++; }
        else bput(o, &ch, 1);
      }
      bput(o, "\"", 1);
      i = (size_t)endpos + l + 2;
    } else if (c == '\n' || c == '\r') {
      if (c == '\n') line++;
      bput(o, " ", 1); i++;
    } else { bput(o, &c, 1); i++; }
  }
  return 0;
}
/* 1 if the line [p, eol) starts with "-- include:"; leaves the rest in *v */
static int is_include(const char *p, const char *eol, const char **v) {
  const char *q = p; while (q < eol && (*q == ' ' || *q == '\t')) q++;
  if (eol - q < 2 || q[0] != '-' || q[1] != '-') return 0;
  q += 2; while (q < eol && (*q == ' ' || *q == '\t')) q++;
  if (eol - q < 7 || strncasecmp(q, "include", 7)) return 0;
  q += 7; while (q < eol && (*q == ' ' || *q == '\t')) q++;
  if (q >= eol || *q != ':') return 0;
  *v = q + 1;
  return 1;
}
static int expand_includes(Cart *c, const char *src_path, char *err, size_t errlen) {
  const char *p = c->src, *end = c->src + c->srclen;
  Buf o = {0};
  int line = 1, changed = 0;
  char seen[16][64]; int nseen = 0;
  while (p < end) {
    const char *eol = memchr(p, '\n', (size_t)(end - p)); if (!eol) eol = end;
    const char *v;
    if (is_include(p, eol, &v)) {
      const char *e = eol; if (e > v && e[-1] == '\r') e--;
      while (v < e && (*v == ' ' || *v == '\t')) v++;
      while (e > v && (e[-1] == ' ' || e[-1] == '\t')) e--;
      char name[64]; size_t nl = (size_t)(e - v);
      int ok = nl > 0 && nl < sizeof name && (isalpha((unsigned char)*v) || *v == '_');
      for (size_t k = 0; ok && k < nl; k++) if (!isalnum((unsigned char)v[k]) && v[k] != '_') ok = 0;
      if (!ok) { snprintf(err, errlen, "line %d: '-- include:' expects the name of a library, for example: -- include: physics", line); free(o.b); return -1; }
      memcpy(name, v, nl); name[nl] = 0;
      /* file: the library file (name is the local variable it is bound to) */
      const char *file = name;
      /* Backward compatibility: Spanish library name from v0.2 (do not use in new code):
         "-- include: fisica" loads lib/physics.lua and binds the local variable `fisica` */
      if (!strcmp(name, "fisica")) file = "physics";
      for (int k = 0; k < nseen; k++) if (!strcmp(seen[k], file)) { snprintf(err, errlen, "line %d: library '%s' is included twice", line, name); free(o.b); return -1; }
      if (nseen < 16) strcpy(seen[nseen++], file);
      char where[1200]; size_t ll = 0;
      char *lib = find_lib(src_path, file, where, sizeof where);
      if (!lib) { snprintf(err, errlen, "line %d: library '%s' not found (lib/%s.lua)", line, name, file); free(o.b); return -1; }
      ll = strlen(lib);
      /* the library must compile on its own, to report the error with its own line */
      lua_State *L = luaL_newstate();
      char chunk[80]; snprintf(chunk, sizeof chunk, "=%s.lua", file);
      if (luaL_loadbufferx(L, lib, ll, chunk, "t") != LUA_OK) {
        snprintf(err, errlen, "line %d: in library %s", line, lua_tostring(L, -1));
        lua_close(L); free(lib); free(o.b); return -1;
      }
      lua_close(L);
      char head[160]; snprintf(head, sizeof head, "local %s = (function(...) ", name);
      bput(&o, head, strlen(head));
      if (one_line(lib, ll, file, &o, err, errlen)) { free(lib); free(o.b); return -1; }
      bput(&o, " end)()", 7);
      if (eol > p && eol[-1] == '\r') bput(&o, "\r", 1);
      free(lib);
      changed = 1;
    } else bput(&o, p, (size_t)(eol - p));
    if (eol < end) bput(&o, "\n", 1);
    p = eol < end ? eol + 1 : end;
    line++;
  }
  if (!changed) { free(o.b); return 0; }
  bput(&o, "", 1);
  free(c->src);
  c->src = (char *)o.b; c->srclen = o.n - 1;
  return 0;
}

static int cmp_str(const void *a, const void *b) { return strcmp(*(char *const *)a, *(char *const *)b); }

int cart_from_source(Cart *c, const char *src_path, const char *img_dir, char *err, size_t errlen) {
  memset(c, 0, sizeof *c);
  FILE *f = fopen(src_path, "rb");
  if (!f) { snprintf(err, errlen, "could not open %s", src_path); return -1; }
  fseek(f, 0, SEEK_END); long len = ftell(f); fseek(f, 0, SEEK_SET);
  c->src = malloc((size_t)len + 1);
  c->srclen = fread(c->src, 1, (size_t)len, f);
  c->src[c->srclen] = 0;
  fclose(f);
  if (expand_includes(c, src_path, err, errlen)) { cart_free(c); return -1; }
  c->fps = 60; c->w = SCREEN_W; c->h = SCREEN_H;
  if (parse_meta(c, err, errlen)) { cart_free(c); return -1; }
  if (!c->title[0]) snprintf(c->title, sizeof c->title, "Untitled");
  if (c->w < 64 || c->h < 64 || c->w > SCREEN_W || c->h > SCREEN_H) {
    snprintf(err, errlen, "%s: invalid resolution in '-- res:' (minimum 64x64, maximum %dx%d)", src_path, SCREEN_W, SCREEN_H);
    cart_free(c); return -1;
  }
  char dir[1024];
  if (img_dir) snprintf(dir, sizeof dir, "%s", img_dir);
  else { snprintf(dir, sizeof dir, "%s", src_path); char *dot = strrchr(dir, '.'); if (dot) *dot = 0; }
  DIR *dd = opendir(dir);
  if (!dd) return 0;
  char *files[MAX_IMAGES + 1], *glbs[MAX_MODELS + 1], *wavs[MAX_SOUNDS + 1]; int nf = 0, ng = 0, nw = 0;
  struct dirent *de;
  while ((de = readdir(dd))) {
    size_t l = strlen(de->d_name);
    if (l > 4 && !strcasecmp(de->d_name + l - 4, ".png")) {
      if (nf >= MAX_IMAGES) { closedir(dd); for (int i = 0; i < nf; i++) free(files[i]); for (int i = 0; i < ng; i++) free(glbs[i]); for (int i = 0; i < nw; i++) free(wavs[i]); snprintf(err, errlen, "too many images in %s (maximum %d)", dir, MAX_IMAGES); cart_free(c); return -1; }
      files[nf++] = strdup(de->d_name);
    } else if (l > 4 && !strcasecmp(de->d_name + l - 4, ".glb")) {
      if (ng >= MAX_MODELS) { closedir(dd); for (int i = 0; i < nf; i++) free(files[i]); for (int i = 0; i < ng; i++) free(glbs[i]); for (int i = 0; i < nw; i++) free(wavs[i]); snprintf(err, errlen, "too many models in %s (maximum %d)", dir, MAX_MODELS); cart_free(c); return -1; }
      glbs[ng++] = strdup(de->d_name);
    } else if (l > 4 && !strcasecmp(de->d_name + l - 4, ".wav")) {
      if (nw >= MAX_SOUNDS) { closedir(dd); for (int i = 0; i < nf; i++) free(files[i]); for (int i = 0; i < ng; i++) free(glbs[i]); for (int i = 0; i < nw; i++) free(wavs[i]); snprintf(err, errlen, "too many sounds in %s (maximum %d)", dir, MAX_SOUNDS); cart_free(c); return -1; }
      wavs[nw++] = strdup(de->d_name);
    }
  }
  closedir(dd);
  qsort(wavs, (size_t)nw, sizeof(char *), cmp_str);
  qsort(files, (size_t)nf, sizeof(char *), cmp_str);
  qsort(glbs, (size_t)ng, sizeof(char *), cmp_str);
  int rc = 0;
  for (int i = 0; i < nf && !rc; i++) {
    char path[1200]; snprintf(path, sizeof path, "%s/%s", dir, files[i]);
    FILE *pf = fopen(path, "rb");
    if (!pf) { snprintf(err, errlen, "could not open %s", path); rc = -1; break; }
    fseek(pf, 0, SEEK_END); long pl = ftell(pf); fseek(pf, 0, SEEK_SET);
    uint8_t *buf = malloc((size_t)pl);
    size_t got = fread(buf, 1, (size_t)pl, pf); fclose(pf);
    int w = 0, h = 0; uint8_t *rgba = NULL; char perr[200] = "incomplete read";
    if (got != (size_t)pl || png_decode(buf, (size_t)pl, &w, &h, &rgba, perr, sizeof perr)) { snprintf(err, errlen, "%s: %s", path, perr); free(buf); rc = -1; break; }
    free(buf);
    if (w > IMG_MAX_SIDE || h > IMG_MAX_SIDE) { snprintf(err, errlen, "%s is %dx%d; the maximum is %dx%d", path, w, h, IMG_MAX_SIDE, IMG_MAX_SIDE); free(rgba); rc = -1; break; }
    Image *im = &c->images[c->nimages++];
    image_name(files[i], im->name);
    for (int j = 0; j < c->nimages - 1; j++) if (!strcmp(c->images[j].name, im->name)) { snprintf(err, errlen, "two images are named '%s'", im->name); rc = -1; }
    im->w = w; im->h = h; im->px = malloc(sizeof(uint32_t) * (size_t)w * h);
    for (int k = 0; k < w * h; k++) {
      const uint8_t *q = rgba + k * 4;
      if (c->rgba) im->px[k] = q[3] ? px_make(q[0], q[1], q[2], q[3]) : 0;    /* kept exactly (alpha 0 -> 0) */
      else im->px[k] = pal_px(q[3] < 128 ? TRANSPARENT : (((q[0] + 42) / 85) << 4) | (((q[1] + 42) / 85) << 2) | ((q[2] + 42) / 85));
    }
    free(rgba);
  }
  for (int i = 0; i < nf; i++) free(files[i]);
  /* .glb models: the mesh and, if it has one, its texture as one more image named after the model */
  for (int i = 0; i < ng && !rc; i++) {
    char path[1200]; snprintf(path, sizeof path, "%s/%s", dir, glbs[i]);
    FILE *gf = fopen(path, "rb");
    if (!gf) { snprintf(err, errlen, "could not open %s", path); rc = -1; break; }
    fseek(gf, 0, SEEK_END); long gl = ftell(gf); fseek(gf, 0, SEEK_SET);
    uint8_t *buf = malloc((size_t)gl + 1);
    size_t got = fread(buf, 1, (size_t)gl, gf); fclose(gf);
    char name[33], warnings[1024], gerr[256] = "incomplete read";
    image_name(glbs[i], name);
    Model *m = &c->models[c->nmodels];
    Image tex; int has_tex = 0;
    for (int j = 0; j < c->nmodels; j++) if (!strcmp(c->models[j].name, name)) { snprintf(err, errlen, "two models are named '%s'", name); rc = -1; }
    if (rc) { free(buf); break; }
    if (got != (size_t)gl || glb_convert(buf, (size_t)gl, name, m, &tex, &has_tex, warnings, sizeof warnings, gerr, sizeof gerr)) {
      snprintf(err, errlen, "%s: %s", path, gerr); free(buf); rc = -1; break;
    }
    free(buf);
    c->nmodels++;
    if (warnings[0]) {
      char *l = warnings;
      while (l && *l) { char *nl = strchr(l, '\n'); if (nl) *nl = 0; fprintf(stderr, "WARNING: %s: %s\n", path, l); l = nl ? nl + 1 : NULL; }
    }
    if (has_tex) {
      for (int j = 0; j < c->nimages; j++) if (!strcmp(c->images[j].name, tex.name)) {
        snprintf(err, errlen, "the texture of model '%s' clashes with an image of the same name (rename the .png or the .glb)", tex.name); rc = -1;
      }
      if (!rc && c->nimages >= MAX_IMAGES) { snprintf(err, errlen, "too many images (counting the model textures, maximum %d)", MAX_IMAGES); rc = -1; }
      if (rc) { free(tex.px); break; }
      c->images[c->nimages++] = tex;
    }
  }
  for (int i = 0; i < ng; i++) free(glbs[i]);
  /* .wav sounds */
  size_t snd_total = 0;
  for (int i = 0; i < nw && !rc; i++) {
    char path[1200]; snprintf(path, sizeof path, "%s/%s", dir, wavs[i]);
    FILE *wf = fopen(path, "rb");
    if (!wf) { snprintf(err, errlen, "could not open %s", path); rc = -1; break; }
    fseek(wf, 0, SEEK_END); long wl = ftell(wf); fseek(wf, 0, SEEK_SET);
    uint8_t *buf = malloc((size_t)wl + 1);
    size_t got = fread(buf, 1, (size_t)wl, wf); fclose(wf);
    Sound *s = &c->sounds[c->nsounds];
    memset(s, 0, sizeof *s);
    char werr[200] = "incomplete read";
    if (got != (size_t)wl || wav_decode(buf, (size_t)wl, s, werr, sizeof werr)) { snprintf(err, errlen, "%s: %s", path, werr); free(buf); rc = -1; break; }
    free(buf);
    image_name(wavs[i], s->name);
    c->nsounds++;
    for (int j = 0; j < c->nsounds - 1; j++) if (!strcmp(c->sounds[j].name, s->name)) { snprintf(err, errlen, "two sounds are named '%s'", s->name); rc = -1; }
    snd_total += (size_t)s->n * (size_t)(s->bits / 8);
    if (!rc && snd_total > SND_MAX_BYTES)
      { snprintf(err, errlen, "the sounds add up to %.1f MB; the maximum is %u MB (use mono, 22050 Hz or 8 bits to make them smaller)", snd_total / 1048576.0, SND_MAX_BYTES >> 20); rc = -1; }
  }
  for (int i = 0; i < nw; i++) free(wavs[i]);
  if (rc) cart_free(c);
  return rc;
}
