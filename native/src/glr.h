/* Return64 Native - OpenGL ES 2.0 renderer (OpenGL 2.1 on macOS).
 *
 * It attaches to the virtual GPU (gpu.h) and draws 3D with the real GPU, using the same formulas as the
 * software renderer (per-face light and fog, back-face culling, textures with crisp pixels).
 * 2D is still drawn in software into a transparent layer that is composited in the right order.
 * The software renderer remains the reference: this one must give the same image, except for minimal differences.
 */
#ifndef GLR_H
#define GLR_H
#include "gpu.h"

/* attaches the renderer to the virtual GPU. Needs an active OpenGL context. Returns 0, or -1 (message in err) */
int glr_attach(Gpu *g, char *err, size_t errlen);
void glr_detach(Gpu *g);
/* a frame ended: composites the 2D layer and keeps the finished image */
void glr_end_frame(Gpu *g);
/* draws the last finished image in the window (width x height in real pixels), letterboxed if needed */
void glr_present(Gpu *g, int win_w, int win_h);
/* reads the last finished image (RGBA, top to bottom, w*h pixels) */
void glr_read(Gpu *g, uint32_t *out);
/* an image (sprite) changed or was freed: discards its texture */
void glr_forget(Gpu *g, const void *px);
/* waits for the GPU to finish everything requested (to measure times) */
void glr_finish(Gpu *g);
/* GPU name and OpenGL version */
const char *glr_info(Gpu *g);

#endif
