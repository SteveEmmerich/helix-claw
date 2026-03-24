"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ConnectionBadge } from "./Status";
import { gatewayClient } from "@/lib/gateway-client";
import { useApprovals, useConfigStore, useLeakStore } from "@/lib/stores";

const links = [
  { href: "/", label: "Overview" },
  { href: "/chat", label: "Chat" },
  { href: "/activity", label: "Activity" },
  { href: "/approvals", label: "Approvals" },
  { href: "/scheduler", label: "Scheduler" },
  { href: "/sessions", label: "Sessions" },
  { href: "/skills", label: "Skills" },
  { href: "/memory", label: "Memory" },
  { href: "/config", label: "Config" },
  { href: "/system", label: "System" },
];

export function Sidebar() {
  const provider = useConfigStore((s) => s.provider);
  const model = useConfigStore((s) => s.model);
  const ollamaStatus = useConfigStore((s) => s.ollamaStatus);
  const approvalsCount = useApprovals().pending.length;
  const leakCount = useLeakStore((s) => s.pending.length);
  const [skillCount, setSkillCount] = useState<number | null>(null);
  const [tunnel, setTunnel] = useState<{ url: string | null; status: string } | null>(null);
  const isConnected = provider
    ? provider !== "ollama" || ollamaStatus === "connected"
    : false;
  const providerLabel = provider ? `${provider[0]?.toUpperCase()}${provider.slice(1)}` : "Unknown";
  const statusText =
    provider === "ollama"
      ? ollamaStatus === "connected"
        ? "Ollama connected"
        : "Ollama disconnected"
      : "Ollama n/a";
  const badgeTitle = useMemo(() => {
    const modelText = model ?? "unknown model";
    const skillsText = `${skillCount ?? 0} skills installed`;
    return `${modelText} via ${providerLabel} · ${skillsText} · ${statusText}`;
  }, [model, providerLabel, skillCount, statusText]);

  useEffect(() => {
    let active = true;
    gatewayClient
      .skills()
      .then((data) => {
        if (!active) return;
        setSkillCount(data.skills.length);
      })
      .catch(() => {
        if (!active) return;
        setSkillCount(0);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    gatewayClient
      .systemHealth()
      .then((data) => {
        if (!active) return;
        setTunnel({ url: data.tunnel?.url ?? null, status: data.tunnel?.status ?? "disconnected" });
      })
      .catch(() => {
        if (!active) return;
        setTunnel(null);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <aside className="flex h-full w-60 flex-col gap-4 border-r border-panel bg-panel px-4 py-6">
      <div className="text-lg font-semibold">HelixClaw</div>
      <ConnectionBadge />
      <nav className="flex flex-col gap-2 text-sm">
        {links.map((link) => (
          <Link
            key={link.href}
            href={link.href}
            className="rounded-md px-3 py-2 text-muted hover:bg-panel2 hover:text-text"
          >
            <div className="flex items-center justify-between">
              <span>{link.label}</span>
              {link.href === "/approvals" && approvalsCount > 0 ? (
                <span className="rounded-full bg-green-400 px-2 py-0.5 text-[10px] font-semibold text-black">
                  {approvalsCount}
                </span>
              ) : null}
            </div>
          </Link>
        ))}
        {leakCount > 0 ? (
          <div className="flex items-center justify-between rounded-md border border-red-500/40 bg-panel2 px-3 py-2 text-xs text-red-200">
            <span className="flex items-center gap-2">
              <span className="text-red-400">🔐</span>
              Leaks
            </span>
            <span className="rounded-full bg-red-500 px-2 py-0.5 text-[10px] font-semibold text-white">
              {leakCount}
            </span>
          </div>
        ) : null}
      </nav>
      <Link
        href="/config"
        className="rounded-md border border-panel2 bg-panel2 px-3 py-2 text-xs text-muted hover:text-text"
        title={badgeTitle}
      >
        <div className="flex items-center gap-2">
          <span
            className={`h-2 w-2 rounded-full ${
              isConnected ? "bg-green-400" : "bg-red-500"
            }`}
          />
          <span className="truncate">
            {provider && model ? `${provider} / ${model}` : "Provider: loading"}
          </span>
        </div>
      </Link>
      {tunnel?.url ? (
        <div
          className="flex items-center gap-2 rounded-md border border-panel2 bg-panel2 px-3 py-2 text-xs text-muted"
          title={`Public URL: ${tunnel.url}`}
        >
          <span className="text-green-400">🌐</span>
          <span className="truncate">Tunnel active</span>
        </div>
      ) : null}
      <div className="mt-auto border-t border-panel2 pt-4">
        <Link
          href="/onboarding"
          className="flex items-center gap-2 rounded-md px-3 py-2 text-sm text-muted hover:bg-panel2 hover:text-text"
        >
          <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-panel2 text-[10px] text-green-400">
            ?
          </span>
          Setup Guide
        </Link>
      </div>
    </aside>
  );
}
