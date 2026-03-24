import type { EventEmitter } from "node:events";

export interface TunnelProvider {
  readonly id: string;
  start(localPort: number): Promise<TunnelResult>;
  stop(): Promise<void>;
}

export interface TunnelResult {
  url: string;
  provider: string;
}

export interface TunnelConfig {
  provider: "cloudflare" | "ngrok" | "none";
  ngrokAuthToken?: string;
  reconnect?: boolean;
  providerOverride?: TunnelProvider;
}

type TunnelInstance = EventEmitter & { stop?: () => void };

export class CloudflareTunnel implements TunnelProvider {
  readonly id = "cloudflare";
  #tunnel: TunnelInstance | null = null;
  readonly #factory?: (localPort: number) => Promise<TunnelInstance>;

  constructor(opts?: { tunnelFactory?: (localPort: number) => Promise<TunnelInstance> }) {
    this.#factory = opts?.tunnelFactory;
  }

  async start(localPort: number): Promise<TunnelResult> {
    const tunnel = this.#factory
      ? await this.#factory(localPort)
      : await createCloudflareTunnel(localPort);
    this.#tunnel = tunnel;
    const url = await waitForUrl(tunnel);
    return { url, provider: this.id };
  }

  async stop(): Promise<void> {
    this.#tunnel?.stop?.();
    this.#tunnel = null;
  }
}

export class NgrokTunnel implements TunnelProvider {
  readonly id = "ngrok";
  readonly #config: { authToken: string };
  #listener: { url?: () => string; close?: () => Promise<void> } | null = null;

  constructor(config: { authToken: string }) {
    this.#config = config;
  }

  async start(localPort: number): Promise<TunnelResult> {
    const ngrok = await import("@ngrok/ngrok");
    const listener = await ngrok.connect({
      addr: localPort,
      authtoken: this.#config.authToken,
    });
    this.#listener = listener;
    const url = listener.url?.();
    if (!url) throw new Error("ngrok did not return URL");
    return { url, provider: this.id };
  }

  async stop(): Promise<void> {
    if (this.#listener?.close) await this.#listener.close();
    const ngrok = await import("@ngrok/ngrok");
    if (typeof ngrok.disconnect === "function") await ngrok.disconnect();
    this.#listener = null;
  }
}

export class TunnelManager {
  readonly #config: TunnelConfig;
  #provider: TunnelProvider | null = null;
  #status: "connected" | "connecting" | "disconnected" = "disconnected";
  #url: string | null = null;
  #providerId: string | null = null;

  constructor(config: TunnelConfig) {
    this.#config = config;
  }

  async start(localPort: number): Promise<TunnelResult> {
    if (this.#config.provider === "none") {
      this.#status = "disconnected";
      throw new Error("Tunnel provider not configured");
    }
    this.#status = "connecting";
    if (this.#config.providerOverride) {
      this.#provider = this.#config.providerOverride;
    } else if (this.#config.provider === "cloudflare") {
      this.#provider = new CloudflareTunnel();
    } else {
      if (!this.#config.ngrokAuthToken) {
        throw new Error("NGROK_AUTH_TOKEN missing");
      }
      this.#provider = new NgrokTunnel({ authToken: this.#config.ngrokAuthToken });
    }
    const result = await this.#provider.start(localPort);
    this.#status = "connected";
    this.#url = result.url;
    this.#providerId = result.provider;
    return result;
  }

  async stop(): Promise<void> {
    if (this.#provider) await this.#provider.stop();
    this.#provider = null;
    this.#status = "disconnected";
    this.#url = null;
    this.#providerId = null;
  }

  url(): string | null {
    return this.#url;
  }

  status(): "connected" | "connecting" | "disconnected" {
    return this.#status;
  }

  provider(): string | null {
    return this.#providerId;
  }
}

async function createCloudflareTunnel(localPort: number): Promise<TunnelInstance> {
  const { Tunnel } = await import("cloudflared");
  try {
    return Tunnel.quick({ url: `http://localhost:${localPort}` }) as TunnelInstance;
  } catch {
    return Tunnel.quick() as TunnelInstance;
  }
}

async function waitForUrl(tunnel: TunnelInstance): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Tunnel timeout")), 30_000);
    const onUrl = (url: string) => {
      clearTimeout(timer);
      resolve(url);
    };
    const withOnce = tunnel as { once?: (event: string, cb: (url: string) => void) => void };
    if (typeof withOnce.once === "function") {
      withOnce.once("url", onUrl);
      return;
    }
    const withOn = tunnel as { on?: (event: string, cb: (url: string) => void) => void };
    if (typeof withOn.on === "function") {
      withOn.on("url", onUrl);
      return;
    }
    reject(new Error("Tunnel does not emit url"));
  });
}
