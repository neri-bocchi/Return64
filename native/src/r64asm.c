/* Return64 Native - R64 CPU: translator, verified loader and disassembler (see CPU.md)
 *
 * Lua code is compiled with the official Lua 5.3 compiler and its bytecode is translated to
 * R64 ASM (another encoding, other instruction numbers and its own BIOS/SYS instructions).
 * The v4 cartridge carries only R64 ASM.
 *
 * To run it, the console builds Lua bytecode from the R64 ASM and VERIFIES all of it before
 * handing it to Lua. Lua bytecode is not checked by Lua itself: a tampered one can break the virtual
 * machine. That is why the console never loads bytecode it has not built and checked itself.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <math.h>
#include "lua.h"
#include "lauxlib.h"
#include "r64asm.h"

/* ================= BIOS services ================= */
typedef struct { int n; const char *name; int cyc; } Bios;
static const Bios BIOS[] = {
  {0x00, "time", 2}, {0x01, "frame", 2}, {0x02, "fps", 2}, {0x03, "print", 10}, {0x04, "savedata", 100},
  {0x05, "loaddata", 100}, {0x06, "load", 100}, {0x07, "cpuuse", 2}, {0x08, "gpuuse", 2},
  {0x10, "cls", 5}, {0x11, "pset", 3}, {0x12, "pget", 3}, {0x13, "line", 10}, {0x14, "rect", 10}, {0x15, "rectf", 10},
  {0x16, "circ", 10}, {0x17, "circf", 10}, {0x18, "tri", 10}, {0x19, "text", 10}, {0x1A, "rgb", 2}, {0x1B, "font", 10},
  {0x20, "sprdef", 20}, {0x21, "spr", 10}, {0x22, "image", 10}, {0x23, "imgsize", 2}, {0x24, "grid", 10},
  {0x25, "blit", 10}, {0x26, "tile", 10}, {0x27, "sspr", 10},
  {0x40, "glCam", 10}, {0x41, "glFov", 5}, {0x42, "glLight", 5}, {0x43, "glAmbient", 5}, {0x44, "glLit", 5},
  {0x45, "glCull", 5}, {0x46, "glFog", 5}, {0x47, "glTexture", 5}, {0x48, "glTexRepeat", 5}, {0x49, "glSmooth", 5},
  {0x50, "glIdent", 5}, {0x51, "glPush", 5}, {0x52, "glPop", 5}, {0x53, "glMove", 5}, {0x54, "glTurn", 8}, {0x55, "glSize", 5},
  {0x60, "glCube", 20}, {0x61, "glPlane", 20}, {0x62, "glPyramid", 20}, {0x63, "glSphere", 20}, {0x64, "glCyl", 20},
  {0x65, "glTri", 15}, {0x66, "glTriT", 15}, {0x67, "glLine", 15}, {0x68, "glSpr", 15}, {0x69, "glTile", 15},
  {0x6A, "glMkMesh", 20}, {0x6B, "glMesh", 20}, {0x6C, "glProject", 15}, {0x6D, "glModel", 20},
  {0x80, "btn", 2}, {0x81, "btnp", 2}, {0x82, "key", 2}, {0x83, "keyp", 2}, {0x84, "textin", 5}, {0x85, "pads", 2}, {0x90, "beep", 10}, {0x91, "note", 10},
  {0x92, "sound", 10}, {0x93, "sfx", 10}, {0x94, "sfxstop", 5},
  {-1, NULL, 0}
};
/* Backward compatibility: Spanish names from v0.2 (do not use in new code). They map to the same BIOS
 * numbers; the canonical (English) name is the one r64_bios_name returns and r64n dump prints. */
static const struct { const char *old, *name; } BIOS_ALIASES[] = {
  {"usocpu", "cpuuse"}, {"usogpu", "gpuuse"}, {NULL, NULL}
};
const char *r64_bios_name(int n) { for (const Bios *b = BIOS; b->name; b++) if (b->n == n) return b->name; return NULL; }
static int bios_cyc(int n) { for (const Bios *b = BIOS; b->name; b++) if (b->n == n) return b->cyc; return 0; }
static int bios_find(const char *s, size_t len) {
  for (const Bios *b = BIOS; b->name; b++) if (strlen(b->name) == len && !memcmp(b->name, s, len)) return b->n;
  for (int i = 0; BIOS_ALIASES[i].old; i++)
    if (strlen(BIOS_ALIASES[i].old) == len && !memcmp(BIOS_ALIASES[i].old, s, len)) return bios_find(BIOS_ALIASES[i].name, strlen(BIOS_ALIASES[i].name));
  return -1;
}
int r64_bios_lookup(const char *name, int *cyc) {
  int n = bios_find(name, strlen(name));
  if (n >= 0 && cyc) *cyc = bios_cyc(n);
  return n;
}

/* ================= instructions ================= */
/* Lua 5.3: op 0-5, A 6-13, C 14-22, B 23-31, Bx 14-31, Ax 6-31 */
enum { L_MOVE, L_LOADK, L_LOADKX, L_LOADBOOL, L_LOADNIL, L_GETUPVAL, L_GETTABUP, L_GETTABLE, L_SETTABUP, L_SETUPVAL,
  L_SETTABLE, L_NEWTABLE, L_SELF, L_ADD, L_SUB, L_MUL, L_MOD, L_POW, L_DIV, L_IDIV, L_BAND, L_BOR, L_BXOR, L_SHL, L_SHR,
  L_UNM, L_BNOT, L_NOT, L_LEN, L_CONCAT, L_JMP, L_EQ, L_LT, L_LE, L_TEST, L_TESTSET, L_CALL, L_TAILCALL, L_RETURN,
  L_FORLOOP, L_FORPREP, L_TFORCALL, L_TFORLOOP, L_SETLIST, L_CLOSURE, L_VARARG, L_EXTRAARG, L_NUMOPS };
#define L_OP(i) ((int)((i) & 0x3F))
#define L_A(i) ((int)(((i) >> 6) & 0xFF))
#define L_C(i) ((int)(((i) >> 14) & 0x1FF))
#define L_B(i) ((int)(((i) >> 23) & 0x1FF))
#define L_BX(i) ((int)(((i) >> 14) & 0x3FFFF))
#define L_AX(i) ((int)((i) >> 6))
#define L_ABC(o, a, b, c) ((uint32_t)(o) | ((uint32_t)(a) << 6) | ((uint32_t)(c) << 14) | ((uint32_t)(b) << 23))
#define L_ABX(o, a, bx) ((uint32_t)(o) | ((uint32_t)(a) << 6) | ((uint32_t)(bx) << 14))
#define L_AXI(o, ax) ((uint32_t)(o) | ((uint32_t)(ax) << 6))

/* R64: op 26-31, A 18-25, B 9-17, C 0-8, Bx 0-17, Ax 0-25; SYS: service 10-17, B 5-9, C 0-4 */
enum { R_MOV, R_LDK, R_LDKX, R_LDB, R_LDN, R_LDU, R_STU, R_LDG, R_STG, R_LDT, R_STT, R_NEWT, R_SELF, R_SETL,
  R_ADD, R_SUB, R_MUL, R_DIV, R_IDIV, R_MOD, R_POW, R_NEG, R_AND, R_OR, R_XOR, R_SHL, R_SHR, R_BNOT, R_NOT, R_LEN, R_CAT,
  R_JMP, R_CEQ, R_CLT, R_CLE, R_TST, R_TSTS, R_CALL, R_TCALL, R_RET, R_CLOS, R_VARG, R_FORP, R_FORL, R_TFC, R_TFL,
  R_BIOS, R_SYS, R_EXT, R_NUMOPS };
#define R_OP(i) ((int)((i) >> 26))
#define R_A(i) ((int)(((i) >> 18) & 0xFF))
#define R_B(i) ((int)(((i) >> 9) & 0x1FF))
#define R_C(i) ((int)((i) & 0x1FF))
#define R_BX(i) ((int)((i) & 0x3FFFF))
#define R_AX(i) ((int)((i) & 0x3FFFFFF))
#define R_SVC(i) ((int)(((i) >> 10) & 0xFF))
#define R_SB(i) ((int)(((i) >> 5) & 0x1F))
#define R_SC(i) ((int)((i) & 0x1F))
#define R_ABC(o, a, b, c) (((uint32_t)(o) << 26) | ((uint32_t)(a) << 18) | ((uint32_t)(b) << 9) | (uint32_t)(c))
#define R_ABX(o, a, bx) (((uint32_t)(o) << 26) | ((uint32_t)(a) << 18) | (uint32_t)(bx))
#define R_AXI(o, ax) (((uint32_t)(o) << 26) | (uint32_t)(ax))
#define R_S(o, a, s, b, c) (((uint32_t)(o) << 26) | ((uint32_t)(a) << 18) | ((uint32_t)(s) << 10) | ((uint32_t)(b) << 5) | (uint32_t)(c))

