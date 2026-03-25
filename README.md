# helix-claw

HelixClaw is a proof-of-concept autonomous agent product built on the Helix ADK.
It provides a gateway, scheduler, safety approval gates, and a dashboard UI.

## Built On

- [Helix ADK](https://github.com/SteveEmmerich/helix-adk) — the TypeScript agent development kit powering HelixClaw

## Components

```
packages/
  gateway/        — @helixclaw/gateway   Hono REST + WebSocket gateway
  scheduler/      — @helixclaw/scheduler Autonomous scheduling engine
  safety/         — @helixclaw/safety    Dry-run approvals + rollback
  client/         — @helixclaw/client    Typed SDK for HelixClaw

apps/
  dashboard/      — HelixClaw control center (Next.js 15)
```

## Quick Start

```bash
bun install
bun run launch
```

Gateway:   http://localhost:3000
Dashboard: http://localhost:3001

## Docker

Copy `.env.example` to `.env` and fill in your values, then:

```bash
docker compose up -d
```

With Ollama running locally, set:

```
OLLAMA_BASE_URL=http://host.docker.internal:11434
```

## Development

```bash
bun run check
bun test
```

## License

MIT
