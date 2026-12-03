/* Return64 Native - the console: official Lua 5.3 embedded + GPU + audio + input.
 *
 * The "CPU" is the Lua virtual machine. Each frame has a budget of Lua instructions; if the game goes over,
 * the game thread is paused (lua_yield from a hook) and continues on the next refresh: the game slows down
 * like on a real console. Memory has a real limit enforced by the allocator.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <time.h>
#include <ctype.h>
#include "lua.h"
#include "lauxlib.h"
#include "lualib.h"
#include "lobject.h"   /* Lua internals: to know which instruction is running */
#include "lvm.h"       /* r64_run_hook: the only Return64 addition to the interpreter (see lvm.c, vmfetch) */
#include "lstate.h"
#include "lopcodes.h"
#include "console.h"
#include "r64asm.h"


/* ================= audio (8-voice synthesizer) ================= */
void audio_init(Audio *a, int rate) { memset(a, 0, sizeof *a); a->rate = rate; for (int i = 0; i < VOICES; i++) a->v[i].noise = 0x12345u + (uint32_t)i; }
void audio_beep(Audio *a, float freq, float dur, int wave, float vol) {
  if (!(freq > 0) || !(dur > 0)) return;
  if (dur > 10) dur = 10;
  vol = vol < 0 ? 0 : vol > 1 ? 1 : vol;
  int best = 0;
  for (int i = 0; i < VOICES; i++) { if (a->v[i].left <= 0) { best = i; break; } if (a->v[i].left < a->v[best].left) best = i; }
  Voice *v = &a->v[best];
  v->freq = freq; v->phase = 0; v->vol = vol; v->wave = wave; v->left = (int)(dur * a->rate);
  v->pcm = NULL; v->id = 0;
}
void audio_play(Audio *a, const Sound *s, float vol, float speed, int loop, uint32_t id) {
  if (!s || !s->n || !(speed > 0)) return;
  vol = vol < 0 ? 0 : vol > 1 ? 1 : vol;
  int best = 0;   /* a free voice, or the one closest to finishing (a loop counts as never finishing) */
  for (int i = 0; i < VOICES; i++) { if (a->v[i].left <= 0) { best = i; break; } if (a->v[i].left < a->v[best].left) best = i; }
  Voice *v = &a->v[best];
  v->pcm = s->pcm; v->len = s->n; v->pos = 0; v->step = (double)s->rate / a->rate * speed; v->loop = loop; v->id = id;
  v->vol = vol;
  double left = s->n / v->step + 1;
  v->left = loop || left > 2e9 ? 0x7fffffff : (int)left;
}
void audio_stop(Audio *a, uint32_t id) {
  for (int i = 0; i < VOICES; i++) { Voice *v = &a->v[i]; if (v->pcm && (!id || v->id == id)) { v->left = 0; v->pcm = NULL; } }
}
void audio_mix(Audio *a, float *out, int n) {
  for (int i = 0; i < n; i++) out[i] = 0;
  for (int k = 0; k < VOICES; k++) {
    Voice *v = &a->v[k];
    if (v->left <= 0) continue;
    if (v->pcm) {                  /* recorded sound: linear interpolation */
      for (int i = 0; i < n && v->left > 0; i++) {
        uint32_t j = (uint32_t)v->pos;
        if (j >= v->len) {
          if (!v->loop) { v->left = 0; break; }
          v->pos -= v->len * floor(v->pos / v->len); j = (uint32_t)v->pos;
        }
        float f = (float)(v->pos - j);
        int nx = j + 1 < v->len ? v->pcm[j + 1] : v->loop ? v->pcm[0] : v->pcm[j];
        out[i] += (v->pcm[j] * (1 - f) + nx * f) * (1.0f / 32768) * v->vol * 0.5f;
        v->pos += v->step;
        if (!v->loop) v->left--;
      }
      if (v->left <= 0) v->pcm = NULL;
      continue;
    }
    float step = v->freq / a->rate;
    for (int i = 0; i < n && v->left > 0; i++, v->left--) {
      float s, p = v->phase;
      switch (v->wave) {
        case 1: s = 4 * fabsf(p - 0.5f) - 1; break;
        case 2: s = 2 * p - 1; break;
        case 3: s = sinf(p * 6.2831853f); break;
        case 4:
          if (p + step >= 1 || p == 0) { v->noise ^= v->noise << 13; v->noise ^= v->noise >> 17; v->noise ^= v->noise << 5; v->noiseval = (float)(v->noise & 0xffff) / 32768.0f - 1; }
          s = v->noiseval; break;
        default: s = p < 0.5f ? 1 : -1;
      }
      float env = v->left < 400 ? v->left / 400.0f : 1;
      out[i] += s * v->vol * env * 0.25f;
      v->phase += step; if (v->phase >= 1) v->phase -= 1;
    }
  }
  for (int i = 0; i < n; i++) out[i] = out[i] > 1 ? 1 : out[i] < -1 ? -1 : out[i];
}

/* ================= memory and instructions ================= */
static Console *CON(lua_State *L) { return *(Console **)lua_getextraspace(L); }

static void *l_alloc(void *ud, void *ptr, size_t osize, size_t nsize) {
  Console *c = ud;
  size_t old = ptr ? osize : 0;
  if (nsize == 0) { free(ptr); c->mem_used -= old; return NULL; }
  if (nsize > old && c->mem_used + (nsize - old) > c->mem_limit) return NULL;
  if (nsize > old) c->left -= (int64_t)((nsize - old) >> 4);   /* allocating memory: 1 cycle per 16 bytes */
  void *p = realloc(ptr, nsize);
  if (p) c->mem_used = c->mem_used - old + nsize;
  return p;
}

/* ---- cycles: each instruction charges what CPU.md says ----
 * To avoid calling the hook on every instruction (it was 70 % of the CPU time), cycles are charged per RUN: a
 * sequence of instructions without jumps or calls. When a run starts, the cost of all its instructions is
 * charged at once and Lua is asked not to call the hook again until the run ends. The total is the same as
 * instruction by instruction. Only difference: if a metamethod written in Lua or an error caught by pcall
 * cuts a run in the middle, a few instructions are charged at another moment. */
typedef struct { const void *p; const uint16_t *c; int n; uint16_t *len; uint32_t *run; } CostEnt;
/* instructions after which execution does not continue with the next one: they end a run */
static int ends_run(Instruction in) {
  switch (GET_OPCODE(in)) {
    case OP_JMP: case OP_EQ: case OP_LT: case OP_LE: case OP_TEST: case OP_TESTSET:
    case OP_CALL: case OP_TAILCALL: case OP_RETURN: case OP_FORLOOP: case OP_FORPREP:
    case OP_TFORCALL: case OP_TFORLOOP: case OP_LOADKX: return 1;
    case OP_LOADBOOL: return GETARG_C(in) != 0;
    case OP_SETLIST: return GETARG_C(in) == 0;
    default: return 0;
  }
}
static void add_proto(CostEnt *m, unsigned mask, const Proto *p, const R64Costs *rc, int *idx) {
  int i = (*idx)++;
  if (i < rc->nfuncs && rc->ncode[i] == p->sizecode) {
    unsigned h = (unsigned)((uintptr_t)p >> 4) & mask;
    while (m[h].p) h = (h + 1) & mask;
    int n = rc->ncode[i];
    m[h].p = p; m[h].c = rc->cost[i]; m[h].n = n;
    m[h].len = malloc(sizeof(uint16_t) * (size_t)(n ? n : 1)); m[h].run = malloc(sizeof(uint32_t) * (size_t)(n ? n : 1));
    for (int pc = n - 1; pc >= 0; pc--) {
      int cut = pc == n - 1 || ends_run(p->code[pc]) || m[h].len[pc + 1] >= 60000;
      m[h].len[pc] = (uint16_t)(cut ? 1 : m[h].len[pc + 1] + 1);
      m[h].run[pc] = rc->cost[i][pc] + (cut ? 0 : m[h].run[pc + 1]);
    }
  }
  for (int k = 0; k < p->sizep; k++) add_proto(m, mask, p->p[k], rc, idx);
}
/* the freshly loaded program is on top of the stack */
static void build_costmap(Console *c, lua_State *L) {
  const R64Costs *rc = c->costs;
  unsigned size = 16;
  while (size < (unsigned)rc->nfuncs * 2) size *= 2;
  CostEnt *m = calloc(size, sizeof *m);
  int idx = 0;
  add_proto(m, size - 1, ((const LClosure *)lua_topointer(L, -1))->p, rc, &idx);
  c->cmap = m; c->cmap_mask = size - 1;
}
static const CostEnt *cost_find(const Console *c, const void *p) {
  const CostEnt *m = c->cmap;
  if (!m) return NULL;
  unsigned h = (unsigned)((uintptr_t)p >> 4) & c->cmap_mask;
  while (m[h].p) { if (m[h].p == p) return &m[h]; h = (h + 1) & c->cmap_mask; }
  return NULL;
}

/* charges the run that starts at pc and sets Lua's counter to the length of the run; returns the cycles left */
static inline int64_t charge_run(Console *c, lua_State *L, const Proto *p, int pc) {
  int n = 1;
  if (p != c->last_p) {
    const CostEnt *e = cost_find(c, p);
    c->last_p = p; c->last_c = e ? e->c : NULL; c->last_n = e ? e->n : 0;
    c->last_len = e ? e->len : NULL; c->last_run = e ? e->run : NULL;
  }
  if (c->last_c && pc >= 0 && pc < c->last_n) { c->left -= c->last_run[pc]; n = c->last_len[pc]; }
  else c->left -= pc >= 0 && pc < p->sizecode ? r64_lua_op_cost(GET_OPCODE(p->code[pc])) : 1;   /* code from load(): one at a time */
  /* the next charge, when the run ends (Lua counts the instructions) */
  if (n != c->hook_n) { L->basehookcount = n; c->hook_n = n; }
  L->hookcount = n;
  return c->left;
}

