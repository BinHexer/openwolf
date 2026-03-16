export type DraftStreamApi = {
  editMessageText: (chatId: number, messageId: number, text: string, opts?: Record<string, unknown>) => Promise<unknown>;
};

export type DraftStreamOptions = {
  api: DraftStreamApi;
  chatId: number;
  messageId: number;
  threadId?: number;
  initialText?: string;
  maxChars?: number;
  throttleMs?: number;
  mode?: "partial" | "block";
  blockMinChars?: number;
  blockMaxChars?: number;
};

export type DraftStream = {
  append(delta: string): void;
  replace(text: string): void;
  flush(): Promise<void>;
  stop(): void;
  getText(): string;
};

export function createDraftStream(opts: DraftStreamOptions): DraftStream {
  const maxChars = opts.maxChars ?? 4096;
  const throttleMs = opts.throttleMs ?? 300;
  const mode = opts.mode === "block" ? "block" : "partial";
  const blockMinChars = opts.blockMinChars && opts.blockMinChars > 0 ? opts.blockMinChars : 200;
  const blockMaxChars = opts.blockMaxChars && opts.blockMaxChars > 0 ? opts.blockMaxChars : 800;
  const resolvedBlockMaxChars = blockMaxChars < blockMinChars ? blockMinChars : blockMaxChars;
  const initialText = (opts.initialText ?? "").trimEnd();

  let accumulatedText = initialText;
  let lastSentText = initialText;
  let lastSentAt = Date.now();
  let inFlight = false;
  let inFlightPromise: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let blockQueue: string[] = [];

  function clearBlockQueue(): void {
    blockQueue = [];
  }

  function normalizeQueueText(targetText: string): void {
    if (!targetText || !targetText.startsWith(lastSentText)) {
      clearBlockQueue();
      return;
    }

    const candidate = targetText.slice(lastSentText.length);
    if (!candidate) {
      clearBlockQueue();
      return;
    }

    const chunks = splitMessageSmart(candidate, resolvedBlockMaxChars);
    if (chunks.length === 0) {
      clearBlockQueue();
      return;
    }

    clearBlockQueue();
    blockQueue = chunks;
  }

  function buildBlockSendText(): string {
    if (accumulatedText.startsWith(lastSentText) && blockQueue.length === 0) {
      normalizeQueueText(accumulatedText);
    }

    if (!accumulatedText.startsWith(lastSentText)) {
      clearBlockQueue();
      return accumulatedText;
    }

    if (blockQueue.length > 0) {
      return `${lastSentText}${blockQueue.shift()}`;
    }

    const candidate = accumulatedText.slice(lastSentText.length);
    if (!candidate) {
      return lastSentText;
    }

    const chunks = splitMessageSmart(candidate, resolvedBlockMaxChars);
    if (chunks.length > 1) {
      blockQueue = chunks.slice(1);
    }

    return `${lastSentText}${chunks[0]}`;
  }

  function normalizeIncoming(delta: string): string {
    if (!delta) {
      return "";
    }
    if (!accumulatedText) {
      return delta;
    }
    if (delta === accumulatedText) {
      return "";
    }
    if (delta.startsWith(accumulatedText)) {
      return delta.slice(accumulatedText.length);
    }
    if (accumulatedText.startsWith(delta) && delta.length < accumulatedText.length) {
      // Flicker-style regressions should not shrink the visible draft.
      return "";
    }
    return delta;
  }

  function clearTimer(): void {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  }

  async function doEdit(forceFull?: boolean): Promise<void> {
    clearTimer();
    if (stopped || accumulatedText === lastSentText) return;

    inFlight = true;
    let textToSend = accumulatedText;

    if (mode === "block" && !forceFull) {
      if (!accumulatedText.startsWith(lastSentText)) {
        textToSend = accumulatedText;
        clearBlockQueue();
      } else {
        textToSend = buildBlockSendText();
      }
      if (!textToSend.length) {
        inFlight = false;
        return;
      }
    }

    const editOpts: Record<string, unknown> | undefined =
      opts.threadId !== undefined ? { message_thread_id: opts.threadId } : undefined;

    try {
      await opts.api.editMessageText(opts.chatId, opts.messageId, textToSend.trimEnd(), editOpts);
      lastSentText = textToSend;
      lastSentAt = Date.now();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("message is not modified")) {
        // Text is already what Telegram has; treat as success
        lastSentText = textToSend;
        lastSentAt = Date.now();
      } else {
        stopped = true;
      }
    }

    inFlight = false;

    if (!stopped && accumulatedText !== lastSentText) {
      scheduleEdit();
    }
  }

  function scheduleEdit(): void {
    if (timer !== undefined || stopped) return;
    const elapsed = Date.now() - lastSentAt;
    const delay = Math.max(0, throttleMs - elapsed);
    timer = setTimeout(() => {
      timer = undefined;
      inFlightPromise = doEdit();
    }, delay);
  }

  function replace(text: string): void {
    if (stopped) {
      return;
    }
    const normalized = text ?? "";

    if (accumulatedText === normalized) {
      return;
    }
    clearBlockQueue();
    accumulatedText = normalized;
    clearTimer();
    if (stopped) {
      return;
    }

    if (accumulatedText.length < lastSentText.length) {
      lastSentText = "";
    }

    if (accumulatedText.length > maxChars) {
      stopped = true;
      return;
    }
    if (inFlight) {
      scheduleEdit();
      return;
    }

    const elapsed = Date.now() - lastSentAt;
    if (elapsed >= throttleMs) {
      inFlightPromise = doEdit();
    } else {
      scheduleEdit();
    }
  }

  function append(delta: string): void {
    const normalized = normalizeIncoming(delta);
    if (!normalized) {
      return;
    }
    accumulatedText += normalized;
    if (stopped) return;
    if (accumulatedText.length > maxChars) {
      stopped = true;
      return;
    }
    if (inFlight) return;

    if (mode === "block") {
      const blockDelta = accumulatedText.length - lastSentText.length;
      if (blockDelta < blockMinChars) {
        return;
      }
    }

    const elapsed = Date.now() - lastSentAt;
    if (elapsed >= throttleMs) {
      inFlightPromise = doEdit();
    } else {
      scheduleEdit();
    }
  }

  async function flush(): Promise<void> {
    clearTimer();
    if (inFlight && inFlightPromise) {
      await inFlightPromise;
    }

    if (mode === "block") {
      while (!stopped && accumulatedText !== lastSentText) {
        await doEdit(true);
      }
      return;
    }

    await doEdit();
  }

  function stop(): void {
    stopped = true;
    clearTimer();
  }

  function getText(): string {
    return accumulatedText;
  }

  return { append, replace, flush, stop, getText };
}

