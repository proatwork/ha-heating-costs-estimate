# Alpine 3.24 base image of Home Assistant; its nodejs package is Node 24.
FROM ghcr.io/home-assistant/base:3.24

RUN apk add --no-cache nodejs npm

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json tsconfig.build.json tsconfig.ui.json ./
COPY src ./src
COPY public ./public
RUN npm run build \
  && npm prune --omit=dev \
  && apk del npm

# with-contenv passes the container environment (SUPERVISOR_TOKEN) through s6-overlay to Node.
CMD ["/command/with-contenv", "node", "/app/dist/main.js"]