/* the fast path: the interpreter calls it directly at the start of each run (see r64_run_hook in lvm.h) */
static int on_run(lua_State *L, const Proto *p, int pc) {
  Console *c = CON(L);
  if (charge_run(c, L, p, pc) > 0) return 1;
  /* out of cycles: let the Lua hook do the pause (the run is already charged) */
  c->charged = 1;
  L->hookcount = 1;
  return 0;
}

/* the Lua hook: charges if on_run() did not, and pauses when the frame runs out of cycles */
static void hook(lua_State *L, lua_Debug *ar) {
  (void)ar;
  Console *c = CON(L);
  CallInfo *ci = L->ci;
  if (c->charged) { c->charged = 0; L->hookcount = c->hook_n; }
  else if (isLua(ci)) {
    const Proto *p = clLvalue(ci->func)->p;
    charge_run(c, L, p, (int)(ci->u.l.savedpc - p->code) - 1);
  } else L->hookcount = c->hook_n;
  if (c->left > 0) return;
  if (c->strict && c->phase == 1) {   /* inside the hook, level 0 is the game function that was running */
    luaL_where(L, 0);
    lua_pushfstring(L, "strict mode: the frame went over the CPU budget (%d cycles per frame)", (int)c->budget);
    lua_concat(L, 2); lua_error(L);
  }
  if (lua_isyieldable(L)) { lua_yield(L, 0); return; }
  /* inside a C function (for example a table.sort comparator) it cannot pause:
     it is allowed to go on, but a huge excess is considered a hang */
  if (c->left < -(int64_t)c->budget * 60) luaL_error(L, "CPU limit exceeded (infinite loop?)");
}

/* ================= error messages ================= */
static void replace_all(char *s, size_t cap, const char *a, const char *b) {
  size_t la = strlen(a), lb = strlen(b);
  char *p = s;
  while ((p = strstr(p, a))) {
    size_t rest = strlen(p + la);
    if ((size_t)(p - s) + lb + rest + 1 > cap) return;
    memmove(p + lb, p + la, rest + 1);
    memcpy(p, b, lb);
    p += lb;
  }
}
/* Lua's own messages are kept; only a few get a hint about the likely cause */
static void translate(char *m, size_t cap) {
  static const char *T[][2] = {
    {"not enough memory", "not enough memory: the 16 MB are full (infinite recursion or tables that grow forever?)"},
    {"stack overflow", "stack overflow (infinite recursion?)"},
    {"cannot change a protected metatable", "cannot change the metatable of the globals (it is protected)"},
  };
  for (size_t i = 0; i < sizeof T / sizeof T[0]; i++) replace_all(m, cap, T[i][0], T[i][1]);
}
static void set_error(Console *c, const char *msg) {
  c->error = 1;
  c->err_line = 0;
  const char *p = msg;
  if (!strncmp(p, "main:", 5)) {
    int line = atoi(p + 5);
    const char *q = strchr(p + 5, ':');
    if (line > 0 && q) { c->err_line = line; p = q + 1; while (*p == ' ') p++; }
  }
  snprintf(c->errmsg, sizeof c->errmsg, "%s", p);
  translate(c->errmsg, sizeof c->errmsg);
}

/* ================= helpers for the functions ================= */
static float fnum(lua_State *L, int i, double d) { return (float)luaL_optnumber(L, i, d); }
static int inum(lua_State *L, int i, int d) { return lua_isnoneornil(L, i) ? d : (int)floor(luaL_checknumber(L, i)); }
/* ---- colors: a color argument is 0xRRGGBBAA, floor and modulo 2^32 (negative numbers wrap around, like
 * JavaScript's >>> 0). Everything becomes a pixel for the GPU. */
static uint32_t rgba_num(lua_State *L, int i) {
  if (lua_isinteger(L, i)) return (uint32_t)lua_tointeger(L, i);
  double d = floor(lua_tonumber(L, i));
  if (!isfinite(d)) return 0;
  d = fmod(d, 4294967296.0);
  if (d < 0) d += 4294967296.0;
  return (uint32_t)d;
}
/* a value that is not a number (nil, strings) or NaN gives the call's default (a palette color);
 * +-inf gives 0 */
static uint32_t rgba_at(lua_State *L, int i, uint32_t def) {
  if (lua_type(L, i) != LUA_TNUMBER) return def;
  if (!lua_isinteger(L, i) && lua_tonumber(L, i) != lua_tonumber(L, i)) return def;
  return px_from_rgba(rgba_num(L, i));
}
/* color argument i; d is the palette index of its default color (the same as the web version's) */
static uint32_t color(lua_State *L, int i, int d) { return rgba_at(L, i, CON(L)->gpu.pal32[d]); }

/* image by name ("hero") or by id (1, 2, ...) */
static int img_id(lua_State *L, int i) {
  Console *c = CON(L);
  if (lua_type(L, i) == LUA_TSTRING) {
    const char *n = lua_tostring(L, i);
    for (int k = 0; k < c->cart->nimages; k++) if (!strcmp(c->cart->images[k].name, n)) return k + 1;
    char list[400] = "";
    for (int k = 0; k < c->cart->nimages; k++) { strncat(list, k ? ", " : "", sizeof list - strlen(list) - 1); strncat(list, c->cart->images[k].name, sizeof list - strlen(list) - 1); }
    return luaL_error(L, "no such image: '%s' %s%s%s", n, c->cart->nimages ? "(available: " : "(this cartridge has no images", list, ")");
  }
  int id = (int)luaL_checkinteger(L, i);
  if (id < 1 || id > c->cart->nimages) return luaL_error(L, "no such image: %d", id);
  return id;
}
#define GPUCHK(call) do { char err[200] = ""; if ((call) < 0) return luaL_error(L, "%s", err); } while (0)

/* ================= system ================= */
static int f_time(lua_State *L) { Console *c = CON(L); lua_pushnumber(L, (double)c->frame / c->cart->fps); return 1; }
static int f_frame(lua_State *L) { lua_pushinteger(L, CON(L)->frame); return 1; }
static int f_fps(lua_State *L) { lua_pushinteger(L, CON(L)->measured_fps); return 1; }
/* cpuuse(): fraction of the frame's CPU used so far (1 = the 200,000 cycles; more than 1 = the frame went over) */
static int f_cpu(lua_State *L) {
  Console *c = CON(L);
  int64_t used = (int64_t)c->frame_used + ((int64_t)c->budget - c->left);
  lua_pushnumber(L, (double)(used < 0 ? 0 : used) / c->budget); return 1;
}
/* gpuuse(): fraction of the GPU budget used in this frame (1 = GPU_TRIS_FRAME triangles) */
static int f_gpu(lua_State *L) { lua_pushnumber(L, (double)CON(L)->gpu.sent / GPU_TRIS_FRAME); return 1; }
static int f_print(lua_State *L) {
  Console *c = CON(L);
  int n = lua_gettop(L);
  luaL_Buffer b; luaL_buffinit(L, &b);
  for (int i = 1; i <= n; i++) { if (i > 1) luaL_addchar(&b, '\t'); luaL_tolstring(L, i, NULL); luaL_addvalue(&b); }
  luaL_addchar(&b, '\n');
  luaL_pushresult(&b);
  if (c->out) c->out(c->user, lua_tostring(L, -1));
  return 0;
}

