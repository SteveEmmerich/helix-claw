FROM oven/bun:1 AS builder
WORKDIR /app
COPY apps/dashboard/package.json ./
COPY apps/dashboard/ ./
RUN bun install && bun run build

FROM oven/bun:1 AS runner
WORKDIR /app
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/public ./public
COPY --from=builder /app/package.json ./
RUN bun install --production
EXPOSE 3001
CMD ["bun", "run", "start", "--", "--port", "3001"]
