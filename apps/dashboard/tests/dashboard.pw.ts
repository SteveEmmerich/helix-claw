import { test, expect } from "@playwright/test";

const gatewayBase = "http://localhost:3001";

async function mockGateway(page) {
  await page.route(`${gatewayBase}/api/sessions`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        sessions: [{ id: "s1", updatedAt: Date.now(), messageCount: 1, totalCostUsd: 0.01 }],
      }),
    });
  });

  await page.route(`${gatewayBase}/api/system/costs`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        totals: { totalCostUsd: 0.12, totalTokens: 100, sessionCount: 1 },
        byDay: [{ date: "2025-01-01", totalCostUsd: 0.12 }],
      }),
    });
  });

  await page.route(`${gatewayBase}/api/scheduler/status`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ status: { running: true, ruleCount: 2, activeTicks: 0 }, history: [] }),
    });
  });

  await page.route(`${gatewayBase}/api/approvals`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        approvals: [
          {
            id: "apr_1",
            category: "DATA_MUTATION",
            toolName: "write_file",
            input: {},
            dryRun: { summary: "Would write 1 lines to /tmp/x", isReversible: true },
            status: "pending",
            createdAt: Date.now() - 10_000,
          },
        ],
        history: [],
      }),
    });
  });

  await page.route(`${gatewayBase}/api/skills`, async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ skills: [] }) });
  });

  await page.route(`${gatewayBase}/api/config`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ config: { provider: "anthropic", model: "claude-sonnet-4-5" } }),
    });
  });
}

test.beforeEach(async ({ page }) => {
  await mockGateway(page);

  await page.addInitScript(() => {
    (window as any).__HELIX_POLL_INTERVAL_MS__ = 200;
  });

  await page.addInitScript(() => {
    window.localStorage.setItem("helixclaw_onboarded", "true");
  });

  await page.addInitScript(() => {
    class FakeWebSocket {
      static OPEN = 1;
      static CLOSED = 3;
      readyState = FakeWebSocket.OPEN;
      onopen: (() => void) | null = null;
      onclose: (() => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      _listeners = new Map<string, Set<(event: Event) => void>>();
      constructor() {
        setTimeout(() => {
          this.onopen?.();
          this._emit("open", new Event("open"));
        }, 10);
      }
      addEventListener(type: string, listener: (event: Event) => void) {
        const set = this._listeners.get(type) ?? new Set();
        set.add(listener);
        this._listeners.set(type, set);
      }
      removeEventListener(type: string, listener: (event: Event) => void) {
        this._listeners.get(type)?.delete(listener);
      }
      _emit(type: string, event: Event) {
        this._listeners.get(type)?.forEach((listener) => listener(event));
      }
      send(data: string) {
        const msg = JSON.parse(data);
        if (msg.type === "message") {
          setTimeout(() => {
            const delta = new MessageEvent("message", {
              data: JSON.stringify({ type: "text_delta", delta: "Hello" }),
            });
            const done = new MessageEvent("message", {
              data: JSON.stringify({ type: "done", finalMessage: "Hello", costUsd: 0, turns: 1 }),
            });
            this.onmessage?.(delta);
            this._emit("message", delta);
            this.onmessage?.(done);
            this._emit("message", done);
          }, 20);
        }
      }
      close() {
        this.readyState = FakeWebSocket.CLOSED;
        this.onclose?.();
        this._emit("close", new Event("close"));
      }
    }
    (window as any).WebSocket = FakeWebSocket;
  });
});

test("Login page renders and accepts token", async ({ page }) => {
  await page.goto("/login");
  await page.fill("input[placeholder='Token']", "test-token");
  await page.click("text=Save Token");
  await expect(page.locator("text=Token saved.")).toBeVisible();
});

test("Overview page loads and shows agent status card", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("text=Active Sessions")).toBeVisible();
});

test("Approval card renders with APPROVE and DENY buttons", async ({ page }) => {
  await page.goto("/approvals");
  await expect(page.locator("text=Approve")).toBeVisible();
  await expect(page.locator("text=Deny")).toBeVisible();
});

test("Chat page sends a message and receives streaming response", async ({ page }) => {
  await page.goto("/chat");
  await page.waitForSelector("textarea[placeholder='Send a message']");
  await page.fill("textarea[placeholder='Send a message']", "hi");
  await page.keyboard.press("Enter");
  await expect(page.locator("main .bg-green-400.text-black").first()).toContainText("hi");
  await expect(page.getByText("Hello")).toBeVisible();
});

test("Approvals polling fallback fires when WebSocket is disconnected", async ({ page }) => {
  let calls = 0;
  await page.unroute(`${gatewayBase}/api/approvals`);
  await page.route(`${gatewayBase}/api/approvals`, async (route) => {
    calls += 1;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ approvals: [], history: [] }),
    });
  });

  await page.addInitScript(() => {
    class DeadSocket {
      static OPEN = 1;
      static CLOSED = 3;
      readyState = DeadSocket.OPEN;
      onopen: (() => void) | null = null;
      onclose: (() => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      _listeners = new Map<string, Set<(event: Event) => void>>();
      constructor() {
        setTimeout(() => {
          this.readyState = DeadSocket.CLOSED;
          this.onclose?.();
          this._emit("close", new Event("close"));
        }, 5);
      }
      addEventListener(type: string, listener: (event: Event) => void) {
        const set = this._listeners.get(type) ?? new Set();
        set.add(listener);
        this._listeners.set(type, set);
      }
      removeEventListener(type: string, listener: (event: Event) => void) {
        this._listeners.get(type)?.delete(listener);
      }
      _emit(type: string, event: Event) {
        this._listeners.get(type)?.forEach((listener) => listener(event));
      }
      send() {}
      close() {
        this.readyState = DeadSocket.CLOSED;
        this.onclose?.();
        this._emit("close", new Event("close"));
      }
    }
    (window as any).WebSocket = DeadSocket;
  });

  await page.goto("/approvals");
  await page.waitForTimeout(500);
  expect(calls).toBeGreaterThan(1);
});
