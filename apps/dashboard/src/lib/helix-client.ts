"use client";

import { HelixClawClient, useHelixClaw } from "@helixclaw/client";
import { useMemo } from "react";

function baseUrl(): string {
  return (
    process.env["NEXT_PUBLIC_HELIXCLAW_GATEWAY_URL"] ??
    process.env["HELIXCLAW_GATEWAY_URL"] ??
    "http://localhost:3000"
  );
}

function resolveToken(): string {
  if (typeof window !== "undefined") {
    const stored = window.localStorage.getItem("helixclaw_token");
    if (stored && stored.trim()) return stored.trim();
  }
  return process.env["NEXT_PUBLIC_HELIXCLAW_DASHBOARD_TOKEN"] ?? "helixclaw";
}

let cachedClient: { token: string; url: string; client: HelixClawClient } | null = null;

export function getHelixClawClient(): HelixClawClient {
  const url = baseUrl();
  const token = resolveToken();
  if (!cachedClient || cachedClient.token !== token || cachedClient.url !== url) {
    cachedClient = { token, url, client: new HelixClawClient({ url, token }) };
  }
  return cachedClient.client;
}

export function useDashboardClient(): HelixClawClient {
  const config = useMemo(() => ({ url: baseUrl(), token: resolveToken() }), []);
  return useHelixClaw(config);
}

export function resetHelixClawClient(): void {
  cachedClient = null;
}
