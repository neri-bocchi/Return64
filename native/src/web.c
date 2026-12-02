/* Return64 Native - WebAssembly platform (Emscripten).
 *
 * It is the same console as r64n (official Lua 5.3, R64 CPU with its cycles, 16 MB of RAM, GPU and
 * synthesizer), built for the browser. Instead of SDL, the page web/native/index.html
 * provides the screen, keyboard, joysticks and audio, and calls these functions.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <emscripten.h>
#include "console.h"

static Cart cart;
static Console con;
static Audio audio;
static int have_cart, loaded, shown_error;
static char msg[1024];

static void web_print(void *u, const char *s) {
  (void)u;
  EM_ASM({ if (Module.onPrint) Module.onPrint(UTF8ToString($0)); }, s);
}
static void web_beep(void *u, float freq, float dur, int wave, float vol) { (void)u; audio_beep(&audio, freq, dur, wave, vol); }

static void web_sfx(void *u, const Sound *s, float vol, float speed, int loop, uint32_t id) { (void)u; audio_play(&audio, s, vol, speed, loop, id); }
static void web_sfxstop(void *u, uint32_t id) { (void)u; audio_stop(&audio, id); }

static void error_text(void) {
  if (con.err_line) snprintf(msg, sizeof msg, "Error at line %d: %s", con.err_line, con.errmsg);
  else snprintf(msg, sizeof msg, "Error: %s", con.errmsg);
}

static int ends_with(const char *s, const char *suf) { size_t a = strlen(s), b = strlen(suf); return a >= b && !strcmp(s + a - b, suf); }

/* Loads a cartridge (.r64) or a program (.lua) that the page left in the virtual file system.
 * save is the game's save file. Returns 0, or -1 on failure (message in r64w_message). */
EMSCRIPTEN_KEEPALIVE int r64w_load(const char *path, const char *save) {
  audio_stop(&audio, 0);   /* the samples of the playing sounds belong to the cartridge */
  if (loaded) { console_free(&con); loaded = 0; }
  if (have_cart) { cart_free(&cart); have_cart = 0; }
  msg[0] = 0; shown_error = 0;
  char err[700];
  int r = ends_with(path, ".lua") ? cart_from_source(&cart, path, NULL, err, sizeof err) : cart_load(&cart, path, err, sizeof err);
  if (r) { snprintf(msg, sizeof msg, "%s", err); return -1; }
  have_cart = 1;
  if (console_check_syntax(&cart, err, sizeof err)) { snprintf(msg, sizeof msg, "%s", err); return -1; }
  loaded = 1;
  int rc = console_init(&con, &cart, CPU_HZ, save);
  con.out = web_print; con.beep = web_beep; con.sfx = web_sfx; con.sfxstop = web_sfxstop; con.measured_fps = 60;
  if (rc) { error_text(); console_draw_error(&con); shown_error = 1; }
  return 0;
}

/* One frame: 1 new image, 0 the game continues in the next one (slowed down or booting), -1 error or no cartridge */
EMSCRIPTEN_KEEPALIVE int r64w_frame(void) {
  if (!loaded) return -1;
  int r = console_run_frame(&con);
  if (r < 0 && con.error && !shown_error) { error_text(); console_draw_error(&con); shown_error = 1; return 1; }
  return r;
}

EMSCRIPTEN_KEEPALIVE const char *r64w_message(void) { return msg; }
EMSCRIPTEN_KEEPALIVE const char *r64w_title(void) { return have_cart ? cart.title : ""; }
EMSCRIPTEN_KEEPALIVE uint32_t *r64w_fb(void) { return loaded ? con.gpu.fb : NULL; }
EMSCRIPTEN_KEEPALIVE int r64w_width(void) { return loaded ? con.gpu.w : SCREEN_W; }
EMSCRIPTEN_KEEPALIVE int r64w_height(void) { return loaded ? con.gpu.h : SCREEN_H; }
EMSCRIPTEN_KEEPALIVE int r64w_fps(void) { return have_cart ? cart.fps : FPS; }
EMSCRIPTEN_KEEPALIVE int r64w_cart_version(void) { return have_cart ? (cart.obj ? (cart.rgba ? 6 : 4) : (cart.rgba ? 5 : 3)) : 0; }

/* statistics: cycles of the last frame (and of the current frame if it slowed down), budget, memory */
EMSCRIPTEN_KEEPALIVE int r64w_cycles(void) { return loaded ? (int)(con.mid_frame ? con.frame_used : con.last_frame_used) : 0; }
EMSCRIPTEN_KEEPALIVE int r64w_budget(void) { return loaded ? (int)con.budget : 0; }
EMSCRIPTEN_KEEPALIVE int r64w_memory(void) { return loaded ? (int)con.mem_used : 0; }
EMSCRIPTEN_KEEPALIVE int r64w_vram(void) { return loaded ? (int)con.vram_used : 0; }
EMSCRIPTEN_KEEPALIVE int r64w_slow(void) { return loaded && (con.mid_frame || con.gpu_wait > 0); }
EMSCRIPTEN_KEEPALIVE int r64w_tris(void) { return loaded ? (int)con.last_frame_tris : 0; }
EMSCRIPTEN_KEEPALIVE int r64w_tris_budget(void) { return (int)GPU_TRIS_FRAME; }
EMSCRIPTEN_KEEPALIVE void r64w_set_fps(int f) { if (loaded) con.measured_fps = f; }

/* input: buttons of each player (bits like btn), keys by index, typed text and joysticks */
EMSCRIPTEN_KEEPALIVE void r64w_buttons(int player, int bits) { if (loaded && player >= 0 && player < 4) con.btn_in[player] = (uint32_t)bits; }
EMSCRIPTEN_KEEPALIVE void r64w_keys(uint32_t lo, uint32_t hi) { if (loaded) con.key_in = (uint64_t)lo | ((uint64_t)hi << 32); }
EMSCRIPTEN_KEEPALIVE void r64w_type(const char *s) { if (loaded) console_type(&con, s); }
EMSCRIPTEN_KEEPALIVE void r64w_pads(int n) { if (loaded) con.npads = n; }
EMSCRIPTEN_KEEPALIVE const char *r64w_key_name(int i) { const char *n = console_key_name(i); return n ? n : ""; }

/* sound: the browser asks for n mono float samples */
EMSCRIPTEN_KEEPALIVE void r64w_audio_rate(int rate) { audio_init(&audio, rate); }
EMSCRIPTEN_KEEPALIVE void r64w_audio(float *out, int n) { audio_mix(&audio, out, n); }