#define SBX_BIAS 131071          /* jumps: sBx = Bx - 131071 (same in Lua and R64) */
#define MAXREGS 250
#define ISK 256                  /* RK operand: bit 8 = constant */

static const uint8_t L2R[L_NUMOPS] = { R_MOV, R_LDK, R_LDKX, R_LDB, R_LDN, R_LDU, R_LDG, R_LDT, R_STG, R_STU, R_STT,
  R_NEWT, R_SELF, R_ADD, R_SUB, R_MUL, R_MOD, R_POW, R_DIV, R_IDIV, R_AND, R_OR, R_XOR, R_SHL, R_SHR, R_NEG, R_BNOT,
  R_NOT, R_LEN, R_CAT, R_JMP, R_CEQ, R_CLT, R_CLE, R_TST, R_TSTS, R_CALL, R_TCALL, R_RET, R_FORL, R_FORP, R_TFC, R_TFL,
  R_SETL, R_CLOS, R_VARG, R_EXT };
static int r2l(int rop) { for (int i = 0; i < L_NUMOPS; i++) if (L2R[i] == rop) return i; return -1; }

static const struct { const char *m; int cyc; } RI[R_NUMOPS] = {
  {"MOV", 1}, {"LDK", 1}, {"LDKX", 1}, {"LDB", 1}, {"LDN", 1}, {"LDU", 1}, {"STU", 1}, {"LDG", 3}, {"STG", 3},
  {"LDT", 3}, {"STT", 3}, {"NEWT", 10}, {"SELF", 4}, {"SETL", 1}, {"ADD", 1}, {"SUB", 1}, {"MUL", 1}, {"DIV", 4},
  {"IDIV", 4}, {"MOD", 4}, {"POW", 20}, {"NEG", 1}, {"AND", 1}, {"OR", 1}, {"XOR", 1}, {"SHL", 1}, {"SHR", 1},
  {"BNOT", 1}, {"NOT", 1}, {"LEN", 2}, {"CAT", 5}, {"JMP", 1}, {"CEQ", 2}, {"CLT", 2}, {"CLE", 2}, {"TST", 1},
  {"TSTS", 1}, {"CALL", 10}, {"TCALL", 8}, {"RET", 4}, {"CLOS", 15}, {"VARG", 2}, {"FORP", 2}, {"FORL", 2},
  {"TFC", 10}, {"TFL", 1}, {"BIOS", 1}, {"SYS", 5}, {"EXT", 0}
};

/* ================= program ================= */
enum { K_NIL = 0, K_BOOL = 1, K_FLT = 3, K_STR = 4, K_INT = 0x13 };
typedef struct { int t, b; int64_t i; double n; char *s; size_t len; } Kst;
typedef struct Fn {
  int line0, line1, nparams, vararg, maxstack, envup;   /* envup: upvalue that is _ENV (0xFF: none) */
  int ncode; uint32_t *code; int *lines;               /* lines: one per instruction, or NULL */
  int nk; Kst *k;
  int nup; uint8_t *upin, *upidx;
  int np; struct Fn **p;
  int id;
  uint16_t *cost;                                       /* cycles (only in the generated Lua bytecode) */
} Fn;
struct R64Prog { Fn *main; };

static void fn_free(Fn *f) {
  if (!f) return;
  for (int i = 0; i < f->nk; i++) free(f->k[i].s);
  for (int i = 0; i < f->np; i++) fn_free(f->p[i]);
  free(f->code); free(f->lines); free(f->k); free(f->upin); free(f->upidx); free(f->p); free(f->cost); free(f);
}
void r64_free(R64Prog *p) { if (p) { fn_free(p->main); free(p); } }

static void count_fn(const Fn *f, int *nf, int *ni) { (*nf)++; *ni += f->ncode; for (int i = 0; i < f->np; i++) count_fn(f->p[i], nf, ni); }
void r64_info(const R64Prog *p, int *nfuncs, int *ninstr) { *nfuncs = 0; *ninstr = 0; count_fn(p->main, nfuncs, ninstr); }

/* ---------------- buffers ---------------- */
typedef struct { uint8_t *b; size_t n, cap; int oom; } Buf;
static void bput(Buf *b, const void *p, size_t n) {
  if (b->oom) return;
  if (b->n + n > b->cap) {
    size_t c = b->cap ? b->cap * 2 : 1024;
    while (c < b->n + n) c *= 2;
    uint8_t *nb = realloc(b->b, c);
    if (!nb) { b->oom = 1; return; }
    b->b = nb; b->cap = c;
  }
  memcpy(b->b + b->n, p, n); b->n += n;
}
static void bbyte(Buf *b, int v) { uint8_t x = (uint8_t)v; bput(b, &x, 1); }
static void bvar(Buf *b, uint64_t v) { while (v >= 0x80) { bbyte(b, (int)(v & 0x7F) | 0x80); v >>= 7; } bbyte(b, (int)v); }
static void bu32(Buf *b, uint32_t v) { uint8_t x[4] = {(uint8_t)v, (uint8_t)(v >> 8), (uint8_t)(v >> 16), (uint8_t)(v >> 24)}; bput(b, x, 4); }
static void bu64(Buf *b, uint64_t v) { bu32(b, (uint32_t)v); bu32(b, (uint32_t)(v >> 32)); }

typedef struct { const uint8_t *p, *e; int bad; } Rd;
static size_t left(const Rd *r) { return (size_t)(r->e - r->p); }
static int need(Rd *r, size_t n) { if (r->bad || left(r) < n) { r->bad = 1; return 0; } return 1; }
static int rbyte(Rd *r) { if (!need(r, 1)) return 0; return *r->p++; }
static uint64_t rvar(Rd *r) {
  uint64_t v = 0;
  for (int s = 0; s < 64; s += 7) {
    int x = rbyte(r);
    if (r->bad) return 0;
    v |= (uint64_t)(x & 0x7F) << s;
    if (!(x & 0x80)) return v;
  }
  r->bad = 1; return 0;
}
static uint32_t ru32(Rd *r) { if (!need(r, 4)) return 0; uint32_t v = r->p[0] | (r->p[1] << 8) | (r->p[2] << 16) | ((uint32_t)r->p[3] << 24); r->p += 4; return v; }
static uint64_t ru64(Rd *r) { uint64_t lo = ru32(r); return lo | ((uint64_t)ru32(r) << 32); }
static void rmem(Rd *r, void *dst, size_t n) { if (!need(r, n)) { memset(dst, 0, n); return; } memcpy(dst, r->p, n); r->p += n; }

/* ================= 1. read the bytecode generated by the Lua compiler ================= */
static char *lstring(Rd *r, size_t *len) {
  size_t size = (size_t)rbyte(r);
  if (size == 0xFF) rmem(r, &size, sizeof size);
  *len = 0;
  if (r->bad || size == 0) return NULL;
  size--;
  if (!need(r, size)) return NULL;
  char *s = malloc(size + 1);
  memcpy(s, r->p, size); s[size] = 0; r->p += size;
  *len = size;
  return s;
}
static int lint(Rd *r) { int v = 0; rmem(r, &v, sizeof v); return v; }

