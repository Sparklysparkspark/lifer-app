# One container serves the API and the built web app on one port, so a proxy needs one upstream.
# Debian slim, not Alpine: sharp and exiftool-vendored ship glibc binaries, and exiftool needs perl.
# Pinned by digest like every CI action; Dependabot (docker ecosystem) bumps the tag and digest together.
FROM node:22-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee AS base
RUN apt-get update && apt-get install -y --no-install-recommends perl && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# Build stage: full install to build the web app and fetch the catalog seed.
FROM base AS build
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/data-pipeline/package.json packages/data-pipeline/package.json
# The assistant server's packages, bundled into apps/api/dist/lifer-mcp.mjs for download.
COPY packages/mcp/package.json packages/mcp/package.json
# ONNXRUNTIME_NODE_INSTALL=skip: onnxruntime-node's install script otherwise fetches its CUDA and
# TensorRT providers (~270 MB) on linux/x64. Nothing uses them: GPU matching downloads its own
# ONNX Runtime with the CUDA provider on demand (apps/api/src/species/gpuRuntime.ts).
RUN ONNXRUNTIME_NODE_INSTALL=skip npm ci
COPY . .
RUN npm run build -w web && npm run build -w api
# Bundled so a fresh container shows countries and checklists offline on first launch.
RUN node apps/api/scripts/fetch-catalog-seed.js

# Production dependencies, cut down to what the compiled server loads (docker/prune-node-modules.mjs,
# which shares how it finds them with the desktop app's bundle via scripts/runtime-deps.mjs):
# the workspaces also list packages only the data pipeline's scripts use, and npm installs builds
# for other platforms (onnxruntime-node's macOS, Windows and other-CPU binaries, sharp's musl and
# wasm builds). The prune step fails the build if a package the server imports no longer loads.
# onnxruntime-node's GPU providers are skipped here as in the build stage, and the prune step
# removes any that turn up anyway.
FROM base AS deps
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/data-pipeline/package.json packages/data-pipeline/package.json
RUN ONNXRUNTIME_NODE_INSTALL=skip npm ci --omit=dev -w api -w data-pipeline -w @lifer/core -w @lifer/shared \
  && npm cache clean --force && rm -rf /root/.npm
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/packages/data-pipeline/dist packages/data-pipeline/dist
COPY docker/prune-node-modules.mjs /tmp/prune/docker/prune-node-modules.mjs
COPY scripts/runtime-deps.mjs /tmp/prune/scripts/runtime-deps.mjs
RUN node /tmp/prune/docker/prune-node-modules.mjs /app apps/api/dist packages/data-pipeline/dist \
  && mkdir -p apps/api/node_modules packages/data-pipeline/node_modules

# FFmpeg from pinned sources (apps/desktop/scripts/build-ffmpeg-linux.sh): ffmpeg-static's Linux
# binary crashes on MPEG-TS (AVCHD) clips. Built on the build machine's own platform and
# cross-compiled for another, which is far faster than compiling under emulation.
FROM --platform=$BUILDPLATFORM node:22-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee AS ffmpeg
ARG TARGETARCH
COPY apps/desktop/scripts/build-ffmpeg-linux.sh /tmp/build-ffmpeg-linux.sh
RUN set -eux; \
  arch="$([ "$TARGETARCH" = arm64 ] && echo aarch64 || echo x86_64)"; \
  cross=""; \
  if [ "$(uname -m)" != "$arch" ]; then cross="gcc-$(echo "$arch" | tr _ -)-linux-gnu libc6-dev-${TARGETARCH}-cross"; fi; \
  apt-get update; \
  apt-get install -y --no-install-recommends build-essential pkg-config curl ca-certificates xz-utils bzip2 $cross; \
  bash /tmp/build-ffmpeg-linux.sh /out "$arch"

