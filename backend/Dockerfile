FROM docker:29-cli AS docker-cli

FROM node:26-slim
# docker CLI: the backend starts compute containers through the mounted docker.sock
# Use the official CLI; Debian's docker.io can be too old for the host daemon.
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins/docker-buildx /usr/local/libexec/docker/cli-plugins/docker-buildx
# chromium: puppeteer renders the PDF report
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates chromium && rm -rf /var/lib/apt/lists/*
ENV PUPPETEER_SKIP_DOWNLOAD=true PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY desktop/package.json desktop/
RUN npm ci --workspace backend --include-workspace-root --ignore-scripts
COPY backend backend
CMD ["npm", "run", "start", "--workspace", "backend"]