static Fn *parse_lua_fn(Rd *r, int depth) {
  Fn *f = calloc(1, sizeof *f);
  f->envup = 0xFF;
  if (depth > 200) { r->bad = 1; return f; }
  size_t sl; free(lstring(r, &sl));
  f->line0 = lint(r); f->line1 = lint(r);
  f->nparams = rbyte(r); f->vararg = rbyte(r); f->maxstack = rbyte(r);
  int n = lint(r);
  if (n < 0 || !need(r, (size_t)n * 4)) { r->bad = 1; return f; }
  f->ncode = n; f->code = malloc((size_t)n * 4 + 4); rmem(r, f->code, (size_t)n * 4);
  n = lint(r);
  if (n < 0 || !need(r, (size_t)n)) { r->bad = 1; return f; }
  f->k = calloc((size_t)n + 1, sizeof(Kst)); f->nk = n;
  for (int i = 0; i < n && !r->bad; i++) {
    Kst *k = &f->k[i];
    int t = rbyte(r);
    switch (t) {
      case 0: k->t = K_NIL; break;
      case 1: k->t = K_BOOL; k->b = rbyte(r); break;
      case 3: k->t = K_FLT; rmem(r, &k->n, sizeof(double)); break;
      case 0x13: k->t = K_INT; rmem(r, &k->i, sizeof(int64_t)); break;
      case 4: case 0x14: k->t = K_STR; k->s = lstring(r, &k->len); if (!k->s) k->s = calloc(1, 1); break;
      default: r->bad = 1;
    }
  }
  n = lint(r);
  if (n < 0 || n > 255 || !need(r, (size_t)n * 2)) { r->bad = 1; return f; }
  f->nup = n; f->upin = malloc((size_t)n + 1); f->upidx = malloc((size_t)n + 1);
  for (int i = 0; i < n; i++) { f->upin[i] = (uint8_t)rbyte(r); f->upidx[i] = (uint8_t)rbyte(r); }
  n = lint(r);
  if (n < 0 || !need(r, (size_t)n)) { r->bad = 1; return f; }
  f->p = calloc((size_t)n + 1, sizeof(Fn *)); f->np = n;
  for (int i = 0; i < n && !r->bad; i++) f->p[i] = parse_lua_fn(r, depth + 1);
  n = lint(r);
  if (n == f->ncode && n > 0) { f->lines = malloc((size_t)n * sizeof(int)); rmem(r, f->lines, (size_t)n * sizeof(int)); }
  else for (int i = 0; i < n && !r->bad; i++) lint(r);
  n = lint(r);
  for (int i = 0; i < n && !r->bad; i++) { free(lstring(r, &sl)); lint(r); lint(r); }
  n = lint(r);
  for (int i = 0; i < n && !r->bad; i++) {
    char *s = lstring(r, &sl);
    if (s && !strcmp(s, "_ENV") && f->envup == 0xFF && i < f->nup) f->envup = i;
    free(s);
  }
  return f;
}

/* ================= 2. translate to R64 ASM ================= */
/* jump or skip that is not "go on with the next one": returns the target or -1 */
static int ledge(uint32_t in, int pc) {
  switch (L_OP(in)) {
    case L_JMP: case L_FORLOOP: case L_FORPREP: case L_TFORLOOP: return pc + 1 + L_BX(in) - SBX_BIAS;
    case L_EQ: case L_LT: case L_LE: case L_TEST: case L_TESTSET: case L_LOADKX: return pc + 2;
    case L_LOADBOOL: return L_C(in) ? pc + 2 : -1;
    case L_SETLIST: return L_C(in) ? -1 : pc + 2;
  }
  return -1;
}

/* does the instruction use (read or write) register r? (conservative) */
static int touches(uint32_t in, int r) {
  int op = L_OP(in), a = L_A(in), b = L_B(in), c = L_C(in);
#define IN(lo, hi) (r >= (lo) && r <= (hi))
#define RG(x) (!((x) & ISK) && (x) == r)
  switch (op) {
    case L_MOVE: case L_UNM: case L_BNOT: case L_NOT: case L_LEN: case L_TESTSET: return a == r || b == r;
    case L_LOADK: case L_LOADKX: case L_LOADBOOL: case L_GETUPVAL: case L_NEWTABLE: case L_CLOSURE:
    case L_SETUPVAL: case L_TEST: return a == r;
    case L_LOADNIL: return IN(a, a + b);
    case L_GETTABUP: return a == r || RG(c);
    case L_GETTABLE: return a == r || b == r || RG(c);
    case L_SETTABUP: return RG(b) || RG(c);
    case L_SETTABLE: return a == r || RG(b) || RG(c);
    case L_SELF: return IN(a, a + 1) || b == r || RG(c);
    case L_CONCAT: return a == r || IN(b, c);
    case L_JMP: return a && r >= a - 1;
    case L_EQ: case L_LT: case L_LE: return RG(b) || RG(c);
    case L_FORLOOP: case L_FORPREP: return IN(a, a + 3);
    case L_TFORLOOP: return IN(a, a + 1);
    case L_EXTRAARG: return 0;
    default:
      if (op >= L_ADD && op <= L_SHR) return a == r || RG(b) || RG(c);
      return r >= a;   /* CALL, TAILCALL, RETURN, TFORCALL, SETLIST, VARARG */
  }
#undef IN
#undef RG
}

/* does any jump enter or leave the range [i, j] (from loading the function to calling it)? */
static int crosses(const uint32_t *c, int n, int i, int j) {
  for (int s = 0; s < n; s++) {
    int t = ledge(c[s], s);
    if (t < 0) continue;
    int inside = s >= i && s < j;
    if (!inside && t >= i && t <= j) return 1;
    if (inside && !(t > i && t <= j)) return 1;
  }
  return 0;
}

static int translate_fn(Fn *f, char *err, size_t errlen) {
  int n = f->ncode;
  uint32_t *c = f->code;
  int *sys = malloc(((size_t)n + 1) * sizeof(int)), *bios = malloc(((size_t)n + 1) * sizeof(int));
  int *del = calloc((size_t)n + 1, sizeof(int)), *np = malloc(((size_t)n + 1) * sizeof(int));
  for (int i = 0; i < n; i++) sys[i] = bios[i] = -1;
  /* "read the global glPop" + "call it"  =>  SYS glPop */
  for (int i = 0; i < n; i++) {
    uint32_t in = c[i];
    if (L_OP(in) != L_GETTABUP || L_B(in) != f->envup || !(L_C(in) & ISK) || (L_C(in) & 255) >= f->nk) continue;
    const Kst *k = &f->k[L_C(in) & 255];
    if (k->t != K_STR) continue;
    int svc = bios_find(k->s, k->len);
    if (svc < 0) continue;
    int a = L_A(in), j = -1;
    for (int q = i + 1; q < n; q++) {
      if (L_OP(c[q]) == L_CALL && L_A(c[q]) == a) { j = q; break; }
      if (touches(c[q], a)) break;
    }
    if (j > 0 && L_B(c[j]) <= 31 && L_C(c[j]) <= 31 && sys[j] < 0 && !crosses(c, n, i, j)) { del[i] = 1; sys[j] = svc; }
    else bios[i] = svc;
  }
  int m = 0;
  for (int i = 0; i < n; i++) { np[i] = m; if (!del[i]) m++; }
  np[n] = m;
  uint32_t *out = malloc((size_t)m * 4 + 4);
  int *lines = f->lines ? malloc((size_t)m * sizeof(int) + sizeof(int)) : NULL;
  int rc = 0;
  for (int i = 0; i < n && !rc; i++) {
    if (del[i]) continue;
    uint32_t in = c[i], o;
    int op = L_OP(in), a = L_A(in);
    if (op >= L_NUMOPS) { snprintf(err, errlen, "unknown Lua instruction (%d)", op); rc = -1; break; }
    if (sys[i] >= 0) o = R_S(R_SYS, a, sys[i], L_B(in), L_C(in));
    else if (bios[i] >= 0) o = R_ABX(R_BIOS, a, bios[i]);
    else switch (op) {
      case L_JMP: case L_FORLOOP: case L_FORPREP: case L_TFORLOOP: {
        int t = i + 1 + L_BX(in) - SBX_BIAS;
        if (t < 0 || t > n) { snprintf(err, errlen, "jump outside the function"); rc = -1; o = 0; break; }
        o = R_ABX(L2R[op], a, np[t] - (np[i] + 1) + SBX_BIAS);
        break;
      }
      case L_LOADK: case L_CLOSURE: o = R_ABX(L2R[op], a, L_BX(in)); break;
      case L_EXTRAARG: o = R_AXI(R_EXT, L_AX(in)); break;
      default: o = R_ABC(L2R[op], a, L_B(in), L_C(in));
    }
    out[np[i]] = o;
    if (lines) lines[np[i]] = f->lines[i];
  }
  free(f->code); free(f->lines);
  f->code = out; f->lines = lines; f->ncode = m;
  free(sys); free(bios); free(del); free(np);
  for (int i = 0; i < f->np && !rc; i++) rc = translate_fn(f->p[i], err, errlen);
  return rc;
}

static int lua_writer(lua_State *L, const void *p, size_t sz, void *ud) { (void)L; bput((Buf *)ud, p, sz); return 0; }

int r64_compile(const char *src, size_t len, R64Prog **out, char *err, size_t errlen) {
  *out = NULL;
  lua_State *L = luaL_newstate();
  if (!L) { snprintf(err, errlen, "out of memory"); return -1; }
  if (luaL_loadbufferx(L, src, len, "=main", "t") != LUA_OK) {
    snprintf(err, errlen, "%s", lua_tostring(L, -1));
    lua_close(L);
    return -1;
  }
  Buf b = {0};
  lua_dump(L, lua_writer, &b, 0);
  lua_close(L);
  if (b.oom || b.n < 34) { free(b.b); snprintf(err, errlen, "out of memory"); return -1; }
  Rd r = {b.b + 33, b.b + b.n, 0};   /* 33-byte header + number of upvalues */
  rbyte(&r);
  Fn *f = parse_lua_fn(&r, 0);
  free(b.b);
  if (r.bad) { fn_free(f); snprintf(err, errlen, "internal error reading the Lua bytecode"); return -1; }
  if (translate_fn(f, err, errlen)) { fn_free(f); return -1; }
  R64Prog *p = calloc(1, sizeof *p);
  p->main = f;
  *out = p;
  return 0;
}

