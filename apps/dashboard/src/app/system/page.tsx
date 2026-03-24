"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { gatewayClient } from "@/lib/gateway-client";
import { LineChart, Line, ResponsiveContainer, XAxis, YAxis, Tooltip } from "recharts";

interface CostPoint {
  name: string;
  cost: number;
}

export default function SystemPage() {
  const [data, setData] = useState<CostPoint[]>([]);
  const [total, setTotal] = useState(0);
  const [health, setHealth] = useState<{
    ok: boolean;
    uptime: number;
    activeSessions: number;
    activeApprovals: number;
    schedulerRunning: boolean;
    lastTickAt: number | null;
    version: string;
    selfRepair?: {
      running: boolean;
      lastCheckAt: string | null;
      stuckSessionsRecovered: number;
      stuckTicksRecovered: number;
      providerHealthy: boolean;
      providerFailures: number;
    } | null;
    tunnel?: {
      status: "connected" | "connecting" | "disconnected";
      url: string | null;
      provider: string | null;
    } | null;
  } | null>(null);

  const load = () => {
    gatewayClient.systemCosts().then((res) => {
      setTotal(res.totals.totalCostUsd);
      const points = res.byDay.map((d) => ({
        name: d.date.slice(5),
        cost: d.totalCostUsd,
      }));
      setData(points);
    });
    gatewayClient.systemHealth().then((res) => setHealth(res));
  };

  useEffect(() => {
    load();
  }, []);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <div className="text-lg font-semibold">System Health</div>
        <Button variant="secondary" onClick={load}>Refresh</Button>
      </div>
      <div className="rounded-xl border border-panel2 bg-panel p-5 text-sm text-muted">
        <div className="space-y-3">
          <div className="rounded-lg bg-panel2 p-3">
            Gateway: {health?.ok ? "healthy" : "unknown"} · Uptime:{" "}
            {health ? `${Math.floor(health.uptime)}s` : "—"}
          </div>
          <div className="rounded-lg bg-panel2 p-3">
            Scheduler: {health?.schedulerRunning ? "active" : "stopped"} · Last tick:{" "}
            {health?.lastTickAt ? new Date(health.lastTickAt).toLocaleString() : "—"}
          </div>
          <div className="rounded-lg bg-panel2 p-3">
            Active sessions: {health?.activeSessions ?? "—"} · Active approvals:{" "}
            {health?.activeApprovals ?? "—"}
          </div>
          <div className="rounded-lg bg-panel2 p-3">
            Self-repair: {health?.selfRepair?.running ? "running" : "stopped"} · Last check:{" "}
            {health?.selfRepair?.lastCheckAt
              ? new Date(health.selfRepair.lastCheckAt).toLocaleString()
              : "—"}
            <div className="mt-1 text-xs text-muted">
              Recovered sessions: {health?.selfRepair?.stuckSessionsRecovered ?? 0} · Recovered
              ticks: {health?.selfRepair?.stuckTicksRecovered ?? 0}
            </div>
            <div className="text-xs text-muted">
              Provider: {health?.selfRepair?.providerHealthy ? "healthy" : "unhealthy"} · Failures:{" "}
              {health?.selfRepair?.providerFailures ?? 0}
            </div>
          </div>
          <div className="rounded-lg bg-panel2 p-3">
            Tunnel: {health?.tunnel?.status ?? "disconnected"}{" "}
            {health?.tunnel?.url ? `· ${health.tunnel.url}` : ""}
          </div>
          <div className="rounded-lg bg-panel2 p-3">Total cost: ${total.toFixed(4)}</div>
        </div>
      </div>
      <div className="rounded-xl border border-panel2 bg-panel p-5">
        <div className="mb-3 text-sm font-semibold">Cost by Day (last 30 days)</div>
        <div className="h-64">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data}>
              <XAxis dataKey="name" stroke="#9ca3af" />
              <YAxis stroke="#9ca3af" />
              <Tooltip />
              <Line type="monotone" dataKey="cost" stroke="#00ff88" strokeWidth={2} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}
