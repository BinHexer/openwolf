import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type Static } from "@mariozechner/pi-ai";
import type { OpenWolfConfig } from "../config.js";
import type { MemoryManager } from "../memory/manager.js";
import {
  callActive,
  callLive,
  callOutbound,
  callRequestEnd,
  callRequestEndAll,
  callTranscriptToken,
  compactSmartContext,
  type OutboundCallSmartContext,
} from "../telephony.js";

type TelephonyToolContext = {
  cfg: OpenWolfConfig;
  sessionKey?: string;
  activeAgentId?: string;
  sessionSummary?: string;
  memoryManager?: MemoryManager;
};

const OutboundToolParams = Type.Object({
  to: Type.String({ description: "Destination number in E.164 format." }),
  from: Type.Optional(Type.String({ description: "Optional caller ID override." })),
  provider_id: Type.Optional(Type.String({ description: "Optional telephony provider id." })),
  goal: Type.Optional(Type.String({ description: "High-level goal for the outbound call." })),
  phone_number_id: Type.Optional(Type.String({ description: "Backend phone number id to originate from." })),
  opening_message: Type.Optional(Type.String({ description: "Optional explicit opening message." })),
  prompt_override: Type.Optional(Type.String({ description: "Optional provider prompt override." })),
  context: Type.Optional(Type.String({ description: "Optional additional context for compact smart context." })),
  dynamic_json: Type.Optional(Type.String({ description: "JSON object merged into dynamic_variables." })),
  extra_json: Type.Optional(Type.String({ description: "JSON object merged into outbound request payload." })),
  smart_context: Type.Optional(
    Type.Boolean({
      description: "When false, disables automatic compact smart-context injection.",
    }),
  ),
});
type OutboundToolParams = Static<typeof OutboundToolParams>;

const LiveToolParams = Type.Object({
  provider_id: Type.Optional(Type.String({ description: "Optional telephony provider id." })),
});
type LiveToolParams = Static<typeof LiveToolParams>;

const ActiveToolParams = Type.Object({
  provider_id: Type.Optional(Type.String({ description: "Optional telephony provider id." })),
});
type ActiveToolParams = Static<typeof ActiveToolParams>;

const RequestEndToolParams = Type.Object({
  conversation_id: Type.String({ description: "Conversation id to request end for." }),
  reason: Type.Optional(Type.String({ description: "Optional reason for ending the call." })),
  provider_id: Type.Optional(Type.String({ description: "Optional telephony provider id." })),
});
type RequestEndToolParams = Static<typeof RequestEndToolParams>;

const RequestEndAllToolParams = Type.Object({
  reason: Type.Optional(Type.String({ description: "Optional reason for ending all calls." })),
  provider_id: Type.Optional(Type.String({ description: "Optional telephony provider id." })),
});
type RequestEndAllToolParams = Static<typeof RequestEndAllToolParams>;

const TranscriptTokenToolParams = Type.Object({
  conversation_id: Type.String({ description: "Conversation id to generate transcript token for." }),
  ttl: Type.Optional(Type.Number({ description: "Optional TTL seconds for transcript token." })),
  provider_id: Type.Optional(Type.String({ description: "Optional telephony provider id." })),
});
type TranscriptTokenToolParams = Static<typeof TranscriptTokenToolParams>;