/* ================= 3. save and load R64 ASM (code section of the v4 cartridge) =================
 *  "R64A" u8 version(1), main function
 *  function: var line0, var line1, u8 params, u8 vararg, u8 registers, u8 env,
 *            var #instr {u32}, var #constants {u8 type, value}, var #upvalues {u8 in_stack, u8 index},
 *            var #functions {function}, u8 has_lines [ {var zigzag(difference)} ]
 *  Constant strings are scrambled (they cannot be read with an editor).
 */
static uint8_t smask(size_t j) { return (uint8_t)(0xA5 + 31 * j); }
static uint64_t zz(int64_t v) { return ((uint64_t)v << 1) ^ (uint64_t)(v >> 63); }
static int64_t unzz(uint64_t u) { return (int64_t)(u >> 1) ^ -(int64_t)(u & 1); }

static void put_fn(Buf *b, const Fn *f) {
  bvar(b, (uint32_t)f->line0); bvar(b, (uint32_t)f->line1);
  bbyte(b, f->nparams); bbyte(b, f->vararg); bbyte(b, f->maxstack); bbyte(b, f->envup);
  bvar(b, (uint64_t)f->ncode);
  for (int i = 0; i < f->ncode; i++) bu32(b, f->code[i]);
  bvar(b, (uint64_t)f->nk);
  for (int i = 0; i < f->nk; i++) {
    const Kst *k = &f->k[i];
    bbyte(b, k->t);
    if (k->t == K_BOOL) bbyte(b, k->b);
    else if (k->t == K_FLT) { uint64_t u; memcpy(&u, &k->n, 8); bu64(b, u); }
    else if (k->t == K_INT) bu64(b, (uint64_t)k->i);
    else if (k->t == K_STR) { bvar(b, k->len); for (size_t j = 0; j < k->len; j++) bbyte(b, (uint8_t)k->s[j] ^ smask(j)); }
  }
  bvar(b, (uint64_t)f->nup);
  for (int i = 0; i < f->nup; i++) { bbyte(b, f->upin[i]); bbyte(b, f->upidx[i]); }
  bvar(b, (uint64_t)f->np);
  for (int i = 0; i < f->np; i++) put_fn(b, f->p[i]);
  bbyte(b, f->lines != NULL);
  if (f->lines) { int prev = f->line0; for (int i = 0; i < f->ncode; i++) { bvar(b, zz((int64_t)f->lines[i] - prev)); prev = f->lines[i]; } }
}

int r64_save(const R64Prog *p, uint8_t **out, size_t *len) {
  Buf b = {0};
  bput(&b, "R64A", 4); bbyte(&b, 1);
  put_fn(&b, p->main);
  if (b.oom) { free(b.b); return -1; }
  *out = b.b; *len = b.n;
  return 0;
}

static int rint_(Rd *r) { uint64_t v = rvar(r); if (v > 0x7FFFFFFF) r->bad = 1; return (int)v; }

static Fn *get_fn(Rd *r, int depth) {
  Fn *f = calloc(1, sizeof *f);
  if (!f) { r->bad = 1; return NULL; }
  if (depth > 100) { r->bad = 1; return f; }
  f->line0 = rint_(r); f->line1 = rint_(r);
  f->nparams = rbyte(r); f->vararg = rbyte(r); f->maxstack = rbyte(r); f->envup = rbyte(r);
  uint64_t n = rvar(r);
  if (r->bad || n > (1u << 20) || n * 4 > left(r)) { r->bad = 1; return f; }
  f->code = malloc((size_t)n * 4 + 4); f->ncode = (int)n;
  for (uint64_t i = 0; i < n; i++) f->code[i] = ru32(r);
  n = rvar(r);
  if (r->bad || n > (1u << 18) || n > left(r)) { r->bad = 1; return f; }
  f->k = calloc((size_t)n + 1, sizeof(Kst)); f->nk = (int)n;
  for (uint64_t i = 0; i < n && !r->bad; i++) {
    Kst *k = &f->k[i];
    k->t = rbyte(r);
    if (k->t == K_NIL) {}
    else if (k->t == K_BOOL) { k->b = rbyte(r); if (k->b > 1) r->bad = 1; }
    else if (k->t == K_FLT) { uint64_t u = ru64(r); memcpy(&k->n, &u, 8); }
    else if (k->t == K_INT) k->i = (int64_t)ru64(r);
    else if (k->t == K_STR) {
      uint64_t l = rvar(r);
      if (r->bad || l > left(r)) { r->bad = 1; break; }
      k->s = malloc((size_t)l + 1); k->len = (size_t)l;
      for (size_t j = 0; j < l; j++) k->s[j] = (char)(r->p[j] ^ smask(j));
      k->s[l] = 0; r->p += l;
    } else r->bad = 1;
  }
  n = rvar(r);
  if (r->bad || n > 255 || n * 2 > left(r)) { r->bad = 1; return f; }
  f->nup = (int)n; f->upin = malloc((size_t)n + 1); f->upidx = malloc((size_t)n + 1);
  for (uint64_t i = 0; i < n; i++) { f->upin[i] = (uint8_t)rbyte(r); f->upidx[i] = (uint8_t)rbyte(r); if (f->upin[i] > 1) r->bad = 1; }
  n = rvar(r);
  if (r->bad || n > 65535 || n > left(r)) { r->bad = 1; return f; }
  f->p = calloc((size_t)n + 1, sizeof(Fn *)); f->np = (int)n;
  for (uint64_t i = 0; i < n && !r->bad; i++) f->p[i] = get_fn(r, depth + 1);
  int hasl = rbyte(r);
  if (hasl == 1 && !r->bad) {
    f->lines = malloc((size_t)f->ncode * sizeof(int) + sizeof(int));
    int64_t prev = f->line0;
    for (int i = 0; i < f->ncode && !r->bad; i++) {
      prev += unzz(rvar(r));
      if (prev < 0 || prev > 0x7FFFFFFF) r->bad = 1;
      f->lines[i] = (int)prev;
    }
  } else if (hasl != 0) r->bad = 1;
  return f;
}

int r64_load(const uint8_t *data, size_t len, R64Prog **out, char *err, size_t errlen) {
  *out = NULL;
  if (len < 5 || memcmp(data, "R64A", 4) || data[4] != 1) { snprintf(err, errlen, "invalid ROM: the code is not R64 ASM"); return -1; }
  Rd r = {data + 5, data + len, 0};
  Fn *f = get_fn(&r, 0);
  if (r.bad || r.p != r.e) { fn_free(f); snprintf(err, errlen, "corrupt ROM (R64 code)"); return -1; }
  R64Prog *p = calloc(1, sizeof *p);
  p->main = f;
  *out = p;
  return 0;
}

/* ================= 4. R64 ASM -> Lua bytecode, and verification ================= */
#define FAIL(...) do { char why_[200]; snprintf(why_, sizeof why_, __VA_ARGS__); \
  snprintf(err, errlen, "invalid ROM: incorrect R64 code (function %d, instruction %d: %s)", fid, pc, why_); goto fail; } while (0)

/* index of a constant with the service name (adds it if missing) */
static int name_const(Fn *f, const char *name) {
  size_t len = strlen(name);
  int found = -1;
  for (int i = 0; i < f->nk; i++)
    if (f->k[i].t == K_STR && f->k[i].len == len && !memcmp(f->k[i].s, name, len)) { if (i < 256) return i; if (found < 0) found = i; }
  if (found >= 0) return found;
  Kst *k = &f->k[f->nk];
  memset(k, 0, sizeof *k);
  k->t = K_STR; k->s = malloc(len + 1); memcpy(k->s, name, len + 1); k->len = len;
  return f->nk++;
}

static int is_skip_r(uint32_t in) {
  int op = R_OP(in);
  return op == R_CEQ || op == R_CLT || op == R_CLE || op == R_TST || op == R_TSTS || op == R_LDKX ||
         (op == R_LDB && R_C(in)) || (op == R_SETL && R_C(in) == 0);
}

