# syntax=docker/dockerfile:1
#
# SpartanAtlas in a container: the command line, without installing Node.js.
#
#   docker build -t spartanatlas .
#   docker run --rm spartanatlas                      # prints the help
#   docker run --rm --network none \
#     -v "$PWD/inventories:/data:ro" -v "$PWD/out:/out" \
#     spartanatlas run /data --out /out
#
# The image holds the program and the pinned diagram renderer. It holds no
# inventory, no output, no configuration and no credential: those are mounted when
# a container runs. The default image cannot run Azure discovery (no PowerShell)
# and cannot print PDFs (no browser), which keeps it small; see docs/automation.md
# for the optional "discovery" target and for the trade-off.

# The base image is pinned by digest: the tag says what it is, the digest says exactly
# which bytes. To update, read the new digest with
#   docker buildx imagetools inspect node:22-bookworm-slim
# and change it here and in THIRD_PARTY_NOTICES.md. Checked on 5 December 2026 (Node.js 22.23.5, Debian 12.15).
ARG NODE_IMAGE=node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb

# ---- Stage 1: fetch the pinned renderer -----------------------------------------------
# The only stage that uses the network, and only at build time: it clones Archify at
# the tag and commit pinned in src/render/archify.mjs and stops if the commit differs.
FROM ${NODE_IMAGE} AS renderer
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /build
COPY package.json ./
COPY scripts/ scripts/
COPY src/ src/
RUN node scripts/setup.mjs \
 && mkdir -p /renderer/archify \
 && cp -R vendor/archify/archify/. /renderer/archify/ \
 && for f in LICENSE LICENSE-MIT NOTICE THIRD_PARTY_NOTICES.md; do \
      if [ -f "vendor/archify/$f" ]; then cp "vendor/archify/$f" /renderer/; fi; \
    done

# ---- Stage 2: the program, as the image that runs holds it ------------------------------
FROM ${NODE_IMAGE} AS base
LABEL org.opencontainers.image.title="SpartanAtlas" \
      org.opencontainers.image.description="Local, read-only infrastructure maps and intelligence from an inventory file." \
      org.opencontainers.image.licenses="PolyForm-Shield-1.0.0" \
      org.opencontainers.image.vendor="CloudSpartan Technology Services, LLC"
ENV NODE_ENV=production \
    ARCHIFY_UPDATE_CHECK_DISABLED=1 \
    NO_UPDATE_NOTIFIER=1
WORKDIR /opt/spartanatlas
COPY package.json LICENSE THIRD_PARTY_NOTICES.md ./
COPY bin/ bin/
COPY src/ src/
COPY schemas/ schemas/
COPY assets/brand/ assets/brand/
COPY examples/ examples/
COPY --from=renderer /renderer/ vendor/archify/
# The program is owned by root and read-only to the user that runs it. /data is for
# an inventory mounted read-only, /out for what a run writes, /work is the working folder.
RUN mkdir -p /data /out /work \
 && chown node:node /out /work \
 && ln -s /opt/spartanatlas/bin/spartanatlas.mjs /usr/local/bin/spartanatlas \
 && chmod 0755 /opt/spartanatlas/bin/spartanatlas.mjs
USER node
WORKDIR /work
ENTRYPOINT ["node", "/opt/spartanatlas/bin/spartanatlas.mjs"]
CMD ["--help"]

# ---- Optional stage: discovery (not built unless asked for) ------------------------------
#   docker build --target discovery -t spartanatlas:discovery .
# Adds PowerShell 7 and the two Az modules discovery uses. The image becomes
# about twice as large and a container then signs in to Azure, so it needs the network and a
# sign-in you provide at run time (never at build time, never in the image).
FROM base AS discovery
USER root
ARG AZ_ACCOUNTS_VERSION=5.5.5
ARG AZ_RESOURCEGRAPH_VERSION=1.3.0
# The PowerShell package version in Microsoft's Debian 12 package source.
ARG POWERSHELL_VERSION=7.6.10-1.deb
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg \
 && curl -fsSL https://packages.microsoft.com/keys/microsoft.asc | gpg --dearmor -o /usr/share/keyrings/microsoft.gpg \
 && echo "deb [arch=amd64 signed-by=/usr/share/keyrings/microsoft.gpg] https://packages.microsoft.com/debian/12/prod bookworm main" > /etc/apt/sources.list.d/microsoft.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends "powershell=${POWERSHELL_VERSION}" \
 && apt-get purge -y --auto-remove curl gnupg \
 && rm -rf /var/lib/apt/lists/*
ENV POWERSHELL_TELEMETRY_OPTOUT=1 \
    POWERSHELL_UPDATECHECK=Off
RUN pwsh -NoProfile -NonInteractive -Command "\$ErrorActionPreference = 'Stop'; Install-PSResource -Name Az.Accounts -Version ${AZ_ACCOUNTS_VERSION} -Scope AllUsers -TrustRepository; Install-PSResource -Name Az.ResourceGraph -Version ${AZ_RESOURCEGRAPH_VERSION} -Scope AllUsers -TrustRepository -SkipDependencyCheck"
COPY scripts/pwsh.mjs /opt/spartanatlas/scripts/pwsh.mjs
COPY discovery/ /opt/spartanatlas/discovery/
USER node
WORKDIR /work

# ---- Final stage: what "docker build ." produces ------------------------------------------
# The last stage is the default target, so the discovery stage above is skipped
# unless --target discovery is given.
FROM base AS runtime