function parseJsonObject(raw: string | undefined, label: string): Record<string, unknown> | undefined {
  if (!raw?.trim()) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${label} must be valid JSON.`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

function normalize(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

async function resolveMemorySnippets(
  memoryManager: MemoryManager | undefined,
  query: string | undefined,
): Promise<string[] | undefined> {
  const q = query?.trim();
  if (!memoryManager || !q) return undefined;
  try {
    const hits = await memoryManager.search({
      query: q,
      limit: 3,
      maxSnippetChars: 180,
    });
    const snippets = hits
      .map((hit) => compactSmartContext(hit.snippet, 180))
      .filter((snippet) => Boolean(snippet));
    return snippets.length > 0 ? snippets : undefined;
  } catch {
    return undefined;
  }
}

async function buildAutoSmartContext(
  params: TelephonyToolContext,
  input: OutboundToolParams,
): Promise<OutboundCallSmartContext | undefined> {
  const sessionKey = normalize(params.sessionKey);
  const agentId = normalize(params.activeAgentId);
  const sessionSummary = normalize(params.sessionSummary);
  const context = normalize(input.context);
  const memoryQuery = context || normalize(input.goal) || sessionSummary || sessionKey;
  const memorySnippets = await resolveMemorySnippets(params.memoryManager, memoryQuery);

  const smartContext: OutboundCallSmartContext = {
    ...(sessionKey ? { sessionKey } : {}),
    ...(agentId ? { agentId } : {}),
    ...(sessionSummary ? { sessionSummary: compactSmartContext(sessionSummary, 420) } : {}),
    ...(memorySnippets ? { memorySnippets } : {}),
    ...(context ? { context: compactSmartContext(context, 280) } : {}),
  };

  return Object.keys(smartContext).length > 0 ? smartContext : undefined;
}

export function createTelephonyTools(params: TelephonyToolContext): AgentTool[] {
  const outboundTool: AgentTool = {
    name: "phone_call_outbound",
    label: "Phone Call Outbound",
    description: "Place an outbound phone call through the configured phone backend.",
    parameters: OutboundToolParams,
    execute: async (_toolCallId, input, _signal) => {
      const args = input as OutboundToolParams;
      const to = normalize(args.to);
      if (!to) {
        throw new Error("phone_call_outbound requires `to`.");
      }

      const dynamicVariables = parseJsonObject(args.dynamic_json, "dynamic_json");
      const extra = parseJsonObject(args.extra_json, "extra_json");
      const smartContextEnabled = args.smart_context !== false;
      const autoSmartContext = smartContextEnabled ? await buildAutoSmartContext(params, args) : undefined;

      const result = await callOutbound(params.cfg, {
        to,
        from: normalize(args.from),
        providerId: normalize(args.provider_id),
        goal: normalize(args.goal),
        phoneNumberId: normalize(args.phone_number_id),
        openingMessage: normalize(args.opening_message),
        promptOverride: normalize(args.prompt_override),
        dynamicVariables,
        extra,
        context: normalize(args.context),
        compactContext: smartContextEnabled,
        smartContext: smartContextEnabled ? autoSmartContext : false,
        sessionKey: normalize(params.sessionKey),
        agentId: normalize(params.activeAgentId),
      });

      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        details: result,
      };
    },
  };

  const liveTool: AgentTool = {
    name: "phone_call_live",
    label: "Phone Call Live",
    description: "Read live monitoring state from the phone backend.",
    parameters: LiveToolParams,
    execute: async (_toolCallId, input, _signal) => {
      const args = input as LiveToolParams;
      const result = await callLive(params.cfg, { providerId: normalize(args.provider_id) });
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        details: result,
      };
    },
  };

  const activeTool: AgentTool = {
    name: "phone_call_active",
    label: "Phone Call Active",
    description: "List active calls from the phone backend.",
    parameters: ActiveToolParams,
    execute: async (_toolCallId, input, _signal) => {
      const args = input as ActiveToolParams;
      const result = await callActive(params.cfg, { providerId: normalize(args.provider_id) });
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        details: result,
      };
    },
  };

  const requestEndTool: AgentTool = {
    name: "phone_call_request_end",
    label: "Phone Call Request End",
    description: "Request end for a specific conversation id.",
    parameters: RequestEndToolParams,
    execute: async (_toolCallId, input, _signal) => {
      const args = input as RequestEndToolParams;
      const conversationId = normalize(args.conversation_id);
      if (!conversationId) {
        throw new Error("phone_call_request_end requires `conversation_id`.");
      }
      const result = await callRequestEnd(params.cfg, {
        conversationId,
        reason: normalize(args.reason),
        providerId: normalize(args.provider_id),
      });
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        details: result,
      };
    },
  };

  const requestEndAllTool: AgentTool = {
    name: "phone_call_request_end_all",
    label: "Phone Call Request End All",
    description: "Request end for all active calls.",
    parameters: RequestEndAllToolParams,
    execute: async (_toolCallId, input, _signal) => {
      const args = input as RequestEndAllToolParams;
      const result = await callRequestEndAll(params.cfg, {
        reason: normalize(args.reason),
        providerId: normalize(args.provider_id),
      });
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        details: result,
      };
    },
  };

  const transcriptTokenTool: AgentTool = {
    name: "phone_call_transcript_token",
    label: "Phone Call Transcript Token",
    description: "Generate a transcript token for a conversation.",
    parameters: TranscriptTokenToolParams,
    execute: async (_toolCallId, input, _signal) => {
      const args = input as TranscriptTokenToolParams;
      const conversationId = normalize(args.conversation_id);
      if (!conversationId) {
        throw new Error("phone_call_transcript_token requires `conversation_id`.");
      }
      const result = await callTranscriptToken(params.cfg, {
        conversationId,
        ttl: typeof args.ttl === "number" ? args.ttl : undefined,
        providerId: normalize(args.provider_id),
      });
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        details: result,
      };
    },
  };

  return [
    outboundTool,
    liveTool,
    activeTool,
    requestEndTool,
    requestEndAllTool,
    transcriptTokenTool,
  ];
}
