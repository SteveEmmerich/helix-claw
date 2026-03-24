import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";

interface ApprovalCardProps {
  id: string;
  title: string;
  details: string;
  createdAt: number;
  timeoutMs?: number;
  onApprove?: () => void;
  onDeny?: () => void;
  removing?: boolean;
}

function formatCountdown(ms: number): string {
  const clamped = Math.max(0, ms);
  const totalSeconds = Math.floor(clamped / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes.toString().padStart(2, "0")}:${seconds.toString().padStart(2, "0")}`;
}

export function ApprovalCard({
  id,
  title,
  details,
  createdAt,
  timeoutMs = 5 * 60_000,
  onApprove,
  onDeny,
  removing,
}: ApprovalCardProps) {
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const countdown = useMemo(() => {
    const expiresAt = createdAt + timeoutMs;
    return formatCountdown(expiresAt - now);
  }, [createdAt, timeoutMs, now]);

  return (
    <div
      className={`rounded-xl border border-accent/40 bg-panel p-4 shadow-[0_0_0_1px_rgba(0,255,136,0.2)] transition-opacity duration-300 ${
        removing ? "animate-fade-out opacity-0" : ""
      }`}
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="text-sm font-semibold text-accent">Approval Required</div>
          <div className="mt-1 text-lg font-semibold text-text">{title}</div>
          <div className="mt-2 text-sm text-muted">{details}</div>
          <div className="mt-3 text-xs text-warn">Time remaining: {countdown}</div>
        </div>
        <div className="text-xs text-muted">{id}</div>
      </div>
      <div className="mt-4 flex gap-2">
        <Button variant="primary" onClick={onApprove}>Approve</Button>
        <Button variant="danger" onClick={onDeny}>Deny</Button>
      </div>
    </div>
  );
}
