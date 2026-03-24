"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { gatewayClient, type SessionSummary } from "@/lib/gateway-client";
import { useApprovals, useChat, useConfigStore, useQueueStore } from "@/lib/stores";
import { getHelixClawClient } from "@/lib/helix-client";
import type { GatewayEvent } from "@helixclaw/client";
import { ApprovalCard } from "@/components/ApprovalCard";

type StoredMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | Array<{ type: string; text?: string }> }
  | {
      role: "assistant";
      content: Array<{ type: string; text?: string; name?: string; input?: unknown }>;
    }
  | { role: "tool"; content: Array<{ type: string; content?: string; isError?: boolean }> };

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (!part || typeof part !== "object") return "";
      const value = part as { type?: string; text?: string };
      if (value.type === "text" && value.text) return value.text;
      if (value.type === "document" && value.text) return value.text;
      return "";
    })
    .join("");
}

function toChatMessages(messages: StoredMessage[]) {
  const output: Array<{
    id: string;
    role: "user" | "assistant" | "tool" | "error" | "thinking";
    content: string;
    toolName?: string;
    details?: string;
  }> = [];

  for (const message of messages) {
    if (message.role === "user") {
      output.push({
        id: crypto.randomUUID(),
        role: "user",
        content: extractText(message.content),
      });
      continue;
    }
    if (message.role === "assistant") {
      const parts = Array.isArray(message.content) ? message.content : [];
      const text = parts
        .filter((part) => part.type === "text")
        .map((part) => part.text ?? "")
        .join("");
      if (text.trim()) {
        output.push({
          id: crypto.randomUUID(),
          role: "assistant",
          content: text,
        });
      }
      for (const part of parts.filter((part) => part.type === "tool_call")) {
        output.push({
          id: crypto.randomUUID(),
          role: "tool",
          content: `tool_call: ${part.name ?? "tool"}`,
          toolName: part.name ?? "tool",
          details: JSON.stringify(part.input ?? {}, null, 2),
        });
      }
      continue;
    }
    if (message.role === "tool") {
      for (const part of message.content ?? []) {
        output.push({
          id: crypto.randomUUID(),
          role: "tool",
          content: "tool_result",
          toolName: part.type === "tool_result" ? "tool_result" : "tool_result",
          details: part.content ?? "",
        });
      }
    }
  }

  return output;
}

