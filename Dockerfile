FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS engine
WORKDIR /app
COPY --chown=node:node . .
RUN --mount=type=secret,id=registry_ca \
    if [ -f /run/secrets/registry_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/registry_ca; fi; \
    npm ci --omit=dev --no-audit --no-fund && rm -rf /root/.npm
ENV NODE_ENV=production HUB_LISTEN_HOST=0.0.0.0 PORT=8080
USER node
EXPOSE 8080
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=20s --timeout=3s --start-period=10s CMD ["node","-e","fetch('http://127.0.0.1:'+process.env.PORT+'/healthz',{signal:AbortSignal.timeout(2000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node","src/main.ts"]

FROM engine AS ocr
USER root
RUN --mount=type=secret,id=registry_ca,mode=0444 \
    set -eu; \
    sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources; \
    ca=/etc/ssl/certs/ca-certificates.crt; \
    if [ -f /run/secrets/registry_ca ]; then ca=/run/secrets/registry_ca; fi; \
    apt-get -o "Acquire::https::CaInfo=$ca" update; \
    apt-get -o "Acquire::https::CaInfo=$ca" install -y --no-install-recommends \
      tesseract-ocr=5.3.0-2 tesseract-ocr-eng=1:4.1.0-2 tesseract-ocr-deu=1:4.1.0-2; \
    rm -rf /var/lib/apt/lists/*
USER node

FROM engine AS production
