import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildInstallArgs,
  isOlderVersion,
  resolvePackageMetadata,
  resolveUpdateTarget,
} from "./updater.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("updater", () => {
  it("resolves scoped package metadata from package.json", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "openwolf-updater-"));
    tempDirs.push(dir);
    const packageJsonPath = path.join(dir, "package.json");
    await fs.writeFile(packageJsonPath, JSON.stringify({ name: "@hxr/openwolf", version: "1.2.3" }), "utf8");

    const metadata = await resolvePackageMetadata(packageJsonPath);
    expect(metadata.packageName).toBe("@hxr/openwolf");
    expect(metadata.version).toBe("1.2.3");
    expect(metadata.packageJsonPath).toBe(packageJsonPath);
  });

  it("falls back when package metadata is missing", async () => {
    const metadata = await resolvePackageMetadata("/tmp/does-not-exist/openwolf/package.json");
    expect(metadata.packageName).toBe("openwolf");
    expect(metadata.version).toBe("0.0.0");
  });

  it("resolves update targets from channel and explicit versions", () => {
    expect(resolveUpdateTarget({ channel: "stable" })).toMatchObject({
      channel: "stable",
      distTag: "latest",
      targetVersion: "latest",
      explicitVersion: false,
    });

    expect(resolveUpdateTarget({ channel: "beta" })).toMatchObject({
      channel: "beta",
      distTag: "beta",
      targetVersion: "beta",
      explicitVersion: false,
    });

    expect(resolveUpdateTarget({ channel: "dev", version: "1.5.0" })).toMatchObject({
      channel: "dev",
      distTag: "dev",
      targetVersion: "1.5.0",
      explicitVersion: true,
    });

    expect(() => resolveUpdateTarget({ channel: "nightly" })).toThrow("Unknown update channel");
  });

  it("builds npm install command with prefix + registry", () => {
    const built = buildInstallArgs({
      packageName: "@hxr/openwolf",
      targetVersion: "1.2.3",
      npmPrefix: "/var/lib/openwolf/.local",
      registry: "https://registry.example.test",
    });

    expect(built.args).toEqual([
      "install",
      "-g",
      "--prefix",
      "/var/lib/openwolf/.local",
      "--registry",
      "https://registry.example.test",
      "@hxr/openwolf@1.2.3",
    ]);
    expect(built.command).toContain("npm install -g");
    expect(built.packageRef).toBe("@hxr/openwolf@1.2.3");
  });

  it("compares semver including prerelease precedence", () => {
    expect(isOlderVersion("1.0.0", "1.0.1")).toBe(true);
    expect(isOlderVersion("1.0.0-beta.1", "1.0.0")).toBe(true);
    expect(isOlderVersion("1.0.0", "1.0.0-beta.1")).toBe(false);
    expect(isOlderVersion("1.0.0", "1.0.0")).toBe(false);
  });
});
