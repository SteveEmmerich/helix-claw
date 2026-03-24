import { test, expect } from "bun:test";
import React from "react";
import { act, create } from "react-test-renderer";
import { useApprovals, useChat, useHelixClaw } from "../src/react.js";
import type { ApprovalRequest } from "../src/types.js";

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(_url: string) {
    MockWebSocket.instances.push(this);
    setTimeout(() => this.onopen?.(), 0);
  }

  close() {
    this.onclose?.();
  }
}

const OriginalWebSocket = globalThis.WebSocket;

test("useHelixClaw connects on mount and disconnects on unmount", async () => {
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
  function Wrapper() {
    useHelixClaw({ url: "http://localhost:3000", token: "t" });
    return null;
  }
  let renderer: ReturnType<typeof create> | null = null;
  await act(async () => {
    renderer = create(React.createElement(Wrapper));
  });
  expect(MockWebSocket.instances.length).toBe(1);
  await act(async () => {
    renderer?.unmount();
  });
  globalThis.WebSocket = OriginalWebSocket;
});

test("useChat updates messages during streaming", async () => {
  const events = [
    { type: "text_delta", delta: "hi" },
    { type: "done", finalMessage: "hi", costUsd: 0, turns: 1, sessionId: "s" },
  ];
  const client = {
    chat: async function* () {
      for (const event of events) yield event as any;
    },
    abort: () => {},
  } as any;

  let sendFn: ((text: string) => Promise<void>) | null = null;
  let latest: unknown[] = [];

  function Wrapper() {
    const { messages, send } = useChat(client);
    sendFn = send;
    latest = messages;
    return null;
  }

  await act(async () => {
    create(React.createElement(Wrapper));
  });

  await act(async () => {
    await sendFn?.("hello");
  });

  expect(latest.length).toBeGreaterThan(0);
});

test("useApprovals loads and updates pending approvals", async () => {
  const approvals: ApprovalRequest[] = [
    {
      id: "1",
      category: "DATA_MUTATION",
      toolName: "write_file",
      input: {},
      dryRun: { summary: "Would write", isReversible: true },
      status: "pending",
      createdAt: Date.now(),
    },
  ];
  const handlers = new Map<string, Function[]>();
  const client = {
    getApprovals: async () => approvals,
    isConnected: () => true,
    on: (event: string, handler: Function) => {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
    off: () => {},
    approve: async () => {},
    deny: async () => {},
  } as any;

  let pending: ApprovalRequest[] = [];

  function Wrapper() {
    const state = useApprovals(client);
    pending = state.pending;
    return null;
  }

  await act(async () => {
    create(React.createElement(Wrapper));
  });

  expect(pending.length).toBe(1);
  await act(async () => {
    handlers.get("approval_request")?.forEach((h) =>
      h({
        id: "2",
        category: "DATA_MUTATION",
        toolName: "write_file",
        input: {},
        dryRun: { summary: "Would write", isReversible: true },
        status: "pending",
        createdAt: Date.now(),
      })
    );
  });
  expect(pending.length).toBeGreaterThan(1);
});