/* --- saving: Lua values serialized as Lua text --- */
typedef struct { char *p; size_t n, cap; } SBuf;
static void sb_add(SBuf *b, const char *s, size_t n) {
  if (b->n + n + 1 > b->cap) { b->cap = (b->n + n + 1) * 2 + 256; b->p = realloc(b->p, b->cap); }
  memcpy(b->p + b->n, s, n); b->n += n; b->p[b->n] = 0;
}
static void sb_str(SBuf *b, const char *s) { sb_add(b, s, strlen(s)); }
static void ser(lua_State *L, int idx, SBuf *b, int depth) {
  idx = lua_absindex(L, idx);
  if (depth > 20) { free(b->p); b->p = NULL; luaL_error(L, "savedata: table nested too deeply (cycle?)"); }
  switch (lua_type(L, idx)) {
    case LUA_TNIL: sb_str(b, "nil"); break;
    case LUA_TBOOLEAN: sb_str(b, lua_toboolean(L, idx) ? "true" : "false"); break;
    case LUA_TNUMBER: {
      char s[64];
      if (lua_isinteger(L, idx)) snprintf(s, sizeof s, "%lld", (long long)lua_tointeger(L, idx));
      else {
        double v = lua_tonumber(L, idx);
        if (v != v) strcpy(s, "(0/0)"); else if (isinf(v)) strcpy(s, v > 0 ? "(1/0)" : "(-1/0)");
        else { snprintf(s, sizeof s, "%.17g", v); if (!strpbrk(s, ".en")) strcat(s, ".0"); }
      }
      sb_str(b, s); break;
    }
    case LUA_TSTRING: {
      size_t n; const char *s = lua_tolstring(L, idx, &n);
      sb_str(b, "\"");
      for (size_t i = 0; i < n; i++) {
        unsigned char ch = (unsigned char)s[i];
        char e[8];
        if (ch == '"' || ch == '\\') { e[0] = '\\'; e[1] = (char)ch; sb_add(b, e, 2); }
        else if (ch < 32 || ch == 127) { snprintf(e, sizeof e, "\\%03d", ch); sb_str(b, e); }
        else sb_add(b, (const char *)&s[i], 1);
      }
      sb_str(b, "\""); break;
    }
    case LUA_TTABLE:
      sb_str(b, "{");
      lua_pushnil(L);
      while (lua_next(L, idx)) {
        sb_str(b, "["); ser(L, -2, b, depth + 1); sb_str(b, "]="); ser(L, -1, b, depth + 1); sb_str(b, ",");
        lua_pop(L, 1);
      }
      sb_str(b, "}"); break;
    default: {
      const char *t = luaL_typename(L, idx);
      free(b->p); b->p = NULL;
      luaL_error(L, "savedata: cannot save a %s value", t);
    }
  }
}
static int f_savedata(lua_State *L) {
  Console *c = CON(L);
  const char *key = luaL_tolstring(L, 1, NULL);
  SBuf b = {0};
  ser(L, 2, &b, 0);
  lua_rawgeti(L, LUA_REGISTRYINDEX, c->ref_saves);
  lua_pushstring(L, key);
  lua_pushlstring(L, b.p ? b.p : "nil", b.p ? b.n : 3);
  free(b.p);
  lua_rawset(L, -3);
  if (c->save_path[0]) {
    FILE *f = fopen(c->save_path, "wb");
    if (!f) { lua_pushboolean(L, 0); return 1; }
    fputs("return {\n", f);
    lua_pushnil(L);
    while (lua_next(L, -2)) {
      if (lua_type(L, -2) == LUA_TSTRING && lua_type(L, -1) == LUA_TSTRING) {
        SBuf kb = {0};
        ser(L, -2, &kb, 0); sb_str(&kb, " = "); ser(L, -1, &kb, 0); sb_str(&kb, ",\n");
        fputs(kb.p, f);
        free(kb.p);
      }
      lua_pop(L, 1);
    }
    fputs("}\n", f);
    fclose(f);
  }
  lua_pushboolean(L, 1);
  return 1;
}
static int f_loaddata(lua_State *L) {
  Console *c = CON(L);
  const char *key = luaL_tolstring(L, 1, NULL);
  lua_rawgeti(L, LUA_REGISTRYINDEX, c->ref_saves);
  lua_getfield(L, -1, key);
  if (lua_type(L, -1) != LUA_TSTRING) { lua_pushnil(L); return 1; }
  lua_pushfstring(L, "return %s", lua_tostring(L, -1));
  if (luaL_loadbufferx(L, lua_tostring(L, -1), lua_rawlen(L, -1), "=saved", "t") != LUA_OK) { lua_pushnil(L); return 1; }
  lua_newtable(L);                 /* empty environment: the data cannot call anything */
  lua_setupvalue(L, -2, 1);
  if (lua_pcall(L, 0, 1, 0) != LUA_OK) { lua_pushnil(L); return 1; }
  return 1;
}

/* ================= 2D ================= */
static int f_cls(lua_State *L) { gpu_cls(&CON(L)->gpu, color(L, 1, 0)); return 0; }
static int f_pset(lua_State *L) { gpu_pset(&CON(L)->gpu, fnum(L, 1, 0), fnum(L, 2, 0), color(L, 3, 0)); return 0; }
/* pget: 0xRRGGBBFF (0 outside the screen) */
static int f_pget(lua_State *L) {
  uint32_t v = gpu_pget(&CON(L)->gpu, fnum(L, 1, 0), fnum(L, 2, 0));
  lua_pushinteger(L, v ? (lua_Integer)px_to_rgba(v | 0xff000000u) : 0);
  return 1;
}
static int f_line(lua_State *L) { gpu_line(&CON(L)->gpu, fnum(L, 1, 0), fnum(L, 2, 0), fnum(L, 3, 0), fnum(L, 4, 0), color(L, 5, 0)); return 0; }
static int f_rect(lua_State *L) { gpu_rect(&CON(L)->gpu, fnum(L, 1, 0), fnum(L, 2, 0), fnum(L, 3, 0), fnum(L, 4, 0), color(L, 5, 0), 0); return 0; }
static int f_rectf(lua_State *L) { gpu_rect(&CON(L)->gpu, fnum(L, 1, 0), fnum(L, 2, 0), fnum(L, 3, 0), fnum(L, 4, 0), color(L, 5, 0), 1); return 0; }
static int f_circ(lua_State *L) { gpu_circ(&CON(L)->gpu, fnum(L, 1, 0), fnum(L, 2, 0), fnum(L, 3, 0), color(L, 4, 0), 0); return 0; }
static int f_circf(lua_State *L) { gpu_circ(&CON(L)->gpu, fnum(L, 1, 0), fnum(L, 2, 0), fnum(L, 3, 0), color(L, 4, 0), 1); return 0; }
static int f_tri(lua_State *L) { gpu_tri2d(&CON(L)->gpu, fnum(L, 1, 0), fnum(L, 2, 0), fnum(L, 3, 0), fnum(L, 4, 0), fnum(L, 5, 0), fnum(L, 6, 0), color(L, 7, 0)); return 0; }
static int f_text(lua_State *L) {
  float x = fnum(L, 2, 0), y = fnum(L, 3, 0);
  int tint = !lua_isnoneornil(L, 4), k = inum(L, 5, 0);
  uint32_t c = color(L, 4, 63);
  lua_settop(L, 1);
  const char *s = luaL_tolstring(L, 1, NULL);   /* pushes the text: the other arguments were already read */
  lua_pushinteger(L, gpu_text(&CON(L)->gpu, s, x, y, c, tint, k));
  return 1;
}
/* font("letters", width, height, [first=32], [gap=1], [mono=false])  or  font() to go back to the console's */
static int f_font(lua_State *L) {
  if (lua_isnoneornil(L, 1)) { gpu_font(&CON(L)->gpu, 0, 0, 0, 0, 0, 0, NULL); return 0; }
  int id = img_id(L, 1);
  GPUCHK(gpu_font(&CON(L)->gpu, id, inum(L, 2, 8), inum(L, 3, 8), inum(L, 4, 32), inum(L, 5, 1), lua_toboolean(L, 6), err));
  return 0;
}
/* rgb(r, g, b, [a]): channels 0-255 -> 0xRRGGBBAA */
static double chan(lua_State *L, int i, double d) {
  double v = lua_isnoneornil(L, i) ? d : floor(luaL_checknumber(L, i));
  return v > 0 ? (v < 255 ? v : 255) : 0;     /* NaN -> 0 */
}
static int f_rgb(lua_State *L) {
  lua_Integer r = (lua_Integer)chan(L, 1, 0), g = (lua_Integer)chan(L, 2, 0), b = (lua_Integer)chan(L, 3, 0), a = (lua_Integer)chan(L, 4, 255);
  lua_pushinteger(L, (r << 24) | (g << 16) | (b << 8) | a);
  return 1;
}
static int f_sprdef(lua_State *L) {
  Console *c = CON(L);
  int id = inum(L, 1, -1), w = inum(L, 2, 8);
  if (id < 0 || id > 255) return luaL_error(L, "sprite id out of range (0-255)");
  if (w < 1 || w > 128) return luaL_error(L, "invalid sprite width");
  size_t n; const char *data = luaL_checklstring(L, 3, &n);
  uint32_t *px = malloc(sizeof(uint32_t) * (n + 1)); size_t k = 0;
  for (size_t i = 0; i < n; i++) {
    char ch = data[i];
    if (isspace((unsigned char)ch)) continue;
    if (ch == '.') { px[k++] = 0; continue; }
    int v = isdigit((unsigned char)ch) ? ch - '0' : (ch >= 'a' && ch <= 'f') ? ch - 'a' + 10 : (ch >= 'A' && ch <= 'F') ? ch - 'A' + 10 : -1;
    if (v < 0) { free(px); return luaL_error(L, "sprdef: invalid character '%c' (use 0-9, a-f or .)", ch); }
    /* without a table: the color value 0x0000000v. With a table: its entries (not a number = transparent).
     * Fully transparent pixels are stored as 0 */
    uint32_t col = px_from_rgba((uint32_t)v);
    if (lua_istable(L, 4)) {
      lua_rawgeti(L, 4, v + 1);
      col = lua_type(L, -1) != LUA_TNUMBER ? 0 : px_from_rgba(rgba_num(L, -1));
      lua_pop(L, 1);
    }
    px[k++] = col >> 24 ? col : 0;
  }
  if (k % (size_t)w) { free(px); return luaL_error(L, "sprdef: %d pixels is not a multiple of the width %d", (int)k, w); }
  if (k / (size_t)w > 128) { free(px); return luaL_error(L, "sprite too tall"); }
  if (c->sprite_px[id] && c->gpu.hw) c->gpu.hw->forget(&c->gpu, c->sprite_px[id]);
  free(c->sprite_px[id]); free(c->sprite_idx[id]);
  c->sprite_px[id] = px; c->sprite_idx[id] = gpu_palette_index(px, k);
  c->sprites[id].w = c->sprites[id].cw = w; c->sprites[id].h = c->sprites[id].ch = (int)(k / (size_t)w);
  c->sprites[id].px = px; c->sprites[id].idx = c->sprite_idx[id];
  return 0;
}
static const GpuImage *sprite(lua_State *L, int i) {
  Console *c = CON(L);
  int id = inum(L, i, -1);
  return id >= 0 && id < 256 && c->sprite_px[id] ? &c->sprites[id] : NULL;
}
static int f_spr(lua_State *L) {
  const GpuImage *s = sprite(L, 1);
  if (!s) return 0;
  int sc = inum(L, 4, 1); sc = sc < 1 ? 1 : sc > 16 ? 16 : sc;
  gpu_draw_region(&CON(L)->gpu, s, 0, 0, s->w, s->h, fnum(L, 2, 0), fnum(L, 3, 0), (float)s->w * sc, (float)s->h * sc, lua_toboolean(L, 5));
  return 0;
}

