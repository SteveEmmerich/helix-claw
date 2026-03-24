"use client";

import { useGatewayStore } from "@/lib/ws";

export function ConnectionBadge() {
  const status = useGatewayStore((s) => s.status);
  const label = status === "connected" ? "Connected" : status === "connecting" ? "Connecting" : "Offline";
  const color =
    status === "connected" ? "bg-accent text-black" : status === "connecting" ? "bg-warn text-black" : "bg-danger text-black";

  return (
    <div className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold ${color}`}>
      <span className="h-2 w-2 rounded-full bg-black/70" />
      {label}
    </div>
  );
}
