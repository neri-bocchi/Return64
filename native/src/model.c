/* Return64 Native - .glb 3D models (binary glTF) in cartridges. Same algorithm as src/model.js:
 *  - all the meshes of the scene with their transforms (no skeletons)
 *  - the color of each material and its color texture (PNG or baseline JPEG), in an atlas of up to 256x256
 *  - the first morph target animation, baked into MODEL_FRAMES frames
 * The result is a Model (u16 positions inside its box, indices, colors and UV) and, if it has a
 * texture, a palette image named after the model. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include "r64n.h"

/* ================= minimal JSON ================= */
enum { J_NULL, J_BOOL, J_NUM, J_STR, J_ARR, J_OBJ };
typedef struct Json { int type, n; double num; char *str; struct Json *items; char **keys; } Json;
typedef struct { const char *p, *end; int err; } JP;

static void jfree(Json *j) {
  if (!j) return;
  free(j->str);
  for (int i = 0; i < j->n; i++) { jfree(&j->items[i]); if (j->keys) free(j->keys[i]); }
  free(j->items); free(j->keys);
}
static void jsp(JP *s) { while (s->p < s->end && (*s->p == ' ' || *s->p == '\t' || *s->p == '\n' || *s->p == '\r')) s->p++; }
static char *jstr(JP *s) {
  if (s->p >= s->end || *s->p != '"') { s->err = 1; return NULL; }
  s->p++;
  size_t cap = 16, n = 0; char *o = malloc(cap);
  while (s->p < s->end && *s->p != '"') {
    unsigned c = (unsigned char)*s->p++;
    char tmp[4]; int k = 1; tmp[0] = (char)c;
    if (c == '\\' && s->p < s->end) {
      char e = *s->p++;
      switch (e) {
        case 'n': tmp[0] = '\n'; break; case 't': tmp[0] = '\t'; break; case 'r': tmp[0] = '\r'; break;
        case 'b': tmp[0] = '\b'; break; case 'f': tmp[0] = '\f'; break;
        case 'u': {
          unsigned u = 0;
          for (int i = 0; i < 4 && s->p < s->end; i++) { char h = *s->p++; u = u * 16 + (unsigned)(h >= 'a' ? h - 'a' + 10 : h >= 'A' ? h - 'A' + 10 : h - '0'); }
          if (u < 0x80) tmp[0] = (char)u;
          else if (u < 0x800) { tmp[0] = (char)(0xC0 | (u >> 6)); tmp[1] = (char)(0x80 | (u & 63)); k = 2; }
          else { tmp[0] = (char)(0xE0 | (u >> 12)); tmp[1] = (char)(0x80 | ((u >> 6) & 63)); tmp[2] = (char)(0x80 | (u & 63)); k = 3; }
          break;
        }
        default: tmp[0] = e;
      }
    }
    if (n + 4 >= cap) { cap *= 2; o = realloc(o, cap); }
    memcpy(o + n, tmp, (size_t)k); n += (size_t)k;
  }
  if (s->p >= s->end) { s->err = 1; free(o); return NULL; }
  s->p++;
  o[n] = 0;
  return o;
}
static void jval(JP *s, Json *j, int depth) {
  memset(j, 0, sizeof *j);
  jsp(s);
  if (s->p >= s->end || depth > 64) { s->err = 1; return; }
  char c = *s->p;
  if (c == '{' || c == '[') {
    int obj = c == '{', cap = 0;
    j->type = obj ? J_OBJ : J_ARR;
    s->p++; jsp(s);
    if (s->p < s->end && *s->p == (obj ? '}' : ']')) { s->p++; return; }
    for (;;) {
      if (j->n == cap) {
        cap = cap ? cap * 2 : 8;
        j->items = realloc(j->items, sizeof(Json) * (size_t)cap);
        if (obj) j->keys = realloc(j->keys, sizeof(char *) * (size_t)cap);
      }
      if (obj) {
        jsp(s);
        char *k = jstr(s);
        if (s->err) { free(k); return; }
        jsp(s);
        if (s->p >= s->end || *s->p != ':') { free(k); s->err = 1; return; }
        s->p++;
        j->keys[j->n] = k;
      }
      jval(s, &j->items[j->n], depth + 1);
      j->n++;
      if (s->err) return;
      jsp(s);
      if (s->p < s->end && *s->p == ',') { s->p++; continue; }
      if (s->p < s->end && *s->p == (obj ? '}' : ']')) { s->p++; return; }
      s->err = 1; return;
    }
  }
  if (c == '"') { j->type = J_STR; j->str = jstr(s); return; }
  if (s->end - s->p >= 4 && !memcmp(s->p, "true", 4)) { j->type = J_BOOL; j->num = 1; s->p += 4; return; }
  if (s->end - s->p >= 5 && !memcmp(s->p, "false", 5)) { j->type = J_BOOL; s->p += 5; return; }
  if (s->end - s->p >= 4 && !memcmp(s->p, "null", 4)) { j->type = J_NULL; s->p += 4; return; }
  char buf[64]; int k = 0;
  while (s->p < s->end && k < 63 && strchr("+-0123456789.eE", *s->p)) buf[k++] = *s->p++;
  buf[k] = 0;
  if (!k) { s->err = 1; return; }
  j->type = J_NUM; j->num = strtod(buf, NULL);
}
static const Json *jget(const Json *o, const char *k) {
  if (!o || o->type != J_OBJ) return NULL;
  for (int i = 0; i < o->n; i++) if (!strcmp(o->keys[i], k)) return &o->items[i];
  return NULL;
}
static const Json *jat(const Json *a, int i) { return a && a->type == J_ARR && i >= 0 && i < a->n ? &a->items[i] : NULL; }
static double jnum(const Json *j, double d) { return j && (j->type == J_NUM || j->type == J_BOOL) ? j->num : d; }
static int jint(const Json *j, int d) { return j && j->type == J_NUM ? (int)j->num : d; }
static const char *jtxt(const Json *j, const char *d) { return j && j->type == J_STR ? j->str : d; }
static int jlen(const Json *j) { return j && (j->type == J_ARR || j->type == J_OBJ) ? j->n : 0; }

