#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function fail(message) {
  process.stderr.write(`release-check: ${message}\n`);
  process.exit(1);
}

const repoRoot = process.cwd();
const packageJsonPath = path.join(repoRoot, "package.json");
if (!fs.existsSync(packageJsonPath)) {
  fail(`package.json not found at ${packageJsonPath}`);
}

const pkg = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));

if (typeof pkg.name !== "string" || !pkg.name.trim()) {
  fail("package.json name must be set");
}
if (typeof pkg.version !== "string" || !pkg.version.trim()) {
  fail("package.json version must be set");
}
if (pkg.license !== "MIT") {
  fail("package.json license must be MIT");
}
for (const requiredFile of ["LICENSE", "README.md", "SECURITY.md", "CONTRIBUTING.md", "CHANGELOG.md"]) {
  if (!fs.existsSync(path.join(repoRoot, requiredFile))) {
    fail(`required public release file missing: ${requiredFile}`);
  }
}
if (!Array.isArray(pkg.files) || !pkg.files.includes("dist")) {
  fail('package.json files must include "dist"');
}
if (pkg.publishConfig?.access === "restricted") {
  fail("package.json publishConfig.access must not be restricted for public release");
}
if (String(pkg.publishConfig?.registry ?? "").includes("npm.pkg.github.com")) {
  fail("package.json publishConfig.registry must not target GitHub Packages for public release");
}
if (!pkg.repository?.url || !String(pkg.repository.url).includes("github.com/BinHexer/openwolf")) {
  fail("package.json repository.url must point at the public OpenWolf repository");
}
if (!pkg.bugs?.url || !pkg.homepage) {
  fail("package.json must include bugs.url and homepage for public release");
}

let dryRun;
try {
  const stdout = execFileSync("npm", ["pack", "--dry-run", "--json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  dryRun = JSON.parse(stdout);
} catch (err) {
  fail(`npm pack --dry-run failed: ${err instanceof Error ? err.message : String(err)}`);
}

if (!Array.isArray(dryRun) || dryRun.length === 0) {
  fail("npm pack --dry-run returned no artifacts");
}

const artifact = dryRun[0];
const packagedFiles = new Set(
  Array.isArray(artifact?.files)
    ? artifact.files
      .map((entry) => (entry && typeof entry.path === "string" ? entry.path : ""))
      .filter(Boolean)
    : [],
);

for (const requiredFile of ["dist/bin/openwolf.js", "dist/index.js", "package.json", "README.md", "LICENSE"]) {
  if (!packagedFiles.has(requiredFile)) {
    fail(`pack artifact missing required file: ${requiredFile}`);
  }
}

process.stdout.write(`release-check: ok (${pkg.name}@${pkg.version})\n`);
process.stdout.write(`release-check: files=${packagedFiles.size}\n`);