static Fn *expand_fn(const Fn *rf, char *err, size_t errlen, int *nid) {
  int fid = (*nid)++, pc = 0;
  int n = rf->ncode;
  Fn *f = calloc(1, sizeof *f);
  int *sz = NULL, *np = NULL, *kn = NULL;
  f->line0 = rf->line0; f->line1 = rf->line1; f->nparams = rf->nparams; f->vararg = rf->vararg;
  f->maxstack = rf->maxstack; f->envup = rf->envup;
  f->k = calloc((size_t)rf->nk + 70, sizeof(Kst));
  for (int i = 0; i < rf->nk; i++) {
    f->k[i] = rf->k[i];
    if (rf->k[i].s) { f->k[i].s = malloc(rf->k[i].len + 1); memcpy(f->k[i].s, rf->k[i].s, rf->k[i].len + 1); }
  }
  f->nk = rf->nk;
  f->nup = rf->nup;
  f->upin = malloc((size_t)f->nup + 1); f->upidx = malloc((size_t)f->nup + 1);
  memcpy(f->upin, rf->upin, (size_t)f->nup); memcpy(f->upidx, rf->upidx, (size_t)f->nup);
  if (n < 1) FAIL("function without instructions");
  sz = malloc((size_t)n * sizeof(int)); np = malloc(((size_t)n + 1) * sizeof(int)); kn = malloc((size_t)n * sizeof(int));
  for (pc = 0; pc < n; pc++) {
    uint32_t in = rf->code[pc];
    int op = R_OP(in);
    sz[pc] = 1; kn[pc] = -1;
    if (op >= R_NUMOPS) FAIL("unknown instruction %02X", op);
    if (op == R_SYS || op == R_BIOS) {
      int svc = op == R_SYS ? R_SVC(in) : R_BX(in);
      const char *name = svc < 256 ? r64_bios_name(svc) : NULL;
      if (!name) FAIL("no such BIOS service %02X", svc);
      if (f->envup >= f->nup) FAIL("%s without environment", RI[op].m);
      kn[pc] = name_const(f, name);
      sz[pc] = (kn[pc] < 256 ? 1 : 2) + (op == R_SYS);
    }
  }
  int m = 0;
  for (pc = 0; pc < n; pc++) { np[pc] = m; m += sz[pc]; }
  np[n] = m;
  if (m > (1 << 20)) { pc = 0; FAIL("too many instructions"); }
  f->ncode = m; f->code = malloc((size_t)m * 4 + 4); f->cost = calloc((size_t)m + 1, sizeof(uint16_t));
  if (rf->lines) f->lines = malloc((size_t)m * sizeof(int) + sizeof(int));
  for (pc = 0; pc < n; pc++) {
    uint32_t in = rf->code[pc], *o = f->code + np[pc];
    int op = R_OP(in), a = R_A(in);
    if (is_skip_r(in) && (pc + 1 >= n || sz[pc + 1] != 1)) FAIL("%s without a valid next instruction", RI[op].m);
    if (op == R_SYS || op == R_BIOS) {
      if (kn[pc] < 256) *o++ = L_ABC(L_GETTABUP, a, f->envup, kn[pc] | ISK);
      else { *o++ = L_ABX(L_LOADK, a, kn[pc]); *o++ = L_ABC(L_GETTABUP, a, f->envup, a); }
      if (op == R_SYS) *o++ = L_ABC(L_CALL, a, R_SB(in), R_SC(in));
      f->cost[np[pc + 1] - 1] = (uint16_t)RI[op].cyc;   /* the service charges its own cost when it runs */
    } else {
      int cyc = RI[op].cyc;
      if (op == R_SETL && R_B(in)) cyc += R_B(in);
      if (op == R_VARG && R_B(in) > 1) cyc += R_B(in) - 1;
      f->cost[np[pc]] = (uint16_t)cyc;
      int lop = r2l(op);
      switch (op) {
        case R_JMP: case R_FORL: case R_FORP: case R_TFL: {
          int t = pc + 1 + R_BX(in) - SBX_BIAS;
          if (t < 0 || t >= n) FAIL("jump outside the function");
          int s = np[t] - (np[pc] + 1);
          if (s < -SBX_BIAS || s > SBX_BIAS + 1) FAIL("jump too long");
          *o = L_ABX(lop, a, s + SBX_BIAS);
          break;
        }
        case R_LDK: case R_CLOS: *o = L_ABX(lop, a, R_BX(in)); break;
        case R_EXT: *o = L_AXI(L_EXTRAARG, R_AX(in)); break;
        default: *o = L_ABC(lop, a, R_B(in), R_C(in));
      }
    }
    if (f->lines) for (int q = np[pc]; q < np[pc + 1]; q++) f->lines[q] = rf->lines[pc];
  }
  f->np = rf->np;
  f->p = calloc((size_t)f->np + 1, sizeof(Fn *));
  for (int i = 0; i < f->np; i++) {
    f->p[i] = expand_fn(rf->p[i], err, errlen, nid);
    if (!f->p[i]) { free(sz); free(np); free(kn); fn_free(f); return NULL; }
  }
  free(sz); free(np); free(kn);
  return f;
fail:
  free(sz); free(np); free(kn); fn_free(f);
  return NULL;
}

/* ---- register sets (256 bits) to follow the flow ---- */
typedef struct { uint64_t w[4]; } Set;
static void sset(Set *s, int r) { s->w[r >> 6] |= 1ull << (r & 63); }
static int shas(const Set *s, int r) { return (int)((s->w[r >> 6] >> (r & 63)) & 1); }
static void skill(Set *s, int lo, int hi) { if (lo < 0) lo = 0; if (hi > 255) hi = 255; for (int r = lo; r <= hi; r++) s->w[r >> 6] &= ~(1ull << (r & 63)); }

/* Effect of an instruction on what the verifier knows about each register:
 *   tab   surely holds a table created with NEWT (SETL needs it: Lua does not check it)
 *   num   surely holds a number set by FORP (FORL needs it: Lua does not check it)
 *   open  may be captured by a closure: it can change on any call */
static void flow(const Fn *f, int pc, Set *tab, Set *num, Set *open) {
  uint32_t in = f->code[pc];
  int op = L_OP(in), a = L_A(in), b = L_B(in), c = L_C(in), lo = a, hi = a, lo2 = 1, hi2 = 0;
  int was_num = shas(num, a);
  switch (op) {
    case L_LOADNIL: hi = a + b; break;
    case L_SELF: hi = a + 1; break;
    case L_CONCAT: lo2 = b; hi2 = c; break;
    case L_CALL: case L_TAILCALL: case L_VARARG: hi = 255; break;
    case L_TFORCALL: lo = a + 3; hi = 255; break;
    case L_FORPREP: hi = a + 3; break;
    case L_FORLOOP: lo = a + 3; hi = a + 3; break;
    case L_SETTABUP: case L_SETUPVAL: case L_SETTABLE: case L_EQ: case L_LT: case L_LE: case L_TEST:
    case L_RETURN: case L_SETLIST: case L_EXTRAARG: case L_JMP: lo = 1; hi = 0; break;
    default: break;   /* the rest only write R(A) */
  }
  skill(tab, lo, hi); skill(num, lo, hi); skill(tab, lo2, hi2); skill(num, lo2, hi2);
  if (op == L_NEWTABLE) sset(tab, a);
  if (op == L_FORPREP) sset(num, a);
  if (op == L_FORLOOP && was_num) sset(num, a);
  if (op == L_CLOSURE) {
    const Fn *ch = f->p[L_BX(in)];
    for (int u = 0; u < ch->nup; u++) if (ch->upin[u]) sset(open, ch->upidx[u]);
  }
  if (op == L_JMP && a) skill(open, a - 1, 255);
  for (int w = 0; w < 4; w++) { tab->w[w] &= ~open->w[w]; num->w[w] &= ~open->w[w]; }
}

static int succs(uint32_t in, int pc, int out[2]) {
  int n = 0;
  switch (L_OP(in)) {
    case L_JMP: case L_FORPREP: out[n++] = pc + 1 + L_BX(in) - SBX_BIAS; break;
    case L_FORLOOP: case L_TFORLOOP: out[n++] = pc + 1; out[n++] = pc + 1 + L_BX(in) - SBX_BIAS; break;
    case L_EQ: case L_LT: case L_LE: case L_TEST: case L_TESTSET: out[n++] = pc + 1; out[n++] = pc + 2; break;
    case L_LOADBOOL: out[n++] = L_C(in) ? pc + 2 : pc + 1; break;
    case L_LOADKX: out[n++] = pc + 2; break;
    case L_SETLIST: out[n++] = L_C(in) ? pc + 1 : pc + 2; break;
    case L_RETURN: break;
    default: out[n++] = pc + 1;
  }
  return n;
}