/* ================= GLB ================= */
typedef struct {
  Json root; const Json *G;
  const uint8_t *bin; size_t binlen;
  char *err; size_t errlen; int bad;
} Glb;

#define ERR(g, ...) do { if (!(g)->bad) snprintf((g)->err, (g)->errlen, __VA_ARGS__); (g)->bad = 1; } while (0)

static const uint8_t *view(Glb *g, int i, size_t *len, int *stride) {
  const Json *v = jat(jget(g->G, "bufferViews"), i);
  if (!v || jint(jget(v, "buffer"), 0) != 0) { ERR(g, "invalid bufferView"); return NULL; }
  size_t o = (size_t)jnum(jget(v, "byteOffset"), 0), l = (size_t)jnum(jget(v, "byteLength"), 0);
  if (o + l > g->binlen) { ERR(g, "bufferView outside the file"); return NULL; }
  *len = l; if (stride) *stride = jint(jget(v, "byteStride"), 0);
  return g->bin + o;
}
/* accessor -> flat array of count * n doubles (or NULL); *count and *ncomp are outputs */
static double *read_acc(Glb *g, int i, int *count, int *ncomp) {
  const Json *a = jat(jget(g->G, "accessors"), i);
  if (!a) { ERR(g, "invalid accessor"); return NULL; }
  if (jget(a, "sparse")) { ERR(g, "accessor \"sparse\": not supported"); return NULL; }
  int ct = jint(jget(a, "componentType"), 0), cnt = jint(jget(a, "count"), 0);
  const char *ty = jtxt(jget(a, "type"), "");
  int n = !strcmp(ty, "SCALAR") ? 1 : !strcmp(ty, "VEC2") ? 2 : !strcmp(ty, "VEC3") ? 3 : !strcmp(ty, "VEC4") ? 4 : 0;
  int csize = ct == 5120 || ct == 5121 ? 1 : ct == 5122 || ct == 5123 ? 2 : ct == 5125 || ct == 5126 ? 4 : 0;
  if (!n || !csize || cnt < 0 || cnt > 50000000) { ERR(g, "unsupported accessor type"); return NULL; }
  double *out = calloc((size_t)cnt * n + 1, sizeof(double));
  *count = cnt; if (ncomp) *ncomp = n;
  const Json *bv = jget(a, "bufferView");
  if (!bv || bv->type != J_NUM) return out;
  size_t len; int stride;
  const uint8_t *b = view(g, (int)bv->num, &len, &stride);
  if (!b) { free(out); return NULL; }
  size_t pitch = stride ? (size_t)stride : (size_t)(csize * n), base = (size_t)jnum(jget(a, "byteOffset"), 0);
  if (cnt && base + (size_t)(cnt - 1) * pitch + (size_t)(n * csize) > len) { ERR(g, "accessor outside its bufferView"); free(out); return NULL; }
  int norm = jnum(jget(a, "normalized"), 0) != 0;
  for (int k = 0; k < cnt; k++) for (int j = 0; j < n; j++) {
    const uint8_t *q = b + base + (size_t)k * pitch + (size_t)j * csize;
    double v;
    switch (ct) {
      case 5120: v = (int8_t)q[0]; if (norm) v = fmax(v / 127, -1); break;
      case 5121: v = q[0]; if (norm) v /= 255; break;
      case 5122: v = (int16_t)(q[0] | (q[1] << 8)); if (norm) v = fmax(v / 32767, -1); break;
      case 5123: v = (uint16_t)(q[0] | (q[1] << 8)); if (norm) v /= 65535; break;
      case 5125: v = (uint32_t)(q[0] | (q[1] << 8) | (q[2] << 16) | ((uint32_t)q[3] << 24)); break;
      default: { uint32_t u = q[0] | (q[1] << 8) | (q[2] << 16) | ((uint32_t)q[3] << 24); float f; memcpy(&f, &u, 4); v = f; }
    }
    out[(size_t)k * n + j] = v;
  }
  return out;
}

