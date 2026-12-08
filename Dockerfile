FROM node:22-alpine
LABEL org.opencontainers.image.title="Channels Launcher" \
      org.opencontainers.image.description="Browse your Channels DVR's guide and recordings, and play them in VLC, IINA or mpv without transcoding" \
      org.opencontainers.image.source="https://github.com/orangator96/channels-launcher" \
      org.opencontainers.image.licenses="MIT"
WORKDIR /app
# no packages to install: the app uses Node's built-ins only
COPY package.json server.js /app/
COPY src/dvr_io.js src/index.html /app/src/
ENV HOST=0.0.0.0 \
    PORT=8190 \
    DATA_DIR=/data \
    NODE_ENV=production
VOLUME ["/data"]
EXPOSE 8190
# Lets Portainer / docker ps show whether the app is answering (busybox wget is in the Alpine image)
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-8190}/api/status" || exit 1
CMD ["node", "/app/server.js"]