/* ================= images ================= */
static int f_image(lua_State *L) {
  Console *c = CON(L);
  const char *n = luaL_checkstring(L, 1);
  for (int k = 0; k < c->cart->nimages; k++) if (!strcmp(c->cart->images[k].name, n)) { lua_pushinteger(L, k + 1); return 1; }
  lua_pushnil(L);
  return 1;
}
static int f_imgsize(lua_State *L) { const Image *im = &CON(L)->cart->images[img_id(L, 1) - 1]; lua_pushinteger(L, im->w); lua_pushinteger(L, im->h); return 2; }
static int f_grid(lua_State *L) { int id = img_id(L, 1); int cw = inum(L, 2, 0); GPUCHK(gpu_grid(&CON(L)->gpu, id, cw, inum(L, 3, cw), err)); return 0; }
static int f_blit(lua_State *L) { int id = img_id(L, 1); GPUCHK(gpu_blit(&CON(L)->gpu, id, fnum(L, 2, 0), fnum(L, 3, 0), inum(L, 4, 1), lua_toboolean(L, 5), err)); return 0; }
static int f_tile(lua_State *L) { int id = img_id(L, 1); GPUCHK(gpu_tile(&CON(L)->gpu, id, inum(L, 2, 1), fnum(L, 3, 0), fnum(L, 4, 0), inum(L, 5, 1), lua_toboolean(L, 6), err)); return 0; }
static int f_sspr(lua_State *L) {
  int id = img_id(L, 1);
  const Image *im = &CON(L)->cart->images[id - 1];
  float sw = fnum(L, 4, im->w), sh = fnum(L, 5, im->h), dw = fnum(L, 8, sw), dh = fnum(L, 9, lua_isnoneornil(L, 8) ? sh : sh * dw / sw);
  GPUCHK(gpu_sspr(&CON(L)->gpu, id, fnum(L, 2, 0), fnum(L, 3, 0), sw, sh, fnum(L, 6, 0), fnum(L, 7, 0), dw, dh, lua_toboolean(L, 10), err));
  return 0;
}

/* ================= 3D ================= */
static int f_glCam(lua_State *L) { gpu_cam(&CON(L)->gpu, fnum(L, 1, 0), fnum(L, 2, 0), fnum(L, 3, 0), fnum(L, 4, 0), fnum(L, 5, 0), fnum(L, 6, 1)); return 0; }
static int f_glFov(lua_State *L) { gpu_fov(&CON(L)->gpu, fnum(L, 1, 60)); return 0; }
static int f_glLight(lua_State *L) { gpu_light(&CON(L)->gpu, fnum(L, 1, 0), fnum(L, 2, 1), fnum(L, 3, 0)); return 0; }
static int f_glAmbient(lua_State *L) { float a = fnum(L, 1, 0.35); CON(L)->gpu.ambient = a < 0 ? 0 : a > 1 ? 1 : a; return 0; }
static int f_glLit(lua_State *L) { CON(L)->gpu.lighting = lua_toboolean(L, 1); return 0; }
static int f_glSmooth(lua_State *L) { CON(L)->gpu.smooth = lua_toboolean(L, 1); return 0; }
static int f_glCull(lua_State *L) { CON(L)->gpu.culling = lua_toboolean(L, 1); return 0; }
/* glFog(near, far, c): a negative c (or none) turns the fog off; only the RGB of c is used */
static int f_glFog(lua_State *L) {
  Console *c = CON(L);
  float n = fnum(L, 1, 10), f = fnum(L, 2, 40);
  if (lua_isnoneornil(L, 3)) { gpu_fog(&c->gpu, n, f, 0, 0); return 0; }
  int on = lua_isinteger(L, 3) ? lua_tointeger(L, 3) >= 0 : !(floor(luaL_checknumber(L, 3)) < 0);
  gpu_fog(&c->gpu, n, f, on, px_from_rgba(rgba_num(L, 3)));
  return 0;
}
static int f_glIdent(lua_State *L) { gpu_ident(&CON(L)->gpu); return 0; }
static int f_glPush(lua_State *L) { if (gpu_mpush(&CON(L)->gpu)) return luaL_error(L, "matrix stack full (too many glPush without glPop)"); return 0; }
static int f_glPop(lua_State *L) { gpu_mpop(&CON(L)->gpu); return 0; }
static int f_glMove(lua_State *L) { gpu_move(&CON(L)->gpu, fnum(L, 1, 0), fnum(L, 2, 0), fnum(L, 3, 0)); return 0; }
static int f_glTurn(lua_State *L) { gpu_turn(&CON(L)->gpu, fnum(L, 1, 0), fnum(L, 2, 0), fnum(L, 3, 0)); return 0; }
static int f_glSize(lua_State *L) { float s = fnum(L, 1, 1); gpu_size(&CON(L)->gpu, s, fnum(L, 2, s), fnum(L, 3, s)); return 0; }
static int prim(lua_State *L, int k) { gpu_prim(&CON(L)->gpu, k, color(L, 1, 63)); return 0; }
static int f_glCube(lua_State *L) { return prim(L, PRIM_CUBE); }
static int f_glPlane(lua_State *L) { return prim(L, PRIM_PLANE); }
static int f_glPyramid(lua_State *L) { return prim(L, PRIM_PYRAMID); }
static int f_glSphere(lua_State *L) { return prim(L, PRIM_SPHERE); }
static int f_glCyl(lua_State *L) { return prim(L, PRIM_CYL); }
static int f_glTri(lua_State *L) { float v[9]; for (int i = 0; i < 9; i++) v[i] = fnum(L, i + 1, 0); gpu_tri3(&CON(L)->gpu, v, color(L, 10, 63), NULL); return 0; }
static int f_glTriT(lua_State *L) {
  float v[9], uv[6];
  for (int k = 0; k < 3; k++) { for (int j = 0; j < 3; j++) v[k * 3 + j] = fnum(L, k * 5 + j + 1, 0); uv[k * 2] = fnum(L, k * 5 + 4, 0); uv[k * 2 + 1] = fnum(L, k * 5 + 5, 0); }
  gpu_tri3(&CON(L)->gpu, v, CON(L)->gpu.pal32[63], uv);
  return 0;
}
static int f_glLine(lua_State *L) { gpu_line3(&CON(L)->gpu, fnum(L, 1, 0), fnum(L, 2, 0), fnum(L, 3, 0), fnum(L, 4, 0), fnum(L, 5, 0), fnum(L, 6, 0), color(L, 7, 0)); return 0; }
static int f_glSpr(lua_State *L) {
  const GpuImage *s = sprite(L, 1);
  if (s) gpu_billboard(&CON(L)->gpu, s, 0, 0, s->w, s->h, fnum(L, 2, 0), fnum(L, 3, 0), fnum(L, 4, 0), fnum(L, 5, 1));
  return 0;
}
static int f_glTile(lua_State *L) { int id = img_id(L, 1); GPUCHK(gpu_tile3(&CON(L)->gpu, id, inum(L, 2, 1), fnum(L, 3, 0), fnum(L, 4, 0), fnum(L, 5, 0), fnum(L, 6, 1), err)); return 0; }
static int f_glTexture(lua_State *L) {
  if (lua_isnoneornil(L, 1) || (lua_isboolean(L, 1) && !lua_toboolean(L, 1))) { gpu_texture(&CON(L)->gpu, 0, 0, NULL); return 0; }
  int id = img_id(L, 1);
  GPUCHK(gpu_texture(&CON(L)->gpu, id, inum(L, 2, 0), err));
  return 0;
}
static int f_glTexRepeat(lua_State *L) { float u = fnum(L, 1, 1); gpu_texrepeat(&CON(L)->gpu, u, fnum(L, 2, u)); return 0; }
static int f_glMkMesh(lua_State *L) {
  Console *c = CON(L);
  luaL_checktype(L, 1, LUA_TTABLE);
  lua_Integer n = luaL_len(L, 1);
  if (n <= 0 || n % 10) return luaL_error(L, "glMkMesh: expected groups of 10 numbers (x1,y1,z1,x2,y2,z2,x3,y3,z3,c)");
  int nt = (int)(n / 10);
  if (nt > MAX_MESH_TRIS) return luaL_error(L, "glMkMesh: too many triangles (max %d)", MAX_MESH_TRIS);
  if (c->nmeshes >= MAX_MESHES) return luaL_error(L, "glMkMesh: too many meshes (max %d)", MAX_MESHES);
  const int has_light = lua_istable(L, 3);
  if (has_light && luaL_len(L, 3) != (lua_Integer)nt * 9)
    return luaL_error(L, "glMkMesh: the light table must have 9 numbers per triangle (%d), it has %d", nt * 9, (int)luaL_len(L, 3));
  const int has_anim = lua_istable(L, 4);
  if (has_anim && !has_light) return luaL_error(L, "glMkMesh: the animated light table needs a light table");
  if (has_anim && luaL_len(L, 4) != (lua_Integer)nt * 9)
    return luaL_error(L, "glMkMesh: the animated light table must have 9 numbers per triangle (%d), it has %d", nt * 9, (int)luaL_len(L, 4));
  size_t bytes = MESH_BYTES(nt, lua_istable(L, 2), has_light + has_anim);
  if (c->vram_used + bytes > VRAM_LIMIT) {
    char m[160];
    snprintf(m, sizeof m, "glMkMesh: out of VRAM (%.1f of %u MB used, the mesh needs %.1f MB)", c->vram_used / 1048576.0, VRAM_LIMIT >> 20, bytes / 1048576.0);
    return luaL_error(L, "%s", m);
  }
  UserMesh *m = &c->meshes[c->nmeshes];
  m->n = nt; m->t = malloc(sizeof(float) * 9 * nt); m->cols = malloc(sizeof(uint32_t) * (size_t)nt); m->uv = NULL; m->sn = NULL; m->light = NULL; m->anim = NULL; m->img = 0;
  for (int i = 0; i < nt; i++) {
    for (int j = 0; j < 10; j++) {
      lua_rawgeti(L, 1, i * 10 + j + 1);
      double v = lua_tonumber(L, -1);
      if (j < 9) m->t[i * 9 + j] = (float)v;
      else m->cols[i] = rgba_at(L, -1, c->gpu.pal32[63]);
      lua_pop(L, 1);
    }
  }
  if (lua_istable(L, 2)) {
    if (luaL_len(L, 2) != (lua_Integer)nt * 6) { free(m->t); free(m->cols); return luaL_error(L, "glMkMesh: the UV table must have 6 numbers per triangle"); }
    m->uv = malloc(sizeof(float) * 6 * nt);
    for (int i = 0; i < nt * 6; i++) { lua_rawgeti(L, 2, i + 1); m->uv[i] = (float)lua_tonumber(L, -1); lua_pop(L, 1); }
  }
  /* vertex light (and its animated part): r, g, b of each corner, 0 to 2, kept in 8 bits (q / 127.5) */
  for (int a = 0; a < 2; a++) {
    if (!(a ? has_anim : has_light)) continue;
    uint8_t *q = malloc((size_t)nt * 9);
    for (int i = 0; i < nt * 9; i++) {
      lua_rawgeti(L, 3 + a, i + 1);
      double v = lua_type(L, -1) == LUA_TNUMBER ? lua_tonumber(L, -1) : 0;
      if (!(v > 0)) v = 0;
      if (v > 2) v = 2;
      q[i] = (uint8_t)floor(v * 127.5 + 0.5);
      lua_pop(L, 1);
    }
    if (a) m->anim = q; else m->light = q;
  }
  c->vram_used += bytes;
  c->nmeshes++;
  lua_pushinteger(L, c->nmeshes);
  return 1;
}
static int f_glMesh(lua_State *L) {
  Console *c = CON(L);
  int id = inum(L, 1, 0);
  if (id < 1 || id > c->nmeshes) return luaL_error(L, "no such mesh: %d", id);
  UserMesh *m = &c->meshes[id - 1];
  /* glModel meshes with a texture always use it (and then the previous one is restored) */
  Gpu *g = &c->gpu;
  int on = g->tex_on, rx = g->trx, ry = g->try_, rw = g->trw, rh = g->trh, p2 = g->tpow2; const GpuImage *tx = g->tex; float ru = g->tru, rv = g->trv;
  if (m->img) { char err[160]; gpu_texture(g, m->img, 0, err); }
  if (m->light) {   /* baked light: k (0 to 4) multiplies it, or only its animated part if there is one */
    double k = lua_type(L, 3) == LUA_TNUMBER ? lua_tonumber(L, 3) : 1;
    if (!(k > 0)) k = k == k ? 0 : 1;
    if (k > 4) k = 4;
    if (lua_type(L, 2) == LUA_TNUMBER) gpu_draw_lit(g, m->t, m->uv, m->n, color(L, 2, 0), NULL, m->light, m->anim, (float)k);
    else gpu_draw_lit(g, m->t, m->uv, m->n, 0, m->cols, m->light, m->anim, (float)k);
  }
  else if (lua_type(L, 2) == LUA_TNUMBER) gpu_draw(g, m->t, m->uv, m->n, color(L, 2, 0), NULL, &m->sn);
  else gpu_draw(g, m->t, m->uv, m->n, 0, m->cols, &m->sn);
  if (m->img) { g->tex_on = on; g->tex = tx; g->trx = rx; g->try_ = ry; g->trw = rw; g->trh = rh; g->tpow2 = p2; g->tru = ru; g->trv = rv; }
  return 0;
}

