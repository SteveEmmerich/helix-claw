"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { gatewayClient, type SessionSummary } from "@/lib/gateway-client";

export default function SessionsPage() {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);

  useEffect(() => {
    gatewayClient.sessions().then((data) => setSessions(data.sessions));
  }, []);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <div className="text-lg font-semibold">Sessions</div>
        <Button variant="secondary">New Session</Button>
      </div>
      <div className="rounded-xl border border-panel2 bg-panel p-5 text-sm text-muted">
        <div className="space-y-3">
          {sessions.length === 0 ? (
            <div className="rounded-lg bg-panel2 p-3">No sessions yet.</div>
          ) : (
            sessions.map((session) => (
              <div key={session.id} className="flex items-center justify-between rounded-lg bg-panel2 p-3">
                <div>{session.title ?? session.id}</div>
                <Button variant="ghost">Delete</Button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
