export type DiscordComponentsButtonStyle =
  | "primary"
  | "secondary"
  | "success"
  | "danger"
  | "link";

export type DiscordComponentsTextBlock = {
  type: "text";
  text: string;
};

export type DiscordComponentsButton = {
  label: string;
  style?: DiscordComponentsButtonStyle;
};

export type DiscordComponentsButtonsBlock = {
  type: "buttons";
  buttons: DiscordComponentsButton[];
};

export type DiscordComponentsSelectBlock = {
  type: "select";
  label?: string;
  placeholder?: string;
  options: Array<{
    label: string;
    value: string;
    description?: string;
  }>;
};

export type DiscordComponentsModalField = {
  id: string;
  label: string;
  style?: "short" | "paragraph";
  placeholder?: string;
  required?: boolean;
};

export type DiscordComponentsModalBlock = {
  type: "modal";
  label: string;
  title: string;
  fields: DiscordComponentsModalField[];
};

export type DiscordComponentsBlock =
  | DiscordComponentsTextBlock
  | DiscordComponentsButtonsBlock
  | DiscordComponentsSelectBlock
  | DiscordComponentsModalBlock;

export type DiscordComponentsPayload = {
  content?: string;
  components: DiscordComponentsBlock[];
};

export type ExtractedDiscordComponents = {
  text: string;
  payload?: DiscordComponentsPayload;
  error?: string;
};

const FENCED_PAYLOAD_RE = /```discord-components\s*([\s\S]*?)```/im;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function parseTextBlock(input: unknown): DiscordComponentsTextBlock | undefined {
  if (!isRecord(input)) return undefined;
  if (input.type !== "text") return undefined;
  const text = readString(input.text);
  if (!text) return undefined;
  return { type: "text", text };
}

function parseButtonsBlock(input: unknown): DiscordComponentsButtonsBlock | undefined {
  if (!isRecord(input) || input.type !== "buttons" || !Array.isArray(input.buttons)) return undefined;
  const buttons: DiscordComponentsButton[] = [];
  for (const item of input.buttons) {
    if (!isRecord(item)) continue;
    const label = readString(item.label);
    if (!label) continue;
    const styleRaw = readString(item.style);
    const style =
      styleRaw && ["primary", "secondary", "success", "danger", "link"].includes(styleRaw)
        ? (styleRaw as DiscordComponentsButtonStyle)
        : undefined;
    buttons.push({ label, style });
  }
  if (buttons.length === 0) return undefined;
  return { type: "buttons", buttons };
}

function parseSelectBlock(input: unknown): DiscordComponentsSelectBlock | undefined {
  if (!isRecord(input) || input.type !== "select" || !Array.isArray(input.options)) return undefined;
  const options: DiscordComponentsSelectBlock["options"] = [];
  for (const item of input.options) {
    if (!isRecord(item)) continue;
    const label = readString(item.label);
    const value = readString(item.value);
    if (!label || !value) continue;
    options.push({ label, value, description: readString(item.description) });
  }
  if (options.length === 0) return undefined;

  return {
    type: "select",
    label: readString(input.label),
    placeholder: readString(input.placeholder),
    options,
  };
}

function parseModalField(input: unknown): DiscordComponentsModalField | undefined {
  if (!isRecord(input)) return undefined;
  const id = readString(input.id);
  const label = readString(input.label);
  if (!id || !label) return undefined;
  const styleRaw = readString(input.style);
  const style = styleRaw === "paragraph" ? "paragraph" : styleRaw === "short" ? "short" : undefined;
  const required = typeof input.required === "boolean" ? input.required : undefined;
  return {
    id,
    label,
    style,
    placeholder: readString(input.placeholder),
    required,
  };
}

function parseModalBlock(input: unknown): DiscordComponentsModalBlock | undefined {
  if (!isRecord(input) || input.type !== "modal" || !Array.isArray(input.fields)) return undefined;
  const label = readString(input.label);
  const title = readString(input.title);
  if (!label || !title) return undefined;

  const fields = input.fields.map((field) => parseModalField(field)).filter(Boolean) as DiscordComponentsModalField[];
  if (fields.length === 0) return undefined;

  return {
    type: "modal",
    label,
    title,
    fields: fields.slice(0, 5),
  };
}

function parseComponent(input: unknown): DiscordComponentsBlock | undefined {
  return (
    parseTextBlock(input)
    ?? parseButtonsBlock(input)
    ?? parseSelectBlock(input)
    ?? parseModalBlock(input)
  );
}

export function parseDiscordComponentsPayload(input: unknown): DiscordComponentsPayload | undefined {
  if (!isRecord(input)) return undefined;
  if (!Array.isArray(input.components)) return undefined;

  const components = input.components
    .map((entry) => parseComponent(entry))
    .filter(Boolean) as DiscordComponentsBlock[];

  if (components.length === 0) return undefined;

  return {
    content: readString(input.content),
    components,
  };
}

export function extractDiscordComponentsPayload(text: string): ExtractedDiscordComponents {
  const match = text.match(FENCED_PAYLOAD_RE);
  if (!match) return { text };

  const fenced = match[0];
  const jsonText = match[1]?.trim() ?? "";
  const withoutFence = text.replace(fenced, "").trim();

  if (!jsonText) {
    return {
      text,
      error: "discord-components block is empty",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    return {
      text,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const payload = parseDiscordComponentsPayload(parsed);
  if (!payload) {
    return {
      text,
      error: "discord-components JSON did not match expected payload shape",
    };
  }

  return {
    text: withoutFence,
    payload,
  };
}
