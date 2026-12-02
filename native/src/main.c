/* Return64 Native - command line and platform (SDL2).
 *
 *   r64n build game.lua [-o game.r64] [--img folder] [--source]
 *                                    builds a v6 cartridge with R64 ASM (or v5 with the code, to edit it);
 *                                    v4/v3 if the source has "-- colors: palette" (the 64-color palette)
 *   r64n dump  game.r64|game.lua     disassembles the R64 ASM
 *   r64n run   game.r64|game.lua [--hz N] [--scale K] [--fullscreen] [--software] [--no-sound]   opens the console
 *              [--meters] [--strict]   (F3 shows or hides the CPU and GPU bars)
 *   r64n bench [a.lua b.lua ...] [--software] [--frames N] [--seconds S]
 *                                    measures whether the worst valid cartridges fit in a frame (the .lua files in bench/)
 *   r64n test  game.r64|game.lua [--frames N] [--press A,LEFT] [--press2 UP] [--keys a,space]
 *              [--type "text"] [--png shot.png] [--meters] [--hz N] [--strict]
 *
 * Building with -DNO_SDL gives a version without a window (build/test).
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <math.h>
#include <dirent.h>
#include <unistd.h>
#include <sys/utsname.h>
#include "console.h"
#include "r64asm.h"
#ifndef NO_SDL
#include <SDL.h>
#include "glr.h"

/* window with an OpenGL context: ES 2.0 on Linux (the board), 2.1 on macOS */
static SDL_Window *gl_window(const char *title, int w, int h, Uint32 flags, SDL_GLContext *ctx) {
#ifndef __APPLE__
  SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_ES);
  SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 2);
  SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 0);
#endif
  SDL_GL_SetAttribute(SDL_GL_DOUBLEBUFFER, 1);
  SDL_Window *win = SDL_CreateWindow(title, SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED, w, h, flags | SDL_WINDOW_OPENGL);
  if (!win) return NULL;
  *ctx = SDL_GL_CreateContext(win);
  if (!*ctx) { SDL_DestroyWindow(win); return NULL; }
  return win;
}
#endif

static void usage(void) {
  printf("Return64 Native v%s - R64 CPU at %u Hz (official Lua 5.3), 16 MB of RAM, GPU %dx%d\n\n"
         "Usage:\n"
         "  r64n build game.lua [-o game.r64] [--img folder] [--source]   builds the cartridge (R64 ASM)\n"
         "  r64n dump  game.r64|game.lua   shows the R64 ASM\n"
         "  r64n run   game.r64|game.lua [--hz N] [--scale K] [--fullscreen] [--software] [--no-sound]\n"
         "             [--meters] [--strict]   F3 shows the CPU and GPU bars\n"
         "  r64n test  game.r64|game.lua [--frames N] [--press A,LEFT] [--press2 UP] [--keys a,space]\n"
         "             [--type \"text\"] [--png shot.png] [--meters] [--hz N] [--strict]\n"
         "  r64n bench [a.lua ...] [--software] [--frames N] [--seconds S]   measures the console at its limit (bench/*.lua)\n\n"
         "The PNGs in the folder with the same name as the game (game/*.png) are included automatically.\n"
         "Cartridges carry R64 ASM, without the source code (they run here and in the web version).\n"
         "With --source a v5 cartridge with the code is built, which the web IDE can edit.\n"
         "Colors are 0xRRGGBBAA; a source with the line \"-- colors: palette\" uses the old 64-color palette (v4/v3).\n"
         "If a frame goes over the CPU or GPU budget the game slows down and a warning is printed;\n"
         "with --strict, instead, it is an error that reports the line (to test before publishing).\n", R64N_VERSION, CPU_HZ, SCREEN_W, SCREEN_H);
}

static const char *opt(int argc, char **argv, const char *name) {
  for (int i = 2; i < argc - 1; i++) if (!strcmp(argv[i], name)) return argv[i + 1];
  return NULL;
}
static int flag(int argc, char **argv, const char *name) { for (int i = 2; i < argc; i++) if (!strcmp(argv[i], name)) return 1; return 0; }
static int ends_with(const char *s, const char *suf) { size_t a = strlen(s), b = strlen(suf); return a >= b && !strcmp(s + a - b, suf); }

/* Loads a .r64 or builds the cartridge from a .lua */
static int load_any(const char *path, const char *img, Cart *c) {
  char err[700];
  int r = ends_with(path, ".r64") ? cart_load(c, path, err, sizeof err) : cart_from_source(c, path, img, err, sizeof err);
  if (!r && console_check_syntax(c, err, sizeof err)) { cart_free(c); r = -1; }
  if (r) fprintf(stderr, "%s\n", err);
  return r;
}
static uint32_t ips_opt(int argc, char **argv) {
  const char *s = opt(argc, argv, "--hz") ? opt(argc, argv, "--hz") : opt(argc, argv, "--ips");
  long v = s ? atol(s) : (long)CPU_HZ;
  return v < 60000 ? 60000 : (uint32_t)v;
}
static void out_stdout(void *u, const char *s) { (void)u; fputs(s, stdout); fflush(stdout); }
static void warn_stderr(void *u, const char *s) { (void)u; fputs(s, stderr); fflush(stderr); }
static uint32_t parse_buttons(const char *s) {
  static const char *N[] = {"LEFT", "RIGHT", "UP", "DOWN", "A", "B", "X", "Y", "START"};
  uint32_t bits = 0;
  if (!s) return 0;
  char buf[256]; snprintf(buf, sizeof buf, "%s", s);
  for (char *t = strtok(buf, ","); t; t = strtok(NULL, ",")) {
    for (char *p = t; *p; p++) if (*p >= 'a' && *p <= 'z') *p -= 32;
    for (int i = 0; i < 9; i++) if (!strcmp(t, N[i])) bits |= 1u << i;
  }
  return bits;
}
static void print_error(const Console *c) {
  if (c->err_line) fprintf(stderr, "Error at line %d: %s\n", c->err_line, c->errmsg);
  else fprintf(stderr, "Error: %s\n", c->errmsg);
}