static int is_producer(uint32_t in) {
  int op = L_OP(in);
  return (op == L_CALL && L_C(in) == 0) || (op == L_VARARG && L_B(in) == 0) || op == L_TAILCALL;
}
static int is_consumer(uint32_t in) {
  int op = L_OP(in);
  return (op == L_CALL || op == L_TAILCALL || op == L_RETURN || op == L_SETLIST) && L_B(in) == 0;
}

/* A producer of results "up to the top" is followed by their consumer. In between there can only be
 * the load of the BIOS function being called (SYS with variable arguments, e.g. cls(rgb(1,2,3))),
 * in a register below the results. Returns the position of the consumer, or -1. */
static int open_consumer(const Fn *f, int p) {
  const uint32_t *c = f->code;
  int n = f->ncode, q = p + 1, lr = -1;
  if (q + 1 < n && L_OP(c[q]) == L_LOADK && L_OP(c[q + 1]) == L_GETTABUP && L_A(c[q + 1]) == L_A(c[q]) &&
      L_C(c[q + 1]) == L_A(c[q]) && L_B(c[q + 1]) == f->envup) { lr = L_A(c[q]); q += 2; }
  else if (q < n && L_OP(c[q]) == L_GETTABUP && L_B(c[q]) == f->envup && (L_C(c[q]) & ISK)) { lr = L_A(c[q]); q += 1; }
  if (q >= n || !is_consumer(c[q])) return -1;
  if (lr >= 0 && (L_OP(c[q]) != L_CALL || L_A(c[q]) != lr)) return -1;
  int base = L_OP(c[q]) == L_RETURN ? L_A(c[q]) : L_A(c[q]) + 1;
  return L_A(c[p]) >= base ? q : -1;
}

static int verify_fn(const Fn *f, char *err, size_t errlen, int *nid) {
  int fid = (*nid)++, pc = 0, n = f->ncode, ms = f->maxstack;
  char *target = NULL;
  Set *tab = NULL, *num = NULL, *open = NULL;
  char *seen = NULL;
  int *work = NULL;
  if (ms < 2 || ms > MAXREGS) FAIL("invalid register count (%d)", ms);
  if (f->nparams > ms || f->vararg > 1) FAIL("invalid parameters");
  if (f->envup != 0xFF && f->envup >= f->nup) FAIL("invalid environment");
  if (n < 1 || L_OP(f->code[n - 1]) != L_RETURN) { pc = n - 1; FAIL("the function does not end with RET"); }
  for (int i = 0; i < f->np; i++) {
    const Fn *ch = f->p[i];
    for (int u = 0; u < ch->nup; u++)
      if (ch->upin[u] ? ch->upidx[u] >= ms : ch->upidx[u] >= f->nup) FAIL("function %d captures a nonexistent variable", i);
  }
  target = calloc((size_t)n + 1, 1);
  for (pc = 0; pc < n; pc++) {
    int t = ledge(f->code[pc], pc);
    if (t >= 0 && t < n) target[t] = 1;
  }
#define REG(x) ((x) < ms)
#define RK(x) (((x) & ISK) ? ((x) & 255) < f->nk : (x) < ms)
#define NEXT_IS(o) (pc + 1 < n && L_OP(f->code[pc + 1]) == (o))
#define JT(i) ((i) + 1 + L_BX(f->code[i]) - SBX_BIAS)
  for (pc = 0; pc < n; pc++) {
    uint32_t in = f->code[pc];
    int op = L_OP(in), a = L_A(in), b = L_B(in), c = L_C(in), bx = L_BX(in);
    switch (op) {
      case L_MOVE: case L_UNM: case L_BNOT: case L_NOT: case L_LEN: if (!REG(a) || !REG(b)) FAIL("register out of range"); break;
      case L_LOADK: if (!REG(a) || bx >= f->nk) FAIL("no such constant"); break;
      case L_LOADKX: if (!REG(a) || !NEXT_IS(L_EXTRAARG) || L_AX(f->code[pc + 1]) >= f->nk) FAIL("invalid LDKX"); break;
      case L_LOADBOOL: if (!REG(a) || b > 1 || c > 1 || (c && pc + 2 >= n)) FAIL("invalid LDB"); break;
      case L_LOADNIL: if (a + b >= ms) FAIL("register out of range"); break;
      case L_GETUPVAL: case L_SETUPVAL: if (!REG(a) || b >= f->nup) FAIL("no such upvalue"); break;
      case L_GETTABUP: if (!REG(a) || b >= f->nup || !RK(c)) FAIL("invalid operand"); break;
      case L_GETTABLE: if (!REG(a) || !REG(b) || !RK(c)) FAIL("invalid operand"); break;
      case L_SETTABUP: if (a >= f->nup || !RK(b) || !RK(c)) FAIL("invalid operand"); break;
      case L_SETTABLE: if (!REG(a) || !RK(b) || !RK(c)) FAIL("invalid operand"); break;
      case L_NEWTABLE: if (!REG(a) || b > 0xA0 || c > 0xA0) FAIL("invalid NEWT"); break;
      case L_SELF:
        /* Lua assumes the key is a string: a string constant, or a register loaded
         * with a string constant right before (when there are more than 256 constants) */
        if (a + 1 >= ms || !REG(b) || !RK(c)) FAIL("invalid operand");
        if (c & ISK) { if (f->k[c & 255].t != K_STR) FAIL("SELF without a method name"); }
        else {
          int kx = -1;
          if (pc >= 1 && L_OP(f->code[pc - 1]) == L_LOADK && L_A(f->code[pc - 1]) == c && !target[pc]) kx = L_BX(f->code[pc - 1]);
          else if (pc >= 2 && L_OP(f->code[pc - 2]) == L_LOADKX && L_A(f->code[pc - 2]) == c && L_OP(f->code[pc - 1]) == L_EXTRAARG && !target[pc] && !target[pc - 1])
            kx = L_AX(f->code[pc - 1]);
          if (kx < 0 || kx >= f->nk || f->k[kx].t != K_STR) FAIL("SELF without a method name");
        }
        break;
      case L_CONCAT: if (!REG(a) || b >= c || c >= ms) FAIL("invalid CAT"); break;
      case L_JMP: {
        int t = JT(pc);
        if (t < 0 || t >= n || a > ms) FAIL("invalid jump");
        break;
      }
      case L_EQ: case L_LT: case L_LE: if (a > 1 || !RK(b) || !RK(c) || !NEXT_IS(L_JMP)) FAIL("invalid comparison"); break;
      case L_TEST: if (!REG(a) || c > 1 || !NEXT_IS(L_JMP)) FAIL("invalid TST"); break;
      case L_TESTSET: if (!REG(a) || !REG(b) || c > 1 || !NEXT_IS(L_JMP)) FAIL("invalid TSTS"); break;
      case L_CALL: case L_TAILCALL:
        if (!REG(a) || (b && a + b > ms) || (c && a + c - 1 > ms)) FAIL("call out of range");
        if (op == L_TAILCALL && (c != 0 || !NEXT_IS(L_RETURN))) FAIL("invalid TCALL");
        break;
      case L_RETURN: if (!REG(a) || (b && a + b - 1 > ms)) FAIL("RET out of range"); break;
      case L_FORPREP: {
        int t = JT(pc);
        if (a + 3 >= ms || t < 0 || t >= n || L_OP(f->code[t]) != L_FORLOOP || L_A(f->code[t]) != a || JT(t) != pc + 1) FAIL("invalid FORP");
        break;
      }
      case L_FORLOOP: {
        int t = JT(pc);
        if (a + 3 >= ms || t < 1 || t >= n || L_OP(f->code[t - 1]) != L_FORPREP || L_A(f->code[t - 1]) != a || JT(t - 1) != pc) FAIL("invalid FORL");
        break;
      }
      case L_TFORCALL: if (c < 1 || a + 2 + c >= ms || a + 5 >= ms || !NEXT_IS(L_TFORLOOP) || L_A(f->code[pc + 1]) != a + 2) FAIL("invalid TFC"); break;
      case L_TFORLOOP: { int t = JT(pc); if (a + 1 >= ms || t < 0 || t >= n) FAIL("invalid TFL"); break; }
      case L_SETLIST: if (!REG(a) || (b && a + b >= ms) || (c == 0 && !NEXT_IS(L_EXTRAARG))) FAIL("invalid SETL"); break;
      case L_CLOSURE: if (!REG(a) || bx >= f->np) FAIL("no such function"); break;
      case L_VARARG: if (!REG(a) || (b && a + b - 2 >= ms)) FAIL("VARG out of range"); break;
      case L_EXTRAARG: {
        uint32_t pv = pc ? f->code[pc - 1] : 0;
        if (!pc || target[pc] || !(L_OP(pv) == L_LOADKX || (L_OP(pv) == L_SETLIST && L_C(pv) == 0))) FAIL("stray EXT");
        break;
      }
      default:
        if (op >= L_ADD && op <= L_SHR) { if (!REG(a) || !RK(b) || !RK(c)) FAIL("invalid operand"); break; }
        FAIL("unknown instruction");
    }
    /* results "up to the top": producer and consumer go together */
    if (is_consumer(in) && target[pc] != 2) FAIL("%s without previous values", RI[L2R[op]].m);
    if (is_producer(in)) {
      int q = open_consumer(f, pc);
      if (q < 0) FAIL("%s without a consumer", RI[L2R[op]].m);
      for (int k = pc + 1; k <= q; k++) if (target[k]) FAIL("jump into the middle of a call");
      target[q] = 2;   /* mark: consumer with its producer (not a jump target) */
    }
  }
  /* SETL: Lua does not check that R(A) is a table; this flow analysis guarantees it */
  tab = calloc((size_t)n, sizeof(Set)); num = calloc((size_t)n, sizeof(Set)); open = calloc((size_t)n, sizeof(Set));
  seen = calloc((size_t)n, 1); work = malloc(((size_t)n + 1) * sizeof(int));
  int nw = 0;
  seen[0] = 1; work[nw++] = 0;
  while (nw) {
    int q = work[--nw];
    Set t = tab[q], u = num[q], o = open[q];
    flow(f, q, &t, &u, &o);
    int s[2], ns = succs(f->code[q], q, s);
    for (int i = 0; i < ns; i++) {
      int d = s[i];
      if (d < 0 || d >= n) { pc = q; FAIL("jump outside the function"); }
      if (!seen[d]) { seen[d] = 1; tab[d] = t; num[d] = u; open[d] = o; work[nw++] = d; continue; }
      int ch = 0;
      for (int w = 0; w < 4; w++) {
        uint64_t nt = tab[d].w[w] & t.w[w], nu = num[d].w[w] & u.w[w], no = open[d].w[w] | o.w[w];
        if (nt != tab[d].w[w] || nu != num[d].w[w] || no != open[d].w[w]) { tab[d].w[w] = nt; num[d].w[w] = nu; open[d].w[w] = no; ch = 1; }
      }
      if (ch) {
        int dup = 0;
        for (int k = 0; k < nw; k++) if (work[k] == d) { dup = 1; break; }
        if (!dup) work[nw++] = d;
      }
    }
  }
  for (pc = 0; pc < n; pc++) {
    if (!seen[pc]) continue;
    int op = L_OP(f->code[pc]), a = L_A(f->code[pc]);
    if (op == L_SETLIST && !shas(&tab[pc], a)) FAIL("SETL on something that is not a new table");
    if (op == L_FORLOOP && !shas(&num[pc], a)) FAIL("FORL on a modified counter");
  }
  free(target); free(tab); free(num); free(open); free(seen); free(work);
  for (int i = 0; i < f->np; i++) if (verify_fn(f->p[i], err, errlen, nid)) return -1;
  return 0;
fail:
  free(target); free(tab); free(num); free(open); free(seen); free(work);
  return -1;
#undef REG
#undef RK
#undef NEXT_IS
#undef JT
}

