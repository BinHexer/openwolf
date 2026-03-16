import crypto from "node:crypto";
import type { DiscordComponentsModalField } from "./components-v2.js";

type RegistryBaseEntry = {
  customId: string;
  kind: "button" | "select" | "modal_trigger" | "modal_submit";
  sessionKey: string;
  label?: string;
  messageId?: string;
  createdAt: number;
  expiresAt: number;
};

export type RegistryButtonEntry = RegistryBaseEntry & {
  kind: "button";
};

export type RegistrySelectEntry = RegistryBaseEntry & {
  kind: "select";
  optionLabels: Record<string, string>;
};

export type RegistryModalTriggerEntry = RegistryBaseEntry & {
  kind: "modal_trigger";
  modalTitle: string;
  fields: DiscordComponentsModalField[];
  submitCustomId: string;
};

export type RegistryModalSubmitEntry = RegistryBaseEntry & {
  kind: "modal_submit";
  modalTitle: string;
  fields: DiscordComponentsModalField[];
};

export type RegistryEntry =
  | RegistryButtonEntry
  | RegistrySelectEntry
  | RegistryModalTriggerEntry
  | RegistryModalSubmitEntry;

const DEFAULT_TTL_MS = 30 * 60 * 1000;

export class DiscordComponentsRegistry {
  private entries = new Map<string, RegistryEntry>();
  private ttlMs: number;
  private now: () => number;

  constructor(opts: { ttlMs?: number; now?: () => number } = {}) {
    this.ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
    this.now = opts.now ?? (() => Date.now());
  }

  registerButton(params: {
    sessionKey: string;
    label?: string;
  }): RegistryButtonEntry {
    const entry: RegistryButtonEntry = {
      customId: this.makeCustomId("btn"),
      kind: "button",
      sessionKey: params.sessionKey,
      label: params.label,
      createdAt: this.now(),
      expiresAt: this.now() + this.ttlMs,
    };
    this.entries.set(entry.customId, entry);
    return entry;
  }

  registerSelect(params: {
    sessionKey: string;
    label?: string;
    options: Array<{ label: string; value: string }>;
  }): RegistrySelectEntry {
    const optionLabels: Record<string, string> = {};
    for (const option of params.options) {
      optionLabels[option.value] = option.label;
    }

    const entry: RegistrySelectEntry = {
      customId: this.makeCustomId("sel"),
      kind: "select",
      sessionKey: params.sessionKey,
      label: params.label,
      optionLabels,
      createdAt: this.now(),
      expiresAt: this.now() + this.ttlMs,
    };
    this.entries.set(entry.customId, entry);
    return entry;
  }

  registerModal(params: {
    sessionKey: string;
    label: string;
    modalTitle: string;
    fields: DiscordComponentsModalField[];
  }): { trigger: RegistryModalTriggerEntry; submit: RegistryModalSubmitEntry } {
    const submit: RegistryModalSubmitEntry = {
      customId: this.makeCustomId("mdl-submit"),
      kind: "modal_submit",
      sessionKey: params.sessionKey,
      label: params.label,
      modalTitle: params.modalTitle,
      fields: params.fields,
      createdAt: this.now(),
      expiresAt: this.now() + this.ttlMs,
    };

    const trigger: RegistryModalTriggerEntry = {
      customId: this.makeCustomId("mdl"),
      kind: "modal_trigger",
      sessionKey: params.sessionKey,
      label: params.label,
      modalTitle: params.modalTitle,
      fields: params.fields,
      submitCustomId: submit.customId,
      createdAt: this.now(),
      expiresAt: this.now() + this.ttlMs,
    };

    this.entries.set(submit.customId, submit);
    this.entries.set(trigger.customId, trigger);
    return { trigger, submit };
  }

  attachMessage(customIds: string[], messageId: string): void {
    for (const customId of customIds) {
      const existing = this.entries.get(customId);
      if (!existing) continue;
      this.entries.set(customId, {
        ...existing,
        messageId,
      });
    }
  }

  resolve(customId: string): RegistryEntry | undefined {
    this.cleanupExpired();
    const entry = this.entries.get(customId);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(customId);
      return undefined;
    }
    return entry;
  }

  cleanupExpired(): void {
    const now = this.now();
    for (const [customId, entry] of this.entries.entries()) {
      if (entry.expiresAt <= now) {
        this.entries.delete(customId);
      }
    }
  }

  size(): number {
    this.cleanupExpired();
    return this.entries.size;
  }

  private makeCustomId(prefix: string): string {
    return `tcv2:${prefix}:${crypto.randomUUID()}`;
  }
}