static int cmd_test(int argc, char **argv) {
  Cart cart;
  if (load_any(argv[2], opt(argc, argv, "--img"), &cart)) return 1;
  int frames = opt(argc, argv, "--frames") ? atoi(opt(argc, argv, "--frames")) : 60;
  Console c;
  if (console_init(&c, &cart, ips_opt(argc, argv), NULL)) { print_error(&c); console_free(&c); cart_free(&cart); return 1; }
  c.out = out_stdout;
  c.warn = warn_stderr;
  c.strict = flag(argc, argv, "--strict");
  c.btn_in[0] = parse_buttons(opt(argc, argv, "--press"));
  c.btn_in[1] = parse_buttons(opt(argc, argv, "--press2"));
  if (opt(argc, argv, "--keys")) {          /* keys held down all the time: --keys a,space */
    char buf[256]; snprintf(buf, sizeof buf, "%s", opt(argc, argv, "--keys"));
    for (char *t = strtok(buf, ","); t; t = strtok(NULL, ",")) {
      int k = console_key_index(t);
      if (k < 0) { fprintf(stderr, "unknown key: %s\n", t); console_free(&c); cart_free(&cart); return 1; }
      c.key_in |= 1ull << k;
    }
  }
  const char *typed = opt(argc, argv, "--type");   /* text typed on the first frame */
  int gl = 0;
  (void)gl;
#ifndef NO_SDL
  /* --gpu: draws with the OpenGL renderer in a hidden window (to compare with the software renderer) */
  SDL_Window *glwin = NULL; SDL_GLContext glctx = NULL;
  if (flag(argc, argv, "--gpu")) {
    char gerr[600];
    if (SDL_Init(SDL_INIT_VIDEO) != 0 || !(glwin = gl_window("r64n", c.gpu.w, c.gpu.h, SDL_WINDOW_HIDDEN, &glctx))) {
      fprintf(stderr, "GPU: could not open OpenGL: %s\n", SDL_GetError()); console_free(&c); cart_free(&cart); return 1;
    }
    if (glr_attach(&c.gpu, gerr, sizeof gerr)) { fprintf(stderr, "GPU: %s\n", gerr); console_free(&c); cart_free(&cart); return 1; }
    fprintf(stderr, "GPU: %s\n", glr_info(&c.gpu));
    gl = 1;
  }
#endif
  c.measured_fps = 60;
  clock_t t0 = clock();
  uint64_t sum = 0; uint32_t worst = 0; int done = 0, slow = 0, steps = 0;
  long tris_sum = 0, tris_worst = 0;
  while (done < frames && steps < frames * 20 + 200) {
    if (typed && c.phase == 1 && !c.mid_frame) { console_type(&c, typed); typed = NULL; }
    int gw = c.gpu_wait;
    int r = console_run_frame(&c);
    steps++;
    if (r < 0) break;
    if (r == 0) { if (c.phase == 1 && (c.mid_frame || gw > 0)) slow++; continue; }
    tris_sum += c.last_frame_tris;
    if (c.last_frame_tris > tris_worst) tris_worst = c.last_frame_tris;
    done++;
#ifndef NO_SDL
    if (gl) glr_end_frame(&c.gpu);
#endif
    sum += c.last_frame_used;
    if (c.last_frame_used > worst) worst = c.last_frame_used;
  }
  double ms = (double)(clock() - t0) * 1000.0 / CLOCKS_PER_SEC;
  if (c.error) console_draw_error(&c);
  const char *png = opt(argc, argv, "--png");
#ifndef NO_SDL
  if (gl) {
    if (c.error) glr_end_frame(&c.gpu);
    if (png) {
      uint32_t *img = malloc((size_t)c.gpu.w * c.gpu.h * 4);
      glr_read(&c.gpu, img);
      png_write(png, c.gpu.w, c.gpu.h, (const uint8_t *)img);
      free(img);
      png = NULL;
    }
  }
#endif
  if (png && !c.error && flag(argc, argv, "--meters")) console_draw_meters(&c);
  if (png) png_write(png, c.gpu.w, c.gpu.h, (const uint8_t *)c.gpu.fb);
  int rc = 0;
  if (c.error) { print_error(&c); rc = 2; }
  else if (!done && frames > 0) { fprintf(stderr, "WARNING  \"%s\": no frame finished (infinite loop? the CPU stayed at 100%%)\n", cart.title); rc = 3; }
  else {
    double avg = done ? (double)sum / done : 0;
    fprintf(stderr, "OK  \"%s\"  %dx%d  %d frames  CPU %.1f%% average, %.1f%% worst (%u of %u cycles)  GPU %.1f%% average, %.1f%% worst (%ld of %u triangles)  RAM %.1f MB  VRAM %.1f MB%s  |  %.2f ms/frame\n",
            cart.title, c.gpu.w, c.gpu.h, done, 100.0 * avg / c.budget, 100.0 * worst / c.budget, worst, c.budget,
            done ? 100.0 * tris_sum / done / GPU_TRIS_FRAME : 0, 100.0 * tris_worst / GPU_TRIS_FRAME, tris_worst, GPU_TRIS_FRAME,
            c.mem_used / 1048576.0, c.vram_used / 1048576.0, slow ? "  [there were slow frames]" : "", done ? ms / done : 0);
  }
#ifndef NO_SDL
  if (gl) { glr_detach(&c.gpu); SDL_GL_DeleteContext(glctx); SDL_DestroyWindow(glwin); SDL_Quit(); }
#endif
  console_free(&c);
  cart_free(&cart);
  return rc;
}