/* ================= matrices (column-major, like glTF) ================= */
static void mul(const double *a, const double *b, double *r) {
  double t[16] = {0};
  for (int c = 0; c < 4; c++) for (int f = 0; f < 4; f++) for (int k = 0; k < 4; k++) t[c * 4 + f] += a[k * 4 + f] * b[c * 4 + k];
  memcpy(r, t, sizeof t);
}
static void local(const Json *n, double *m) {
  const Json *mt = jget(n, "matrix");
  if (jlen(mt) == 16) { for (int i = 0; i < 16; i++) m[i] = jnum(jat(mt, i), 0); return; }
  const Json *R = jget(n, "rotation"), *S = jget(n, "scale"), *T = jget(n, "translation");
  double x = jnum(jat(R, 0), 0), y = jnum(jat(R, 1), 0), z = jnum(jat(R, 2), 0), w = jnum(jat(R, 3), 1);
  double sx = jnum(jat(S, 0), 1), sy = jnum(jat(S, 1), 1), sz = jnum(jat(S, 2), 1);
  double r[16] = {
    (1 - 2 * (y * y + z * z)) * sx, (2 * (x * y + z * w)) * sx, (2 * (x * z - y * w)) * sx, 0,
    (2 * (x * y - z * w)) * sy, (1 - 2 * (x * x + z * z)) * sy, (2 * (y * z + x * w)) * sy, 0,
    (2 * (x * z + y * w)) * sz, (2 * (y * z - x * w)) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    jnum(jat(T, 0), 0), jnum(jat(T, 1), 0), jnum(jat(T, 2), 0), 1};
  memcpy(m, r, sizeof r);
}

/* ================= colors ================= */
static double lin(double v) { return v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4); }
static double srgb(double v) { return v <= 0.0031308 ? v * 12.92 : 1.055 * pow(v, 1 / 2.4) - 0.055; }
static int tint(double c, double f) { double v = lin(c / 255) * f; return (int)floor(255 * srgb(v < 1 ? v : 1) + 0.5); }
static int pal(int r, int g, int b) { return ((int)floor(r / 85.0 + 0.5) << 4) | ((int)floor(g / 85.0 + 0.5) << 2) | (int)floor(b / 85.0 + 0.5); }

/* ================= conversion ================= */
typedef struct { double f[4]; int w, h; uint8_t *rgba; int tc; double cutoff; int slot; } Mat;
typedef struct { uint32_t i[3]; int col, mat; double uv[6]; } Tri;
typedef struct {
  Glb *g; int F; const Json *anim;
  Mat *mats; int nmats;
  double *verts; int64_t *keys; int nv, capv;     /* verts: nv * F * 3 */
  int *hash; int hcap;
  Tri *tris; int nt, capt;
} Conv;

static int vertex_id(Conv *c, const double *pv) {
  int F3 = c->F * 3;
  int64_t k[MODEL_MAX_FRAMES * 3];
  uint64_t h = 1469598103934665603ull;
  for (int i = 0; i < F3; i++) { k[i] = llround(pv[i] * 1e5); h = (h ^ (uint64_t)k[i]) * 1099511628211ull; }
  if (c->nv * 2 >= c->hcap) {   /* grow the table */
    int nc = c->hcap ? c->hcap * 2 : 4096;
    int *nh = malloc(sizeof(int) * (size_t)nc);
    for (int i = 0; i < nc; i++) nh[i] = -1;
    for (int v = 0; v < c->nv; v++) {
      uint64_t hh = 1469598103934665603ull;
      for (int i = 0; i < F3; i++) hh = (hh ^ (uint64_t)c->keys[(size_t)v * F3 + i]) * 1099511628211ull;
      size_t s = (size_t)(hh & (uint64_t)(nc - 1));
      while (nh[s] >= 0) s = (s + 1) & (size_t)(nc - 1);
      nh[s] = v;
    }
    free(c->hash); c->hash = nh; c->hcap = nc;
  }
  size_t s = (size_t)(h & (uint64_t)(c->hcap - 1));
  while (c->hash[s] >= 0) {
    int v = c->hash[s];
    if (!memcmp(c->keys + (size_t)v * F3, k, sizeof(int64_t) * F3)) return v;
    s = (s + 1) & (size_t)(c->hcap - 1);
  }
  if (c->nv == c->capv) {
    c->capv = c->capv ? c->capv * 2 : 1024;
    c->verts = realloc(c->verts, sizeof(double) * (size_t)c->capv * F3);
    c->keys = realloc(c->keys, sizeof(int64_t) * (size_t)c->capv * F3);
  }
  memcpy(c->verts + (size_t)c->nv * F3, pv, sizeof(double) * F3);
  memcpy(c->keys + (size_t)c->nv * F3, k, sizeof(int64_t) * F3);
  c->hash[s] = c->nv;
  return c->nv++;
}

