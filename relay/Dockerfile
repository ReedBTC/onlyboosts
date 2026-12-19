# strfry for relay.onlyboosts.social.
#
# Upstream's ubuntu.Dockerfile, pinned to the 1.1.3 release commit and with
# python3 added for the write-policy plugin (policy.py). Built on ai71 and
# loaded onto the VPS (`docker save | ssh relay-vps docker load`): the VPS has
# one core and 1 GB with no swap, too little to compile strfry.
#
# 1.1.3 is the `release` branch. master is ~150 commits ahead and unreleased;
# its 2026-12-08 crash fix is in code 1.1.3 does not have.

FROM ubuntu:jammy AS build
ARG STRFRY_COMMIT=16c00df04e264f4d68db5e10a48127f015c7824b
WORKDIR /build
RUN apt-get update && apt-get install -y --no-install-recommends \
    git g++ make pkg-config libtool ca-certificates \
    libssl-dev zlib1g-dev liblmdb-dev libflatbuffers-dev \
    libsecp256k1-dev libzstd-dev
RUN git clone https://github.com/hoytech/strfry.git . \
 && git checkout "$STRFRY_COMMIT" \
 && git submodule update --init \
 && make setup-golpe \
 && make -j8

FROM ubuntu:jammy AS runner
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \
    liblmdb0 libflatbuffers1 libsecp256k1-0 libb2-1 libzstd1 python3 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /build/strfry /app/strfry
# uid 1000 is reed on the VPS, who owns the bind-mounted database directory.
RUN useradd --uid 1000 --no-create-home --shell /usr/sbin/nologin strfry
USER strfry
ENV PATH="/app:${PATH}"
ENTRYPOINT ["/app/strfry"]
CMD ["relay"]
