/**
 * helix-ext-github — Example Helix extension
 *
 * This is what a published npm extension looks like.
 * Install: add "@helix/ext-github" to hlx.config.ts extensions array.
 *
 * Demonstrates:
 * - Custom tools (gh_pr, gh_issue)
 * - Custom slash command (/pr)
 * - Input hook (auto-expands "#123" to full issue context)
 * - Event renderer (formats PR tool results nicely)
 */

import type { HelixExtension } from "@helix/cli/extension";
import { defineTool } from "@helix/core";

// ─── Tools ────────────────────────────────────────────────────────────────────

const createPrTool = defineTool({
  name: "gh_pr",
  description: "Create or list GitHub pull requests using the gh CLI",
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "create", "view"], description: "Action to perform" },
      title: { type: "string", description: "PR title (for create)" },
      body: { type: "string", description: "PR body (for create)" },
      number: { type: "number", description: "PR number (for view)" },
    },
    required: ["action"],
  },
  execute: async ({ action, title, body, number }: {
    action: "list" | "create" | "view";
    title?: string;
    body?: string;
    number?: number;
  }, signal) => {
    const { exec } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const execAsync = promisify(exec);

    if (action === "list") {
      const { stdout } = await execAsync("gh pr list --json number,title,state,author", { signal });
      return JSON.parse(stdout);
    }

    if (action === "create" && title) {
      const bodyFlag = body ? `--body "${body.replace(/"/g, '\\"')}"` : "--body ''";
      const { stdout } = await execAsync(`gh pr create --title "${title}" ${bodyFlag}`, { signal });
      return { url: stdout.trim() };
    }

    if (action === "view" && number) {
      const { stdout } = await execAsync(`gh pr view ${number} --json number,title,state,body`, { signal });
      return JSON.parse(stdout);
    }

    throw new Error(`Invalid action or missing required params`);
  },
  formatOutput: (result) => JSON.stringify(result, null, 2),
});

// ─── Extension ────────────────────────────────────────────────────────────────

const githubExtension: HelixExtension = {
  name: "helix-ext-github",
  version: "0.1.0",
  description: "GitHub integration via the gh CLI",

  setup(ctx) {
    ctx.log("GitHub extension loaded");
    // Could verify `gh` is installed here, return false if not
    return true;
  },

  tools() {
    return [createPrTool];
  },

  commands() {
    return [
      {
        name: "pr",
        description: "Quick-create a PR from staged changes",
        usage: "/pr <title>",
        async execute(args, ctx) {
          if (args.length === 0) {
            return { type: "error", message: "Usage: /pr <title>" };
          }
          const title = args.join(" ");
          await ctx.sendToAgent(
            `Create a GitHub PR titled "${title}". ` +
            `First check what's staged with git diff --cached, ` +
            `write a good description based on the changes, then call gh_pr.`
          );
          return { type: "handled" };
        },
      },
    ];
  },

  // Auto-expand "#123" references in input to full issue context
  async onInput(input, ctx) {
    const issueRef = input.match(/#(\d+)/);
    if (!issueRef || !issueRef[1]) return { type: "continue" };

    try {
      const { exec } = await import("node:child_process");
      const { promisify } = await import("node:util");
      const { stdout } = await promisify(exec)(
        `gh issue view ${issueRef[1]} --json number,title,body`
      );
      const issue = JSON.parse(stdout) as { number: number; title: string; body: string };
      const expanded =
        input.replace(/#\d+/, "") +
        `\n\nContext — Issue #${issue.number}: ${issue.title}\n${issue.body}`;
      return { type: "transform", input: expanded };
    } catch {
      return { type: "continue" };
    }
  },

  renderers() {
    return [
      {
        canRender(event) {
          return event.type === "tool_result" && event.name === "gh_pr";
        },
        render(event) {
          if (event.type !== "tool_result") return null;
          return `🐙 GitHub: ${event.output.slice(0, 120)}`;
        },
      },
    ];
  },
};

export default githubExtension;
