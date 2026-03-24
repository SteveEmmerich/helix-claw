"use client";

import { useEffect, useMemo, useState } from "react";
import { StatCard } from "@/components/StatCard";
import { ApprovalCard } from "@/components/ApprovalCard";
import { Button } from "@/components/ui/button";
import { gatewayClient } from "@/lib/gateway-client";
import { useApprovals, useActivityStore } from "@/lib/stores";

export default function OverviewPage() {
  const [sessions, setSessions] = useState(0);
  const [cost, setCost] = useState(0);
  const [rules, setRules] = useState(0);
  const approvals = useApprovals().pending;
  const activityItems = useActivityStore((s) => s.items);
  const activity = useMemo(() => activityItems.slice(0, 3), [activityItems]);

  useEffect(() => {
    gatewayClient.sessions().then((data) => setSessions(data.sessions.length));
    gatewayClient.systemCosts().then((data) => setCost(data.totals.totalCostUsd));
    gatewayClient.schedulerStatus().then((data) => setRules(data.status?.ruleCount ?? 0));
  }, []);

  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-2xl border border-panel2 bg-panel p-6">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-sm text-muted">HelixClaw Overview</div>
            <div className="text-2xl font-semibold">Autonomous agent control center</div>
          </div>
          <Button>Open Quick Chat</Button>
        </div>
      </section>

      <section className="grid gap-4 md:grid-cols-4">
        <StatCard title="Active Sessions" value={sessions.toString()} note="SQLite-backed sessions" />
        <StatCard title="Pending Approvals" value={approvals.length.toString()} note="Safety layer" />
        <StatCard title="Total Cost" value={`$${cost.toFixed(2)}`} note="Aggregate" />
        <StatCard title="Scheduler" value={`${rules} rules`} note="Live status" />
      </section>

      <section className="grid gap-6 md:grid-cols-2">
        <div className="rounded-xl border border-panel2 bg-panel p-5">
          <div className="text-sm font-semibold">Recent Activity</div>
          <div className="mt-4 space-y-3 text-sm text-muted">
            {activity.length === 0 ? (
              <div className="rounded-lg bg-panel2 p-3">No activity yet.</div>
            ) : (
              activity.map((item) => (
                <div key={item.id} className="rounded-lg bg-panel2 p-3">
                  {item.summary}
                </div>
              ))
            )}
          </div>
        </div>
        {approvals[0] ? (
          <ApprovalCard
            id={approvals[0].id}
            title={approvals[0].dryRun.summary}
            details={approvals[0].dryRun.details ?? ""}
            createdAt={approvals[0].createdAt}
            onApprove={() => gatewayClient.approve(approvals[0].id)}
            onDeny={() => gatewayClient.deny(approvals[0].id)}
          />
        ) : (
          <div className="rounded-xl border border-panel2 bg-panel p-5 text-sm text-muted">
            No approvals waiting.
          </div>
        )}
      </section>
    </div>
  );
}
