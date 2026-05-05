import type { Env, Sector } from "./types";
import type { RuntimeConfig } from "./config";
import { addSynonymTokens, canonicalTokensFromText } from "./text";

export interface EmbeddingResult {
  sector: Sector;
  vector: number[];
  dim: number;
}

const sectorWeights: Record<Sector, number> = {
  episodic: 1.3,
  semantic: 1,
  procedural: 1.2,
  emotional: 1.4,
  reflective: 0.9
};

function h1(value: string): number {
  let hash = 0x811c9dc5 | 0;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return hash >>> 0;
}

function h2(value: string, seed: number): number {
  let hash = seed | 0;
  for (let i = 0; i < value.length; i++) {
    hash = Math.imul(hash ^ value.charCodeAt(i), 0x5bd1e995);
    hash = (hash >>> 13) ^ hash;
  }
  return hash >>> 0;
}

function addFeature(vector: Float32Array, key: string, weight: number): void {
  const dim = vector.length;
  const hash = h1(key);
  const secondHash = h2(key, 0xdeadbeef);
  const value = weight * (1 - ((hash & 1) << 1));
  vector[hash % dim] += value;
  vector[secondHash % dim] += value * 0.5;
}

function normalize(vector: number[] | Float32Array): number[] {
  let norm = 0;
  for (let i = 0; i < vector.length; i++) norm += vector[i] * vector[i];
  if (!norm) return Array.from(vector);
  const inv = 1 / Math.sqrt(norm);
  const out = new Array<number>(vector.length);
  for (let i = 0; i < vector.length; i++) out[i] = vector[i] * inv;
  return out;
}

export function compressVector(vector: number[], targetDim: number): number[] {
  if (vector.length <= targetDim) return resizeVector(vector, targetDim);
  const compressed = new Float32Array(targetDim);
  const bucketSize = vector.length / targetDim;
  for (let i = 0; i < targetDim; i++) {
    const start = Math.floor(i * bucketSize);
    const end = Math.max(start + 1, Math.floor((i + 1) * bucketSize));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end && j < vector.length; j++) {
      sum += vector[j];
      count++;
    }
    compressed[i] = count ? sum / count : 0;
  }
  return normalize(compressed);
}

export function resizeVector(vector: number[], targetDim: number): number[] {
  if (vector.length === targetDim) return normalize(vector);
  if (vector.length > targetDim) return compressVector(vector, targetDim);
  return normalize([...vector, ...Array(targetDim - vector.length).fill(0)]);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}

export function syntheticEmbedding(text: string, sector: Sector, dim: number): number[] {
  const vector = new Float32Array(dim).fill(0);
  const canonicalTokens = canonicalTokensFromText(text);
  if (!canonicalTokens.length) {
    const value = 1 / Math.sqrt(dim);
    return Array.from({ length: dim }, () => value);
  }

  const expandedTokens = Array.from(addSynonymTokens(canonicalTokens));
  const counts = new Map<string, number>();
  for (const token of expandedTokens) counts.set(token, (counts.get(token) || 0) + 1);
  const sectorWeight = sectorWeights[sector];
  const logLength = Math.log(1 + expandedTokens.length);

  for (const [token, count] of counts) {
    const tf = count / expandedTokens.length;
    const idf = Math.log(1 + expandedTokens.length / count);
    const weight = (tf * idf + 1) * sectorWeight;
    addFeature(vector, `${sector}|tok|${token}`, weight);
    if (token.length >= 3) {
      for (let i = 0; i < token.length - 2; i++) addFeature(vector, `${sector}|c3|${token.slice(i, i + 3)}`, weight * 0.4);
    }
    if (token.length >= 4) {
      for (let i = 0; i < token.length - 3; i++) addFeature(vector, `${sector}|c4|${token.slice(i, i + 4)}`, weight * 0.3);
    }
  }

  for (let i = 0; i < canonicalTokens.length - 1; i++) {
    addFeature(vector, `${sector}|bi|${canonicalTokens[i]}_${canonicalTokens[i + 1]}`, 1.4 * sectorWeight / (1 + i * 0.1));
  }
  for (let i = 0; i < canonicalTokens.length - 2; i++) {
    addFeature(vector, `${sector}|tri|${canonicalTokens[i]}_${canonicalTokens[i + 1]}_${canonicalTokens[i + 2]}`, sectorWeight);
  }
  for (let i = 0; i < Math.min(canonicalTokens.length, 50); i++) {
    const idx = i % dim;
    const angle = i / Math.pow(10000, (2 * idx) / dim);
    vector[idx] += (0.5 * sectorWeight * Math.sin(angle)) / logLength;
    vector[(idx + 1) % dim] += (0.5 * sectorWeight * Math.cos(angle)) / logLength;
  }

  return normalize(vector);
}

function parseAiEmbedding(response: unknown): number[] | null {
  const value = response as {
    data?: unknown;
    result?: unknown;
    embedding?: unknown;
    embeddings?: unknown;
  };
  const candidates = [value.data, value.result, value.embedding, value.embeddings];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      if (candidate.length && typeof candidate[0] === "number") return candidate as number[];
      if (candidate.length && Array.isArray(candidate[0])) return candidate[0] as number[];
      if (candidate.length && candidate[0] && typeof candidate[0] === "object" && Array.isArray((candidate[0] as { embedding?: unknown }).embedding)) {
        return (candidate[0] as { embedding: number[] }).embedding;
      }
    }
  }
  return null;
}

export async function embedForSector(env: Env, config: RuntimeConfig, text: string, sector: Sector): Promise<number[]> {
  if (config.embeddings === "workers-ai" && env.AI) {
    try {
      const input = { text: [`[${sector}] ${text}`] };
      const response = await env.AI.run(config.embeddingModel, input);
      const parsed = parseAiEmbedding(response);
      if (parsed?.length) return resizeVector(parsed, config.vecDim);
    } catch (err) {
      console.warn("[openmemory-cf] Workers AI embedding failed, falling back to synthetic", err);
    }
  }
  return syntheticEmbedding(text, sector, config.vecDim);
}

export async function embedManySectors(env: Env, config: RuntimeConfig, text: string, sectors: Sector[]): Promise<EmbeddingResult[]> {
  const results: EmbeddingResult[] = [];
  for (const sector of sectors) {
    const vector = await embedForSector(env, config, text, sector);
    results.push({ sector, vector, dim: vector.length });
  }
  return results;
}

export function meanVector(results: EmbeddingResult[]): number[] {
  if (!results.length) return [];
  const dim = results[0].vector.length;
  const weighted = new Array<number>(dim).fill(0);
  let totalWeight = 0;
  for (const result of results) {
    const weight = sectorWeights[result.sector] || 1;
    totalWeight += weight;
    for (let i = 0; i < dim; i++) weighted[i] += result.vector[i] * weight;
  }
  if (totalWeight > 0) {
    for (let i = 0; i < dim; i++) weighted[i] /= totalWeight;
  }
  return normalize(weighted);
}