/* ================= r64n bench =================
 * Runs synthetic cartridges (the .lua files in bench/) that push the console to its limit and measures the REAL
 * time each frame takes on this machine. The spec rule: the reference board must run any valid cartridge
 * at 60 fps, that is, in less than 16.7 ms per frame.
 *
 * Each cartridge reads the global BENCH (how much load to generate). First it is calibrated: BENCH goes up until
 * the frame uses ~97 % of what the spec allows (the CPU cycles or the GPU triangles, whichever comes first).
 * Then it is measured with that BENCH fixed.
 *
 * Times: "emulate" is console_run_frame (the Lua, the 2D software drawing and the OpenGL commands; with
 * --software also the 3D). "GPU" is compositing the 2D and waiting for the GPU to finish (glFinish). */
static double now_ms(void) {
  struct timespec ts; clock_gettime(CLOCK_MONOTONIC, &ts);
  return ts.tv_sec * 1000.0 + ts.tv_nsec / 1e6;
}
static int cmp_dbl(const void *a, const void *b) { double x = *(const double *)a, y = *(const double *)b; return x < y ? -1 : x > y; }

static char bench_renderer[200];
typedef struct { char name[64]; int ok; double bench, cpu, tris, emu, gpu, tot, p95, worst; int frames, slow, capped; char err[300]; } BenchRes;

static void bench_one(const char *path, int gl, int max_frames, double max_secs, BenchRes *res) {
  memset(res, 0, sizeof *res);
  const char *base = strrchr(path, '/'); base = base ? base + 1 : path;
  snprintf(res->name, sizeof res->name, "%s", base);
  char *dot = strrchr(res->name, '.'); if (dot) *dot = 0;
  Cart cart; char err[700];
  if (cart_from_source(&cart, path, NULL, err, sizeof err) || console_check_syntax(&cart, err, sizeof err)) {
    snprintf(res->err, sizeof res->err, "%s", err); return;
  }
  Console c;
  if (console_init(&c, &cart, CPU_HZ, NULL)) { snprintf(res->err, sizeof res->err, "%s", c.errmsg); console_free(&c); cart_free(&cart); return; }
  c.measured_fps = 60;
#ifndef NO_SDL
  if (gl && glr_attach(&c.gpu, err, sizeof err)) { snprintf(res->err, sizeof res->err, "OpenGL: %s", err); console_free(&c); cart_free(&cart); return; }
  if (gl) snprintf(bench_renderer, sizeof bench_renderer, "%s", glr_info(&c.gpu));
#endif
  /* a whole frame (even if the virtual CPU or GPU split it into several steps) */
  #define BENCH_FRAME(r) do { int _s = 0; do { r = console_run_frame(&c); } while (r == 0 && ++_s < 64); } while (0)
  double k = 1;
  console_set_number(&c, "BENCH", k);
  int r = 0;
  BENCH_FRAME(r);                                   /* boot: the main code and init() */
  int cpu_only = console_get_number(&c, "BENCH_CPU") != 0;   /* the cartridge asks to calibrate with the cycles only */
  /* calibration: BENCH grows (up to x4 per frame) or shrinks to ~97 % of the budget */
  double t_cal = now_ms();
  for (int i = 0; i < 40 && r >= 0 && now_ms() - t_cal < max_secs * 1000; i++) {
    console_set_number(&c, "BENCH", floor(k));
    double tf = now_ms();
    BENCH_FRAME(r);
#ifndef NO_SDL
    if (gl) { glr_end_frame(&c.gpu); glr_finish(&c.gpu); }
#endif
    if (r < 0) break;
    tf = now_ms() - tf;
    double u = (double)c.last_frame_used / c.budget, t = (double)c.last_frame_tris / GPU_TRIS_FRAME;
    if (t > u && !cpu_only) u = t;
    if (u <= 0) u = 0.001;
    double f = 0.97 / u;
    if (f > 4) f = 4;
    if (i > 10 && f > 1.5) f = 1.5;                  /* at the end, small steps */
    /* a frame 10 times the allowed time already says it does not fit: no need to keep going up */
    if (i >= 3 && tf > 10 * 1000.0 / FPS && f > 1) { res->capped = 1; break; }
    k = k * f; if (k < 1) k = 1;
  }
  k = floor(k);
  console_set_number(&c, "BENCH", k);
  res->bench = k;
  /* measurement */
  double *tt = malloc(sizeof(double) * (size_t)max_frames);
  double emu = 0, gpu = 0, cpu = 0, tris = 0, t_start = now_ms();
  int n = 0;
  while (n < max_frames && r >= 0 && now_ms() - t_start < max_secs * 1000) {
    double t0 = now_ms();
    int s = 0;
    do { r = console_run_frame(&c); } while (r == 0 && ++s < 64);
    if (s > 0 && c.phase == 1) res->slow++;
    double t1 = now_ms();
#ifndef NO_SDL
    if (gl) { glr_end_frame(&c.gpu); glr_finish(&c.gpu); }
#endif
    double t2 = now_ms();
    if (r < 0) break;
    emu += t1 - t0; gpu += t2 - t1; tt[n++] = t2 - t0;
    cpu += (double)c.last_frame_used / c.budget; tris += (double)c.last_frame_tris / GPU_TRIS_FRAME;
  }
  if (c.error) snprintf(res->err, sizeof res->err, "line %d: %s", c.err_line, c.errmsg);
  else if (n) {
    res->ok = 1; res->frames = n;
    res->emu = emu / n; res->gpu = gpu / n; res->tot = res->emu + res->gpu;
    res->cpu = 100 * cpu / n; res->tris = 100 * tris / n;
    qsort(tt, (size_t)n, sizeof(double), cmp_dbl);
    res->p95 = tt[(int)(n * 0.95) < n ? (int)(n * 0.95) : n - 1]; res->worst = tt[n - 1];
  }
  free(tt);
#ifndef NO_SDL
  if (gl) glr_detach(&c.gpu);
#endif
  console_free(&c);
  cart_free(&cart);
}

