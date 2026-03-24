"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { gatewayClient, type TickRecord } from "@/lib/gateway-client";

export default function SchedulerPage() {
  const [history, setHistory] = useState<TickRecord[]>([]);
  const [ruleCount, setRuleCount] = useState(0);

  useEffect(() => {
    gatewayClient.schedulerStatus().then((data) => {
      setHistory(data.history);
      setRuleCount(data.status?.ruleCount ?? 0);
    });
  }, []);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <div className="text-lg font-semibold">Scheduler Rules ({ruleCount})</div>
        <Button>Add Rule</Button>
      </div>
      <div className="rounded-xl border border-panel2 bg-panel p-5 text-sm text-muted">
        <div className="space-y-3">
          {history.length === 0 ? (
            <div className="rounded-lg bg-panel2 p-3">No tick history yet.</div>
          ) : (
            history.map((tick) => (
              <div key={tick.id} className="rounded-lg bg-panel2 p-3">
                {tick.ruleId} — {tick.status}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
