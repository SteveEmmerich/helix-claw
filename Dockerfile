FROM oven/bun:1 AS base
WORKDIR /app

# Install wasmtime and sqlite-vec for WASM sandbox + memory search
RUN apt-get update && apt-get install -y curl sqlite3 && \
    curl -sSf https://wasmtime.dev/install.sh | bash && \
    curl -L https://github.com/asg017/sqlite-vec/releases/latest/download/sqlite-vec-linux-x86_64.so \
      -o /usr/local/lib/vec0.so && \
    apt-get clean

# Install dependencies
COPY package.json bun.lockb ./
COPY packages/*/package.json ./packages/
RUN bun install --frozen-lockfile

# Copy source
COPY . .

# Build
RUN bun run build 2>/dev/null || true

EXPOSE 3000

CMD ["bun", "run", "packages/gateway/src/index.ts"]