static int cmd_bench(int argc, char **argv) {
  int max_frames = opt(argc, argv, "--frames") ? atoi(opt(argc, argv, "--frames")) : 300;
  double max_secs = opt(argc, argv, "--seconds") ? atof(opt(argc, argv, "--seconds")) : 5;
  if (max_frames < 1) max_frames = 1;
  /* which cartridges: the .lua files given, or all the ones in the bench/ folder (here or next to the executable) */
  char *list[128]; int nl = 0;
  for (int i = 2; i < argc && nl < 128; i++) {
    if (argv[i][0] == '-' && argv[i][1] == '-') { if (strcmp(argv[i], "--software") && strcmp(argv[i], "--no-gpu")) i++; continue; }
    if (ends_with(argv[i], ".lua")) list[nl++] = strdup(argv[i]);
  }
  if (!nl) {
    char dir[1024] = "bench";
    DIR *d = opendir(dir);
    if (!d) { snprintf(dir, sizeof dir, "%s", argv[0]); char *sl = strrchr(dir, '/'); if (sl) strcpy(sl + 1, "bench"); else strcpy(dir, "bench"); d = opendir(dir); }
    if (!d) { fprintf(stderr, "could not find the bench/ folder (pass the cartridges: r64n bench a.lua b.lua)\n"); return 1; }
    struct dirent *e;
    while ((e = readdir(d)) && nl < 128) if (ends_with(e->d_name, ".lua")) {
      char p[1300]; snprintf(p, sizeof p, "%s/%s", dir, e->d_name); list[nl++] = strdup(p);
    }
    closedir(d);
    for (int i = 0; i < nl; i++) for (int j = i + 1; j < nl; j++) if (strcmp(list[i], list[j]) > 0) { char *t = list[i]; list[i] = list[j]; list[j] = t; }
  }
  int gl = 0;
  const char *renderer = "software";
#ifndef NO_SDL
  SDL_Window *win = NULL; SDL_GLContext ctx = NULL;
  if (!flag(argc, argv, "--software")) {
    if (SDL_Init(SDL_INIT_VIDEO) == 0 && (win = gl_window("r64n bench", SCREEN_W, SCREEN_H, SDL_WINDOW_HIDDEN, &ctx))) {
      SDL_GL_SetSwapInterval(0);
      gl = 1;
    } else fprintf(stderr, "OpenGL not available (%s): measuring the software renderer\n", SDL_GetError());
  }
#endif
  struct utsname un; uname(&un);
  long ncpu = sysconf(_SC_NPROCESSORS_ONLN);
  printf("Return64 bench - %s %s, %ld cores - R64 CPU at %u Hz (%u cycles per frame), GPU %u triangles per frame\n",
         un.sysname, un.machine, ncpu, CPU_HZ, CPU_HZ / FPS, GPU_TRIS_FRAME);
  BenchRes res[128];
  int ok_all = 1;
  for (int i = 0; i < nl; i++) {
    fprintf(stderr, "  measuring %s...\n", list[i]);
    bench_one(list[i], gl, max_frames, max_secs, &res[i]);
  }
  if (gl && bench_renderer[0]) renderer = bench_renderer;
  printf("Renderer: %s%s\n\n", gl ? "OpenGL - " : "", renderer);
  printf("%-18s %-24s %8s %7s %8s %8s %8s  %s\n", "scenario", "load (of the spec)", "emulate", "GPU", "total", "p95", "worst", "verdict (16.7 ms per frame)");
  const double FRAME = 1000.0 / FPS;
  for (int i = 0; i < nl; i++) {
    BenchRes *b = &res[i];
    if (!b->ok) { printf("%-18s ERROR: %s\n", b->name, b->err); ok_all = 0; continue; }
    char load[64]; snprintf(load, sizeof load, "CPU %3.0f%% GPU %3.0f%%", b->cpu, b->tris);
    const char *v = b->p95 < FRAME * 0.75 ? "OK" : b->p95 < FRAME ? "TIGHT" : "TOO SLOW";
    if (b->p95 >= FRAME) ok_all = 0;
    printf("%-18s %-24s %8.2f %7.2f %8.2f %8.2f %8.2f  %-8s %4.0f%% of the frame%s%s\n", b->name, load, b->emu, b->gpu, b->tot, b->p95, b->worst, v,
           100 * b->p95 / FRAME, b->worst >= FRAME && b->p95 < FRAME ? "  [some frame went over]" : "", b->capped ? "  [did not reach the limit: it already took 10 frames]" : b->slow ? "  [the console split frames]" : "");
  }
  printf("\nTimes in ms per frame (%d frames or %.0f s per scenario). \"emulate\": Lua + 2D + drawing commands; \"GPU\": waiting for the GPU.\n"
         "The verdict uses p95 (95 %% of the frames take less): OK below 12.5 ms, TIGHT up to 16.7 ms.\n", max_frames, max_secs);
  for (int i = 0; i < nl; i++) free(list[i]);
#ifndef NO_SDL
  if (gl) { SDL_GL_DeleteContext(ctx); SDL_DestroyWindow(win); SDL_Quit(); }
#endif
  return ok_all ? 0 : 4;
}

