# The drone's image · docs/drone.md. Context: this directory.
#
# It holds the program and one dependency, and no secret: the key and the
# certificates are files the server mounts, named by DRONE_*_FILE.

FROM node:22.21.1-alpine@sha256:0340fa682d72068edf603c305bfbc10e23219fb0e40df58d9ea4d6f33a9798bf AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN npm install -g --no-audit --no-fund pnpm@12.3.4 \
 && pnpm install --prod --frozen-lockfile

FROM node:22.21.1-alpine@sha256:0340fa682d72068edf603c305bfbc10e23219fb0e40df58d9ea4d6f33a9798bf AS run
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY package.json *.mjs ./
USER 65534:65534
EXPOSE 8443
ENTRYPOINT ["node", "main.mjs"]
