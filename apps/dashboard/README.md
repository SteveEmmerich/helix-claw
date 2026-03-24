# @helixclaw/dashboard

HelixClaw dashboard (Next.js 15) for monitoring sessions, approvals, scheduler rules, and system costs.

## Run Locally

```bash
bun run dev
```

## Environment

- `NEXT_PUBLIC_HELIXCLAW_GATEWAY_URL` — gateway base URL (default: `http://localhost:3000`)
- `HELIXCLAW_DASHBOARD_TOKEN` — dashboard login token (used by middleware/onboarding)

## Pages

- `/` — overview: status, approvals, recent activity
- `/chat` — streaming chat UI
- `/activity` — live event feed
- `/approvals` — approval queue
- `/scheduler` — rule management and history
- `/sessions` — session browser
- `/skills` — skills inventory and install/remove
- `/config` — provider + model settings
- `/system` — costs + health
- `/onboarding` — first‑run setup guide