# Runtime stage: the compiled server, the web app and the pruned dependencies.
FROM base AS runtime
# Vulkan and Mesa drivers let matching use a passed-in Intel/AMD GPU (python3-minimal: Mesa needs a python).
# Mesa from backports: WebGPU (Dawn) rejects Debian 12's own 22.3 drivers, which also predate newer GPUs.
# The software driver (lavapipe) goes, so a GPU that isn't reachable is never tested as one.
RUN echo "deb http://deb.debian.org/debian bookworm-backports main" > /etc/apt/sources.list.d/backports.list \
  && apt-get update && apt-get install -y --no-install-recommends libvulkan1 python3-minimal \
  && apt-get install -y --no-install-recommends -t bookworm-backports mesa-vulkan-drivers \
  && rm -f /usr/share/vulkan/icd.d/lvp_icd*.json \
  && rm -rf /var/lib/apt/lists/*
# The package.json files mark dist/*.js as ES modules ("type": "module").
COPY package.json ./
COPY apps/api/package.json apps/api/package.json
COPY packages/data-pipeline/package.json packages/data-pipeline/package.json
COPY --from=deps /app/node_modules node_modules
# Packages npm keeps in a workspace's own node_modules (typescript).
COPY --from=deps /app/apps/api/node_modules apps/api/node_modules
COPY --from=deps /app/packages/data-pipeline/node_modules packages/data-pipeline/node_modules
# The API finds ffmpeg through require("ffmpeg-static"), so ours takes that binary's place.
COPY --from=ffmpeg /out/ node_modules/ffmpeg-static/
RUN node_modules/ffmpeg-static/ffmpeg -hide_banner -version
# The compiled server (apps/api/scripts/build.mjs) and migrations. Lifer's own TypeScript is bundled
# into dist/, so nothing else of the workspaces is needed.
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/packages/data-pipeline/dist packages/data-pipeline/dist
COPY packages/data-pipeline/migrations packages/data-pipeline/migrations
COPY --from=build /app/apps/web/dist apps/web/dist
COPY --from=build /app/catalog-seed catalog-seed

COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/lifer-entrypoint
COPY --chmod=755 docker/lifer-admin.sh /usr/local/bin/lifer-admin
COPY --chmod=755 docker/fix-permissions.sh /usr/local/bin/lifer-fix-permissions
# Under /app so its `pg` import resolves from /app/node_modules.
COPY docker/db-password.mjs /app/docker/db-password.mjs
# data-pipeline caches province boundaries under /app/data; point that at the app-data volume.
# Docker copies these dirs' owner and mode onto an empty named volume at every mount, so they're
# open to any uid; the permissions service (or TrueNAS's) sets the owner of real content.
RUN ln -s /app-data/pipeline-cache /app/data \
  && mkdir -p /data /app-data/pipeline-cache \
  && chown 568:568 /data /app-data /app-data/pipeline-cache \
  && chmod 0777 /data /app-data /app-data/pipeline-cache

ARG APP_VERSION=dev
LABEL org.opencontainers.image.title="Lifer" \
      org.opencontainers.image.description="Self-hosted, species-indexed life-list app for wildlife photography." \
      org.opencontainers.image.source="https://github.com/Sparklysparkspark/lifer-app" \
      org.opencontainers.image.url="https://liferwildlife.com/" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.version="${APP_VERSION}"

# Read by GET /version for the web app's update banner.
ENV APP_VERSION=${APP_VERSION}
ENV NODE_ENV=production
ENV PORT=4000
ENV DATA_DIR=/data
ENV APP_DATA_DIR=/app-data
# Any uid can run this image, with or without a passwd entry, so HOME is somewhere writable.
ENV HOME=/tmp
# Returns freed model memory to the system instead of holding the peak after an import.
ENV MALLOC_ARENA_MAX=2
ENV MALLOC_MMAP_THRESHOLD_=131072
ENV MALLOC_TRIM_THRESHOLD_=131072

USER 568:568
EXPOSE 4000

# First boot runs every migration before the server listens, which can take a minute on a NAS.
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --start-interval=5s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

ENTRYPOINT ["/usr/local/bin/lifer-entrypoint"]