static void lw_int(Buf *b, int v) { bput(b, &v, sizeof v); }
static void lw_str(Buf *b, const char *s, size_t len) {
  if (!s) { bbyte(b, 0); return; }
  size_t size = len + 1;
  if (size < 0xFF) bbyte(b, (int)size);
  else { bbyte(b, 0xFF); bput(b, &size, sizeof size); }
  bput(b, s, len);
}
static void write_lua_fn(Buf *b, const Fn *f, int is_main) {
  if (is_main) lw_str(b, "=main", 5); else lw_str(b, NULL, 0);
  lw_int(b, f->line0); lw_int(b, f->line1);
  bbyte(b, f->nparams); bbyte(b, f->vararg); bbyte(b, f->maxstack);
  lw_int(b, f->ncode); bput(b, f->code, (size_t)f->ncode * 4);
  lw_int(b, f->nk);
  for (int i = 0; i < f->nk; i++) {
    const Kst *k = &f->k[i];
    switch (k->t) {
      case K_NIL: bbyte(b, 0); break;
      case K_BOOL: bbyte(b, 1); bbyte(b, k->b); break;
      case K_FLT: { lua_Number x = k->n; bbyte(b, 3); bput(b, &x, sizeof x); break; }
      case K_INT: { lua_Integer x = k->i; bbyte(b, 0x13); bput(b, &x, sizeof x); break; }
      default: bbyte(b, k->len <= 40 ? 4 : 0x14); lw_str(b, k->s ? k->s : "", k->s ? k->len : 0);
    }
  }
  lw_int(b, f->nup);
  for (int i = 0; i < f->nup; i++) { bbyte(b, f->upin[i]); bbyte(b, f->upidx[i]); }
  lw_int(b, f->np);
  for (int i = 0; i < f->np; i++) write_lua_fn(b, f->p[i], 0);
  lw_int(b, f->lines ? f->ncode : 0);
  if (f->lines) bput(b, f->lines, (size_t)f->ncode * sizeof(int));
  lw_int(b, 0);                                   /* no local variable names */
  lw_int(b, f->nup);                              /* upvalue names: only _ENV (to say "global 'x'") */
  for (int i = 0; i < f->nup; i++) { if (i == f->envup) lw_str(b, "_ENV", 4); else lw_str(b, NULL, 0); }
}

static void count_fns(const Fn *f, int *n) { (*n)++; for (int i = 0; i < f->np; i++) count_fns(f->p[i], n); }
static void take_costs(Fn *f, R64Costs *c) {
  int i = c->nfuncs++;
  c->ncode[i] = f->ncode; c->cost[i] = f->cost; f->cost = NULL;
  for (int k = 0; k < f->np; k++) take_costs(f->p[k], c);
}
void r64_costs_free(R64Costs *c) {
  if (!c) return;
  for (int i = 0; i < c->nfuncs; i++) free(c->cost[i]);
  free(c->ncode); free(c->cost); free(c);
}
int r64_lua_op_cost(int lua_op) { return lua_op >= 0 && lua_op < L_NUMOPS ? RI[L2R[lua_op]].cyc : 1; }

int r64_to_lua(const R64Prog *p, uint8_t **chunk, size_t *len, R64Costs **costs, char *err, size_t errlen) {
  int id = 0;
  if (costs) *costs = NULL;
  Fn *f = expand_fn(p->main, err, errlen, &id);
  if (!f) return -1;
  id = 0;
  if (verify_fn(f, err, errlen, &id)) { fn_free(f); return -1; }
  Buf b = {0};
  bput(&b, LUA_SIGNATURE, 4); bbyte(&b, 0x53); bbyte(&b, 0); bput(&b, "\x19\x93\r\n\x1a\n", 6);
  bbyte(&b, sizeof(int)); bbyte(&b, sizeof(size_t)); bbyte(&b, 4); bbyte(&b, sizeof(lua_Integer)); bbyte(&b, sizeof(lua_Number));
  lua_Integer li = 0x5678; bput(&b, &li, sizeof li);
  lua_Number ln = 370.5; bput(&b, &ln, sizeof ln);
  bbyte(&b, f->nup);
  write_lua_fn(&b, f, 1);
  if (costs) {
    int n = 0; count_fns(f, &n);
    R64Costs *c = calloc(1, sizeof *c);
    c->ncode = calloc((size_t)n, sizeof(int)); c->cost = calloc((size_t)n, sizeof(uint16_t *));
    take_costs(f, c);
    *costs = c;
  }
  fn_free(f);
  if (b.oom) { free(b.b); if (costs) { r64_costs_free(*costs); *costs = NULL; } snprintf(err, errlen, "out of memory"); return -1; }
  *chunk = b.b; *len = b.n;
  return 0;
}

