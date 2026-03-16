import type { SlackStreamMode } from "../core/config.js";

export const DEFAULT_SLACK_STATUS_TEXT = "_Working on it..._";

export type SlackDraftState = {
  sourceText: string;
  previewText: string;
};

export type SlackDraftOptions = {
  mode: SlackStreamMode;
  statusText?: string;
};

function mergeStreamSourceText(
  current: string,
  incoming: string,
  mode: SlackStreamMode,
): string {
  if (!incoming) return current;
  if (!current) return incoming;
  if (incoming === current) return current;
  if (incoming.startsWith(current)) return incoming;
  if (current.startsWith(incoming) && incoming.length < current.length) {
    return current;
  }
  if (mode === "replace" && incoming.length >= current.length) {
    return incoming;
  }
  return `${current}${incoming}`;
}

export function createInitialSlackDraftState(options: SlackDraftOptions): SlackDraftState {
  const statusText = options.statusText?.trim() || DEFAULT_SLACK_STATUS_TEXT;
  return {
    sourceText: "",
    previewText: options.mode === "status_final" ? statusText : "",
  };
}

export function applySlackStreamDelta(
  state: SlackDraftState,
  incoming: string,
  options: SlackDraftOptions,
): SlackDraftState {
  const statusText = options.statusText?.trim() || DEFAULT_SLACK_STATUS_TEXT;
  const nextSourceText = mergeStreamSourceText(state.sourceText, incoming, options.mode);
  if (nextSourceText === state.sourceText) {
    return state;
  }
  return {
    sourceText: nextSourceText,
    previewText: options.mode === "status_final" ? statusText : nextSourceText,
  };
}