export function splitMessageSmart(text: string, maxLength = 4000): string[] {
  if (text.length <= maxLength) return [text];

  const results: string[] = [];
  let remaining = text;

  while (remaining.length > 0) {
    if (remaining.length <= maxLength) {
      results.push(remaining);
      break;
    }

    const window = remaining.slice(0, maxLength);
    const minBreak = Math.floor(maxLength * 0.3);

    // Count code fences in text before window to determine if we're inside a fence
    const textBefore = text.slice(0, text.length - remaining.length);
    const fenceCountBefore = (textBefore.match(/```/g) || []).length;
    const insideFenceBefore = fenceCountBefore % 2 === 1;

    // Find best break point
    let breakAt = -1;

    // Prefer paragraph break
    const paraIdx = window.lastIndexOf("\n\n");
    if (paraIdx > minBreak) breakAt = paraIdx;

    // Then line break
    if (breakAt === -1) {
      const lineIdx = window.lastIndexOf("\n");
      if (lineIdx > minBreak) breakAt = lineIdx;
    }

    // Then sentence break
    if (breakAt === -1) {
      const sentIdx = window.lastIndexOf(". ");
      if (sentIdx > minBreak) breakAt = sentIdx + 1; // include the period
    }

    // Check if break point is inside a code fence
    if (breakAt > 0) {
      const chunk = remaining.slice(0, breakAt);
      const fencesInChunk = (chunk.match(/```/g) || []).length;
      const totalFences = fenceCountBefore + fencesInChunk;
      const insideFenceAtBreak = totalFences % 2 === 1;

      if (insideFenceAtBreak && !insideFenceBefore) {
        // We'd break inside a code fence; try to extend to closing fence
        const closingIdx = remaining.indexOf("```", breakAt);
        if (closingIdx !== -1 && closingIdx + 3 <= maxLength * 2) {
          breakAt = closingIdx + 3;
        }
        // Otherwise use the break point anyway
      }
    }

    // Hard cut if no good break
    if (breakAt <= 0) {
      breakAt = maxLength;
    }

    results.push(remaining.slice(0, breakAt).trimEnd());
    remaining = remaining.slice(breakAt).trimStart();
  }

  return results;
}
