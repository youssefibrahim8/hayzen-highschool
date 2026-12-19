import type { MaterialsMeaningSearch, MaterialsSearchInput } from "@hayzen/contracts";
import type { SemesterStore } from "../interfaces.js";
import {
  materialSearchLimit,
  rankByMeaning,
  reciprocalRankFusion,
  samplePassages,
  SEMANTIC_PASSAGE_LIMIT,
} from "./search-ranking.js";

export const EMBEDDING_MODEL = "nomic-embed-text:v1.5";
const DEFAULT_OLLAMA = "http://127.0.0.1:11434";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 12_000;

export type LocalEmbedder = (input: string[], url: string) => Promise<Float32Array[]>;

export function parseEmbeddings(value: unknown, count: number): Float32Array[] {
  const rows = (value as { embeddings?: unknown } | null)?.embeddings;
  const dims = Array.isArray(rows) && Array.isArray(rows[0]) ? rows[0].length : 0;
  if (!Array.isArray(rows) || rows.length !== count || !dims || dims > 1024)
    throw new Error("Invalid local embedding response");
  return rows.map((row: unknown) => {
    if (!Array.isArray(row) || row.length !== dims || !row.every(Number.isFinite))
      throw new Error("Invalid local embedding vector");
    const norm = Math.hypot(...(row as number[]));
    if (!norm) throw new Error("Invalid local embedding vector");
    return Float32Array.from(row as number[], (n) => n / norm);
  });
}

/** The configured Ollama server if it is on this computer, else the default loopback port. */
async function embedUrl(store: SemesterStore): Promise<string> {
  const configured = (await store.getProviderMeta("ollama"))?.baseUrl;
  const base = URL.canParse(configured ?? "") ? new URL(configured!) : null;
  return new URL("/api/embed", base && LOOPBACK_HOSTS.has(base.hostname) ? base : DEFAULT_OLLAMA)
    .href;
}

export const embedWithOllama: LocalEmbedder = async (input, url) => {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: EMBEDDING_MODEL, input, truncate: true, keep_alive: "30s" }),
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok || !res.body) throw new Error("Local embedding model unavailable");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    if ((size += chunk.byteLength) > MAX_RESPONSE_BYTES) throw new Error("Embedding too large");
    chunks.push(chunk);
  }
  return parseEmbeddings(JSON.parse(Buffer.concat(chunks).toString("utf8")), input.length);
};

let inFlight = false;

/** Desktop-only, explicit opt-in. Material text goes to local Ollama, never to a chat provider. */
export async function searchMaterialsByMeaning(
  store: SemesterStore,
  input: MaterialsSearchInput,
  embed: LocalEmbedder = embedWithOllama,
): Promise<MaterialsMeaningSearch> {
  const keyword = async (reason: "busy" | "empty" | "unavailable") => ({
    mode: "lexical" as const,
    reason,
    hits: [...(await store.searchMaterials(input))],
  });
  if (inFlight) return keyword("busy");
  inFlight = true;
  try {
    const { pages, limited } = await store.listMaterialSearchPages(input);
    const passages = samplePassages(pages);
    const query = input.query.trim();
    if (!query || !passages.length) return await keyword("empty");
    const vectors = await embed(
      [
        `search_query: ${query}`,
        ...passages.map((p) => `search_document: ${p.heading?.slice(0, 96) ?? ""}\n${p.text}`),
      ],
      await embedUrl(store),
    );
    const lexical = await store.searchMaterials({ ...input, limit: 30 });
    const fused = reciprocalRankFusion(
      [lexical, rankByMeaning(passages, vectors)],
      materialSearchLimit(input),
    );
    // Embedding takes seconds: drop pages whose material was deleted or wiped meanwhile.
    const ids = [...new Set(fused.map((hit) => hit.materialId))];
    const live = new Set(
      (await Promise.all(ids.map((id) => store.getMaterial(id)))).map((m) => m?.id),
    );
    return {
      mode: "hybrid",
      hits: fused.filter((hit) => live.has(hit.materialId)),
      limited: limited || passages.length >= SEMANTIC_PASSAGE_LIMIT,
    };
  } catch {
    return keyword("unavailable");
  } finally {
    inFlight = false;
  }
}