/* glModel(name, {height=, scale=, rotate=}): the meshes of a cartridge model (one per frame) */
/* reads glModel option `name` from the table at index 2, or its old Spanish name `old` (compat) */
static void model_opt(lua_State *L, const char *name, const char *old, int *has, double *v) {
  lua_getfield(L, 2, name);
  if (lua_isnil(L, -1)) { lua_pop(L, 1); lua_getfield(L, 2, old); }   /* compat: alto/escala/girar (v0.2) */
  if (has) *has = lua_isnumber(L, -1);
  *v = lua_tonumber(L, -1);
  lua_pop(L, 1);
}
static int f_glModel(lua_State *L) {
  Console *c = CON(L);
  const char *n = luaL_checkstring(L, 1);
  const Model *mo = NULL;
  for (int k = 0; k < c->cart->nmodels; k++) if (!strcmp(c->cart->models[k].name, n)) mo = &c->cart->models[k];
  if (!mo) {
    char list[512] = "";
    for (int k = 0; k < c->cart->nmodels; k++) { strncat(list, k ? ", " : "", sizeof list - strlen(list) - 1); strncat(list, c->cart->models[k].name, sizeof list - strlen(list) - 1); }
    return luaL_error(L, "no such model: '%s' %s%s%s", n, c->cart->nmodels ? "(available: " : "(this cartridge has no models", list, ")");
  }
  double scale = 1, rotate = 0;
  if (lua_istable(L, 2)) {
    int has_scale, has_height; double sc, height;
    model_opt(L, "scale", "escala", &has_scale, &sc);
    model_opt(L, "height", "alto", &has_height, &height);
    model_opt(L, "rotate", "girar", NULL, &rotate);
    if (has_scale) scale = sc;
    else if (has_height) scale = mo->size[1] > 0 ? height / mo->size[1] : 1;
  } else if (!lua_isnoneornil(L, 2)) return luaL_error(L, "glModel: the options go in a table, for example {height = 1.8}");
  if (c->nmeshes + mo->frames > MAX_MESHES) return luaL_error(L, "glModel: too many meshes (max %d)", MAX_MESHES);
  size_t bytes = MESH_BYTES(mo->nt, mo->uv != NULL, 0) * (size_t)mo->frames;
  if (c->vram_used + bytes > VRAM_LIMIT) {
    char m[160];
    snprintf(m, sizeof m, "glModel: out of VRAM (%.1f of %u MB used, the model needs %.1f MB)", c->vram_used / 1048576.0, VRAM_LIMIT >> 20, bytes / 1048576.0);
    return luaL_error(L, "%s", m);
  }
  int img = 0;
  if (mo->image[0]) for (int k = 0; k < c->cart->nimages; k++) if (!strcmp(c->cart->images[k].name, mo->image)) img = k + 1;
  int first = c->nmeshes + 1;
  for (int f = 0; f < mo->frames; f++) {
    UserMesh *m = &c->meshes[c->nmeshes++];
    m->n = mo->nt; m->img = img; m->sn = NULL; m->light = NULL; m->anim = NULL;
    m->t = malloc(sizeof(float) * 9 * (size_t)mo->nt);
    model_frame(mo, f, scale, rotate, m->t);
    m->cols = malloc(sizeof(uint32_t) * (size_t)mo->nt);   /* the model's palette colors */
    for (int k = 0; k < mo->nt; k++) m->cols[k] = c->gpu.pal32[mo->cols[k] & 63];
    m->uv = NULL;
    if (mo->uv) { m->uv = malloc(sizeof(float) * 6 * (size_t)mo->nt); for (int k = 0; k < mo->nt * 6; k++) m->uv[k] = mo->uv[k] / 65535.0f; }
  }
  c->vram_used += bytes;
  if (mo->frames == 1) { lua_pushinteger(L, first); return 1; }
  lua_createtable(L, mo->frames, 0);
  for (int f = 0; f < mo->frames; f++) { lua_pushinteger(L, first + f); lua_rawseti(L, -2, f + 1); }
  return 1;
}
static int f_glProject(lua_State *L) {
  float o[3];
  if (!gpu_proj(&CON(L)->gpu, fnum(L, 1, 0), fnum(L, 2, 0), fnum(L, 3, 0), o)) { lua_pushnil(L); return 1; }
  lua_pushnumber(L, o[0]); lua_pushnumber(L, o[1]); lua_pushnumber(L, o[2]);
  return 3;
}

/* ================= input and sound ================= */
/* player: 1 to 4 (default 1) */
static int player(lua_State *L, int i) {
  int p = inum(L, i, 1);
  if (p < 1 || p > 4) return luaL_error(L, "invalid player: %d (there are 1 to 4)", p);
  return p - 1;
}
static int f_btn(lua_State *L) {
  Console *c = CON(L); int b = inum(L, 1, 0), p = player(L, 2);
  lua_pushboolean(L, b >= 0 && b < 32 && ((c->btn_cur[p] >> b) & 1)); return 1;
}
static int f_btnp(lua_State *L) {
  Console *c = CON(L); int b = inum(L, 1, 0), p = player(L, 2);
  lua_pushboolean(L, b >= 0 && b < 32 && (((c->btn_cur[p] & ~c->btn_prev[p]) >> b) & 1)); return 1;
}
static int f_pads(lua_State *L) { lua_pushinteger(L, CON(L)->npads); return 1; }