#ifndef NO_SDL
static void save_path_for(const char *game, char *out, size_t n) {
  snprintf(out, n, "%s", game);
  char *dot = strrchr(out, '.');
  if (dot) *dot = 0;
  strncat(out, ".sav", n - strlen(out) - 1);
}
typedef struct { SDL_AudioDeviceID dev; Audio audio; } Plat;
static void sdl_beep(void *u, float freq, float dur, int wave, float vol) {
  Plat *p = u;
  if (!p->dev) return;
  SDL_LockAudioDevice(p->dev);
  audio_beep(&p->audio, freq, dur, wave, vol);
  SDL_UnlockAudioDevice(p->dev);
}
static void sdl_sfx(void *u, const Sound *snd, float vol, float speed, int loop, uint32_t id) {
  Plat *p = u;
  if (!p->dev) return;
  SDL_LockAudioDevice(p->dev);
  audio_play(&p->audio, snd, vol, speed, loop, id);
  SDL_UnlockAudioDevice(p->dev);
}
static void sdl_sfxstop(void *u, uint32_t id) {
  Plat *p = u;
  if (!p->dev) return;
  SDL_LockAudioDevice(p->dev);
  audio_stop(&p->audio, id);
  SDL_UnlockAudioDevice(p->dev);
}
static void sdl_audio_cb(void *u, Uint8 *stream, int len) { Plat *p = u; audio_mix(&p->audio, (float *)stream, len / (int)sizeof(float)); }
static int key_button(SDL_Keycode k) {
  switch (k) {
    case SDLK_LEFT: case SDLK_a: return 0;
    case SDLK_RIGHT: case SDLK_d: return 1;
    case SDLK_UP: case SDLK_w: return 2;
    case SDLK_DOWN: case SDLK_s: return 3;
    case SDLK_z: case SDLK_j: case SDLK_SPACE: return 4;
    case SDLK_x: case SDLK_k: return 5;
    case SDLK_c: case SDLK_u: return 6;
    case SDLK_v: case SDLK_i: return 7;
    case SDLK_RETURN: case SDLK_p: return 8;
  }
  return -1;
}
static int pad_button(int b) {
  switch (b) {
    case SDL_CONTROLLER_BUTTON_DPAD_LEFT: return 0;
    case SDL_CONTROLLER_BUTTON_DPAD_RIGHT: return 1;
    case SDL_CONTROLLER_BUTTON_DPAD_UP: return 2;
    case SDL_CONTROLLER_BUTTON_DPAD_DOWN: return 3;
    case SDL_CONTROLLER_BUTTON_A: return 4;
    case SDL_CONTROLLER_BUTTON_B: return 5;
    case SDL_CONTROLLER_BUTTON_X: return 6;
    case SDL_CONTROLLER_BUTTON_Y: return 7;
    case SDL_CONTROLLER_BUTTON_START: return 8;
  }
  return -1;
}

