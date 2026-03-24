/**
 * helix-adk — Complete usage example
 *
 * This shows how to build a full coding agent with helix,
 * demonstrating every major feature.
 */

import { AnthropicProvider, modelId } from "@helix/ai";
import {
  Agent,
  FileSessionStorage,
  InMemoryStore,
  SessionManager,
  codingTools,
  createMemoryTools,
  defineTool,
  withBudget,
  withLogging,
  withTimeout,
} from "@helix/core";
import {
  EvalRunner,
  containsMatch,
  regexMatch,
} from "@helix/evals";

// ─── 1. Provider setup ────────────────────────────────────────────────────────

const provider = new AnthropicProvider({
  apiKey: process.env.ANTHROPIC_API_KEY ?? "",
  maxRetries: 3,
});

// ─── 2. Custom tool ───────────────────────────────────────────────────────────

const fetchUrlTool = defineTool({
  name: "fetch_url",
  description: "Fetch the content of a URL and return it as text.",
  inputSchema: {
    type: "object",
    properties: {
      url: { type: "string", description: "The URL to fetch" },
    },
    required: ["url"],
  },
  execute: async ({ url }: { url: string }, signal) => {
    const res = await fetch(url, { signal });
    const text = await res.text();
    return { url, content: text.slice(0, 10_000), truncated: text.length > 10_000 };
  },
  formatOutput: ({ content, truncated }) =>
    truncated ? `${content}\n[... truncated]` : content,
});

// ─── 3. Memory setup ─────────────────────────────────────────────────────────

const memory = new InMemoryStore();
const memoryTools = createMemoryTools(memory);

// ─── 4. Session management ────────────────────────────────────────────────────

const sessions = new SessionManager(
  new FileSessionStorage(`${process.env.HOME}/.hlx/sessions`)
);

// ─── 5. Agent with middleware ─────────────────────────────────────────────────

const agent = new Agent({
  provider,
  model: modelId("claude-sonnet-4-5"),
  systemPrompt: `You are a helpful coding assistant with memory capabilities.
Use the remember/recall tools to retain important context across conversations.
Use bash, read_file, write_file to interact with the filesystem.`,
  tools: [...codingTools, fetchUrlTool, ...memoryTools],
  maxTurns: 30,
  parallelTools: true, // Execute independent tool calls concurrently
  middleware: [
    withLogging({ includeMessages: false }),
    withBudget({
      maxCostUsd: 0.50,
      onExceeded: (cost) => console.warn(`Budget exceeded: $${cost.toFixed(4)}`),
    }),
    withTimeout(120_000),
  ],
});

// ─── 6. Run the agent ─────────────────────────────────────────────────────────

async function runCodingAgent() {
  const session = await sessions.create({
    title: "Example session",
    tags: ["typescript", "coding"],
  });

  console.log(`Session: ${session.metadata.id}`);

  const result = await agent.run({
    input: "List all TypeScript files in the current directory and count them.",
    onEvent: async (event) => {
      switch (event.type) {
        case "stream_event":
          if (event.event.type === "text_delta") {
            process.stdout.write(event.event.delta);
          }
          break;
        case "tool_call":
          console.log(`\n🔧 Tool: ${event.name}(${JSON.stringify(event.input)})`);
          break;
        case "tool_result":
          console.log(`✓ ${event.name} — ${event.durationMs}ms`);
          break;
        case "done":
          console.log(`\n\n✅ Done: ${event.reason}`);
          break;
        case "error":
          console.error(`\n❌ Error: ${event.error.message}`);
          break;
      }
    },
  });

  if (result.ok) {
    await sessions.syncFromAgent(result.value.state);
    console.log(`\nCost: $${result.value.state.totalCostUsd.toFixed(6)}`);
    console.log(`Tokens: ${result.value.state.totalTokens}`);
  }
}

// ─── 7. Run evals ─────────────────────────────────────────────────────────────

async function runEvals() {
  const runner = new EvalRunner({
    agentConfig: {
      provider,
      model: modelId("claude-haiku-4-5"), // Use cheaper model for evals
      tools: codingTools,
      maxTurns: 5,
    },
    onResult: (r) => {
      const status = r.passed ? "✅" : "❌";
      console.log(`${status} [${r.caseId}] score=${r.score.value.toFixed(2)} cost=$${r.costUsd.toFixed(4)}`);
    },
  });

  const results = await runner.runSuite({
    name: "coding-agent-basics",
    passThreshold: 0.8,
    concurrency: 3,
    cases: [
      {
        id: "echo-string",
        input: 'Echo back exactly: "hello world"',
        expected: "hello world",
        assertions: [
          (output) => output.includes("hello world") || "Must contain 'hello world'",
        ],
      },
      {
        id: "typescript-function",
        input: "Write a TypeScript function that adds two numbers",
        assertions: [
          (output) => output.includes("function") || "Must define a function",
          (output) =>
            output.includes("number") || "Must use number type annotations",
        ],
      },
      {
        id: "bash-list-files",
        input: "Use bash to list files in /tmp",
        assertions: [
          (output) => output.length > 0 || "Must produce output",
        ],
      },
    ],
    scorer: containsMatch,
  });

  console.log(EvalRunner.formatResult(results));
}

// ─── Main ─────────────────────────────────────────────────────────────────────

const mode = process.argv[2];
if (mode === "eval") {
  runEvals().catch(console.error);
} else {
  runCodingAgent().catch(console.error);
}
