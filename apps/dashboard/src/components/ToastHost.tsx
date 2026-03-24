"use client";

import { useToastStore } from "@/lib/stores";

export function ToastHost() {
  const toasts = useToastStore((s) => s.toasts);

  if (toasts.length === 0) return null;

  return (
    <div className="fixed right-6 top-6 z-50 flex w-80 flex-col gap-2">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className="rounded-lg border border-panel2 bg-panel px-4 py-3 text-sm text-text shadow-lg"
        >
          <div className={toast.tone === "success" ? "text-green-400" : "text-text"}>{toast.message}</div>
        </div>
      ))}
    </div>
  );
}
