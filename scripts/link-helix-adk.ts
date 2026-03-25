import { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const adkRoot = join(root, "node_modules", "helix-adk");
const helixScope = join(root, "node_modules", "@helix");

const packages = [
  "ai",
  "cli",
  "core",
  "mcp",
  "memory",
  "security",
  "skills",
  "storage-sqlite",
];

if (!existsSync(adkRoot)) {
  console.warn(
    "[link-helix-adk] helix-adk not installed yet; skipping @helix/* links.",
  );
  process.exit(0);
}

const adkNodeModules = join(adkRoot, "node_modules");
if (!existsSync(adkNodeModules)) {
  console.log("[link-helix-adk] Installing helix-adk dependencies...");
  const install = Bun.spawnSync(["bun", "install"], {
    cwd: adkRoot,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (install.exitCode !== 0) {
    console.error("[link-helix-adk] helix-adk install failed.");
    process.exit(1);
  }
}

mkdirSync(helixScope, { recursive: true });

for (const pkg of packages) {
  const target = join(adkRoot, "packages", pkg);
  const link = join(helixScope, pkg);

  try {
    if (existsSync(link)) {
      rmSync(link, { recursive: true, force: true });
    }
    symlinkSync(target, link, "dir");
  } catch (error) {
    console.error(`[link-helix-adk] Failed to link @helix/${pkg}:`, error);
    process.exitCode = 1;
  }
}

if (process.exitCode !== 1) {
  console.log("[link-helix-adk] Linked @helix/* to helix-adk packages.");
}
