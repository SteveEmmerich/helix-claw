# @helixclaw/client

Typed TypeScript SDK for talking to a HelixClaw gateway.
Works in browser, Bun, Node 18+, and React Native/Expo.

## Install

```bash
bun add @helixclaw/client
```

## Quick start

```ts
import { HelixClawClient } from "@helixclaw/client";

const client = new HelixClawClient({
  url: "http://localhost:3000",
  token: "helixclaw",
});

// Chat with streaming
for await (const event of client.chat("hello")) {
  if (event.type === "text_delta") {
    process.stdout.write(event.delta);
  }
  if (event.type === "done") {
    console.log("\nCost:", event.costUsd);
  }
}

// Real-time approval notifications
await client.connect();
client.on("approval_request", (request) => {
  console.log("Approval needed:", request.dryRun.summary);
  client.approve(request.id);
});
```

## React example

```tsx
function Chat() {
  const [messages, setMessages] = useState([]);
  const client = useHelixClaw({
    url: process.env.NEXT_PUBLIC_GATEWAY_URL!,
    token: process.env.NEXT_PUBLIC_TOKEN!,
  });

  async function send(text) {
    for await (const event of client.chat(text)) {
      if (event.type === "text_delta") {
        // update streaming message
      }
    }
  }
}
```

## React hooks

```ts
import { useHelixClaw, useChat, useApprovals } from "@helixclaw/client";
```
