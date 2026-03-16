export type MemoryBackendName = "builtin" | "qmd";

export type MemoryHit = {
  id: string;
  source: string;
  snippet: string;
  score?: number;
  line?: number;
  backend: MemoryBackendName;
};

export type MemoryDocument = {
  source: string;
  content: string;
  backend: MemoryBackendName;
};

export type MemoryBackendStatus = {
  backend: MemoryBackendName;
  available: boolean;
  degraded?: boolean;
  reason?: string;
  command?: string;
};

export type MemorySearchParams = {
  query: string;
  limit?: number;
  maxSnippetChars?: number;
};

export type MemoryGetParams = {
  source: string;
};

export type MemoryReindexResult = {
  ok: boolean;
  message?: string;
};

export interface MemoryBackendAdapter {
  readonly name: MemoryBackendName;
  status(): Promise<MemoryBackendStatus>;
  search(params: MemorySearchParams): Promise<MemoryHit[]>;
  get(params: MemoryGetParams): Promise<MemoryDocument | undefined>;
  reindex?(): Promise<MemoryReindexResult>;
}
