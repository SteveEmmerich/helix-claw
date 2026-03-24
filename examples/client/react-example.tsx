import { useState } from "react";
import { useHelixClaw, useChat, useApprovals } from "@helixclaw/client";

export function HelixClawChat() {
  const client = useHelixClaw({
    url: "http://localhost:3000",
    token: localStorage.getItem("helixclaw_token") ?? "helixclaw",
  });
  const { messages, isStreaming, send, abort } = useChat(client);
  const { pending, approve, deny } = useApprovals(client, { removeDelayMs: 300 });
  const [input, setInput] = useState("");

  return (
    <div style={{ maxWidth: 720, margin: "0 auto", padding: 16 }}>
      <h2>HelixClaw Chat</h2>
      <div style={{ border: "1px solid #ddd", padding: 12, minHeight: 240 }}>
        {messages.map((msg) => (
          <div key={msg.id} style={{ marginBottom: 8 }}>
            <strong>{msg.role}:</strong> {msg.content}
          </div>
        ))}
      </div>
      {isStreaming ? <div style={{ marginTop: 8 }}>HelixClaw is thinking...</div> : null}
      <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask something"
          style={{ flex: 1 }}
        />
        <button onClick={() => send(input).then(() => setInput(""))}>Send</button>
        <button onClick={abort}>Abort</button>
      </div>

      {pending.length > 0 ? (
        <div style={{ marginTop: 16, padding: 12, border: "1px solid #00ff88" }}>
          <div>Approval needed: {pending[0].dryRun.summary}</div>
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <button onClick={() => approve(pending[0].id)}>Approve</button>
            <button onClick={() => deny(pending[0].id)}>Deny</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
