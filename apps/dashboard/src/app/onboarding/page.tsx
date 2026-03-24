"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

const FLAG = "helixclaw_onboarded";

type Step = {
  title: string;
  body: JSX.Element;
};

function CodeBlock({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  };

  return (
    <div className="rounded-lg border border-panel2 bg-panel2 p-4">
      <div className="flex items-start justify-between gap-3">
        <code className="whitespace-pre-wrap font-mono text-sm text-text">{text}</code>
        <Button variant="ghost" className="text-xs" onClick={onCopy}>
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  );
}

export default function OnboardingPage() {
  const router = useRouter();
  const [stepIndex, setStepIndex] = useState(0);

  const steps = useMemo<Step[]>(
    () => [
      {
        title: "Prerequisites",
        body: (
          <div className="space-y-4">
            <p className="text-sm text-muted">Make sure you have these installed:</p>
            <div className="flex flex-col gap-3 text-sm">
              <div className="flex items-center justify-between rounded-lg border border-panel2 bg-panel2 p-3">
                <div className="flex items-center gap-2">
                  <span className="text-green-400">✓</span>
                  <span>Bun</span>
                </div>
                <a
                  href="https://bun.sh"
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-md border border-panel2 px-3 py-1 text-xs text-muted hover:text-text"
                >
                  bun.sh
                </a>
              </div>
              <div className="flex items-center justify-between rounded-lg border border-panel2 bg-panel2 p-3">
                <div className="flex items-center gap-2">
                  <span className="text-green-400">✓</span>
                  <span>Ollama</span>
                </div>
                <a
                  href="https://ollama.ai"
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-md border border-panel2 px-3 py-1 text-xs text-muted hover:text-text"
                >
                  ollama.ai
                </a>
              </div>
            </div>
          </div>
        ),
      },
      {
        title: "Start Ollama",
        body: (
          <div className="space-y-4">
            <p className="text-sm text-muted">Run this in your terminal:</p>
            <CodeBlock text={"ollama serve"} />
            <p className="text-sm text-muted">Then pull the default model:</p>
            <CodeBlock text={"ollama pull kimi-k2.5:cloud"} />
            <div className="rounded-lg border border-panel2 bg-panel2 p-4 text-sm text-muted">
              <div className="text-xs font-semibold text-green-400">Optional: connect Telegram</div>
              <ol className="mt-2 list-decimal space-y-1 pl-4 text-xs text-muted">
                <li>Message @BotFather on Telegram</li>
                <li>Create a bot with /newbot</li>
                <li>Add TELEGRAM_BOT_TOKEN=your-token to .env</li>
              </ol>
              <div className="mt-2 text-xs text-muted">Restart HelixClaw and message your bot to chat from anywhere.</div>
            </div>
            <div className="rounded-lg border border-panel2 bg-panel2 p-4 text-sm text-muted">
              <div className="text-xs font-semibold text-green-400">Optional: connect Discord</div>
              <ol className="mt-2 list-decimal space-y-1 pl-4 text-xs text-muted">
                <li>Create a bot in the Discord Developer Portal</li>
                <li>Enable the Message Content Intent</li>
                <li>Add DISCORD_BOT_TOKEN=your-token to .env</li>
              </ol>
              <div className="mt-2 text-xs text-muted">Restart HelixClaw and message your bot to chat from anywhere.</div>
            </div>
            <div className="rounded-lg border border-panel2 bg-panel2 p-4 text-sm text-muted">
              <div className="text-xs font-semibold text-green-400">Optional: faster memory search</div>
              <p className="mt-2 text-xs text-muted">Install sqlite-vec for faster semantic memory lookup:</p>
              <CodeBlock text={"brew install sqlite-vec"} />
              <p className="mt-2 text-xs text-muted">
                Or see <a className="underline" href="https://github.com/asg017/sqlite-vec" target="_blank" rel="noreferrer">github.com/asg017/sqlite-vec</a>.
              </p>
            </div>
          </div>
        ),
      },
      {
        title: "Launch HelixClaw",
        body: (
          <div className="space-y-4">
            <p className="text-sm text-muted">Run this in your terminal from the helix-adk directory:</p>
            <CodeBlock text={"bun run launch"} />
            <p className="text-sm text-muted">
              This starts the gateway on port 3000 and this dashboard on port 3001.
            </p>
          </div>
        ),
      },
      {
        title: "Set Your Login Token",
        body: (
          <div className="space-y-4">
            <p className="text-sm text-muted">Your default login token is:</p>
            <CodeBlock text={"helixclaw"} />
            <p className="text-sm text-muted">You can change it in .env at the repo root anytime.</p>
          </div>
        ),
      },
      {
        title: "You’re Ready",
        body: (
          <div className="space-y-4">
            <p className="text-sm text-muted">HelixClaw is set up. Here’s what you can do:</p>
            <ul className="list-disc space-y-1 pl-5 text-sm text-text">
              <li>Chat with your agent</li>
              <li>View activity feed</li>
              <li>Manage approval queue</li>
              <li>Configure scheduler rules</li>
            </ul>
            <div className="rounded-lg border border-panel2 bg-panel2 p-4 text-sm text-muted">
              <div className="text-xs font-semibold text-green-400">Optional: run as a background service</div>
              <p className="mt-2 text-xs text-muted">HelixClaw will start automatically when you log in:</p>
              <CodeBlock text={"hlx service install"} />
            </div>
          </div>
        ),
      },
    ],
    []
  );

  const step = steps[stepIndex];
  const isLast = stepIndex === steps.length - 1;

  const onNext = () => {
    if (isLast) {
      try {
        window.localStorage.setItem(FLAG, "true");
      } catch {
        // ignore
      }
      router.push("/");
      return;
    }
    setStepIndex((prev) => Math.min(prev + 1, steps.length - 1));
  };

  const onBack = () => {
    setStepIndex((prev) => Math.max(prev - 1, 0));
  };

  return (
    <div className="flex min-h-[calc(100vh-96px)] flex-col items-center justify-center">
      <div className="w-full max-w-2xl rounded-2xl border border-panel2 bg-panel p-8">
        <div className="flex items-center justify-between">
          <div className="text-sm text-muted">Setup Guide</div>
          <div className="text-xs text-muted">
            <span className="font-semibold text-green-400">{stepIndex + 1}</span>/5
          </div>
        </div>
        <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-panel2">
          <div
            className="h-full bg-green-400 transition-all"
            style={{ width: `${((stepIndex + 1) / steps.length) * 100}%` }}
          />
        </div>

        <div className="mt-6">
          <div className="mb-2 text-lg font-semibold">{`Step ${stepIndex + 1} — ${step.title}`}</div>
          {step.body}
        </div>

        <div className="mt-6 flex items-center justify-between">
          <Button variant="ghost" onClick={onBack} disabled={stepIndex === 0}>
            Back
          </Button>
          <Button onClick={onNext} className="bg-green-400 text-black hover:bg-green-300">
            {isLast ? "Go to Dashboard" : "Continue"}
          </Button>
        </div>
      </div>
    </div>
  );
}
