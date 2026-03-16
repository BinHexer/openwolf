import { assertSafeUrl, type SsrFPolicy } from "./ssrf.js";

export type GuardedFetchOptions = {
  url: string;
  fetchImpl?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  init?: RequestInit;
  maxRedirects?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  policy?: SsrFPolicy;
};

export type GuardedFetchResult = {
  response: Response;
  finalUrl: string;
  release: () => Promise<void>;
};

const DEFAULT_MAX_REDIRECTS = 3;

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function createTimeoutSignal(timeoutMs?: number, signal?: AbortSignal): { signal?: AbortSignal; cleanup: () => void } {
  if (!timeoutMs && !signal) {
    return { cleanup: () => {} };
  }
  if (!timeoutMs) {
    return { signal, cleanup: () => {} };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    },
  };
}

export async function fetchWithSsrFGuard(options: GuardedFetchOptions): Promise<GuardedFetchResult> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (!fetchImpl) {
    throw new Error("fetch is not available");
  }

  const maxRedirects = Number.isFinite(options.maxRedirects)
    ? Math.max(0, Math.floor(options.maxRedirects ?? 0))
    : DEFAULT_MAX_REDIRECTS;

  const timeout = createTimeoutSignal(options.timeoutMs, options.signal);
  const visited = new Set<string>();
  let currentUrl = options.url;

  try {
    for (let redirects = 0; redirects <= maxRedirects; redirects += 1) {
      const parsed = await assertSafeUrl(currentUrl, options.policy);
      const canonical = parsed.toString();
      if (visited.has(canonical)) {
        throw new Error("Redirect loop detected");
      }
      visited.add(canonical);

      const response = await fetchImpl(canonical, {
        ...(options.init ? { ...options.init } : {}),
        redirect: "manual",
        ...(timeout.signal ? { signal: timeout.signal } : {}),
      });

      if (!isRedirect(response.status)) {
        return {
          response,
          finalUrl: canonical,
          release: async () => {},
        };
      }

      if (redirects === maxRedirects) {
        throw new Error(`Too many redirects (limit: ${maxRedirects})`);
      }

      const location = response.headers.get("location");
      if (!location) {
        throw new Error(`Redirect missing location header (${response.status})`);
      }
      currentUrl = new URL(location, canonical).toString();
      void response.body?.cancel();
    }
  } finally {
    timeout.cleanup();
  }

  throw new Error("Unexpected fetch guard state");
}