/* console key index for an SDL key (-1 if it has none) */
static int sdl_key(SDL_Keycode k) {
  char n[8];
  if ((k >= 'a' && k <= 'z') || (k >= '0' && k <= '9') || k == ',' || k == '.' || k == '-') { n[0] = (char)k; n[1] = 0; return console_key_index(n); }
  if (k >= SDLK_F1 && k <= SDLK_F12) { snprintf(n, sizeof n, "f%d", (int)(k - SDLK_F1) + 1); return console_key_index(n); }
  switch (k) {
    case SDLK_SPACE: return console_key_index("space");
    case SDLK_RETURN: case SDLK_KP_ENTER: return console_key_index("enter");
    case SDLK_TAB: return console_key_index("tab");
    case SDLK_BACKSPACE: return console_key_index("backspace");
    case SDLK_DELETE: return console_key_index("delete");
    case SDLK_ESCAPE: return console_key_index("escape");
    case SDLK_UP: return console_key_index("up");
    case SDLK_DOWN: return console_key_index("down");
    case SDLK_LEFT: return console_key_index("left");
    case SDLK_RIGHT: return console_key_index("right");
    case SDLK_LSHIFT: case SDLK_RSHIFT: return console_key_index("shift");
    case SDLK_LCTRL: case SDLK_RCTRL: return console_key_index("ctrl");
    case SDLK_LALT: case SDLK_RALT: return console_key_index("alt");
  }
  return -1;
}
/* joysticks: each one takes the first free player (1 to 4) */
typedef struct { SDL_GameController *gc; SDL_JoystickID id; uint32_t bits, axis; } PadSlot;
static int pad_slot(PadSlot *s, SDL_JoystickID id) { for (int i = 0; i < 4; i++) if (s[i].gc && s[i].id == id) return i; return -1; }

