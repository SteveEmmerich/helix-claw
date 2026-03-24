import type { ApprovalRequest, SafetyNotifier } from "../index.js";

export interface WebhookNotifierConfig {
  readonly url: string;
  readonly headers?: Record<string, string>;
  readonly timeoutMs?: number;
}

export class WebhookNotifier implements SafetyNotifier {
  readonly id = "webhook";
  readonly #url: string;
  readonly #headers: Record<string, string>;
  readonly #timeoutMs: number;

  constructor(config: WebhookNotifierConfig) {
    this.#url = config.url;
    this.#headers = { "Content-Type": "application/json", ...(config.headers ?? {}) };
    this.#timeoutMs = config.timeoutMs ?? 5_000;
  }

  async notify(request: ApprovalRequest): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.#timeoutMs);
    try {
      const res = await fetch(this.#url, {
        method: "POST",
        headers: this.#headers,
        body: JSON.stringify(request),
        signal: controller.signal,
      });
      if (!res.ok) {
        console.error(`[safety] Webhook notifier failed: HTTP ${res.status}`);
      }
    } catch (e) {
      console.error("[safety] Webhook notifier error:", e);
    } finally {
      clearTimeout(timer);
    }
  }
}
