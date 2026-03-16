import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const page = {
  goto: vi.fn(async () => undefined),
  title: vi.fn(async () => "Test Page"),
  screenshot: vi.fn(async () => undefined),
  click: vi.fn(async () => undefined),
  fill: vi.fn(async () => undefined),
  textContent: vi.fn(async () => "content"),
  setInputFiles: vi.fn(async () => undefined),
};

const browser = {
  newPage: vi.fn(async () => page),
  close: vi.fn(async () => undefined),
};

const chromium = {
  launch: vi.fn(async () => browser),
};

vi.mock("playwright", () => ({ chromium }));

import { createBrowserSkill } from "./index.js";

const tempDirs: string[] = [];

function getTool(skill: ReturnType<typeof createBrowserSkill>, name: string) {
  const tool = skill.tools.find((entry) => entry.name === name);
  if (!tool) {
    throw new Error(`missing tool ${name}`);
  }
  return tool;
}

async function tmpDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe("browser skill hardening", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
  });

  it("blocks non-network protocols for browser_navigate", async () => {
    const skill = createBrowserSkill();
    const navigate = getTool(skill, "browser_navigate");

    for (const url of ["file:///etc/passwd", "data:text/plain,hello", "javascript:alert(1)"]) {
      await expect(
        navigate.execute("tc-nav", { url }, new AbortController().signal),
      ).rejects.toThrow(/Unsupported URL protocol/i);
    }

    expect(chromium.launch).not.toHaveBeenCalled();
  });

  it("allows about:blank for browser_navigate", async () => {
    const skill = createBrowserSkill();
    const navigate = getTool(skill, "browser_navigate");

    const result = await navigate.execute(
      "tc-nav-ok",
      { url: "about:blank" },
      new AbortController().signal,
    );

    expect(chromium.launch).toHaveBeenCalledOnce();
    expect(page.goto).toHaveBeenCalledWith("about:blank", { waitUntil: "domcontentloaded" });
    expect(result.details).toMatchObject({ url: "about:blank", title: "Test Page" });
  });

  it("rejects browser_upload symlink escape outside workspaceRoot", async () => {
    const root = await tmpDir("openwolf-browser-root-");
    const outside = await tmpDir("openwolf-browser-outside-");
    const outsideFile = path.join(outside, "secret.txt");
    await fs.writeFile(outsideFile, "secret", "utf8");
    await fs.symlink(outsideFile, path.join(root, "leak.txt"));

    const skill = createBrowserSkill({ workspaceRoot: root });
    const upload = getTool(skill, "browser_upload");

    await expect(
      upload.execute(
        "tc-upload-block",
        { selector: "input[type=file]", path: "leak.txt" },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/symlink/i);

    expect(chromium.launch).not.toHaveBeenCalled();
    expect(page.setInputFiles).not.toHaveBeenCalled();
  });

  it("uploads file inside workspaceRoot", async () => {
    const root = await tmpDir("openwolf-browser-upload-");
    const localFile = path.join(root, "upload.txt");
    await fs.writeFile(localFile, "ok", "utf8");

    const skill = createBrowserSkill({ workspaceRoot: root });
    const upload = getTool(skill, "browser_upload");

    const result = await upload.execute(
      "tc-upload-ok",
      { selector: "input[type=file]", path: "upload.txt" },
      new AbortController().signal,
    );

    expect(chromium.launch).toHaveBeenCalledOnce();
    expect(page.setInputFiles).toHaveBeenCalledWith("input[type=file]", localFile);
    expect(result.details).toMatchObject({ selector: "input[type=file]", path: localFile });
  });
});
