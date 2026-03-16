import path from "node:path";
import type { Skill } from "../../core/skills.js";
import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";
import { resolvePathInsideRoot } from "../../core/tools/path-sandbox.js";

// Dynamic import of playwright (optional dependency).
// Using `any` for playwright types since the package may not be installed.
let pw: any = null;

async function loadPlaywright(): Promise<any> {
  if (!pw) {
    try {
      // @ts-expect-error playwright is an optional peer dependency
      pw = await import("playwright");
    } catch {
      throw new Error("Playwright is not installed. Run: pnpm add playwright");
    }
  }
  return pw;
}

async function ensurePage(state: { browser: any; page: any }): Promise<any> {
  if (!state.page) {
    const playwright = await loadPlaywright();
    state.browser = await playwright.chromium.launch({ headless: true });
    state.page = await state.browser.newPage();
  }
  return state.page;
}

function sanitizeNavigationUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error("URL is required");
  }
  if (trimmed.toLowerCase() === "about:blank") {
    return "about:blank";
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid URL: ${trimmed}`);
  }
  if (parsed.protocol === "http:" || parsed.protocol === "https:") {
    return parsed.toString();
  }
  throw new Error("Unsupported URL protocol. Allowed: about:blank, http, https");
}

// ---- Parameter Schemas ----

const NavigateParams = Type.Object({
  url: Type.String({ description: "URL to navigate to" }),
});
type NavigateParams = Static<typeof NavigateParams>;

const ScreenshotParams = Type.Object({
  path: Type.Optional(Type.String({ description: "File path to save screenshot (default: screenshot.png)" })),
});
type ScreenshotParams = Static<typeof ScreenshotParams>;

const ClickParams = Type.Object({
  selector: Type.String({ description: "CSS selector of element to click" }),
});
type ClickParams = Static<typeof ClickParams>;

const TypeParams = Type.Object({
  selector: Type.String({ description: "CSS selector of element to type into" }),
  text: Type.String({ description: "Text to type" }),
});
type TypeParams = Static<typeof TypeParams>;

const ExtractParams = Type.Object({
  selector: Type.String({ description: "CSS selector of element to extract text from" }),
});
type ExtractParams = Static<typeof ExtractParams>;

const UploadParams = Type.Object({
  selector: Type.String({ description: "CSS selector of file input element" }),
  path: Type.String({ description: "Workspace-relative file path to upload" }),
});
type UploadParams = Static<typeof UploadParams>;

// ---- Skill Factory ----

export function createBrowserSkill(params?: { workspaceRoot?: string }): Skill {
  const state: { browser: any; page: any } = { browser: null, page: null };
  const workspaceRoot = path.resolve(params?.workspaceRoot ?? process.cwd());

  const tools: AgentTool[] = [
    {
      name: "browser_navigate",
      label: "Browser Navigate",
      description: "Navigate the browser to a URL and return the page title.",
      parameters: NavigateParams,
      execute: async (_toolCallId, input, _signal) => {
        const { url } = input as NavigateParams;
        const safeUrl = sanitizeNavigationUrl(url);
        const page = await ensurePage(state);
        await page.goto(safeUrl, { waitUntil: "domcontentloaded" });
        const title: string = await page.title();
        return {
          content: [{ type: "text", text: `Navigated to ${safeUrl}. Title: ${title}` }],
          details: { url: safeUrl, title },
        };
      },
    },
    {
      name: "browser_screenshot",
      label: "Browser Screenshot",
      description: "Take a screenshot of the current page.",
      parameters: ScreenshotParams,
      execute: async (_toolCallId, input, _signal) => {
        const { path: filePath } = input as ScreenshotParams;
        const dest = filePath ?? "screenshot.png";
        const page = await ensurePage(state);
        await page.screenshot({ path: dest, fullPage: true });
        return {
          content: [{ type: "text", text: `Screenshot saved to ${dest}` }],
          details: { path: dest },
        };
      },
    },
    {
      name: "browser_click",
      label: "Browser Click",
      description: "Click an element on the page by CSS selector.",
      parameters: ClickParams,
      execute: async (_toolCallId, input, _signal) => {
        const { selector } = input as ClickParams;
        const page = await ensurePage(state);
        await page.click(selector);
        return {
          content: [{ type: "text", text: `Clicked element: ${selector}` }],
          details: { selector },
        };
      },
    },
    {
      name: "browser_type",
      label: "Browser Type",
      description: "Type text into an element on the page by CSS selector.",
      parameters: TypeParams,
      execute: async (_toolCallId, input, _signal) => {
        const { selector, text } = input as TypeParams;
        const page = await ensurePage(state);
        await page.fill(selector, text);
        return {
          content: [{ type: "text", text: `Typed "${text}" into ${selector}` }],
          details: { selector, text },
        };
      },
    },
    {
      name: "browser_extract",
      label: "Browser Extract",
      description: "Extract text content from an element by CSS selector.",
      parameters: ExtractParams,
      execute: async (_toolCallId, input, _signal) => {
        const { selector } = input as ExtractParams;
        const page = await ensurePage(state);
        const text: string = await page.textContent(selector) ?? "";
        return {
          content: [{ type: "text", text }],
          details: { selector },
        };
      },
    },
    {
      name: "browser_upload",
      label: "Browser Upload",
      description: "Upload a local file into a file input selector within workspaceRoot.",
      parameters: UploadParams,
      execute: async (_toolCallId, input, _signal) => {
        const { selector, path: inputPath } = input as UploadParams;
        const resolved = await resolvePathInsideRoot({
          workspaceRoot,
          inputPath,
          forWrite: false,
        });
        const page = await ensurePage(state);
        await page.setInputFiles(selector, resolved.absPath);
        return {
          content: [{ type: "text", text: `Uploaded ${resolved.absPath} into ${selector}` }],
          details: { selector, path: resolved.absPath },
        };
      },
    },
  ];

  return {
    id: "browser",
    name: "Browser Automation",
    description: "Browser automation using Playwright",
    tools,
    async init() {
      // Pre-check playwright availability (don't launch browser yet)
      await loadPlaywright();
    },
    async cleanup() {
      if (state.browser) {
        try {
          await state.browser.close();
        } catch {
          // Ignore close errors
        }
      }
      state.browser = null;
      state.page = null;
    },
  };
}
