/* Return64 Native - .wav files -> mono sounds for the cartridge (same rules as R64.decodeWAV in src/sound.js) */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include "r64n.h"

static uint32_t u16le(const uint8_t *p) { return p[0] | (p[1] << 8); }
static uint32_t u32le(const uint8_t *p) { return p[0] | (p[1] << 8) | (p[2] << 16) | ((uint32_t)p[3] << 24); }

#define FAIL(...) do { snprintf(err, errlen, __VA_ARGS__); free(mono); return -1; } while (0)

int wav_decode(const uint8_t *d, size_t len, Sound *out, char *err, size_t errlen) {
  float *mono = NULL;
  if (len < 12 || memcmp(d, "RIFF", 4) || memcmp(d + 8, "WAVE", 4)) FAIL("not a WAV file");
  int have_fmt = 0;
  uint32_t format = 0, channels = 0, rate = 0, align = 0, bits = 0;
  const uint8_t *data = NULL; size_t dlen = 0;
  for (size_t p = 12; p + 8 <= len;) {
    uint32_t cl = u32le(d + p + 4);
    size_t body = p + 8, end = body + cl > len || body + cl < body ? len : body + cl;
    if (!memcmp(d + p, "fmt ", 4) && end - body >= 16) {
      format = u16le(d + body); channels = u16le(d + body + 2); rate = u32le(d + body + 4);
      align = u16le(d + body + 12); bits = u16le(d + body + 14);
      if (format == 0xFFFE && end - body >= 26) format = u16le(d + body + 24);   /* WAVE_FORMAT_EXTENSIBLE */
      have_fmt = 1;
    } else if (!memcmp(d + p, "data", 4)) { data = d + body; dlen = end - body; }
    if (end == len) break;
    p = body + cl + (cl & 1);
  }
  if (!have_fmt) FAIL("WAV without a format (fmt chunk)");
  if (!data) FAIL("WAV without audio (data chunk)");
  int pcm_int = format == 1 && (bits == 8 || bits == 16 || bits == 24 || bits == 32);
  int pcm_flt = format == 3 && (bits == 32 || bits == 64);
  if (!pcm_int && !pcm_flt) FAIL("unsupported WAV encoding (format %u, %u bits): save it as PCM 16-bit", format, bits);
  if (channels < 1 || channels > 8) FAIL("WAV with %u channels", channels);
  uint32_t bps = bits / 8, frame = align ? align : bps * channels;
  if (frame < bps * channels) FAIL("corrupt WAV (block align)");
  size_t n = dlen / frame;
  if (n < 1) FAIL("the WAV has no samples");
  if (rate < SND_MIN_RATE) FAIL("the WAV is %u Hz; the minimum is %d Hz", rate, SND_MIN_RATE);
  mono = malloc(n * sizeof(float));
  if (!mono) FAIL("out of memory");
  for (size_t i = 0; i < n; i++) {
    double s = 0;
    for (uint32_t c = 0; c < channels; c++) {
      const uint8_t *q = data + i * frame + c * bps;
      if (format == 3) {
        if (bits == 32) { uint32_t u = u32le(q); float f; memcpy(&f, &u, 4); s += f; }
        else { uint64_t u = u32le(q) | ((uint64_t)u32le(q + 4) << 32); double f; memcpy(&f, &u, 8); s += f; }
      } else if (bits == 8) s += (q[0] - 128) / 128.0;
      else if (bits == 16) s += (int16_t)u16le(q) / 32768.0;
      else if (bits == 24) s += (double)(((int32_t)((uint32_t)q[0] << 8 | (uint32_t)q[1] << 16 | (uint32_t)q[2] << 24)) >> 8) / 8388608.0;
      else s += (int32_t)u32le(q) / 2147483648.0;
    }
    mono[i] = (float)(s / channels);
  }
  if (rate > SND_MAX_RATE) {             /* linear resampling down to 48000 Hz */
    double k = (double)rate / SND_MAX_RATE;
    size_t m = (size_t)floor((double)n * SND_MAX_RATE / rate); if (m < 1) m = 1;
    float *o = malloc(m * sizeof(float));
    if (!o) FAIL("out of memory");
    for (size_t i = 0; i < m; i++) {
      double x = i * k; size_t j = (size_t)x; double f = x - j;
      o[i] = (float)(mono[j] * (1 - f) + (j + 1 < n ? mono[j + 1] : mono[j]) * f);
    }
    free(mono); mono = o; n = m; rate = SND_MAX_RATE;
  }
  out->rate = (int)rate;
  out->bits = bits == 8 && format == 1 ? 8 : 16;
  out->n = (uint32_t)n;
  out->pcm = malloc(n * sizeof(int16_t));
  if (!out->pcm) FAIL("out of memory");
  for (size_t i = 0; i < n; i++) {
    double v = mono[i]; v = v > 1 ? 1 : v < -1 ? -1 : v;
    out->pcm[i] = out->bits == 8 ? (int16_t)(floor(v * 127 + 0.5) * 256) : (int16_t)floor(v * 32767 + 0.5);   /* like Math.round */
  }
  free(mono);
  return 0;
}
