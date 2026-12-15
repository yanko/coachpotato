# syntax=docker/dockerfile:1
# OPS-6 control binaries as a scratch linux/amd64 image (SPEC OPS-6):
#   docker buildx build --platform linux/amd64 --load -t coachpotato-ops6-controls docker/ops6
# Compiled on the build machine's own platform (a cross compiler when it isn't x86-64), static,
# so they run under any harness without a libc in the image.
FROM --platform=$BUILDPLATFORM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS cc
RUN set -eu; apt-get update; \
    if [ "$(dpkg --print-architecture)" = amd64 ]; then \
      apt-get install -y --no-install-recommends gcc libc6-dev binutils; \
      ln -s "$(command -v gcc)" /usr/local/bin/xcc; ln -s "$(command -v objdump)" /usr/local/bin/xobjdump; \
    else \
      apt-get install -y --no-install-recommends gcc-x86-64-linux-gnu libc6-dev-amd64-cross binutils-x86-64-linux-gnu; \
      ln -s "$(command -v x86_64-linux-gnu-gcc)" /usr/local/bin/xcc; ln -s "$(command -v x86_64-linux-gnu-objdump)" /usr/local/bin/xobjdump; \
    fi; \
    rm -rf /var/lib/apt/lists/*
COPY avx2check.c /src/
RUN set -eu; mkdir /out; \
    xcc -static -O2 -mavx2 -o /out/avx2 /src/avx2check.c; \
    xcc -static -O2 -o /out/sse2 /src/avx2check.c; \
    xobjdump -d /out/avx2 | grep -E 'vpaddd.*%ymm' >/dev/null || { echo "avx2 binary has no vpaddd ymm" >&2; exit 1; }; \
    ! xobjdump -d --disassemble=main /out/sse2 | grep -E '%ymm' || { echo "sse2 binary's main uses ymm" >&2; exit 1; }

FROM scratch
COPY --from=cc /out/avx2 /out/sse2 /
