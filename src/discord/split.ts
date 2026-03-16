const MAX_LEN = 2000;

/**
 * Split text for Discord's 2000-character limit.
 * Handles markdown code fences: closes and reopens when splitting inside a block.
 */
export function splitDiscord(text: string, maxLen = MAX_LEN): string[] {
  const out: string[] = [];
  let buf = text.trim();

  while (buf.length > maxLen) {
    const slice = buf.slice(0, maxLen);

    // Find a good split point: paragraph > line > sentence
    const cut = Math.max(
      slice.lastIndexOf("\n\n"),
      slice.lastIndexOf("\n"),
      slice.lastIndexOf(". "),
    );
    const idx = cut > maxLen * 0.25 ? cut : maxLen;
    let chunk = buf.slice(0, idx).trim();
    buf = buf.slice(idx).trim();

    // Handle code fences: if chunk has unclosed fence, close it and reopen in next
    const fenceInfo = getUnclosedFence(chunk);
    if (fenceInfo) {
      chunk += "\n```";
      buf = `\`\`\`${fenceInfo}\n${buf}`;
    }

    out.push(chunk);
  }
  if (buf) out.push(buf);
  return out.length > 0 ? out : ["(empty)"];
}

/**
 * Returns the fence language tag if there's an unclosed code fence, or null.
 */
function getUnclosedFence(text: string): string | null {
  let open = false;
  let lang = "";
  for (const line of text.split("\n")) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("```")) {
      if (open) {
        open = false;
        lang = "";
      } else {
        open = true;
        lang = trimmed.slice(3).trim();
      }
    }
  }
  return open ? lang : null;
}
