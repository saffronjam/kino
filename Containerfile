# oneVPL needs the Media SDK backend for older Intel GPUs such as HD 530.
# Bookworm ships this runtime alongside its license. Trixie only has the newer backend.
FROM docker.io/library/debian:bookworm-slim AS media-sdk
RUN apt-get update && apt-get install -y --no-install-recommends libmfx1 \
    && cp -L /usr/lib/x86_64-linux-gnu/libmfxhw64.so.1 /libmfxhw64.so.1

FROM docker.io/library/debian:trixie-slim AS runtime
RUN sed -i "s/Components: main$/Components: main non-free/" /etc/apt/sources.list.d/debian.sources \
    && apt-get update && apt-get install -y --no-install-recommends libssl3t64 ca-certificates libva-drm2 libvpl2 libmfx-gen1.2 intel-media-va-driver-non-free \
    && rm -rf /var/lib/apt/lists/*
COPY .tools/bin/ffmpeg .tools/bin/ffprobe /usr/local/bin/
RUN install -d -o 10001 -g 10001 -m 0700 /state
USER 10001:10001
WORKDIR /state

FROM runtime AS server
COPY target/release/kino-server /usr/local/bin/
ENV KINO_DATA=/state KINO_MEDIA=/media KINO_BIND=0.0.0.0:8080 KINO_WORKER_BIND=0.0.0.0:7443
EXPOSE 8080 7443
ENTRYPOINT ["kino-server"]

FROM runtime AS worker
COPY --from=media-sdk /libmfxhw64.so.1 /usr/lib/x86_64-linux-gnu/
COPY --from=media-sdk /usr/share/doc/libmfx1/copyright /usr/share/doc/libmfx1/copyright
COPY target/release/kino-worker /usr/local/bin/
ENV KINO_WORKER_DATA=/state
ENTRYPOINT ["kino-worker"]
