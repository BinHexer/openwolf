#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const ignored = new Set([
  "pnpm-lock.yaml",
  "docs/archive/openwolf-features-capabilities-plan.pdf",
]);

const allowed = [
  { file: ".github/workflows/release.yml", pattern: /NPM_TOKEN/ },
  { file: "SECURITY.md", pattern: /tokens?/i },
  { file: "SECURITY.md", pattern: /secrets?/i },
  { file: "CONTRIBUTING.md", pattern: /secrets?/i },
  { file: "docs/public-release.md", pattern: /NPM_TOKEN/ },
  { file: "docs/public-release.md", pattern: /secrets?/i },
  { file: "docs/public-release.md", pattern: /tokens?/i },
  { file: "docs/public-release.md", pattern: /\/Users\/<name>/ },
  { file: "docs/public-release.md", pattern: /npm\.pkg\.github\.com/ },
  { file: "scripts/release-check.mjs", pattern: /npm\.pkg\.github\.com/ },
  { file: "scripts/public-safety-check.mjs", pattern: /GH_PACKAGES_\[A-Z0-9_\]/ },
  { file: "scripts/public-safety-check.mjs", pattern: /private npm/i },
  { file: "scripts/public-safety-check.mjs", pattern: /openwolf-bots/i },
  { file: "deploy/systemd/openwolf.env.example", pattern: /replace-me/ },
  { file: "deploy/systemd/openwolf.env.example", pattern: /OPENAI_API_KEY|TTS_API_KEY|TRANSCRIBE_API_KEY|LETTERMINT_API_KEY/ },
];

const checks = [
  { id: "local-user-path", pattern: /\/Users\/[^\s`"')]+/ },
  { id: "github-packages-registry", pattern: /npm\.pkg\.github\.com/ },
  { id: "github-packages-token", pattern: /GH_PACKAGES_[A-Z0-9_]+/ },
  { id: "npm-auth-token-template", pattern: /_authToken\s*=/ },
  { id: "private-npm-doc", pattern: /private npm/i },
  { id: "private-fleet-repo-name", pattern: /openwolf-bots/i },
  { id: "private-tinyclaw-repo", pattern: /BinHexer\/tinyclaw/i },
  { id: "github-live-token", pattern: /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/ },
  { id: "slack-live-token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/ },
  { id: "openai-live-token", pattern: /\bsk-[A-Za-z0-9_-]{32,}\b/ },
  { id: "private-key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

function trackedFiles() {
  const out = execFileSync("git", ["ls-files", "-z"], { encoding: "buffer" });
  return out.toString("utf8").split("\0").filter(Boolean).filter((file) => !ignored.has(file));
}

function isAllowed(file, line) {
  return allowed.some((entry) => entry.file === file && entry.pattern.test(line));
}

const findings = [];
for (const file of trackedFiles()) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    continue;
  }
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (isAllowed(file, line)) continue;
    for (const check of checks) {
      if (check.pattern.test(line)) {
        findings.push(`${file}:${index + 1}: ${check.id}: ${line.trim()}`);
      }
    }
  }
}

if (findings.length > 0) {
  process.stderr.write("public-safety-check: potential public-repo leaks found\n");
  for (const finding of findings) {
    process.stderr.write(`- ${finding}\n`);
  }
  process.exit(1);
}

process.stdout.write("public-safety-check: ok\n");
