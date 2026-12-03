/* Return64 Native - the console: Lua 5.3 + GPU + audio + input. It does not depend on the operating system. */
#ifndef CONSOLE_H
#define CONSOLE_H
#include "r64n.h"
#include "gpu.h"

#define VOICES 8
/* A voice plays a tone (beep/note) or, if pcm is set, a recorded sound (sfx) */
typedef struct {
  float freq, phase, vol; int left, wave; uint32_t noise; float noiseval;
  const int16_t *pcm; uint32_t len; double pos, step; int loop; uint32_t id;   /* sfx: samples, position, handle */
} Voice;
typedef struct { Voice v[VOICES]; int rate; } Audio;
void audio_init(Audio *a, int rate);
void audio_beep(Audio *a, float freq, float dur, int wave, float vol);
/* Plays a recorded sound: speed 1 = normal, loop repeats it until audio_stop. id = the sfx handle */
void audio_play(Audio *a, const Sound *s, float vol, float speed, int loop, uint32_t id);
void audio_stop(Audio *a, uint32_t id);    /* stops that sfx; 0 = all of them */
void audio_mix(Audio *a, float *out, int n);

typedef struct lua_State lua_State;
typedef struct { float *t, *uv, *sn; uint32_t *cols; uint8_t *light, *anim; int n, img; } UserMesh;   /* cols: pixel per triangle; img: own texture (glModel), 0 = none; sn: smooth normals (glSmooth); light: vertex light (9 bytes per triangle, see gpu_draw_lit); anim: its animated part (the same) or NULL */

typedef struct Console {
  Cart *cart;
  lua_State *L, *co;            /* main state and the thread the game runs in */
  int ref_boot, ref_frame, ref_co, ref_saves;
  int phase;                    /* 0 boot (main code + init), 1 frames */
  size_t mem_used, mem_limit;
  size_t vram_used;             /* images + meshes, up to VRAM_LIMIT */
  uint32_t ips, budget;         /* R64 CPU cycles per second and per frame */
  int64_t left;                 /* cycles left in this frame */
  void *costs, *cmap; unsigned cmap_mask;               /* cycles of each program instruction */
  const void *last_p; const uint16_t *last_c; int last_n;
  const uint16_t *last_len; const uint32_t *last_run;    /* runs: length and cost from each instruction */
  int hook_n; int charged;                                            /* every how many instructions Lua calls the hook */
  int bios_cyc[96], bios_kind[96];                      /* cost of each BIOS service */
  uint32_t frame_used, last_frame_used;
  int mid_frame;                /* the previous frame ran out of instructions and continues */
  long last_frame_tris;         /* triangles the last frame sent to the virtual GPU */
  int gpu_wait;                 /* frames the virtual GPU stays busy (it went over GPU_TRIS_FRAME) */
  uint32_t frame;
  int measured_fps;
  int error, err_line; char errmsg[600];
  uint32_t btn_in[4], btn_cur[4], btn_prev[4];   /* buttons of the 4 players (the keyboard adds to player 1) */
  int npads;                                      /* connected joysticks */
  uint64_t key_in, key_cur, key_prev;             /* keys, by console_key_name index */
  char text_in[256], text_cur[256];               /* typed text (UTF-8) */
  Gpu gpu;
  uint32_t *vram;                /* the images, as pixels */
  GpuImage sprites[256]; uint32_t *sprite_px[256]; uint8_t *sprite_idx[256];
  UserMesh meshes[MAX_MESHES]; int nmeshes;
  char save_path[1024];
  void *user;
  void (*out)(void *user, const char *s);
  void (*beep)(void *user, float freq, float dur, int wave, float vol);
  void (*sfx)(void *user, const Sound *s, float vol, float speed, int loop, uint32_t id);   /* recorded sounds */
  void (*sfxstop)(void *user, uint32_t id);
  uint32_t sfx_id;               /* last sfx handle */
  /* budget control: warnings (at most one per second) and strict mode (going over is an error) */
  void (*warn)(void *user, const char *s);
  int strict;
  uint32_t warn_frame; int warned;
} Console;

/* Sets up the console with a cartridge. Returns 0 or -1 (with c->errmsg). */
int console_init(Console *c, Cart *cart, uint32_t hz, const char *save_path);
void console_free(Console *c);
/* Runs until a frame ends (update + draw) or the frame's cycles run out.
 * Returns 1 if there is a new image, 0 if the frame continues in the next one (slow game or booting), -1 on error. */
int console_run_frame(Console *c);
void console_draw_error(Console *c);
/* Draws the CPU and GPU bars of the last frame at the top right (F3 in the emulator) */
void console_draw_meters(Console *c);
/* Keyboard: name of key number i ("a", "space", "up", "f1"...) or NULL; and index by name (-1) */
const char *console_key_name(int i);
int console_key_index(const char *name);
/* Adds typed text (UTF-8) for the next frame */
void console_type(Console *c, const char *utf8);

/* Sets a numeric global (r64n bench uses it to tell the cartridge how much load to generate) */
void console_set_number(Console *c, const char *name, double v);
double console_get_number(Console *c, const char *name);   /* true counts as 1, nil as 0 */

/* Checks the syntax of a Lua program without running it. Returns 0 or -1 with the message. */
int console_check_syntax(const Cart *cart, char *err, size_t errlen);

#endif
