"use client";

import { Button } from "@/components/ui/button";
import { useActivityStore } from "@/lib/stores";

export default function ActivityPage() {
  const items = useActivityStore((s) => s.items);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <div className="text-lg font-semibold">Activity Feed</div>
        <Button variant="secondary">Filter</Button>
      </div>
      <div className="rounded-xl border border-panel2 bg-panel p-5 text-sm text-muted">
        {items.length === 0 ? (
          <div className="text-sm text-muted">No activity yet.</div>
        ) : (
          <div className="space-y-3">
            {items.map((item) => (
              <div key={item.id} className="rounded-lg bg-panel2 p-3">
                [{new Date(item.timestamp).toLocaleTimeString()}] {item.summary}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