export default function ChatPage() {
  const [input, setInput] = useState("");
  const [awaitingFirstDelta, setAwaitingFirstDelta] = useState(false);
  const [awaitingFromIndex, setAwaitingFromIndex] = useState(0);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [pendingTitle, setPendingTitle] = useState<string | null>(null);
  const [pendingTitleSessionId, setPendingTitleSessionId] = useState<string | null>(null);
  const [restoredSessionId, setRestoredSessionId] = useState<string | null>(null);
  const lastLoadedSessionId = useRef<string | null>(null);
  const {
    messages,
    sessionId,
    setSessionId,
    setMessages,
    appendMessage,
    isStreaming: streaming,
    lastMeta,
    send,
    abort,
  } = useChat();
  const { pending: approvals, removingIds: removingApprovals } = useApprovals();
  const queueStatus = useQueueStore((s) => s.status);
  const setQueueStatus = useQueueStore((s) => s.setStatus);
  const provider = useConfigStore((s) => s.provider);
  const model = useConfigStore((s) => s.model);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const refreshSessions = useCallback(() => {
    gatewayClient
      .sessions()
      .then((data) => {
        const sorted = [...data.sessions].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 10);
        setSessions(sorted);
      })
      .catch(() => {
        setSessions([]);
      });
  }, []);

  const loadSession = useCallback(async (id: string) => {
    try {
      const data = await gatewayClient.session(id);
      const stored = (data.session.messages ?? []) as StoredMessage[];
      setMessages(toChatMessages(stored));
      setSessionId(id);
    } catch {
      // ignore
    }
  }, [setMessages, setSessionId]);

  useEffect(() => {
    refreshSessions();
  }, [refreshSessions]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const stored =
      window.sessionStorage.getItem("active_session") ??
      window.localStorage.getItem("helixclaw_last_session_id");
    if (!stored) return;
    if (lastLoadedSessionId.current === stored) return;
    lastLoadedSessionId.current = stored;
    loadSession(stored).catch(() => {
      window.sessionStorage.removeItem("active_session");
      window.localStorage.removeItem("helixclaw_last_session_id");
    });
    setRestoredSessionId(stored);
  }, [loadSession]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (sessionId) {
      window.sessionStorage.setItem("active_session", sessionId);
      window.localStorage.setItem("helixclaw_last_session_id", sessionId);
    } else {
      window.sessionStorage.removeItem("active_session");
      window.localStorage.removeItem("helixclaw_last_session_id");
    }
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId) return;
    if (messages.length > 0) return;
    if (lastLoadedSessionId.current === sessionId) return;
    lastLoadedSessionId.current = sessionId;
    loadSession(sessionId).catch(() => {});
  }, [loadSession, messages.length, sessionId]);

  useEffect(() => {
    if (!restoredSessionId) return;
    const timer = setTimeout(() => setRestoredSessionId(null), 5000);
    return () => clearTimeout(timer);
  }, [restoredSessionId]);

  useEffect(() => {
    const client = getHelixClawClient();
    const onRequest = (event: GatewayEvent) => {
      if (event.type !== "approval_request") return;
      if (!sessionId) return;
      appendMessage({
        id: crypto.randomUUID(),
        role: "approval",
        content: event.request.dryRun.summary,
        approvalId: event.request.id,
      });
    };
    const onResolved = (event: GatewayEvent) => {
      if (event.type !== "approval_resolved") return;
      setMessages((prev) => prev.filter((msg) => msg.approvalId !== event.id));
    };
    client.on("approval_request", onRequest);
    client.on("approval_resolved", onResolved);
    return () => {
      client.off("approval_request", onRequest);
      client.off("approval_resolved", onResolved);
    };
  }, [appendMessage, sessionId, setMessages]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streaming]);

  useEffect(() => {
    if (!streaming) {
      document.title = "HelixClaw";
      setAwaitingFirstDelta(false);
      return;
    }
    document.title = "HelixClaw is thinking...";
    if (messages.slice(awaitingFromIndex).some((msg) => msg.role === "assistant")) {
      setAwaitingFirstDelta(false);
    }
    return () => {
      document.title = "HelixClaw";
    };
  }, [messages, streaming, awaitingFromIndex]);

  useEffect(() => {
    if (!pendingTitle || !pendingTitleSessionId) return;
    if (streaming) return;
    if (sessionId !== pendingTitleSessionId) return;
    if (!messages.some((msg) => msg.role === "assistant")) return;
    gatewayClient
      .updateSession(pendingTitleSessionId, { title: pendingTitle })
      .then(() => refreshSessions())
      .catch(() => {});
    setPendingTitle(null);
    setPendingTitleSessionId(null);
  }, [messages, pendingTitle, pendingTitleSessionId, refreshSessions, sessionId, streaming]);

  useEffect(() => {
    if (!lastMeta || !sessionId) return;
    refreshSessions();
  }, [lastMeta, refreshSessions, sessionId]);

  const startNewChat = useCallback(() => {
    setMessages([]);
    setSessionId(undefined);
    setRestoredSessionId(null);
  }, [setMessages, setRestoredSessionId, setSessionId]);

  const sendMessage = useCallback(async () => {
    if (!input.trim()) return;
    const id = sessionId ?? crypto.randomUUID();
    if (!sessionId) setSessionId(id);
    setRestoredSessionId(null);
    if (messages.length === 0) {
      setPendingTitle(input.trim().slice(0, 40));
      setPendingTitleSessionId(id);
    }
    setQueueStatus(null);
    setAwaitingFirstDelta(true);
    setAwaitingFromIndex(messages.length);
    setInput("");
    await send(input);
  }, [
    input,
    messages.length,
    sessionId,
    setRestoredSessionId,
    setSessionId,
    send,
    setQueueStatus,
  ]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        startNewChat();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        sendMessage();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        if (!sessionId) return;
        abort();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [abort, sendMessage, sessionId, startNewChat]);

  const activeSessionSummary = useMemo(
    () => sessions.find((entry) => entry.id === sessionId) ?? null,
    [sessions, sessionId]
  );

  const exportConversation = () => {
    const title = activeSessionSummary?.title ?? "Untitled";
    const date = new Date().toLocaleString();
    const modelLabel = provider && model ? `${provider} / ${model}` : "unknown";
    const cost = activeSessionSummary?.totalCostUsd ?? lastMeta?.costUsd ?? 0;
    const lines = [
      `# Session: ${title}`,
      `Date: ${date}`,
      `Model: ${modelLabel}`,
      `Cost: $${cost.toFixed(4)}`,
      "",
    ];
    for (const msg of messages) {
      if (msg.role === "user") {
        lines.push(`**User:** ${msg.content}`, "");
      }
      if (msg.role === "assistant") {
        lines.push(`**HelixClaw:** ${msg.content}`, "");
      }
    }
    const blob = new Blob([lines.join("\n")], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${title.replace(/\s+/g, "-").toLowerCase() || "session"}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const showApprovalsInline = Boolean(sessionId) && approvals.length > 0;

  return (
    <div className="flex gap-6">
      <div className="w-64 shrink-0 rounded-xl border border-panel2 bg-panel p-4">
        <div className="flex items-center justify-between">
          <div className="text-sm font-semibold">Sessions</div>
          <Button variant="secondary" size="sm" onClick={startNewChat}>
            New chat
          </Button>
        </div>
        <div className="mt-4 flex flex-col gap-2">
          {sessions.length === 0 ? (
            <div className="text-xs text-muted">No sessions yet.</div>
          ) : null}
          {sessions.map((session) => (
            <button
              key={session.id}
              className={`rounded-lg border px-3 py-2 text-left text-xs transition ${
                session.id === sessionId
                  ? "border-green-400 bg-panel2 text-text"
                  : "border-panel2 bg-panel text-muted hover:bg-panel2 hover:text-text"
              }`}
              onClick={() => loadSession(session.id)}
              type="button"
            >
              <div className="truncate text-sm font-semibold text-text">
                {session.title ?? session.excerpt ?? "Untitled session"}
              </div>
              <div className="mt-1 flex items-center justify-between text-[11px] text-muted">
                <span>{new Date(session.updatedAt).toLocaleString()}</span>
                <span className="flex items-center gap-2">
                  {restoredSessionId === session.id ? (
                    <span className="rounded-full border border-green-400 px-2 py-0.5 text-[10px] font-semibold text-green-400">
                      Restored
                    </span>
                  ) : null}
                  <span>${(session.totalCostUsd ?? 0).toFixed(4)}</span>
                </span>
              </div>
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1">
        <div className="rounded-xl border border-panel2 bg-panel p-5">
          {restoredSessionId ? (
            <div className="mb-4 rounded-lg border border-panel2 bg-panel2 px-3 py-2 text-xs text-muted">
              Restored session: {activeSessionSummary?.title ?? activeSessionSummary?.excerpt ?? restoredSessionId}
            </div>
          ) : null}
          <div className="flex items-center justify-between">
            <div className="text-lg font-semibold">Streaming Chat</div>
            <div className="flex items-center gap-2">
              <Button variant="secondary" onClick={exportConversation}>
                Export
              </Button>
              {streaming ? (
                <Button
                  variant="danger"
                  onClick={() => {
                    if (!sessionId) return;
                    abort();
                  }}
                >
                  Abort
                </Button>
              ) : null}
            </div>
          </div>
          {lastMeta ? (
            <div className="mt-1 text-xs text-muted">
              {(lastMeta.durationMs / 1000).toFixed(1)}s · {lastMeta.totalTokens} tokens · $
              {lastMeta.costUsd.toFixed(4)}
            </div>
          ) : null}
          {queueStatus ? (
            <div className="mt-2 text-xs text-muted">
              {queueStatus.processing
                ? "Processing queued message..."
                : `Message queued (position ${queueStatus.position ?? 1})`}
            </div>
          ) : null}
          <div className="mt-4 flex h-[60vh] flex-col overflow-hidden rounded-lg border border-panel2 bg-panel2">
            <div className="flex-1 overflow-auto p-4">
              {messages.length === 0 ? (
                <div className="text-sm text-muted">Send a message to start chatting with HelixClaw</div>
              ) : (
                <div className="flex flex-col gap-3">
                  {messages.map((msg) => {
                    if (msg.role === "tool") {
                      return (
                        <details
                          key={msg.id}
                          className="rounded-lg border border-panel2 bg-panel p-3 text-sm text-muted"
                        >
                          <summary className="cursor-pointer text-sm text-text">🔧 {msg.toolName ?? "tool"}</summary>
                          <div className="mt-2 whitespace-pre-wrap font-mono text-xs">
                            {msg.details ?? msg.content}
                          </div>
                        </details>
                      );
                    }

                    if (msg.role === "approval") {
                      const approval = approvals.find((item) => item.id === msg.approvalId);
                      if (!approval) return null;
                      return (
                        <ApprovalCard
                          key={msg.id}
                          id={approval.id}
                          title={approval.dryRun.summary}
                          details={approval.dryRun.details ?? ""}
                          createdAt={approval.createdAt}
                          removing={removingApprovals.includes(approval.id)}
                          onApprove={() => gatewayClient.approve(approval.id)}
                          onDeny={() => gatewayClient.deny(approval.id)}
                        />
                      );
                    }

                    return (
                      <div
                        key={msg.id}
                        className={`group relative max-w-[80%] rounded-lg px-4 py-2 text-sm animate-fade-in ${
                          msg.role === "user"
                            ? "ml-auto bg-green-400 text-black"
                            : msg.role === "error"
                              ? "bg-red-900 text-red-200"
                              : "bg-panel text-text"
                        }`}
                      >
                        {msg.content}
                        <div className="absolute -top-3 right-2 flex gap-2 opacity-0 transition-opacity group-hover:opacity-100">
                          <button
                            type="button"
                            className="rounded bg-panel2 px-2 py-0.5 text-[10px] text-muted hover:text-text"
                            onClick={() => navigator.clipboard.writeText(msg.content)}
                          >
                            Copy
                          </button>
                          {msg.role === "assistant" ? (
                            <button
                              type="button"
                              className="rounded bg-panel2 px-2 py-0.5 text-[10px] text-muted hover:text-text"
                              onClick={() =>
                                navigator.clipboard.writeText(`**HelixClaw:** ${msg.content}`)
                              }
                            >
                              Copy MD
                            </button>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                  {streaming && awaitingFirstDelta ? (
                    <div className="flex items-center gap-2 text-xs text-green-400 animate-pulse">
                      <span className="tracking-widest">●●●</span>
                      <span>HelixClaw is thinking...</span>
                    </div>
                  ) : null}
                  {showApprovalsInline
                    ? approvals.map((approval) => (
                        <ApprovalCard
                          key={approval.id}
                          id={approval.id}
                          title={approval.dryRun.summary}
                          details={approval.dryRun.details ?? ""}
                          createdAt={approval.createdAt}
                          removing={removingApprovals.includes(approval.id)}
                          onApprove={() => gatewayClient.approve(approval.id)}
                          onDeny={() => gatewayClient.deny(approval.id)}
                        />
                      ))
                    : null}
                  <div ref={bottomRef} />
                </div>
              )}
            </div>
            <div className="border-t border-panel2 bg-panel px-4 py-3">
              <div className="flex gap-2">
                <textarea
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Send a message"
                  className="flex-1 resize-none rounded-md border border-panel2 bg-panel2 px-3 py-2 text-sm"
                  rows={2}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      sendMessage();
                    }
                  }}
                />
                <Button onClick={sendMessage}>Send</Button>
              </div>
              <div className="mt-1 text-xs text-muted">Shift+Enter for a new line</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
