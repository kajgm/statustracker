# Zero dependencies: Node 26 runs the TypeScript in src/ directly and serves public/.
#   docker build --build-arg APP_VERSION=1.0.0 -t statustracker .
#   docker run -p 3000:3000 -v status-data:/data -e CHECKS='Example=https://example.com' statustracker
FROM node:26.13.1-alpine3.24
ARG APP_VERSION=dev
ENV NODE_ENV=production \
    APP_VERSION=$APP_VERSION \
    PORT=3000 \
    DATA_DIR=/data
WORKDIR /app
COPY package.json ./
COPY src/ ./src/
COPY public/ ./public/
# /data holds status.db; owned by `node` so a fresh volume is writable with a read-only root.
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 3000
CMD ["node", "src/server.ts"]
