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

### Installing dependencies

After cloning, run:

```bash
bun install
```

This automatically runs `scripts/link-helix-adk.ts` which symlinks
`@helix/*` packages from the helix-adk git dependency into
`node_modules`. You should see `@helix/*` available after install.

### Local development against local helix-adk

To develop both repos simultaneously without pushing to git:

1. Uncomment the overrides in `bunfig.toml`
2. Point paths to your local helix-adk clone
3. Run `bun install`

### Running tests

```bash
bun test          # 49 tests in helix-claw
```

Full test coverage including `@helix/*` packages:

```bash
cd ../helix-adk && bun test   # 182 tests
```

## License

MIT