static int cmd_run(int argc, char **argv) {
  Cart cart;
  if (load_any(argv[2], opt(argc, argv, "--img"), &cart)) return 1;
  int scale = opt(argc, argv, "--scale") ? atoi(opt(argc, argv, "--scale")) : 2;
  if (scale < 1) scale = 1;
  int full = flag(argc, argv, "--fullscreen");
  char sav[1024]; save_path_for(argv[2], sav, sizeof sav);
  Console c;
  if (console_init(&c, &cart, ips_opt(argc, argv), sav)) { print_error(&c); console_free(&c); cart_free(&cart); return 1; }
  c.out = out_stdout;
  c.warn = warn_stderr;
  c.strict = flag(argc, argv, "--strict");
  int meters = flag(argc, argv, "--meters");
  const int W = c.gpu.w, H = c.gpu.h;

  if (SDL_Init(SDL_INIT_VIDEO | SDL_INIT_AUDIO | SDL_INIT_GAMECONTROLLER) != 0) { fprintf(stderr, "SDL: %s\n", SDL_GetError()); return 1; }
  SDL_SetHint(SDL_HINT_RENDER_SCALE_QUALITY, "0");
  Uint32 wflags = SDL_WINDOW_RESIZABLE | SDL_WINDOW_ALLOW_HIGHDPI | (full ? SDL_WINDOW_FULLSCREEN_DESKTOP : 0);
  /* renderer: OpenGL (the board's GPU) unless --software; if OpenGL does not work, software is used */
  SDL_Window *win = NULL; SDL_GLContext glctx = NULL; SDL_Renderer *ren = NULL; SDL_Texture *tex = NULL;
  int gl = 0;
  if (!flag(argc, argv, "--software")) {
    char gerr[600] = "";
    win = gl_window(cart.title, W * scale, H * scale, wflags, &glctx);
    if (win && glr_attach(&c.gpu, gerr, sizeof gerr) == 0) {
      gl = 1;
      SDL_GL_SetSwapInterval(1);
      printf("Renderer: OpenGL - %s\n", glr_info(&c.gpu)); fflush(stdout);
    } else {
      fprintf(stderr, "OpenGL not available (%s): drawing in software\n", win ? gerr : SDL_GetError());
      if (win) { SDL_GL_DeleteContext(glctx); SDL_DestroyWindow(win); win = NULL; }
    }
  }
  if (!gl) {
    win = SDL_CreateWindow(cart.title, SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED, W * scale, H * scale, wflags);
    if (!win) { fprintf(stderr, "SDL: %s\n", SDL_GetError()); return 1; }
    ren = SDL_CreateRenderer(win, -1, SDL_RENDERER_ACCELERATED | SDL_RENDERER_PRESENTVSYNC);
    if (!ren) ren = SDL_CreateRenderer(win, -1, SDL_RENDERER_SOFTWARE);
    SDL_RenderSetLogicalSize(ren, W, H);
    tex = SDL_CreateTexture(ren, SDL_PIXELFORMAT_ABGR8888, SDL_TEXTUREACCESS_STREAMING, W, H);
    printf("Renderer: software\n"); fflush(stdout);
  }
  if (full) SDL_ShowCursor(SDL_DISABLE);

  Plat plat = {0};
  SDL_AudioSpec want = {0}, have;
  want.freq = 44100; want.format = AUDIO_F32SYS; want.channels = 1; want.samples = 1024; want.callback = sdl_audio_cb; want.userdata = &plat;
  audio_init(&plat.audio, 44100);
  plat.dev = flag(argc, argv, "--no-sound") ? 0 : SDL_OpenAudioDevice(NULL, 0, &want, &have, 0);
  if (plat.dev) { plat.audio.rate = have.freq; SDL_PauseAudioDevice(plat.dev, 0); }
  c.user = &plat; c.beep = sdl_beep; c.sfx = sdl_sfx; c.sfxstop = sdl_sfxstop;
  SDL_StartTextInput();

  uint32_t keys = 0;
  PadSlot pads[4];
  memset(pads, 0, sizeof pads);
  Uint64 freq = SDL_GetPerformanceFrequency(), next = SDL_GetPerformanceCounter(), stat_t = next;
  int frames = 0, running = 1, shown_error = 0;
  uint64_t used = 0;
  while (running) {
    SDL_Event e;
    while (SDL_PollEvent(&e)) {
      if (e.type == SDL_QUIT) running = 0;
      else if (e.type == SDL_KEYDOWN || e.type == SDL_KEYUP) {
        if (e.key.keysym.sym == SDLK_ESCAPE) running = 0;
        if (e.key.keysym.sym == SDLK_F11 && e.type == SDL_KEYDOWN) { full = !full; SDL_SetWindowFullscreen(win, full ? SDL_WINDOW_FULLSCREEN_DESKTOP : 0); }
        if (e.key.keysym.sym == SDLK_F3 && e.type == SDL_KEYDOWN) meters = !meters;
        int b = key_button(e.key.keysym.sym);
        if (b >= 0) { if (e.type == SDL_KEYDOWN) keys |= 1u << b; else keys &= ~(1u << b); }
        int k = sdl_key(e.key.keysym.sym);
        if (k >= 0) { if (e.type == SDL_KEYDOWN) c.key_in |= 1ull << k; else c.key_in &= ~(1ull << k); }
      } else if (e.type == SDL_TEXTINPUT) console_type(&c, e.text.text);
      else if (e.type == SDL_CONTROLLERBUTTONDOWN || e.type == SDL_CONTROLLERBUTTONUP) {
        int p = pad_slot(pads, e.cbutton.which), b = pad_button(e.cbutton.button);
        if (p >= 0 && b >= 0) { if (e.type == SDL_CONTROLLERBUTTONDOWN) pads[p].bits |= 1u << b; else pads[p].bits &= ~(1u << b); }
      } else if (e.type == SDL_CONTROLLERAXISMOTION) {      /* left stick = d-pad */
        int p = pad_slot(pads, e.caxis.which), v = e.caxis.value;
        if (p >= 0 && e.caxis.axis == SDL_CONTROLLER_AXIS_LEFTX) pads[p].axis = (pads[p].axis & ~3u) | (v < -16000 ? 1u : 0) | (v > 16000 ? 2u : 0);
        if (p >= 0 && e.caxis.axis == SDL_CONTROLLER_AXIS_LEFTY) pads[p].axis = (pads[p].axis & ~12u) | (v < -16000 ? 4u : 0) | (v > 16000 ? 8u : 0);
      } else if (e.type == SDL_CONTROLLERDEVICEADDED) {
        SDL_GameController *gc = SDL_GameControllerOpen(e.cdevice.which);
        SDL_JoystickID id = gc ? SDL_JoystickInstanceID(SDL_GameControllerGetJoystick(gc)) : -1;
        int p = -1;
        for (int i = 0; i < 4 && gc; i++) if (!pads[i].gc) { p = i; break; }
        if (gc && (pad_slot(pads, id) >= 0 || p < 0)) SDL_GameControllerClose(gc);   /* duplicate or there are already 4 */
        else if (gc) { pads[p].gc = gc; pads[p].id = id; pads[p].bits = pads[p].axis = 0; }
      } else if (e.type == SDL_CONTROLLERDEVICEREMOVED) {
        int p = pad_slot(pads, e.cdevice.which);
        if (p >= 0) { SDL_GameControllerClose(pads[p].gc); memset(&pads[p], 0, sizeof pads[p]); }
      }
    }
    c.npads = 0;
    for (int p = 0; p < 4; p++) { c.btn_in[p] = pads[p].bits | pads[p].axis; if (pads[p].gc) c.npads++; }
    c.btn_in[0] |= keys;                                     /* the keyboard is player 1 */
    uint32_t before = c.mid_frame ? c.frame_used : 0;
    int r = console_run_frame(&c);
    used += r == 1 ? c.last_frame_used - before : c.frame_used - before;
    if (r == 1 || (r < 0 && c.error && !shown_error)) {
      if (r < 0) { console_draw_error(&c); shown_error = 1; print_error(&c); }
      else if (meters) console_draw_meters(&c);
      if (gl) glr_end_frame(&c.gpu);
      else SDL_UpdateTexture(tex, NULL, c.gpu.fb, W * 4);
      if (r == 1) frames++;
    }
    if (gl) {
      int dw, dh; SDL_GL_GetDrawableSize(win, &dw, &dh);
      glr_present(&c.gpu, dw, dh);
      SDL_GL_SwapWindow(win);
    } else {
      SDL_RenderClear(ren);
      SDL_RenderCopy(ren, tex, NULL, NULL);
      SDL_RenderPresent(ren);
    }
    next += freq / FPS;
    Uint64 now = SDL_GetPerformanceCounter();
    if (now < next) SDL_Delay((Uint32)((next - now) * 1000 / freq));
    else if (now - next > freq / 4) next = now;
    if (now - stat_t >= freq) {
      double secs = (double)(now - stat_t) / freq;
      char title[200];
      snprintf(title, sizeof title, "%s - %d fps - CPU %.0f%% - GPU %.0f%% - RAM %.1f MB - VRAM %.1f MB", cart.title, frames, 100.0 * used / (secs * c.ips), 100.0 * c.last_frame_tris / GPU_TRIS_FRAME, c.mem_used / 1048576.0, c.vram_used / 1048576.0);
      SDL_SetWindowTitle(win, title);
      c.measured_fps = frames;
      frames = 0; stat_t = now; used = 0;
    }
  }
  if (plat.dev) SDL_CloseAudioDevice(plat.dev);
  if (gl) { glr_detach(&c.gpu); SDL_GL_DeleteContext(glctx); }
  else { SDL_DestroyTexture(tex); SDL_DestroyRenderer(ren); }
  SDL_DestroyWindow(win);
  SDL_Quit();
  console_free(&c);
  cart_free(&cart);
  return 0;
}
#endif

