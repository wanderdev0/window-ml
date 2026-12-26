// chat-meta.ts — the model facts `chat_metadata` reports, resolved ONE way for a page-hosted and a worker-hosted run.

import type { ChatMeta } from "./agent-loop";
import { parseInfo, type Capacity } from "../resource/resource-capacity";

/** A resident model as either host reads it: the page from `ml.ps()`, the worker from Ollama's raw `/api/ps`, both mapped to this. */
export interface ResidentModel { model?: string; name?: string; contextLength?: number | null; vramBytes?: number | null }

/** One entry of Ollama's raw `/api/ps` body, as the worker reads it. */
export interface PsEntry { model?: string; name?: string; context_length?: number; size_vram?: number }

/**
 * A raw `/api/ps` entry as a `ResidentModel`: the worker's half of the mapping the page gets from `ml.ps()`.
 * @param x the raw entry
 * @returns the entry with its context length and VRAM bytes under their `ResidentModel` names
 */
export function residentFromPs(x: PsEntry): ResidentModel {
    return { model: x.model, name: x.name, contextLength: x.context_length, vramBytes: x.size_vram };
}

/** What a host supplies: the run's identity and the four lookups only it can make. Each lookup that rejects reads as unknown. */
export interface ChatMetaSource {
    model: string | null;
    apiFormat: string | null | undefined;
    /** The chat endpoint, when the host may read it (the worker); a page cannot, so its backend is told from the format alone. */
    chatUrl?: string;
    systemPrompt: string;
    tools: { name: string; description?: string; parameters?: unknown }[];
    capabilities: (model: string) => Promise<string[] | null>;
    resident: () => Promise<ResidentModel[]>;
    /** The raw `/api/info` body, or null where the server does not serve it. */
    info: () => Promise<unknown>;
    userFocus: () => Promise<string | null>;
}

/** The OpenWebUI endpoint shapes, told from the chat URL. */
const OPENWEBUI_URL = /open-?webui|\/api\/chat\/completions/i;

/**
 * How the run's calls are routed, as chat_metadata words it. Ollama is told from the format; OpenWebUI only from a URL, which a page cannot read.
 * @param apiFormat the configured wire format
 * @param chatUrl the chat endpoint, when the host knows it
 * @returns the label, or null when neither is known
 */
export function backendLabel(apiFormat: string | null | undefined, chatUrl = ""): string | null {
    if (apiFormat === "ollama") return "Ollama (native)";
    if (OPENWEBUI_URL.test(chatUrl)) return "OpenWebUI (server-side tools available)";
    return apiFormat || chatUrl ? "OpenAI-compatible" : null;
}

/** A model name without Ollama's implicit `:latest` tag. */
const stripLatest = (s: string): string => s.replace(/:latest$/, "");

/**
 * The resident entry for a model: by `model` or `name`, with or without the implicit `:latest` tag.
 * @param resident the resident set
 * @param model the run's model
 * @returns the entry, or undefined when it is not resident
 */
export function findResident(resident: ResidentModel[], model: string): ResidentModel | undefined {
    const want = stripLatest(model);
    return resident.find(x => x.model === model || x.name === model || stripLatest(x.model || x.name || "") === want);
}

/** ~chars/4: no real tokenizer is at hand. */
const estimateTokens = (s: string): number => (s ? Math.round(s.length / 4) : 0);

/**
 * The fixed part of every request, estimated from its characters: the system prompt, and the tool list as it is sent.
 * One estimate for `chat_metadata` and `ml.current.usage`.
 * @param systemPrompt the run's system prompt
 * @param tools the run's tools
 */
export function overheadTokens(systemPrompt: string, tools: ChatMetaSource["tools"]): { systemTokens: number; toolTokens: number } {
    let toolJson = "";
    try { toolJson = JSON.stringify(tools.map(t => ({ name: t.name, description: t.description, parameters: t.parameters }))); } catch { /* skip */ }
    return { systemTokens: estimateTokens(systemPrompt), toolTokens: estimateTokens(toolJson) };
}

/**
 * Resolve the facts `chat_metadata` reports about a run's model: capabilities, residency, the machine, the fixed prompt overhead and where the user is. Every lookup degrades to null, so the tool still reports the rest.
 * @param src the run's identity and lookups
 * @returns the facts; with no model only the model, its null facts, the overhead, the backend and the focus line are given
 */
export async function resolveChatMeta(src: ChatMetaSource): Promise<ChatMeta> {
    const { model } = src;
    const overhead = { ...overheadTokens(src.systemPrompt, src.tools), backend: backendLabel(src.apiFormat, src.chatUrl) };
    const userFocus = await src.userFocus().catch(() => null);
    if (!model) return { model: null, contextWindow: null, capabilities: null, userFocus, ...overhead };
    const [capabilities, resident] = await Promise.all([
        src.capabilities(model).catch(() => null),
        src.resident().catch(() => [] as ResidentModel[]),
    ]);
    const lm = findResident(resident, model);
    const contextWindow = typeof lm?.contextLength === "number" ? lm.contextLength : null;
    const vramBytes = lm?.vramBytes ? lm.vramBytes : null;
    const local = capabilities !== null;   // caps came back from Ollama /api/show: resident, so local
    // The machine (devices and memory): asked only for a LOCAL model, whose hardware this is; null where the route is missing.
    const capacity: Capacity | null | undefined = local ? await src.info().then(raw => (raw ? parseInfo(raw) : null)).catch(() => null) : undefined;
    return { model, contextWindow, capabilities, vramBytes, local, capacity, userFocus, ...overhead };
}
