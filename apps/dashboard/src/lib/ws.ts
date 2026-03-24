"use client";

import { create } from "zustand";
import type { GatewayEvent } from "@helixclaw/client";
import { getHelixClawClient } from "./helix-client";
import {
  useActivityStore,
  useConfigStore,
  useLeakStore,
  useQueueStore,
  useToastStore,
} from "./stores";

export type ConnectionStatus = "connected" | "connecting" | "offline";

interface GatewayStore {
  status: ConnectionStatus;
  setStatus: (status: ConnectionStatus) => void;
}

export const useGatewayStore = create<GatewayStore>((set) => ({
  status: "offline",
  setStatus: (status) => set({ status }),
}));

let audioContext: AudioContext | null = null;
let wired = false;

export function connectGateway() {
  const client = getHelixClawClient();
  useGatewayStore.getState().setStatus("connecting");
  if (!wired) {
    wired = true;
    client.on("connected", () => useGatewayStore.getState().setStatus("connected"));
    client.on("disconnected", () => useGatewayStore.getState().setStatus("offline"));
    client.on("reconnecting", () => useGatewayStore.getState().setStatus("connecting"));
    client.on("message_queued", (event) => {
      const parsed = event as GatewayEvent;
      if (parsed.type !== "message_queued") return;
      useQueueStore.getState().setStatus({ position: parsed.position, processing: false });
      useToastStore.getState().addToast(
        `Message queued (position ${parsed.position})`,
        "info"
      );
    });
    client.on("queue_processing", (event) => {
      const parsed = event as GatewayEvent;
      if (parsed.type !== "queue_processing") return;
      useQueueStore.getState().setStatus({ processing: true });
      useToastStore.getState().addToast("Processing queued message...", "info");
    });
    client.on("config_reloaded", (event) => {
      const parsed = event as GatewayEvent;
      if (parsed.type !== "config_reloaded") return;
      useConfigStore.getState().setConfig({ provider: parsed.provider, model: parsed.model });
      useToastStore.getState().addToast(
        `✓ Now using ${parsed.provider}/${parsed.model}`,
        "success"
      );
    });
    client.on("approval_request", (event) => {
      const parsed = event as GatewayEvent;
      if (parsed.type !== "approval_request") return;
      showNotification("Approval required", parsed.request.dryRun.summary);
      playApprovalBeep();
    });
    client.on("approval_resolved", (event) => {
      const parsed = event as GatewayEvent;
      if (parsed.type !== "approval_resolved") return;
      useToastStore.getState().addToast(
        parsed.status === "approved" ? "Action approved" : "Action denied",
        parsed.status === "approved" ? "success" : "error"
      );
    });
    client.on("leak_detected", (event) => {
      const parsed = event as GatewayEvent;
      if (parsed.type !== "leak_detected") return;
      useLeakStore.getState().upsert(parsed.request);
      showNotification("Sensitive data detected", parsed.request.preview);
      playApprovalBeep();
    });
    client.on("leak_resolved", (event) => {
      const parsed = event as GatewayEvent;
      if (parsed.type !== "leak_resolved") return;
      useLeakStore.getState().remove(parsed.id);
    });
    client.on("self_repair", (event) => {
      const parsed = event as GatewayEvent;
      if (parsed.type !== "self_repair") return;
      useToastStore.getState().addToast(
        `Self-repair: ${parsed.action.replace(/_/g, " ")}`,
        parsed.action === "provider_unhealthy" || parsed.action === "disk_pressure"
          ? "error"
          : "info"
      );
      useActivityStore.getState().add({
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        kind: "self_repair",
        summary: `self_repair: ${parsed.action}`,
      });
    });
    client.on("tool_call", (event) => {
      const parsed = event as GatewayEvent;
      if (parsed.type !== "tool_call") return;
      useActivityStore.getState().add({
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        kind: "tool_call",
        summary: `tool_call: ${parsed.name}`,
      });
    });
    client.on("tool_result", (event) => {
      const parsed = event as GatewayEvent;
      if (parsed.type !== "tool_result") return;
      useActivityStore.getState().add({
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        kind: parsed.isError ? "tool_error" : "tool_result",
        summary: `tool_result: ${parsed.name} ${parsed.isError ? "(error)" : ""}`,
      });
    });
    client.on("done", (event) => {
      const parsed = event as GatewayEvent;
      if (parsed.type !== "done") return;
      useActivityStore.getState().add({
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        kind: "done",
        summary: `done: ${parsed.turns} turns, $${parsed.costUsd.toFixed(4)}`,
      });
    });
    client.on("error", (event) => {
      const parsed = event as GatewayEvent;
      if (parsed.type !== "error") return;
      useActivityStore.getState().add({
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        kind: "error",
        summary: `error: ${parsed.message}`,
      });
    });
  }

  client.connect().catch(() => {
    useGatewayStore.getState().setStatus("offline");
  });
}

function showNotification(title: string, body: string) {
  if (typeof window === "undefined") return;
  if (!("Notification" in window)) return;

  if (Notification.permission === "granted") {
    new Notification(title, { body });
    return;
  }
  if (Notification.permission !== "denied") {
    Notification.requestPermission().then((permission) => {
      if (permission === "granted") new Notification(title, { body });
    });
  }
}

function playApprovalBeep() {
  if (typeof window === "undefined") return;
  try {
    if (!audioContext) {
      audioContext = new AudioContext();
    }
    const ctx = audioContext;
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = 880;
    gain.gain.value = 0.05;
    oscillator.connect(gain);
    gain.connect(ctx.destination);
    oscillator.start();
    oscillator.stop(ctx.currentTime + 0.12);
  } catch {
    // ignore audio failures
  }
}

export function sendGatewayMessage(_payload: unknown) {
  // No-op: chat uses REST streaming via HelixClawClient.
}