/* ---- keyboard ---- */
static const char *KEYNAMES[64] = {
  "a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", "n", "o", "p", "q", "r", "s", "t", "u", "v", "w", "x", "y", "z",
  "0", "1", "2", "3", "4", "5", "6", "7", "8", "9",
  "space", "enter", "tab", "backspace", "delete", "escape", "up", "down", "left", "right", "shift", "ctrl", "alt",
  "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f11", "f12", ",", ".", "-",
};
const char *console_key_name(int i) { return i >= 0 && i < 64 ? KEYNAMES[i] : NULL; }
int console_key_index(const char *name) {
  char low[16]; size_t n = strlen(name);
  if (n >= sizeof low) return -1;
  for (size_t i = 0; i <= n; i++) low[i] = (char)tolower((unsigned char)name[i]);
  for (int i = 0; i < 64; i++) if (!strcmp(KEYNAMES[i], low)) return i;
  /* Backward compatibility: Spanish key names from v0.2 (do not use in new code) */
  static const char *OLD[][2] = {
    {"espacio", "space"}, {"borrar", "backspace"}, {"suprimir", "delete"}, {"arriba", "up"}, {"abajo", "down"},
    {"izquierda", "left"}, {"derecha", "right"},
  };
  for (size_t i = 0; i < sizeof OLD / sizeof OLD[0]; i++) if (!strcmp(OLD[i][0], low)) return console_key_index(OLD[i][1]);
  return -1;
}
static int key_arg(lua_State *L) {
  const char *n = luaL_checkstring(L, 1);
  int k = console_key_index(n);
  if (k < 0) return luaL_error(L, "unknown key: '%s' (e.g. \"a\", \"7\", \"space\", \"enter\", \"up\", \"shift\", \"f1\")", n);
  return k;
}
static int f_key(lua_State *L) { Console *c = CON(L); int k = key_arg(L); lua_pushboolean(L, (int)((c->key_cur >> k) & 1)); return 1; }
static int f_keyp(lua_State *L) { Console *c = CON(L); int k = key_arg(L); lua_pushboolean(L, (int)(((c->key_cur & ~c->key_prev) >> k) & 1)); return 1; }
static int f_textin(lua_State *L) { lua_pushstring(L, CON(L)->text_cur); return 1; }
void console_type(Console *c, const char *s) {
  size_t n = strlen(c->text_in), m = strlen(s);
  if (n + m < sizeof c->text_in) memcpy(c->text_in + n, s, m + 1);
}

static int f_beep(lua_State *L) { Console *c = CON(L); if (c->beep) c->beep(c->user, fnum(L, 1, 440), fnum(L, 2, 0.1), inum(L, 3, 0), fnum(L, 4, 0.5)); return 0; }
static double note_freq(const char *n) {
  static const int SEMI[7] = {0, 2, -9, -7, -5, -4, -2};
  while (isspace((unsigned char)*n)) n++;
  char ch = (char)toupper((unsigned char)n[0]);
  if (ch < 'A' || ch > 'G') return 0;
  int s = SEMI[ch - 'A'], i = 1;
  if (n[i] == '#') { s++; i++; } else if (n[i] == 'b') { s--; i++; }
  int oct = n[i] ? atoi(n + i) : 4;
  return 440.0 * pow(2.0, (s + (oct - 4) * 12) / 12.0);
}
static int f_note(lua_State *L) {
  Console *c = CON(L);
  double f = lua_type(L, 1) == LUA_TNUMBER ? lua_tonumber(L, 1) : note_freq(luaL_checkstring(L, 1));
  if (f > 0 && c->beep) c->beep(c->user, (float)f, fnum(L, 2, 0.1), inum(L, 3, 0), fnum(L, 4, 0.5));
  return 0;
}

/* recorded sounds (.wav of the cartridge) */
static int f_sound(lua_State *L) {
  Console *c = CON(L);
  const char *n = luaL_checkstring(L, 1);
  for (int k = 0; k < c->cart->nsounds; k++) if (!strcmp(c->cart->sounds[k].name, n)) { lua_pushinteger(L, k + 1); return 1; }
  lua_pushnil(L);
  return 1;
}
static const Sound *snd_arg(lua_State *L, int i) {
  Console *c = CON(L);
  if (lua_type(L, i) == LUA_TSTRING) {
    const char *n = lua_tostring(L, i);
    for (int k = 0; k < c->cart->nsounds; k++) if (!strcmp(c->cart->sounds[k].name, n)) return &c->cart->sounds[k];
    char list[400] = "";
    for (int k = 0; k < c->cart->nsounds; k++) { strncat(list, k ? ", " : "", sizeof list - strlen(list) - 1); strncat(list, c->cart->sounds[k].name, sizeof list - strlen(list) - 1); }
    luaL_error(L, "no such sound: '%s' %s%s%s", n, c->cart->nsounds ? "(available: " : "(this cartridge has no sounds: put .wav files in the game folder", list, ")");
    return NULL;
  }
  lua_Integer id = luaL_checkinteger(L, i);
  if (id < 1 || id > c->cart->nsounds) luaL_error(L, "no such sound: %d", (int)id);
  return &c->cart->sounds[id - 1];
}
static int f_sfx(lua_State *L) {
  Console *c = CON(L);
  const Sound *s = snd_arg(L, 1);
  double vol = lua_isnoneornil(L, 2) ? 1 : fnum(L, 2, 1), sp = lua_isnoneornil(L, 3) ? 1 : fnum(L, 3, 1);
  vol = vol < 0 ? 0 : vol > 1 ? 1 : vol;
  sp = sp < 0.05 ? 0.05 : sp > 8 ? 8 : sp;
  uint32_t id = ++c->sfx_id;
  if (c->sfx) c->sfx(c->user, s, (float)vol, (float)sp, lua_toboolean(L, 4), id);
  lua_pushinteger(L, id);
  return 1;
}
static int f_sfxstop(lua_State *L) {
  Console *c = CON(L);
  uint32_t id = lua_isnoneornil(L, 1) ? 0 : (uint32_t)luaL_checkinteger(L, 1);
  if (c->sfxstop) c->sfxstop(c->user, id);
  return 0;
}

/* ================= safe environment ================= */
static int f_load(lua_State *L) {
  /* load only accepts text (never binary bytecode, which could corrupt the console) */
  size_t n; const char *s = lua_tolstring(L, 1, &n);
  if (!s) { lua_pushnil(L); lua_pushliteral(L, "load only accepts text in Return64"); return 2; }
  const char *name = luaL_optstring(L, 2, "=(load)");
  if (luaL_loadbufferx(L, s, n, name, "t") != LUA_OK) { lua_pushnil(L); lua_insert(L, -2); return 2; }
  if (!lua_isnone(L, 4)) { lua_pushvalue(L, 4); if (!lua_setupvalue(L, -2, 1)) lua_pop(L, 1); }
  return 1;
}
static int f_os_time(lua_State *L) { lua_pushinteger(L, (lua_Integer)time(NULL)); return 1; }
static int f_os_clock(lua_State *L) { lua_pushnumber(L, (double)clock() / CLOCKS_PER_SEC); return 1; }

static const luaL_Reg NATIVES[] = {
  {"time", f_time}, {"frame", f_frame}, {"fps", f_fps}, {"cpuuse", f_cpu}, {"gpuuse", f_gpu}, {"print", f_print}, {"savedata", f_savedata}, {"loaddata", f_loaddata},
  {"cls", f_cls}, {"pset", f_pset}, {"pget", f_pget}, {"line", f_line}, {"rect", f_rect}, {"rectf", f_rectf},
  {"circ", f_circ}, {"circf", f_circf}, {"tri", f_tri}, {"text", f_text}, {"font", f_font}, {"rgb", f_rgb}, {"sprdef", f_sprdef}, {"spr", f_spr},
  {"image", f_image}, {"imgsize", f_imgsize}, {"grid", f_grid}, {"blit", f_blit}, {"tile", f_tile}, {"sspr", f_sspr},
  {"glCam", f_glCam}, {"glFov", f_glFov}, {"glLight", f_glLight}, {"glAmbient", f_glAmbient}, {"glLit", f_glLit}, {"glSmooth", f_glSmooth}, {"glCull", f_glCull},
  {"glFog", f_glFog}, {"glIdent", f_glIdent}, {"glPush", f_glPush}, {"glPop", f_glPop}, {"glMove", f_glMove}, {"glTurn", f_glTurn},
  {"glSize", f_glSize}, {"glCube", f_glCube}, {"glPlane", f_glPlane}, {"glPyramid", f_glPyramid}, {"glSphere", f_glSphere},
  {"glCyl", f_glCyl}, {"glTri", f_glTri}, {"glTriT", f_glTriT}, {"glLine", f_glLine}, {"glSpr", f_glSpr}, {"glTile", f_glTile},
  {"glTexture", f_glTexture}, {"glTexRepeat", f_glTexRepeat}, {"glMkMesh", f_glMkMesh}, {"glMesh", f_glMesh}, {"glProject", f_glProject}, {"glModel", f_glModel},
  {"btn", f_btn}, {"btnp", f_btnp}, {"key", f_key}, {"keyp", f_keyp}, {"textin", f_textin}, {"pads", f_pads}, {"beep", f_beep}, {"note", f_note},
  {"sound", f_sound}, {"sfx", f_sfx}, {"sfxstop", f_sfxstop}, {"load", f_load},
  /* Backward compatibility: Spanish names from v0.2 (do not use in new code). Same functions; r64asm maps
     them to the same BIOS numbers as cpuuse/gpuuse */
  {"usocpu", f_cpu}, {"usogpu", f_gpu},
  {NULL, NULL}
};
static const struct { const char *n; int v; } CONSTS[] = {
  {"LEFT", 0}, {"RIGHT", 1}, {"UP", 2}, {"DOWN", 3}, {"BTN_A", 4}, {"BTN_B", 5}, {"BTN_X", 6}, {"BTN_Y", 7}, {"START", 8}, {NULL, 0}
};
/* color constants: palette index of their color, given to the game as 0xRRGGBBAA (and TRANSPARENT = 0) */
static const struct { const char *n; int v; } COLORS[] = {
  {"BLACK", 0}, {"DBLUE", 2}, {"BLUE", 3}, {"DGREEN", 8}, {"TEAL", 10}, {"SKY", 27}, {"GREEN", 12}, {"LIME", 44},
  {"CYAN", 15}, {"DRED", 32}, {"PURPLE", 34}, {"BROWN", 36}, {"GRAY", 21}, {"LGRAY", 42}, {"RED", 48},
  {"MAGENTA", 51}, {"ORANGE", 56}, {"PINK", 58}, {"YELLOW", 60}, {"CREAM", 62}, {"WHITE", 63}, {NULL, 0}
};