/* Translates the cartridge code to R64 ASM and checks that the console accepts it */
static int to_r64(Cart *cart, R64Prog **out) {
  char err[700];
  if (r64_compile(cart->src, cart->srclen, out, err, sizeof err)) { fprintf(stderr, "%s\n", err); return -1; }
  uint8_t *chunk; size_t n;
  if (r64_to_lua(*out, &chunk, &n, NULL, err, sizeof err)) { fprintf(stderr, "internal error in the R64 translator: %s\n", err); r64_free(*out); return -1; }
  free(chunk);
  return 0;
}

static int cmd_build(int argc, char **argv) {
  Cart cart;
  if (load_any(argv[2], opt(argc, argv, "--img"), &cart)) return 1;
  if (cart.obj) { fprintf(stderr, "%s is already an R64 cartridge: no need to build it\n", argv[2]); cart_free(&cart); return 1; }
  char outp[1024], err[300], info[120] = "";
  if (opt(argc, argv, "-o")) snprintf(outp, sizeof outp, "%s", opt(argc, argv, "-o"));
  else { snprintf(outp, sizeof outp, "%s", argv[2]); char *dot = strrchr(outp, '.'); if (dot) *dot = 0; strncat(outp, ".r64", sizeof outp - strlen(outp) - 1); }
  if (!flag(argc, argv, "--source")) {
    R64Prog *p;
    if (to_r64(&cart, &p)) { cart_free(&cart); return 1; }
    int nf, ni; r64_info(p, &nf, &ni);
    if (r64_save(p, &cart.obj, &cart.objlen)) { fprintf(stderr, "out of memory\n"); r64_free(p); cart_free(&cart); return 1; }
    r64_free(p);
    snprintf(info, sizeof info, "v%d, R64 ASM: %d functions, %d instructions, %zu bytes", cart.rgba ? 6 : 4, nf, ni, cart.objlen);
  } else snprintf(info, sizeof info, "v%d with the source code, %zu bytes", cart.rgba ? 5 : 3, cart.srclen);
  if (cart_save(&cart, outp, err, sizeof err)) { fprintf(stderr, "%s\n", err); cart_free(&cart); return 1; }
  printf("OK  %s  \"%s\"  %dx%d at %d fps, %s, %d images, %d sounds, %s colors\n", outp, cart.title, cart.w, cart.h, cart.fps, info, cart.nimages, cart.nsounds,
         cart.rgba ? "RGBA" : "palette");
  FILE *rf = fopen(outp, "rb");
  if (rf) {
    fseek(rf, 0, SEEK_END); long size = ftell(rf); fclose(rf);
    if (size > (long)ROM_MAX_BYTES) {
      fprintf(stderr, "the ROM is %.1f MB, over the limit of %u MB: it would not load\n", size / 1048576.0, ROM_MAX_BYTES >> 20);
      remove(outp); cart_free(&cart); return 1;
    }
  }
  cart_free(&cart);
  return 0;
}

static int cmd_dump(int argc, char **argv) {
  Cart cart;
  if (load_any(argv[2], opt(argc, argv, "--img"), &cart)) return 1;
  R64Prog *p;
  char err[700];
  int rc = cart.obj ? r64_load(cart.obj, cart.objlen, &p, err, sizeof err) : r64_compile(cart.src, cart.srclen, &p, err, sizeof err);
  if (rc) { fprintf(stderr, "%s\n", err); cart_free(&cart); return 1; }
  printf("; \"%s\"%s%s\n", cart.title, cart.author[0] ? " by " : "", cart.author);
  r64_dump(p, stdout);
  r64_free(p);
  cart_free(&cart);
  return 0;
}

int main(int argc, char **argv) {
  if (argc < 3) { usage(); return argc < 2 ? 0 : 1; }
  const char *cmd = argv[1];
  if (!strcmp(cmd, "build")) return cmd_build(argc, argv);
  if (!strcmp(cmd, "dump")) return cmd_dump(argc, argv);
  if (!strcmp(cmd, "test")) return cmd_test(argc, argv);
  if (!strcmp(cmd, "bench")) return cmd_bench(argc, argv);
  if (!strcmp(cmd, "run")) {
#ifdef NO_SDL
    fprintf(stderr, "this version was built without SDL: use 'test' or build with 'make'\n");
    return 1;
#else
    return cmd_run(argc, argv);
#endif
  }
  usage();
  return 1;
}