/* ================= 5. disassembler ================= */
static void fmt_k(const Kst *k, char *o, size_t n) {
  switch (k->t) {
    case K_NIL: snprintf(o, n, "nil"); return;
    case K_BOOL: snprintf(o, n, k->b ? "true" : "false"); return;
    case K_INT: snprintf(o, n, "%lld", (long long)k->i); return;
    case K_FLT:
      if (k->n == floor(k->n) && fabs(k->n) < 1e15) snprintf(o, n, "%.1f", k->n);
      else snprintf(o, n, "%.14g", k->n);
      return;
  }
  size_t j = 0;
  if (n < 8) { o[0] = 0; return; }
  o[j++] = '"';
  for (size_t i = 0; i < k->len && j + 6 < n; i++) {
    unsigned char ch = (unsigned char)k->s[i];
    if (i >= 24) { o[j++] = '.'; o[j++] = '.'; break; }
    if (ch == '"' || ch == '\\') { o[j++] = '\\'; o[j++] = (char)ch; }
    else if (ch == '\n') { o[j++] = '\\'; o[j++] = 'n'; }
    else if (ch < 32 || ch == 127) j += (size_t)snprintf(o + j, n - j, "\\x%02X", ch);
    else o[j++] = (char)ch;
  }
  o[j++] = '"'; o[j] = 0;
}
static void fmt_rk(const Fn *f, int x, char *o, size_t n) {
  if (x & ISK) { if ((x & 255) < f->nk) fmt_k(&f->k[x & 255], o, n); else snprintf(o, n, "k%d?", x & 255); }
  else snprintf(o, n, "r%d", x);
}
static void fmt_up(const Fn *f, int u, char *o, size_t n) { if (u == f->envup) snprintf(o, n, "_ENV"); else snprintf(o, n, "u%d", u); }
static void fmt_n(int v, const char *what, char *o, size_t n) { if (v) snprintf(o, n, "%d %s", v - 1, what); else snprintf(o, n, "%s variables", what); }
static int is_envname(const Fn *f, int up, int x) { return up == f->envup && (x & ISK) && (x & 255) < f->nk && f->k[x & 255].t == K_STR; }

static void number_fn(Fn *f, int *id) { f->id = (*id)++; for (int i = 0; i < f->np; i++) number_fn(f->p[i], id); }

static void dump_fn(const Fn *f, FILE *o) {
  if (f->id == 0) fprintf(o, "\n; main%s   registers %d   constants %d\n", f->vararg ? " (...)" : "", f->maxstack, f->nk);
  else fprintf(o, "\n; function %d   lines %d-%d   params %d%s   registers %d   constants %d   upvalues %d\n",
               f->id, f->line0, f->line1, f->nparams, f->vararg ? " + ..." : "", f->maxstack, f->nk, f->nup);
  int last = -1;
  for (int pc = 0; pc < f->ncode; pc++) {
    uint32_t in = f->code[pc];
    int op = R_OP(in), a = R_A(in), b = R_B(in), c = R_C(in), bx = R_BX(in), sbx = bx - SBX_BIAS, cyc = op < R_NUMOPS ? RI[op].cyc : 0;
    char ops[256] = "", x[64], y[64], z[64];
    switch (op) {
      case R_MOV: case R_NEG: case R_BNOT: case R_NOT: case R_LEN: snprintf(ops, sizeof ops, "r%d, r%d", a, b); break;
      case R_LDK: if (bx < f->nk) fmt_k(&f->k[bx], x, sizeof x); else snprintf(x, sizeof x, "k%d?", bx); snprintf(ops, sizeof ops, "r%d, %s", a, x); break;
      case R_LDKX: snprintf(ops, sizeof ops, "r%d", a); break;
      case R_LDB: snprintf(ops, sizeof ops, "r%d, %s%s", a, b ? "true" : "false", c ? ", skip" : ""); break;
      case R_LDN: if (b) snprintf(ops, sizeof ops, "r%d..r%d", a, a + b); else snprintf(ops, sizeof ops, "r%d", a); break;
      case R_LDU: fmt_up(f, b, x, sizeof x); snprintf(ops, sizeof ops, "r%d, %s", a, x); break;
      case R_STU: fmt_up(f, b, x, sizeof x); snprintf(ops, sizeof ops, "%s, r%d", x, a); break;
      case R_LDG:
        fmt_rk(f, c, x, sizeof x);
        if (is_envname(f, b, c)) snprintf(ops, sizeof ops, "r%d, %s", a, x);
        else { fmt_up(f, b, y, sizeof y); snprintf(ops, sizeof ops, "r%d, %s[%s]", a, y, x); }
        break;
      case R_STG:
        fmt_rk(f, b, x, sizeof x); fmt_rk(f, c, y, sizeof y);
        if (is_envname(f, a, b)) snprintf(ops, sizeof ops, "%s, %s", x, y);
        else { fmt_up(f, a, z, sizeof z); snprintf(ops, sizeof ops, "%s[%s], %s", z, x, y); }
        break;
      case R_LDT: fmt_rk(f, c, x, sizeof x); snprintf(ops, sizeof ops, "r%d, r%d[%s]", a, b, x); break;
      case R_STT: fmt_rk(f, b, x, sizeof x); fmt_rk(f, c, y, sizeof y); snprintf(ops, sizeof ops, "r%d[%s], %s", a, x, y); break;
      case R_NEWT: snprintf(ops, sizeof ops, "r%d", a); break;
      case R_SELF: fmt_rk(f, c, x, sizeof x); snprintf(ops, sizeof ops, "r%d, r%d:%s", a, b, x); break;
      case R_SETL: fmt_n(b ? b + 1 : 0, "values", x, sizeof x); snprintf(ops, sizeof ops, "r%d, %s", a, x); break;
      case R_CAT: snprintf(ops, sizeof ops, "r%d, r%d..r%d", a, b, c); break;
      case R_JMP:
        snprintf(ops, sizeof ops, "%04X", pc + 1 + sbx);
        if (a) { size_t l = strlen(ops); snprintf(ops + l, sizeof ops - l, ", closes r%d+", a - 1); }
        break;
      case R_CEQ: case R_CLT: case R_CLE: fmt_rk(f, b, x, sizeof x); fmt_rk(f, c, y, sizeof y); snprintf(ops, sizeof ops, "%d, %s, %s", a, x, y); break;
      case R_TST: snprintf(ops, sizeof ops, "r%d, %d", a, c); break;
      case R_TSTS: snprintf(ops, sizeof ops, "r%d, r%d, %d", a, b, c); break;
      case R_CALL: fmt_n(b, "arg", x, sizeof x); fmt_n(c, "res", y, sizeof y); snprintf(ops, sizeof ops, "r%d, %s, %s", a, x, y); break;
      case R_TCALL: fmt_n(b, "arg", x, sizeof x); snprintf(ops, sizeof ops, "r%d, %s", a, x); break;
      case R_RET: if (b == 1) ops[0] = 0; else { fmt_n(b, "values", x, sizeof x); snprintf(ops, sizeof ops, "r%d, %s", a, x); } break;
      case R_CLOS: snprintf(ops, sizeof ops, "r%d, function %d", a, bx < f->np ? f->p[bx]->id : -1); break;
      case R_VARG: fmt_n(b, "values", x, sizeof x); snprintf(ops, sizeof ops, "r%d, %s", a, x); break;
      case R_FORP: case R_FORL: case R_TFL: snprintf(ops, sizeof ops, "r%d, %04X", a, pc + 1 + sbx); break;
      case R_TFC: snprintf(ops, sizeof ops, "r%d, %d res", a, c); break;
      case R_BIOS: { const char *nm = r64_bios_name(bx); snprintf(ops, sizeof ops, "r%d, %s", a, nm ? nm : "?"); break; }
      case R_SYS: {
        const char *nm = r64_bios_name(R_SVC(in));
        fmt_n(R_SB(in), "arg", x, sizeof x);
        if (R_SC(in) == 1) snprintf(ops, sizeof ops, "%s, r%d, %s", nm ? nm : "?", a, x);
        else { fmt_n(R_SC(in), "res", y, sizeof y); snprintf(ops, sizeof ops, "%s, r%d, %s, %s", nm ? nm : "?", a, x, y); }
        cyc += bios_cyc(R_SVC(in));
        break;
      }
      case R_EXT: snprintf(ops, sizeof ops, "%d", R_AX(in)); break;
      default:
        if (op >= R_ADD && op <= R_SHR) { fmt_rk(f, b, x, sizeof x); fmt_rk(f, c, y, sizeof y); snprintf(ops, sizeof ops, "r%d, %s, %s", a, x, y); }
    }
    int line = f->lines ? f->lines[pc] : 0;
    fprintf(o, "%04X  %-5s %-34s ; %3d", pc, op < R_NUMOPS ? RI[op].m : "???", ops, cyc);
    if (line && line != last) fprintf(o, "   line %d", line);
    fputc('\n', o);
    last = line;
  }
  for (int i = 0; i < f->np; i++) dump_fn(f->p[i], o);
}

void r64_dump(const R64Prog *p, FILE *o) {
  int id = 0, nf, ni;
  number_fn(p->main, &id);
  r64_info(p, &nf, &ni);
  fprintf(o, "; Return64 - R64 CPU at 12 MHz   %d functions, %d instructions (%d bytes of code)\n", nf, ni, ni * 4);
  fprintf(o, "; right column: cycles of each instruction\n");
  dump_fn(p->main, o);
}
