import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { eligibleText, type Query } from "../core/contracts.js";
import type { Memory, MemoryStore } from "../core/store.js";

const revision = "ea104dacec62c0de699686887e3f920caeb4f3e3";
export const embeddingModel = `bge-small-en-v1.5:${revision}:q8:cls`;
export const modelFiles = {
  "config.json":
    "fa73f90bf92c8cace1fbcb709626306f2bdbc9ea3e5b5f94b440df9b6aa56350",
  "tokenizer.json":
    "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66",
  "tokenizer_config.json":
    "9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3",
  "onnx/model_quantized.onnx":
    "6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4",
};

export async function loadEmbedder(directory: string) {
  const path = resolve(directory);
  for (const [file, expected] of Object.entries(modelFiles)) {
    const hash = createHash("sha256")
      .update(await readFile(join(path, file)))
      .digest("hex");
    if (hash !== expected)
      throw new Error(`Embedding checksum mismatch: ${file}`);
  }
  const { env, pipeline } = await import("@huggingface/transformers");
  env.allowRemoteModels = false;
  env.useFSCache = false;
  env.localModelPath = dirname(path);
  const encoder = await pipeline("feature-extraction", basename(path), {
    device: "cpu",
    dtype: "q8",
    local_files_only: true,
    session_options: { intraOpNumThreads: 1, interOpNumThreads: 1 },
  });
  return async (text: string, query = false) => {
    const prefix = query
      ? "Represent this sentence for searching relevant passages: "
      : "";
    const result = await encoder(`${prefix}${text.slice(0, 800)}`, {
      pooling: "cls",
      normalize: true,
    });
    if (
      !(result.data instanceof Float32Array) ||
      result.data.length !== 384 ||
      !result.data.every(Number.isFinite)
    ) {
      throw new Error("Unexpected embedding");
    }
    return result.data;
  };
}

type Embed = Awaited<ReturnType<typeof loadEmbedder>>;
const sameFact = (memory: Memory) => [
  memory.scope,
  memory.category,
  memory.eventDate,
  memory.text.toLowerCase().trim().replace(/\s+/gu, " "),
];

export function uniqueMatches(results: Memory[], historical = false) {
  const seen = new Set<string>();
  return results.filter((memory) => {
    const key = JSON.stringify(
      historical
        ? [...sameFact(memory), memory.validFrom, memory.validUntil]
        : sameFact(memory),
    );
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function fuseRrf(
  lexical: Memory[],
  dense: Memory[],
  limit: number,
  historical = false,
  k = 60,
): Memory[] {
  const keyOf = (memory: Memory) =>
    JSON.stringify(
      historical
        ? [...sameFact(memory), memory.validFrom, memory.validUntil]
        : sameFact(memory),
    );
  const scores = new Map<string, { memory: Memory; score: number }>();
  const addRank = (list: Memory[], weight: number) => {
    for (const [index, memory] of list.entries()) {
      const key = keyOf(memory);
      const current = scores.get(key);
      const delta = weight / (k + index + 1);
      if (current) current.score += delta;
      else scores.set(key, { memory, score: delta });
    }
  };
  addRank(lexical, 1.15);
  addRank(dense, 1.0);
  return [...scores.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ memory }) => memory);
}

export function hybridRecall(store: MemoryStore, embed: Embed) {
  let busy = false;
  async function vector(text: string, query: boolean) {
    if (busy) return;
    busy = true;
    try {
      return await embed(text, query);
    } finally {
      busy = false;
    }
  }
  return {
    async indexOne() {
      const next = store.unembedded(embeddingModel);
      if (!next) return;
      const value = await vector(next.text, false);
      if (value) store.indexVector(next.id, embeddingModel, value);
    },
    async recall(owner: string, request: Query) {
      const limit = request.limit ?? 5;
      const input = { ...request, limit: Math.min(15, limit * 2) };
      const historical = request.mode === "history";
      const lexical = uniqueMatches(store.recall(owner, input), historical);
      if (lexical.length >= limit || !eligibleText(request.text) || busy)
        return lexical.slice(0, limit);
      const timeout = new AbortController();
      const value = await Promise.race([
        vector(request.text, true).catch(() => undefined),
        setTimeout(95, undefined, { signal: timeout.signal }).catch(
          () => undefined,
        ),
      ]).finally(() => timeout.abort());
      if (!value) return lexical.slice(0, limit);
      const dense = uniqueMatches(
        store.dense(owner, input, embeddingModel, value),
        historical,
      );
      return fuseRrf(lexical, dense, limit, historical);
    },
  };
}
