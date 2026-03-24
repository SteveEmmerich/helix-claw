import { HelixClawClient } from "@helixclaw/client";

const client = new HelixClawClient({
  url: process.env.HELIXCLAW_GATEWAY_URL ?? "http://localhost:3000",
  token: process.env.HELIXCLAW_DASHBOARD_TOKEN ?? "helixclaw",
});

const prompt = process.argv.slice(2).join(" ") || "Hello";

let lastSessionId: string | undefined;
let finalCost = 0;

for await (const event of client.chat(prompt, { sessionId: lastSessionId })) {
  if (event.type === "text_delta") process.stdout.write(event.delta);
  if (event.type === "tool_call") process.stdout.write(`\n[tool] ${event.name}\n`);
  if (event.type === "done") {
    lastSessionId = event.sessionId ?? lastSessionId;
    finalCost = event.costUsd;
    process.stdout.write("\n");
  }
}

console.log(`Cost: $${finalCost.toFixed(4)}`);