/* ---- BIOS services: each call charges its cycles ---- */
enum { BK_FIXED, BK_TEXT, BK_PRINT, BK_LOAD, BK_MKMESH };   /* BK_MKMESH: glMkMesh and glModel */
static int bios_call(lua_State *L) {
  Console *c = CON(L);
  int i = (int)lua_tointeger(L, lua_upvalueindex(1));
  int64_t cost = c->bios_cyc[i];
  switch (c->bios_kind[i]) {
    case BK_TEXT: if (lua_type(L, 1) == LUA_TSTRING) cost += (int64_t)lua_rawlen(L, 1); break;
    case BK_PRINT: for (int k = 1; k <= lua_gettop(L); k++) if (lua_type(L, k) == LUA_TSTRING) cost += (int64_t)lua_rawlen(L, k); break;
    case BK_LOAD: if (lua_type(L, 1) == LUA_TSTRING) cost += (int64_t)(lua_rawlen(L, 1) >> 4); break;
  }
  c->left -= cost;
  int m0 = c->nmeshes;
  int r = NATIVES[i].func(L);
  /* drawing no longer charges the CPU per triangle: triangles go to the virtual GPU budget */
  if (c->bios_kind[i] == BK_MKMESH) for (int k = m0; k < c->nmeshes; k++) c->left -= 6 * (int64_t)c->meshes[k].n;   /* 2 per vertex */
  if (c->strict && c->phase == 1 && c->gpu.sent > (long)GPU_TRIS_FRAME)
    return luaL_error(L, "strict mode: the frame went over the GPU budget (%d of %d triangles)", (int)c->gpu.sent, (int)GPU_TRIS_FRAME);
  return r;
}
/* BIOS functions cannot be replaced: they live in a separate table that the globals look up */
static int is_bios(lua_State *L, int key) {
  if (lua_type(L, key) != LUA_TSTRING) return 0;
  lua_pushvalue(L, key);
  int t = lua_rawget(L, lua_upvalueindex(1));
  lua_pop(L, 1);
  return t != LUA_TNIL;
}
static int g_newindex(lua_State *L) {
  if (is_bios(L, 2)) return luaL_error(L, "'%s' is a console function: it cannot be replaced", lua_tostring(L, 2));
  lua_settop(L, 3); lua_rawset(L, 1);
  return 0;
}
static int g_rawset(lua_State *L) {
  luaL_checktype(L, 1, LUA_TTABLE); luaL_checkany(L, 2); luaL_checkany(L, 3);
  lua_pushglobaltable(L);
  int glob = lua_rawequal(L, 1, -1);
  lua_pop(L, 1);
  if (glob && is_bios(L, 2)) return luaL_error(L, "'%s' is a console function: it cannot be replaced", lua_tostring(L, 2));
  lua_settop(L, 3); lua_rawset(L, 1);
  return 1;
}
static void install_bios(Console *c, lua_State *L) {
  lua_newtable(L);
  for (int i = 0; NATIVES[i].name; i++) {
    const char *n = NATIVES[i].name;
    int cyc = 10;
    r64_bios_lookup(n, &cyc);
    c->bios_cyc[i] = cyc;
    c->bios_kind[i] = !strcmp(n, "text") ? BK_TEXT : !strcmp(n, "print") ? BK_PRINT : !strcmp(n, "load") ? BK_LOAD :
                      !strcmp(n, "glMkMesh") || !strcmp(n, "glModel") ? BK_MKMESH : BK_FIXED;
    lua_pushinteger(L, i); lua_pushcclosure(L, bios_call, 1);
    lua_setfield(L, -2, n);
    lua_pushglobaltable(L); lua_pushnil(L); lua_setfield(L, -2, n); lua_pop(L, 1);   /* remove Lua's own (load, print) */
  }
  lua_pushglobaltable(L);
  lua_newtable(L);                                       /* metatable of the globals */
  lua_pushvalue(L, -3); lua_setfield(L, -2, "__index");
  lua_pushvalue(L, -3); lua_pushcclosure(L, g_newindex, 1); lua_setfield(L, -2, "__newindex");
  lua_pushliteral(L, "locked"); lua_setfield(L, -2, "__metatable");
  lua_setmetatable(L, -2);
  lua_pushvalue(L, -2); lua_pushcclosure(L, g_rawset, 1); lua_setfield(L, -2, "rawset");
  lua_pop(L, 2);
}

static void open_libs(lua_State *L) {
  static const luaL_Reg LIBS[] = {
    {"_G", luaopen_base}, {LUA_COLIBNAME, luaopen_coroutine}, {LUA_TABLIBNAME, luaopen_table},
    {LUA_STRLIBNAME, luaopen_string}, {LUA_MATHLIBNAME, luaopen_math}, {LUA_UTF8LIBNAME, luaopen_utf8}, {NULL, NULL}
  };
  for (const luaL_Reg *l = LIBS; l->func; l++) { luaL_requiref(L, l->name, l->func, 1); lua_pop(L, 1); }
  lua_pushnil(L); lua_setglobal(L, "dofile");
  lua_pushnil(L); lua_setglobal(L, "loadfile");
  lua_getglobal(L, "string"); lua_pushnil(L); lua_setfield(L, -2, "dump"); lua_pop(L, 1);
  lua_newtable(L);
  lua_pushcfunction(L, f_os_time); lua_setfield(L, -2, "time");
  lua_pushcfunction(L, f_os_clock); lua_setfield(L, -2, "clock");
  lua_setglobal(L, "os");
}

/* boot code: the program, init() and then every frame update() + draw() */
static const char *BOOT =
  "local main, ident = ...\n"
  "local function boot() main() local i = init if i then i() end end\n"
  "local function frame() local u = update if u then u() end ident() local d = draw if d then d() end end\n"
  "return boot, frame\n";

/* Loads the cartridge program into L. It always goes through the R64 CPU: Lua code (v2/v3) is translated
 * to R64 ASM, and the R64 ASM is converted to Lua bytecode and fully verified before loading it.
 * Returns 0 (program on the stack), 1 if the code has a syntax error or -1 if the ROM is invalid. */
static int load_program(lua_State *L, const Cart *cart, R64Costs **costs, char *err, size_t errlen) {
  R64Prog *p = NULL;
  if (cart->obj) { if (r64_load(cart->obj, cart->objlen, &p, err, errlen)) return -1; }
  else if (r64_compile(cart->src, cart->srclen, &p, err, errlen)) return 1;
  uint8_t *chunk; size_t n;
  int rc = r64_to_lua(p, &chunk, &n, costs, err, errlen);
  r64_free(p);
  if (rc) return -1;
  rc = luaL_loadbufferx(L, (const char *)chunk, n, "=main", "b");
  free(chunk);
  if (rc != LUA_OK) {
    snprintf(err, errlen, "%s", lua_tostring(L, -1)); lua_pop(L, 1);
    if (costs) { r64_costs_free(*costs); *costs = NULL; }
    return -1;
  }
  return 0;
}

int console_check_syntax(const Cart *cart, char *err, size_t errlen) {
  lua_State *L = luaL_newstate();
  char m[600];
  int st = load_program(L, cart, NULL, m, sizeof m);
  lua_close(L);
  if (st == 0) return 0;
  if (st == 1) {
    Console tmp; memset(&tmp, 0, sizeof tmp);
    set_error(&tmp, m);
    snprintf(err, errlen, "Compile error (line %d): %s", tmp.err_line, tmp.errmsg);
  } else snprintf(err, errlen, "%s", m);
  return -1;
}

