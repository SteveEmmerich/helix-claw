"use client";

import { useEffect, useState } from "react";
import { gatewayClient } from "@/lib/gateway-client";
import { useLeakStore } from "@/lib/stores";
import { Button } from "@/components/ui/button";

function formatCountdown(ms: number): string {
  const clamped = Math.max(0, ms);
  const totalSeconds = Math.floor(clamped / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes.toString().padStart(2, "0")}:${seconds.toString().padStart(2, "0")}`;
}

export function LeakNotificationHost() {
  const leaks = useLeakStore((s) => s.pending);
  const remove = useLeakStore((s) => s.remove);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  if (leaks.length === 0) return null;

  return (
    <div className="fixed bottom-6 right-6 z-50 flex w-[360px] flex-col gap-3">
      {leaks.map((leak) => {
        const remaining = 120_000 - (now - leak.createdAt);
        return (
          <div
            key={leak.id}
            className="rounded-xl border border-red-500/50 bg-panel p-4 text-sm shadow-lg"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-red-400">🔐 Sensitive data detected</div>
                <div className="mt-1 text-sm text-text">Tool: {leak.toolName}</div>
                <div className="text-xs text-muted">Type: {leak.leakTypes.join(", ")}</div>
                <div className="mt-2 text-xs text-muted">{leak.preview}</div>
              </div>
              <div className="text-xs text-muted">{formatCountdown(remaining)}</div>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                size="sm"
                onClick={() => gatewayClient.leakApproveRedacted(leak.id).then(() => remove(leak.id))}
              >
                Send redacted
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  gatewayClient.leakApproveOriginal(leak.id).then(() => remove(leak.id))
                }
              >
                Send original
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => gatewayClient.leakAllowlist(leak.id).then(() => remove(leak.id))}
              >
                Never ask again
              </Button>
              <Button
                size="sm"
                variant="danger"
                onClick={() => gatewayClient.leakDeny(leak.id).then(() => remove(leak.id))}
              >
                Block
              </Button>
            </div>
            <div className="mt-2 text-[10px] text-muted">Auto-approving redacted on timeout.</div>
          </div>
        );
      })}
    </div>
  );
}
