# Return64 Native (official Lua 5.3 embedded)
#   make            builds r64n (with a window, needs SDL2)
#   make headless   builds r64n-headless (no SDL: build/test)
#   make test       runs the tests
#   make web        the same console in WebAssembly (needs Emscripten): ../web/native/

CC ?= cc
# -O3 and -flto (optimize everything together at link time): the interpreter is ~8% faster than with -O2
CFLAGS ?= -O3 -flto=auto -std=c11 -Wall -Wextra -Wno-unused-parameter -Wno-missing-field-initializers -D_DEFAULT_SOURCE -D_DARWIN_C_SOURCE
LUA_CFLAGS = -O3 -flto=auto -std=gnu99 -DLUA_COMPAT_5_2 -w
UNAME := $(shell uname)
ifeq ($(UNAME),Linux)
  LUA_CFLAGS += -DLUA_USE_LINUX
else ifeq ($(UNAME),Darwin)
  LUA_CFLAGS += -DLUA_USE_MACOSX
endif

LUA_SRC = $(filter-out lua/lua.c lua/luac.c,$(wildcard lua/*.c))
LUA_OBJ = $(patsubst lua/%.c,build/lua/%.o,$(LUA_SRC))
SRC = src/main.c src/console.c src/gpu.c src/cart.c src/wav.c src/png.c src/jpeg.c src/model.c src/r64asm.c src/glr.c
HDR = src/r64n.h src/gpu.h src/console.h src/r64asm.h src/glr.h
SDL_CFLAGS := $(shell sdl2-config --cflags 2>/dev/null)
SDL_LIBS := $(shell sdl2-config --libs 2>/dev/null)
# OpenGL: the framework on macOS, OpenGL ES 2.0 on Linux (the board uses Mesa with Panfrost)
ifeq ($(UNAME),Darwin)
  GL_LIBS = -framework OpenGL
else
  GL_LIBS = -lGLESv2
endif

all: r64n

build/lua/%.o: lua/%.c $(wildcard lua/*.h)
	@mkdir -p build/lua
	$(CC) $(LUA_CFLAGS) -c -o $@ $<

r64n: $(SRC) $(HDR) $(LUA_OBJ)
	$(CC) $(CFLAGS) -Ilua $(SDL_CFLAGS) -o $@ $(SRC) $(LUA_OBJ) $(SDL_LIBS) $(GL_LIBS) -lm

headless: r64n-headless

r64n-headless: $(SRC) $(HDR) $(LUA_OBJ)
	$(CC) $(CFLAGS) -Ilua -DNO_SDL -o $@ $(SRC) $(LUA_OBJ) -lm

# ---- WebAssembly: the same console in the browser (needs Emscripten) ----
WEB_OUT = ../web/native
WEB_SRC = src/web.c src/glr.c src/console.c src/gpu.c src/cart.c src/wav.c src/png.c src/jpeg.c src/model.c src/r64asm.c
WEB_EXPORTS = _r64w_load,_r64w_frame,_r64w_message,_r64w_title,_r64w_fb,_r64w_width,_r64w_height,_r64w_fps,_r64w_cart_version,_r64w_cycles,_r64w_budget,_r64w_memory,_r64w_vram,_r64w_slow,_r64w_tris,_r64w_tris_budget,_r64w_set_fps,_r64w_buttons,_r64w_keys,_r64w_type,_r64w_pads,_r64w_key_name,_r64w_audio_rate,_r64w_audio,_r64w_gl_init,_r64w_renderer,_r64w_present,_r64w_image,_malloc,_free

web: $(WEB_OUT)/r64n.js cartridges-web

$(WEB_OUT)/r64n.js: $(WEB_SRC) $(HDR) $(LUA_SRC)
	@mkdir -p $(WEB_OUT)
	emcc -O3 -std=gnu99 -w -DLUA_COMPAT_5_2 -D_DEFAULT_SOURCE -Ilua -o $@ $(WEB_SRC) $(LUA_SRC) \
	  -sMODULARIZE=1 -sEXPORT_NAME=R64Native -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=33554432 -sMIN_WEBGL_VERSION=1 -sMAX_WEBGL_VERSION=1 \
	  -sEXPORTED_FUNCTIONS=$(WEB_EXPORTS) \
	  -sEXPORTED_RUNTIME_METHODS=FS,HEAPU8,HEAPU32,HEAPF32,UTF8ToString,stringToNewUTF8 -sENVIRONMENT=web

# the examples as v6 cartridges (R64 ASM) for the page
cartridges-web: r64n-headless
	@mkdir -p $(WEB_OUT)/cartridges
	@for f in ../examples/*.lua; do ./r64n-headless build $$f -o $(WEB_OUT)/cartridges/`basename $$f .lua`.r64 > /dev/null || exit 1; done
	@echo "OK  $(WEB_OUT)/cartridges"

test: r64n-headless
	./tests/run.sh

clean:
	rm -rf build r64n r64n-headless

.PHONY: all headless test clean web cartridges-web
