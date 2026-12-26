# Runs the server on any host that takes a Docker image. See "Keep it always on" in README.md.
FROM oven/bun:1-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY playbooks ./playbooks
ENV NODE_ENV=production
USER bun
EXPOSE 3000
CMD ["bun", "src/index.ts"]
