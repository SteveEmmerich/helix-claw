import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from "react";
import type { HelixClawClient } from "./client.js";
import { HelixClawClient as HelixClawClientImpl } from "./client.js";
import type { ApprovalRequest } from "./types.js";
import type { GatewayEvent } from "./types.js";

function createId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `msg_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

export function useHelixClaw(config: ConstructorParameters<typeof HelixClawClientImpl>[0]) {
  const clientRef = useRef<HelixClawClientImpl>();
  if (!clientRef.current) {
    clientRef.current = new HelixClawClientImpl(config);
  }

  useEffect(() => {
    clientRef.current?.connect();
    return () => {
      clientRef.current?.disconnect();
    };
  }, []);

  return clientRef.current as HelixClawClient;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "tool" | "error" | "approval";
  content: string;
  toolName?: string;
  details?: string;
  approvalId?: string;
  streaming?: boolean;
  costUsd?: number;
  turns?: number;
  totalTokens?: number;
  durationMs?: number;
}

export interface UseChatResult {
  messages: ChatMessage[];
  isStreaming: boolean;
  sessionId?: string;
  lastMeta?: { costUsd: number; turns: number; totalTokens: number; durationMs: number } | null;
  send: (text: string) => Promise<void>;
  abort: () => void;
  setSessionId: (id?: string) => void;
  setMessages: (messages: ChatMessage[]) => void;
  appendMessage: (message: ChatMessage) => void;
}

export function useChat(client: HelixClawClient): UseChatResult {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [sessionId, setSessionId] = useState<string | undefined>();
  const [lastMeta, setLastMeta] = useState<UseChatResult["lastMeta"]>(null);

  const appendMessage = (message: ChatMessage) =>
    setMessages((prev) => {
      if (prev.find((m) => m.id === message.id)) return prev;
      return [...prev, message];
    });

  async function send(text: string) {
    setIsStreaming(true);
    const userMsg: ChatMessage = { id: createId(), role: "user", content: text };
    setMessages((prev) => [...prev, userMsg]);

    let assistantContent = "";
    const assistantMsg: ChatMessage = {
      id: createId(),
      role: "assistant",
      content: "",
      streaming: true,
    };
    setMessages((prev) => [...prev, assistantMsg]);

    for await (const event of client.chat(text, { sessionId })) {
      handleChatEvent(event, {
        assistantContent,
        assistantMsg,
        setAssistantContent: (value) => {
          assistantContent = value;
        },
        setSessionId,
        sessionId,
        setMessages,
        setIsStreaming,
        setLastMeta,
      });
    }
  }

  function abort() {
    if (sessionId) client.abort(sessionId);
    setIsStreaming(false);
  }

  return {
    messages,
    isStreaming,
    send,
    abort,
    sessionId,
    lastMeta,
    setSessionId,
    setMessages,
    appendMessage,
  };
}

interface UseApprovalsOptions {
  removeDelayMs?: number;
}

export function useApprovals(client: HelixClawClient, options: UseApprovalsOptions = {}) {
  const [pending, setPending] = useState<ApprovalRequest[]>([]);
  const [removingIds, setRemovingIds] = useState<string[]>([]);
  const removeDelayMs = options.removeDelayMs ?? 0;
  const pollIntervalMs = 30_000;

  useEffect(() => {
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const startPolling = () => {
      if (pollTimer) return;
      pollTimer = setInterval(() => {
        client
          .getApprovals()
          .then(setPending)
          .catch(() => {});
      }, pollIntervalMs);
    };

    const stopPolling = () => {
      if (!pollTimer) return;
      clearInterval(pollTimer);
      pollTimer = null;
    };

    client
      .getApprovals()
      .then(setPending)
      .catch(() => {});
    if (!client.isConnected()) startPolling();

    const onRequest = (r: ApprovalRequest) => setPending((prev) => [...prev, r]);
    const onResolved = (r: ApprovalRequest) => {
      if (removeDelayMs > 0) {
        setRemovingIds((prev) => (prev.includes(r.id) ? prev : [...prev, r.id]));
        window.setTimeout(() => {
          setPending((prev) => prev.filter((p) => p.id !== r.id));
          setRemovingIds((prev) => prev.filter((id) => id !== r.id));
        }, removeDelayMs);
      } else {
        setPending((prev) => prev.filter((p) => p.id !== r.id));
      }
    };

    client.on("approval_request", onRequest);
    client.on("approval_resolved", onResolved);
    client.on("disconnected", startPolling);
    client.on("connected", stopPolling);

    return () => {
      client.off("approval_request", onRequest);
      client.off("approval_resolved", onResolved);
      client.off("disconnected", startPolling);
      client.off("connected", stopPolling);
      stopPolling();
    };
  }, [client, removeDelayMs]);

  return {
    pending,
    removingIds,
    approve: (id: string) => client.approve(id),
    deny: (id: string) => client.deny(id),
  };
}

function handleChatEvent(
  event: GatewayEvent,
  ctx: {
    assistantContent: string;
    assistantMsg: ChatMessage;
    sessionId?: string;
    setAssistantContent: (value: string) => void;
    setSessionId: (value?: string) => void;
    setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
    setIsStreaming: (value: boolean) => void;
    setLastMeta: (value: UseChatResult["lastMeta"]) => void;
  }
) {
  if (event.type === "text_delta") {
    const nextContent = ctx.assistantContent + event.delta;
    ctx.setAssistantContent(nextContent);
    ctx.setMessages((prev) => {
      const updated = [...prev];
      updated[updated.length - 1] = { ...ctx.assistantMsg, content: nextContent };
      return updated;
    });
    return;
  }

  if (event.type === "tool_call") {
    ctx.setMessages((prev) => [
      ...prev,
      {
        id: createId(),
        role: "tool",
        content: `tool_call: ${event.name}`,
        toolName: event.name,
        details: JSON.stringify(event.input ?? {}, null, 2),
      },
    ]);
    return;
  }

  if (event.type === "tool_result") {
    ctx.setMessages((prev) => [
      ...prev,
      {
        id: createId(),
        role: "tool",
        content: `tool_result: ${event.name}`,
        toolName: event.name,
        details: event.output,
      },
    ]);
    return;
  }

  if (event.type === "error") {
    ctx.setIsStreaming(false);
    ctx.setMessages((prev) => [...prev, { id: createId(), role: "error", content: event.message }]);
    return;
  }

  if (event.type === "done") {
    ctx.setIsStreaming(false);
    ctx.setSessionId(event.sessionId ?? ctx.sessionId);
    ctx.setLastMeta({
      costUsd: event.costUsd,
      turns: event.turns,
      totalTokens: event.totalTokens,
      durationMs: event.durationMs,
    });
    ctx.setMessages((prev) => {
      const updated = [...prev];
      updated[updated.length - 1] = {
        ...ctx.assistantMsg,
        content: ctx.assistantContent,
        streaming: false,
        costUsd: event.costUsd,
        turns: event.turns,
        totalTokens: event.totalTokens,
        durationMs: event.durationMs,
      };
      return updated;
    });
  }
}