int console_init(Console *c, Cart *cart, uint32_t hz, const char *save_path) {
  memset(c, 0, sizeof *c);
  c->cart = cart;
  c->ips = hz;
  c->budget = hz / (uint32_t)cart->fps;
  c->mem_limit = RAM_LIMIT;
  gpu_init(&c->gpu, cart->w, cart->h);
  /* images to VRAM (4 bytes per pixel) */
  size_t total = 0;
  for (int i = 0; i < cart->nimages; i++) total += (size_t)cart->images[i].w * cart->images[i].h;
  size_t bytes = IMG_BYTES(total);
  if (bytes > VRAM_LIMIT) {
    snprintf(c->errmsg, sizeof c->errmsg, "the images do not fit in VRAM (%.1f of %u MB)", bytes / 1048576.0, VRAM_LIMIT >> 20);
    c->error = 1; return -1;
  }
  c->vram = calloc(total ? total : 1, sizeof(uint32_t));
  c->vram_used = bytes;
  Image imgs[MAX_IMAGES];
  size_t off = 0;
  for (int i = 0; i < cart->nimages; i++) {
    size_t n = (size_t)cart->images[i].w * cart->images[i].h;
    memcpy(c->vram + off, cart->images[i].px, n * sizeof(uint32_t));
    imgs[i] = cart->images[i]; imgs[i].px = c->vram + off;
    off += n;
  }
  gpu_set_images(&c->gpu, imgs, cart->nimages);
  gpu_cls(&c->gpu, c->gpu.pal32[0]);
  if (save_path) snprintf(c->save_path, sizeof c->save_path, "%s", save_path);

  lua_State *L = lua_newstate(l_alloc, c);
  if (!L) { snprintf(c->errmsg, sizeof c->errmsg, "out of memory"); c->error = 1; return -1; }
  c->L = L;
  *(Console **)lua_getextraspace(L) = c;
  open_libs(L);
  install_bios(c, L);
  for (int i = 0; CONSTS[i].n; i++) { lua_pushinteger(L, CONSTS[i].v); lua_setglobal(L, CONSTS[i].n); }
  for (int i = 0; COLORS[i].n; i++) {
    lua_pushinteger(L, (lua_Integer)px_to_rgba(c->gpu.pal32[COLORS[i].v]));
    lua_setglobal(L, COLORS[i].n);
  }
  lua_pushinteger(L, 0); lua_setglobal(L, "TRANSPARENT");
  lua_pushinteger(L, cart->w); lua_setglobal(L, "SW");
  lua_pushinteger(L, cart->h); lua_setglobal(L, "SH");

  /* saved data */
  int loaded = 0;
  if (c->save_path[0]) {
    FILE *f = fopen(c->save_path, "rb");
    if (f) {
      fseek(f, 0, SEEK_END); long len = ftell(f); fseek(f, 0, SEEK_SET);
      char *buf = len > 0 && len < 4 * 1024 * 1024 ? malloc((size_t)len) : NULL;
      if (buf && fread(buf, 1, (size_t)len, f) == (size_t)len && luaL_loadbufferx(L, buf, (size_t)len, "=saved", "t") == LUA_OK) {
        lua_newtable(L); lua_setupvalue(L, -2, 1);
        if (lua_pcall(L, 0, 1, 0) == LUA_OK && lua_istable(L, -1)) loaded = 1; else lua_pop(L, 1);
      }
      free(buf);
      fclose(f);
    }
  }
  if (!loaded) lua_newtable(L);
  c->ref_saves = luaL_ref(L, LUA_REGISTRYINDEX);

  /* cartridge program */
  char rerr[600];
  R64Costs *costs = NULL;
  if (load_program(L, cart, &costs, rerr, sizeof rerr)) { set_error(c, rerr); return -1; }
  c->costs = costs;
  build_costmap(c, L);
  if (luaL_loadstring(L, BOOT) != LUA_OK) { set_error(c, lua_tostring(L, -1)); return -1; }
  lua_insert(L, -2);
  lua_pushcfunction(L, f_glIdent);
  if (lua_pcall(L, 2, 2, 0) != LUA_OK) { set_error(c, lua_tostring(L, -1)); return -1; }
  c->ref_frame = luaL_ref(L, LUA_REGISTRYINDEX);
  c->ref_boot = luaL_ref(L, LUA_REGISTRYINDEX);
  c->co = lua_newthread(L);
  c->ref_co = luaL_ref(L, LUA_REGISTRYINDEX);
  lua_sethook(c->co, hook, LUA_MASKCOUNT, 1);
  c->hook_n = 1; c->charged = 0;
  r64_run_hook = on_run;
  return 0;
}

void console_set_number(Console *c, const char *name, double v) {
  lua_State *L = c->L;
  lua_pushglobaltable(L); lua_pushstring(L, name); lua_pushnumber(L, v); lua_rawset(L, -3); lua_pop(L, 1);
}

double console_get_number(Console *c, const char *name) {
  lua_State *L = c->L;
  lua_pushglobaltable(L); lua_pushstring(L, name); lua_rawget(L, -2);
  double v = lua_isnumber(L, -1) ? lua_tonumber(L, -1) : lua_toboolean(L, -1) ? 1 : 0;
  lua_pop(L, 2);
  return v;
}

void console_free(Console *c) {
  if (c->L) lua_close(c->L);
  r64_costs_free(c->costs);
  if (c->cmap) {
    CostEnt *m = c->cmap;
    for (unsigned i = 0; i <= c->cmap_mask; i++) if (m[i].p) { free(m[i].len); free(m[i].run); }
  }
  free(c->cmap);
  for (int i = 0; i < 256; i++) { free(c->sprite_px[i]); free(c->sprite_idx[i]); }
  for (int i = 0; i < c->nmeshes; i++) { free(c->meshes[i].t); free(c->meshes[i].uv); free(c->meshes[i].cols); free(c->meshes[i].sn); free(c->meshes[i].light); free(c->meshes[i].anim); }
  free(c->vram);
  gpu_free(&c->gpu);
}

int console_run_frame(Console *c) {
  if (c->error || !c->co) return -1;
  if (c->gpu_wait > 0) { c->gpu_wait--; return 0; }   /* the virtual GPU is still drawing the previous frame */
  if (!c->mid_frame) {
    c->gpu.sent = 0;
    if (c->phase == 1) {          /* input advances with each update (not during boot), same as on the web */
      for (int p = 0; p < 4; p++) { c->btn_prev[p] = c->btn_cur[p]; c->btn_cur[p] = c->btn_in[p]; }
      c->key_prev = c->key_cur; c->key_cur = c->key_in;
      memcpy(c->text_cur, c->text_in, sizeof c->text_cur); c->text_in[0] = 0;
    }
    c->frame_used = 0;
    lua_settop(c->co, 0);
    lua_rawgeti(c->co, LUA_REGISTRYINDEX, c->phase == 0 ? c->ref_boot : c->ref_frame);
  }
  c->left = c->budget;
  int st = lua_resume(c->co, NULL, 0);
  int64_t used = (int64_t)c->budget - c->left;
  c->frame_used += (uint32_t)(used < 0 ? 0 : used);
  if (st == LUA_YIELD) { c->mid_frame = 1; return 0; }
  c->mid_frame = 0;
  if (st != LUA_OK) {
    const char *m = lua_tostring(c->co, -1);
    set_error(c, m ? m : "unknown error");
    return -1;
  }
  if (c->phase == 0) { c->phase = 1; return 0; }
  c->last_frame_used = c->frame_used;
  c->last_frame_tris = c->gpu.sent;
  /* if it went over the GPU triangles, the frame lasts as many frames as the GPU needs */
  if (c->gpu.sent > (long)GPU_TRIS_FRAME) c->gpu_wait = (int)((c->gpu.sent - 1) / GPU_TRIS_FRAME);
  int over_cpu = c->frame_used > c->budget, over_gpu = c->gpu.sent > (long)GPU_TRIS_FRAME;
  if (c->warn && (over_cpu || over_gpu) && (!c->warned || c->frame - c->warn_frame >= (uint32_t)c->cart->fps)) {
    char m[300]; int n = snprintf(m, sizeof m, "WARNING frame %u:", c->frame);
    if (over_cpu) n += snprintf(m + n, sizeof m - n, " CPU %.0f%% (%u of %u cycles)", 100.0 * c->frame_used / c->budget, c->frame_used, c->budget);
    if (over_gpu) n += snprintf(m + n, sizeof m - n, " GPU %.0f%% (%ld of %d triangles)", 100.0 * c->gpu.sent / GPU_TRIS_FRAME, c->gpu.sent, (int)GPU_TRIS_FRAME);
    snprintf(m + n, sizeof m - n, ": the game slows down\n");
    c->warn(c->user, m);
    c->warned = 1; c->warn_frame = c->frame;
  }
  c->frame++;
  return 1;
}

/* CPU and GPU bars: green up to 80 %, yellow up to 100 %, red if it went over */
void console_draw_meters(Console *c) {
  Gpu *g = &c->gpu;
  int fid = g->font_id; g->font_id = 0;
  int k = gpu_default_scale(g), bw = 40 * k, lh = 7 * k, pad = 2 * k;
  int x0 = g->w - bw - 34 * k - pad, y0 = pad;
  double v[2] = { (double)c->last_frame_used / c->budget, (double)c->last_frame_tris / GPU_TRIS_FRAME };
  const char *name[2] = { "CPU", "GPU" };
  const uint32_t *P = g->pal32;
  gpu_rect(g, (float)(x0 - pad), 0, (float)(g->w - x0 + pad), (float)(2 * lh + 2 * pad), P[0], 1);
  for (int i = 0; i < 2; i++) {
    int y = y0 + i * lh;
    uint32_t col = P[v[i] > 1 ? 48 : v[i] > 0.8 ? 60 : 12];
    char t[16]; snprintf(t, sizeof t, "%3.0f%%", 100 * v[i]);
    gpu_text(g, name[i], (float)x0, (float)y, P[63], 1, k);
    double f = v[i] > 1 ? 1 : v[i];
    gpu_rect(g, (float)(x0 + 13 * k), (float)y, (float)bw, (float)(5 * k), P[21], 1);
    if (f > 0) gpu_rect(g, (float)(x0 + 13 * k), (float)y, (float)(bw * f < 1 ? 1 : bw * f), (float)(5 * k), col, 1);
    gpu_text(g, t, (float)(x0 + 17 * k + bw), (float)y, col, 1, k);
  }
  g->font_id = fid;
}

void console_draw_error(Console *c) {
  Gpu *g = &c->gpu;
  g->font_id = 0;
  char msg[800];
  if (c->err_line) snprintf(msg, sizeof msg, "ERROR at line %d: %s", c->err_line, c->errmsg);
  else snprintf(msg, sizeof msg, "ERROR: %s", c->errmsg);
  int k = gpu_default_scale(g), maxc = (g->w - 8 * k) / (4 * k), y = 3 * k + 7 * k, lines = 0;
  gpu_rect(g, 0, 0, (float)g->w, (float)(7 * k * 6), g->pal32[32], 1);
  gpu_text(g, "ERROR", 4.0f * k, 3.0f * k, g->pal32[63], 1, k);
  const char *p = msg + 6;
  while (*p && lines < 5) {
    char line[256]; int n = (int)strlen(p);
    if (n > maxc) { n = maxc; while (n > 0 && p[n] != ' ') n--; if (!n) n = maxc; }
    if (n > 255) n = 255;
    memcpy(line, p, (size_t)n); line[n] = 0;
    gpu_text(g, line, 4.0f * k, (float)y, g->pal32[63], 1, k);
    p += n; while (*p == ' ') p++;
    y += 7 * k; lines++;
  }
}
