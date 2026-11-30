# Return64 Native - Linux ARM64 like the board (Orange Pi Zero 3), to build and test without it.
# Mesa ships llvmpipe (a software GPU) with OpenGL ES 2.0: it is the same part of OpenGL ES that
# Panfrost uses on the board; only the driver underneath changes.
#
#   docker build --platform linux/arm64 -t r64-arm64 native/docker
#   docker run --rm --platform linux/arm64 -v "$PWD":/r64:ro r64-arm64
FROM debian:bookworm
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential pkg-config libsdl2-dev libgles-dev libegl-dev libgl1-mesa-dri libegl-mesa0 \
      xvfb xauth nodejs ca-certificates \
    && rm -rf /var/lib/apt/lists/*
# builds on a copy: the Linux binaries do not overwrite the Mac ones
CMD set -e; rm -rf /tmp/r64; mkdir /tmp/r64; cd /r64; \
    tar --exclude=native/build --exclude=native/r64n --exclude=native/r64n-headless --exclude=node_modules --exclude=.git -cf - . | tar -xf - -C /tmp/r64; \
    cd /tmp/r64/native; make -s clean; make -s; make -s headless; \
    echo "--- $(uname -m), $(gcc --version | head -1)"; \
    xvfb-run -a -s "-screen 0 1024x768x24" ./tests/run.sh