/* morph target weights of the node in each frame: out[F * n] */
static void morph_weights(Conv *c, int node, int n, const double *fixed, double *out) {
  Glb *g = c->g;
  const Json *ch = NULL, *chs = jget(c->anim, "channels");
  for (int i = 0; c->anim && i < jlen(chs); i++) {
    const Json *t = jget(jat(chs, i), "target");
    if (jint(jget(t, "node"), -1) == node && !strcmp(jtxt(jget(t, "path"), ""), "weights")) { ch = jat(chs, i); break; }
  }
  if (!ch) { for (int f = 0; f < c->F; f++) memcpy(out + (size_t)f * n, fixed, sizeof(double) * n); return; }
  const Json *sm = jat(jget(c->anim, "samplers"), jint(jget(ch, "sampler"), -1));
  int nt = 0, ns = 0;
  double *times = read_acc(g, jint(jget(sm, "input"), -1), &nt, NULL), *outv = read_acc(g, jint(jget(sm, "output"), -1), &ns, NULL);
  const char *interp = jtxt(jget(sm, "interpolation"), "LINEAR");
  int cub = !strcmp(interp, "CUBICSPLINE"), step = !strcmp(interp, "STEP");
  if (!times || !outv || nt < 1 || ns < nt * n * (cub ? 3 : 1)) {
    if (!g->bad) ERR(g, "invalid animation");
    free(times); free(outv); return;
  }
#define VALUE(k, j) outv[cub ? ((size_t)(k) * 3 + 1) * n + (j) : (size_t)(k) * n + (j)]
  double t0 = times[0], dur = times[nt - 1] - t0;
  for (int f = 0; f < c->F; f++) {
    double t = t0 + dur * f / c->F;
    int k = 0;
    while (k < nt - 2 && times[k + 1] <= t) k++;
    int k1 = k + 1 < nt ? k + 1 : nt - 1;
    double d = times[k1] - times[k], a = step ? 0 : (t - times[k]) / (d ? d : 1);
    if (a < 0) a = 0;
    if (a > 1) a = 1;
    for (int j = 0; j < n; j++) out[(size_t)f * n + j] = VALUE(k, j) + (VALUE(k1, j) - VALUE(k, j)) * a;
  }
#undef VALUE
  free(times); free(outv);
}

static int flat_color(Conv *c, int mi, const double *uv) {
  int r = 255, gg = 255, b = 255;
  const Mat *m = mi >= 0 && mi < c->nmats ? &c->mats[mi] : NULL;
  if (m && m->rgba && uv) {
    double u = uv[0] - floor(uv[0]), v = uv[1] - floor(uv[1]);
    int x = (int)floor(u * m->w), y = (int)floor(v * m->h);
    if (x > m->w - 1) x = m->w - 1;
    if (y > m->h - 1) y = m->h - 1;
    const uint8_t *o = m->rgba + ((size_t)y * m->w + x) * 4;
    r = o[0]; gg = o[1]; b = o[2];
  }
  double f0 = m ? m->f[0] : 1, f1 = m ? m->f[1] : 1, f2 = m ? m->f[2] : 1;
  return pal(tint(r, f0), tint(gg, f1), tint(b, f2));
}

