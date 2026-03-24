"use client";

import { create } from "zustand";
import { useApprovals as useClientApprovals, useChat as useClientChat } from "@helixclaw/client";
import type { ChatMessage } from "@helixclaw/client";
import type { LeakApprovalRequest } from "./gateway-client";
import { getHelixClawClient } from "./helix-client";

export interface ActivityItem {
  id: string;
  timestamp: number;
  kind: string;
  summary: string;
}

interface ActivityStore {
  items: ActivityItem[];
  add: (item: ActivityItem) => void;
}

interface Toast {
  id: string;
  message: string;
  tone?: "success" | "info" | "error";
}

interface ToastStore {
  toasts: Toast[];
  addToast: (message: string, tone?: Toast["tone"]) => void;
  removeToast: (id: string) => void;
}

interface ConfigStore {
  provider: string | null;
  model: string | null;
  ollamaStatus: "connected" | "disconnected" | null;
  setConfig: (config: { provider?: string; model?: string; ollamaStatus?: "connected" | "disconnected" }) => void;
}

interface LeakStore {
  pending: LeakApprovalRequest[];
  setPending: (items: LeakApprovalRequest[]) => void;
  upsert: (request: LeakApprovalRequest) => void;
  remove: (id: string) => void;
}

export const useActivityStore = create<ActivityStore>((set) => ({
  items: [],
  add: (item) => set((state) => ({ items: [item, ...state.items].slice(0, 200) })),
}));

export const useToastStore = create<ToastStore>((set, get) => ({
  toasts: [],
  addToast: (message, tone = "info") => {
    const id = crypto.randomUUID();
    set((state) => ({ toasts: [...state.toasts, { id, message, tone }] }));
    setTimeout(() => {
      get().removeToast(id);
    }, 3000);
  },
  removeToast: (id) => set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),
}));

export const useConfigStore = create<ConfigStore>((set) => ({
  provider: null,
  model: null,
  ollamaStatus: null,
  setConfig: (config) =>
    set((state) => ({
      provider: config.provider ?? state.provider,
      model: config.model ?? state.model,
      ollamaStatus: config.ollamaStatus ?? state.ollamaStatus,
    })),
}));

export const useLeakStore = create<LeakStore>((set, get) => ({
  pending: [],
  setPending: (items) => set({ pending: items }),
  upsert: (request) => {
    const pending = [...get().pending];
    const idx = pending.findIndex((item) => item.id === request.id);
    if (idx >= 0) pending[idx] = request;
    else pending.unshift(request);
    set({ pending });
  },
  remove: (id) =>
    set((state) => ({
      pending: state.pending.filter((item) => item.id !== id),
    })),
}));

interface QueueStore {
  status: { position?: number; processing: boolean } | null;
  setStatus: (status: { position?: number; processing: boolean } | null) => void;
}

export const useQueueStore = create<QueueStore>((set) => ({
  status: null,
  setStatus: (status) => set({ status }),
}));

export function useChat() {
  const client = getHelixClawClient();
  return useClientChat(client);
}

export function useApprovals() {
  const client = getHelixClawClient();
  return useClientApprovals(client, { removeDelayMs: 300 });
}

export type { ChatMessage };
