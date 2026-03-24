import { test, expect } from "bun:test";
import { EventEmitter } from "node:events";
import { CloudflareTunnel, TunnelManager, type TunnelProvider } from "../src/tunnel.js";

test("CloudflareTunnel returns URL from tunnel events", async () => {
  const emitter = new EventEmitter() as EventEmitter & { stop?: () => void };
  const tunnel = new CloudflareTunnel({
    tunnelFactory: async () => {
      setTimeout(() => emitter.emit("url", "https://example.com"), 0);
      return emitter;
    },
  });
  const result = await tunnel.start(3000);
  expect(result.url).toBe("https://example.com");
  await tunnel.stop();
});

test("TunnelManager tracks status and url", async () => {
  const provider: TunnelProvider = {
    id: "mock",
    async start() {
      return { url: "https://mock.tunnel", provider: "mock" };
    },
    async stop() {},
  };
  const manager = new TunnelManager({ provider: "cloudflare", providerOverride: provider });
  expect(manager.status()).toBe("disconnected");
  const result = await manager.start(3000);
  expect(result.url).toBe("https://mock.tunnel");
  expect(manager.status()).toBe("connected");
  expect(manager.url()).toBe("https://mock.tunnel");
  await manager.stop();
  expect(manager.status()).toBe("disconnected");
});