static void visit_node(Conv *c, int i, const double *parent, int depth) {
  Glb *g = c->g;
  const Json *n = jat(jget(g->G, "nodes"), i);
  if (!n || depth > 64) { ERR(g, "invalid scene"); return; }
  double lm[16], m[16];
  local(n, lm); mul(parent, lm, m);
  const Json *mi = jget(n, "mesh");
  if (mi && mi->type == J_NUM) {
    if (jget(n, "skin")) { ERR(g, "node \"%s\" uses a skeleton (skin): not supported, only morph targets", jtxt(jget(n, "name"), "?")); return; }
    const Json *mesh = jat(jget(g->G, "meshes"), (int)mi->num), *prims = jget(mesh, "primitives");
    if (!mesh) { ERR(g, "invalid mesh"); return; }
    for (int pi = 0; pi < jlen(prims) && !g->bad; pi++) {
      const Json *pr = jat(prims, pi), *at = jget(pr, "attributes");
      if (jint(jget(pr, "mode"), 4) != 4) continue;
      int nv = 0, F = c->F;
      double *base = read_acc(g, jint(jget(at, "POSITION"), -1), &nv, NULL);
      if (!base) return;
      const Json *targets = jget(pr, "targets");
      int nd = jlen(targets);
      double **deltas = calloc((size_t)nd + 1, sizeof(double *));
      for (int k = 0; k < nd; k++) {
        const Json *tp = jget(jat(targets, k), "POSITION");
        int cnt = 0;
        if (tp) { deltas[k] = read_acc(g, jint(tp, -1), &cnt, NULL); if (deltas[k] && cnt != nv) { free(deltas[k]); deltas[k] = NULL; } }
      }
      double *fixed = calloc((size_t)nd + 1, sizeof(double)), *w = calloc((size_t)F * nd + 1, sizeof(double));
      const Json *fw = jget(n, "weights"); if (!fw) fw = jget(mesh, "weights");
      for (int k = 0; k < nd; k++) fixed[k] = jnum(jat(fw, k), 0);
      if (nd) morph_weights(c, i, nd, fixed, w);
      double *pos = malloc(sizeof(double) * (size_t)nv * F * 3 + 1);
      for (int v = 0; v < nv; v++) for (int f = 0; f < F; f++) {
        double x = base[v * 3], y = base[v * 3 + 1], z = base[v * 3 + 2];
        for (int k = 0; k < nd; k++) {
          double wk = w[(size_t)f * nd + k];
          if (wk && deltas[k]) { x += wk * deltas[k][v * 3]; y += wk * deltas[k][v * 3 + 1]; z += wk * deltas[k][v * 3 + 2]; }
        }
        double *o = pos + ((size_t)v * F + f) * 3;
        /* glTF is right-handed (+X is the model's left): x is flipped, as in src/model.js */
        o[0] = -(m[0] * x + m[4] * y + m[8] * z + m[12]); o[1] = m[1] * x + m[5] * y + m[9] * z + m[13]; o[2] = m[2] * x + m[6] * y + m[10] * z + m[14];
      }
      int mat = jint(jget(pr, "material"), -1);
      const Mat *mt = mat >= 0 && mat < c->nmats ? &c->mats[mat] : NULL;
      char name[16]; snprintf(name, sizeof name, "TEXCOORD_%d", mt ? mt->tc : 0);
      const Json *uva = jget(at, name);
      int nuv = 0;
      double *uv = uva ? read_acc(g, jint(uva, -1), &nuv, NULL) : NULL;
      if (uv && nuv != nv) { free(uv); uv = NULL; }
      int has_tex = mt && mt->rgba && uv;
      int ni = 0;
      double *idx = NULL;
      const Json *ia = jget(pr, "indices");
      if (ia && ia->type == J_NUM) idx = read_acc(g, (int)ia->num, &ni, NULL);
      else { ni = nv; idx = malloc(sizeof(double) * (size_t)nv + 1); for (int k = 0; k < nv; k++) idx[k] = k; }
      for (int t = 0; idx && t + 2 < ni && !g->bad; t += 3) {
        double a = idx[t], b = idx[t + 1], cc = idx[t + 2];
        if (a < 0 || b < 0 || cc < 0 || a >= nv || b >= nv || cc >= nv) { ERR(g, "vertex index out of range"); break; }
        int A = (int)a, B = (int)b, C = (int)cc;
        int ia2 = vertex_id(c, pos + (size_t)A * F * 3), ib = vertex_id(c, pos + (size_t)B * F * 3), ic = vertex_id(c, pos + (size_t)C * F * 3);
        if (ia2 == ib || ib == ic || ia2 == ic) continue;
        if (c->nt == c->capt) { c->capt = c->capt ? c->capt * 2 : 1024; c->tris = realloc(c->tris, sizeof(Tri) * (size_t)c->capt); }
        Tri *T = &c->tris[c->nt++];
        /* flipping x reverses the vertex order (faces keep facing outwards) */
        T->i[0] = (uint32_t)ia2; T->i[1] = (uint32_t)ic; T->i[2] = (uint32_t)ib;
        double center[2];
        if (uv) {
          double q[6] = {uv[A * 2], uv[A * 2 + 1], uv[C * 2], uv[C * 2 + 1], uv[B * 2], uv[B * 2 + 1]};
          memcpy(T->uv, q, sizeof q);
          center[0] = (q[0] + q[2] + q[4]) / 3; center[1] = (q[1] + q[3] + q[5]) / 3;
        }
        T->col = flat_color(c, mat, uv ? center : NULL);
        T->mat = has_tex ? mat : -1;
        if (c->nt > MODEL_MAX_TRIS) { ERR(g, "more than %d triangles: simplify the model", MODEL_MAX_TRIS); break; }
      }
      free(idx); free(uv); free(pos); free(w); free(fixed);
      for (int k = 0; k < nd; k++) free(deltas[k]);
      free(deltas); free(base);
    }
  }
  const Json *children = jget(n, "children");
  for (int k = 0; k < jlen(children) && !g->bad; k++) visit_node(c, jint(jat(children, k), -1), m, depth + 1);
}

