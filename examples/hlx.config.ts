/**
 * hlx.config.ts — Project-level Helix ADK configuration
 *
 * Place this in your project root. Hlx will find it automatically.
 */

import type { HelixConfig } from "@helix/cli";

const config: HelixConfig = {
  // Model to use. Can be overridden with --model flag.
  model: "claude-sonnet-4-5",

  // Provider — "anthropic" | "openai" | "google" (as supported by @helix/ai)
  provider: "anthropic",

  // System prompt injected at the start of every session
  systemPrompt: `You are a coding assistant for this project.
You have full access to the filesystem and bash.
When editing code, always read the file first, make minimal targeted changes, and verify.
Prefer TypeScript. Prefer functional patterns. Write tests for non-trivial logic.`,

  // Max agent turns per run (prevents runaway loops)
  maxTurns: 30,

  // Extensions to load — npm package names or relative paths
  extensions: [
    // npm packages (must be installed):
    // "@helix/ext-github",
    // "@helix/ext-browser",

    // Local extensions (auto-hot-reloaded when file changes):
    // ".hlx/extensions/my-custom-tool.ts",
  ],
};

export default config;