void model_free(Model *m) { free(m->pos); free(m->idx); free(m->cols); free(m->uv); memset(m, 0, sizeof *m); }

static int cmp_int(const void *a, const void *b) { return *(const int *)a - *(const int *)b; }

int glb_convert(const uint8_t *data, size_t len, const char *name, Model *out, Image *tex, int *has_texture,
                char *warnings, size_t wlen, char *err, size_t errlen) {
  memset(out, 0, sizeof *out);
  *has_texture = 0;
  if (wlen) warnings[0] = 0;
  Glb g; memset(&g, 0, sizeof g);
  g.err = err; g.errlen = errlen;
  Conv c; memset(&c, 0, sizeof c);
  c.g = &g;
  int rc = -1;
  if (len < 20 || memcmp(data, "glTF", 4)) { snprintf(err, errlen, "not a .glb file"); return -1; }
  const uint8_t *jdat = NULL; size_t jlen0 = 0;
  for (size_t off = 12; off + 8 <= len;) {
    uint32_t l = data[off] | (data[off + 1] << 8) | (data[off + 2] << 16) | ((uint32_t)data[off + 3] << 24);
    uint32_t t = data[off + 4] | (data[off + 5] << 8) | (data[off + 6] << 16) | ((uint32_t)data[off + 7] << 24);
    if (off + 8 + l > len) break;
    if (t == 0x4E4F534Au) { jdat = data + off + 8; jlen0 = l; }
    else if (t == 0x004E4942u) { g.bin = data + off + 8; g.binlen = l; }
    off += 8 + (size_t)l;
  }
  if (!jdat) { snprintf(err, errlen, "the .glb has no JSON"); return -1; }
  JP jp = {(const char *)jdat, (const char *)jdat + jlen0, 0};
  jval(&jp, &g.root, 0);
  if (jp.err || g.root.type != J_OBJ) { snprintf(err, errlen, "invalid JSON in the .glb"); jfree(&g.root); return -1; }
  g.G = &g.root;

  /* animation: the first one that moves morph target weights */
  const Json *anims = jget(g.G, "animations");
  for (int i = 0; i < jlen(anims) && !c.anim; i++) {
    const Json *chs = jget(jat(anims, i), "channels");
    for (int k = 0; k < jlen(chs); k++) if (!strcmp(jtxt(jget(jget(jat(chs, k), "target"), "path"), ""), "weights")) { c.anim = jat(anims, i); break; }
  }
  c.F = c.anim ? MODEL_FRAMES : 1;

  /* materials and their textures */
  const Json *mats = jget(g.G, "materials"), *texs = jget(g.G, "textures"), *imgs = jget(g.G, "images");
  c.nmats = jlen(mats);
  c.mats = calloc((size_t)c.nmats + 1, sizeof(Mat));
  int nimg = jlen(imgs);
  uint8_t **dec = calloc((size_t)nimg + 1, sizeof(uint8_t *));
  int *dw = calloc((size_t)nimg + 1, sizeof(int)), *dh = calloc((size_t)nimg + 1, sizeof(int)), *tried = calloc((size_t)nimg + 1, sizeof(int));
  for (int i = 0; i < c.nmats; i++) {
    const Json *m = jat(mats, i), *pbr = jget(m, "pbrMetallicRoughness"), *bf = jget(pbr, "baseColorFactor");
    Mat *M = &c.mats[i];
    for (int k = 0; k < 4; k++) M->f[k] = jnum(jat(bf, k), 1);
    M->slot = -1;
    const char *mode = jtxt(jget(m, "alphaMode"), "OPAQUE");
    M->cutoff = !strcmp(mode, "OPAQUE") ? -1 : !strcmp(mode, "MASK") ? jnum(jget(m, "alphaCutoff"), 0.5) : 0.5;
    const Json *bt = jget(pbr, "baseColorTexture");
    if (!bt) continue;
    const Json *tx = jat(texs, jint(jget(bt, "index"), -1));
    int src = jint(jget(tx, "source"), -1);
    if (src >= 0 && src < nimg && !tried[src]) {
      tried[src] = 1;
      const Json *bv = jget(jat(imgs, src), "bufferView");
      size_t il = 0;
      const uint8_t *ib = bv && bv->type == J_NUM ? view(&g, (int)bv->num, &il, NULL) : NULL;
      g.bad = 0;
      char e2[200] = "no data";
      int r = -1;
      if (ib && il > 4 && ib[0] == 0x89 && ib[1] == 'P') r = png_decode(ib, il, &dw[src], &dh[src], &dec[src], e2, sizeof e2);
      else if (ib && il > 4 && ib[0] == 0xFF && ib[1] == 0xD8) r = jpeg_decode(ib, il, &dw[src], &dh[src], &dec[src], e2, sizeof e2);
      else if (ib) snprintf(e2, sizeof e2, "unsupported image format");
      if (r) { dec[src] = NULL; size_t l = strlen(warnings); if (l + 1 < wlen) snprintf(warnings + l, wlen - l, "%stexture %d: %s", l ? "\n" : "", src, e2); }
    }
    if (src >= 0 && src < nimg && dec[src]) { M->rgba = dec[src]; M->w = dw[src]; M->h = dh[src]; M->tc = jint(jget(bt, "texCoord"), 0); }
    else if (tx) { size_t l = strlen(warnings); if (l + 1 < wlen) snprintf(warnings + l, wlen - l, "%sthe texture of material \"%s\" could not be read (its color is used)", l ? "\n" : "", jtxt(jget(m, "name"), "?")); }
  }

  /* scene */
  const Json *scene = jat(jget(g.G, "scenes"), jint(jget(g.G, "scene"), 0));
  if (!scene) { snprintf(err, errlen, "the .glb has no scene"); goto done; }
  {
    double id[16] = {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1};
    const Json *ns = jget(scene, "nodes");
    for (int i = 0; i < jlen(ns) && !g.bad; i++) visit_node(&c, jint(jat(ns, i), -1), id, 0);
  }
  if (g.bad) goto done;
  if (!c.nt) { snprintf(err, errlen, "the model has no triangles"); goto done; }
  if (c.nt > MODEL_MAX_TRIS) { snprintf(err, errlen, "%d triangles: the maximum is %d (simplify the model)", c.nt, MODEL_MAX_TRIS); goto done; }
  {
    int F = c.F, nv = c.nv, nt = c.nt, F3 = F * 3;
    double mn[3] = {INFINITY, INFINITY, INFINITY}, mx[3] = {-INFINITY, -INFINITY, -INFINITY};
    for (size_t i = 0; i < (size_t)nv * F; i++) for (int k = 0; k < 3; k++) { double v = c.verts[i * 3 + k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
    snprintf(out->name, sizeof out->name, "%s", name);
    out->frames = F; out->nv = nv; out->nt = nt;
    for (int k = 0; k < 3; k++) { out->min[k] = (float)mn[k]; out->size[k] = (float)(mx[k] - mn[k]); }
    out->pos = malloc(sizeof(uint16_t) * (size_t)F3 * nv);
    for (int f = 0; f < F; f++) for (int v = 0; v < nv; v++) for (int k = 0; k < 3; k++) {
      double t = out->size[k], q = t > 0 ? floor((c.verts[(size_t)v * F3 + f * 3 + k] - (double)out->min[k]) / t * 65535 + 0.5) : 0;
      out->pos[((size_t)f * nv + v) * 3 + k] = (uint16_t)(q < 0 ? 0 : q > 65535 ? 65535 : q);
    }
    out->idx = malloc(sizeof(uint32_t) * 3 * (size_t)nt);
    out->cols = malloc((size_t)nt);
    for (int k = 0; k < nt; k++) { memcpy(out->idx + k * 3, c.tris[k].i, sizeof(uint32_t) * 3); out->cols[k] = (uint8_t)c.tris[k].col; }

    /* atlas */
    int *used = malloc(sizeof(int) * (size_t)(c.nmats + 1)), nu = 0, has_palette = 0;
    char *seen = calloc((size_t)c.nmats + 1, 1);
    for (int k = 0; k < nt; k++) {
      int mi2 = c.tris[k].mat;
      if (mi2 < 0) has_palette = 1;
      else if (!seen[mi2]) { seen[mi2] = 1; used[nu++] = mi2; }
    }
    free(seen);
    qsort(used, (size_t)nu, sizeof(int), cmp_int);
    if (nu) {
      int nn = nu + has_palette, cx = 1, cy;
      while (cx * cx < nn) cx *= 2;
      cy = cx; while (cy > 1 && (cy / 2) * cx >= nn) cy /= 2;
      int largest = 8;
      for (int k = 0; k < nu; k++) { const Mat *M = &c.mats[used[k]]; if (M->w > largest) largest = M->w; if (M->h > largest) largest = M->h; }
      int S = 8; while (S < largest && S < 128 && S * 2 * cx <= 256) S *= 2;
      int W = cx * S, H = cy * S;
      uint8_t *px = malloc((size_t)W * H);
      memset(px, TRANSPARENT, (size_t)W * H);
      for (int k = 0; k < nu; k++) {
        Mat *M = &c.mats[used[k]];
        int w = M->w, h = M->h, ox = (k % cx) * S, oy = (k / cx) * S;
        M->slot = k;
        for (int y = 0; y < S; y++) {
          int y0 = (int)((long)y * h / S), y1 = (int)((long)(y + 1) * h / S); if (y1 < y0 + 1) y1 = y0 + 1;
          for (int x = 0; x < S; x++) {
            int x0 = (int)((long)x * w / S), x1 = (int)((long)(x + 1) * w / S); if (x1 < x0 + 1) x1 = x0 + 1;
            double r = 0, gg = 0, b = 0, a = 0; int n = 0;
            for (int yy = y0; yy < y1; yy++) for (int xx = x0; xx < x1; xx++) {
              const uint8_t *o = M->rgba + ((size_t)yy * w + xx) * 4;
              r += o[0]; gg += o[1]; b += o[2]; a += o[3]; n++;
            }
            double alpha = a / n / 255 * M->f[3];
            px[(size_t)(oy + y) * W + ox + x] = M->cutoff >= 0 && alpha < M->cutoff ? TRANSPARENT
              : (uint8_t)pal(tint(floor(r / n + 0.5), M->f[0]), tint(floor(gg / n + 0.5), M->f[1]), tint(floor(b / n + 0.5), M->f[2]));
          }
        }
      }
      int pox = (nu % cx) * S, poy = (nu / cx) * S, q = S / 8;
      if (has_palette) for (int i = 0; i < 64; i++) for (int y = 0; y < q; y++) for (int x = 0; x < q; x++) px[(size_t)(poy + (i >> 3) * q + y) * W + pox + (i & 7) * q + x] = (uint8_t)i;
      memset(tex, 0, sizeof *tex);
      snprintf(tex->name, sizeof tex->name, "%s", name);
      /* the atlas is built with palette indices (same as src/model.js) and kept in memory as pixels */
      tex->w = W; tex->h = H; tex->px = malloc(sizeof(uint32_t) * (size_t)W * H);
      for (size_t k = 0; k < (size_t)W * H; k++) tex->px[k] = pal_px(px[k]);
      free(px);
      *has_texture = 1;
      snprintf(out->image, sizeof out->image, "%s", name);
      out->uv = malloc(sizeof(uint16_t) * 6 * (size_t)nt);
#define A16(v) ((uint16_t)((v) <= 0 ? 0 : (v) >= 1 ? 65535 : floor((v) * 65535 + 0.5)))
      for (int k = 0; k < nt; k++) {
        Tri *T = &c.tris[k];
        uint16_t *o = out->uv + k * 6;
        if (T->mat < 0) {
          double u = (pox + ((T->col & 7) + 0.5) * q) / W, v = (poy + ((T->col >> 3) + 0.5) * q) / H;
          for (int j = 0; j < 3; j++) { o[j * 2] = A16(u); o[j * 2 + 1] = A16(v); }
          continue;
        }
        int s2 = c.mats[T->mat].slot, ox = (s2 % cx) * S, oy = (s2 / cx) * S;
        double d = 0.5 / S;
        double du = floor(fmin(T->uv[0], fmin(T->uv[2], T->uv[4]))), dv = floor(fmin(T->uv[1], fmin(T->uv[3], T->uv[5])));
        for (int j = 0; j < 3; j++) {
          double u = fmax(d, fmin(1 - d, T->uv[j * 2] - du)), v = fmax(d, fmin(1 - d, T->uv[j * 2 + 1] - dv));
          double U = (ox + u * S) / W, V = (oy + v * S) / H;
          o[j * 2] = A16(U); o[j * 2 + 1] = A16(V);
        }
      }
#undef A16
    }
    free(used);
    rc = 0;
  }
done:
  if (rc) model_free(out);
  for (int i = 0; i < nimg; i++) free(dec[i]);
  free(dec); free(dw); free(dh); free(tried);
  free(c.mats); free(c.verts); free(c.keys); free(c.hash); free(c.tris);
  jfree(&g.root);
  return rc;
}

/* ================= in the console: glModel ================= */
/* Builds frame f: t (nt * 9 floats) resting on y = 0, centered on x/z, with scale and rotation (degrees) */
void model_frame(const Model *m, int f, double scale, double rotate, float *t) {
  double g = rotate * M_PI / 180, cg = cos(g), sg = sin(g);
  double cx = m->min[0] + m->size[0] / 2.0, cz = m->min[2] + m->size[2] / 2.0, y0 = m->min[1];
  const uint16_t *P = m->pos + (size_t)f * m->nv * 3;
  for (int k = 0; k < m->nt * 3; k++) {
    const uint16_t *q = P + (size_t)m->idx[k] * 3;
    double x = m->min[0] + q[0] / 65535.0 * m->size[0] - cx, y = m->min[1] + q[1] / 65535.0 * m->size[1] - y0, z = m->min[2] + q[2] / 65535.0 * m->size[2] - cz;
    t[k * 3] = (float)((x * cg + z * sg) * scale); t[k * 3 + 1] = (float)(y * scale); t[k * 3 + 2] = (float)((-x * sg + z * cg) * scale);
  }
}
