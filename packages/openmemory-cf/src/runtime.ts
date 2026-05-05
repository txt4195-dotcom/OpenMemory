import type {
  AddMemoryRequest,
  Env,
  MemoryResult,
  MemoryRow,
  QueryMemoryRequest,
  Sector,
  VectorCacheRow,
  VectorTier,
  VectorizeIndex,
  VectorizeMatch
} from "./types";
import type { RuntimeConfig } from "./config";
import { CfDb } from "./db";
import { calcDecay, calcRecencyScore, classifyContent, isSector, sectorConfigs, sectorRelationships, sectors } from "./sectors";
import { compressVector, cosineSimilarity, embedForSector, embedManySectors, meanVector } from "./embedding";
import {
  canonicalTokenSet,
  computeSimhash,
  hammingDistance,
  parseJsonArray,
  parseJsonObject,
  summarizeQuick,
  tokenOverlap,
  topKeywords
} from "./text";

interface SearchHit {
  id: string;
  score: number;
  sector: Sector;
  dim: number;
}

interface Expansion {
  id: string;
  weight: number;
  path: string[];
}

interface VectorTarget {
  tier: VectorTier;
  dim: number;
  index?: VectorizeIndex;
}

const clamp = (value: number, min = 0, max = 1): number => Math.max(min, Math.min(max, value));
const sigmoid = (value: number): number => 1 / (1 + Math.exp(-value));

function safeJson(value: unknown): string {
  return JSON.stringify(value ?? {});
}

function vectorFromRow(row: VectorCacheRow): number[] {
  try {
    const parsed = JSON.parse(row.v);
    return Array.isArray(parsed) ? parsed.map(Number) : [];
  } catch {
    return [];
  }
}

function vectorId(objectKey: string, id: string, sector: Sector, dim: number): string {
  return `${objectKey}:${id}:${sector}:${dim}`;
}

function namespaceFor(objectKey: string, sector: Sector, dim: number): string {
  return `${objectKey}:${sector}:${dim}`;
}

function hasTemporalMarkers(text: string): boolean {
  return [
    /\b(today|yesterday|tomorrow|this\s+week|last\s+week|this\s+morning)\b/i,
    /\b\d{4}-\d{2}-\d{2}\b/,
    /\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2}/i,
    /\bwhat\s+(did|have)\s+(i|we)\s+(do|done)\b/i
  ].some((pattern) => pattern.test(text));
}

function extractEssence(content: string, maxLength: number): string {
  return summarizeQuick(content, maxLength);
}

function computeHybridScore(similarity: number, overlap: number, waypoint: number, recency: number, tagMatch: number, keyword: number): number {
  const boostedSimilarity = 1 - Math.exp(-3 * similarity);
  const raw = 0.35 * boostedSimilarity + 0.2 * overlap + 0.15 * waypoint + 0.1 * recency + 0.2 * tagMatch + keyword;
  return sigmoid(raw);
}

function tagMatchScore(tags: string[], queryTokens: Set<string>): number {
  if (!tags.length) return 0;
  let matches = 0;
  for (const tag of tags) {
    const lower = tag.toLowerCase();
    if (queryTokens.has(lower)) {
      matches += 2;
    } else {
      for (const token of queryTokens) {
        if (lower.includes(token) || token.includes(lower)) matches += 1;
      }
    }
  }
  return Math.min(1, matches / Math.max(1, tags.length * 2));
}

function keywordScore(query: string, content: string): number {
  const queryKeywords = new Set(topKeywords(query, 12));
  if (!queryKeywords.size) return 0;
  const contentKeywords = new Set(topKeywords(content, 20));
  let hits = 0;
  for (const keyword of queryKeywords) if (contentKeywords.has(keyword)) hits++;
  const phrase = content.toLowerCase().includes(query.toLowerCase().trim()) ? 0.5 : 0;
  return Math.min(1, hits / queryKeywords.size + phrase);
}

function memoryToResult(memory: MemoryRow, score: number, sectorsForMemory: Sector[], path: string[]): MemoryResult {
  return {
    id: memory.id,
    content: memory.content,
    score,
    sectors: sectorsForMemory,
    primary_sector: memory.primary_sector,
    path,
    salience: memory.salience,
    last_seen_at: memory.last_seen_at,
    tags: parseJsonArray(memory.tags),
    meta: parseJsonObject(memory.meta)
  };
}

export class MemoryRuntime {
  private activeQueries = 0;

  constructor(
    private readonly db: CfDb,
    private readonly env: Env,
    private readonly config: RuntimeConfig,
    private objectKey: string
  ) {}

  setObjectKey(objectKey: string): void {
    this.objectKey = objectKey;
  }

  private vectorIndexForDim(dim: number): VectorizeIndex | undefined {
    if (dim === this.config.vecDim) return this.env.OPENMEMORY_VECTOR_768 || this.env.OPENMEMORY_VECTOR;
    if (dim === 128) return this.env.OPENMEMORY_VECTOR_128;
    if (dim === 32) return this.env.OPENMEMORY_VECTOR_32;
    return undefined;
  }

  private vectorIndexForTarget(tier: VectorTier, dim: number): VectorizeIndex | undefined {
    if (tier === "hot") return this.env.OPENMEMORY_VECTOR_HOT || this.vectorIndexForDim(dim);
    if (tier === "warm") return this.env.OPENMEMORY_VECTOR_WARM || this.vectorIndexForDim(dim);
    return this.env.OPENMEMORY_VECTOR_COLD || this.vectorIndexForDim(dim);
  }

  private vectorTargets(): VectorTarget[] {
    const raw: VectorTarget[] = [
      { tier: "hot", dim: this.config.vecDim, index: this.vectorIndexForTarget("hot", this.config.vecDim) }
    ];
    if (this.config.vectorDimensionCompression) {
      raw.push(
        { tier: "warm", dim: this.config.warmVecDim, index: this.vectorIndexForTarget("warm", this.config.warmVecDim) },
        { tier: "cold", dim: this.config.coldVecDim, index: this.vectorIndexForTarget("cold", this.config.coldVecDim) }
      );
    }

    const seen = new Set<number>();
    return raw.filter((target) => {
      if (seen.has(target.dim)) return false;
      seen.add(target.dim);
      return true;
    });
  }

  private targetForSalience(salience: number): VectorTarget {
    if (!this.config.vectorDimensionCompression) {
      return { tier: "hot", dim: this.config.vecDim, index: this.vectorIndexForTarget("hot", this.config.vecDim) };
    }
    if (salience <= this.config.vectorColdSalience) {
      return { tier: "cold", dim: this.config.coldVecDim, index: this.vectorIndexForTarget("cold", this.config.coldVecDim) };
    }
    if (salience <= this.config.vectorWarmSalience) {
      return { tier: "warm", dim: this.config.warmVecDim, index: this.vectorIndexForTarget("warm", this.config.warmVecDim) };
    }
    return { tier: "hot", dim: this.config.vecDim, index: this.vectorIndexForTarget("hot", this.config.vecDim) };
  }

  private targetForDecay(salience: number, daysSince: number): VectorTarget {
    if (daysSince < 6 && salience > this.config.vectorColdSalience) {
      return { tier: "hot", dim: this.config.vecDim, index: this.vectorIndexForTarget("hot", this.config.vecDim) };
    }
    return this.targetForSalience(salience);
  }

  private async deleteRemoteRows(rows: VectorCacheRow[]): Promise<void> {
    for (const row of rows) {
      const index = this.vectorIndexForTarget(row.tier, row.dim);
      if (!index) continue;
      try {
        await index.deleteByIds([row.vector_id]);
      } catch (err) {
        console.warn("[openmemory-cf] Vectorize delete failed", err);
      }
    }
  }

  private async storeVector(
    id: string,
    sector: Sector,
    sourceVector: number[],
    userId: string,
    projectId: string | null,
    primarySector: Sector,
    target: VectorTarget = { tier: "hot", dim: this.config.vecDim, index: this.vectorIndexForTarget("hot", this.config.vecDim) }
  ): Promise<void> {
    const now = Date.now();
    const vector = sourceVector.length === target.dim ? sourceVector : compressVector(sourceVector, target.dim);
    const existing = this.db.getVectorsById(id).filter((row) => row.sector === sector);
    if (existing.length) {
      await this.deleteRemoteRows(existing);
      this.db.deleteVector(id, sector);
    }

    const vid = vectorId(this.objectKey, id, sector, target.dim);
    this.db.upsertVector({
      vector_id: vid,
      id,
      sector,
      user_id: userId,
      project_id: projectId,
      dim: vector.length,
      tier: target.tier,
      v: JSON.stringify(vector),
      created_at: now,
      updated_at: now
    });

    if (!target.index) return;
    await target.index.upsert([
      {
        id: vid,
        values: vector,
        namespace: namespaceFor(this.objectKey, sector, target.dim),
        metadata: {
          memory_id: id,
          sector,
          dim: target.dim,
          tier: target.tier,
          user_id: userId,
          project_id: projectId || "",
          primary_sector: primarySector
        }
      }
    ]);
  }

  private async deleteVectors(id: string): Promise<void> {
    const rows = this.db.getVectorsById(id);
    this.db.deleteVectors(id);
    if (!rows.length) return;
    await this.deleteRemoteRows(rows);
  }

  private async searchSimilar(sector: Sector, queryVector: number[], topK: number, userId?: string, projectId?: string | null): Promise<SearchHit[]> {
    const merged = new Map<string, SearchHit>();
    const addHit = (hit: SearchHit): void => {
      const current = merged.get(hit.id);
      if (!current || hit.score > current.score) merged.set(hit.id, hit);
    };

    for (const target of this.vectorTargets()) {
      const targetQuery = queryVector.length === target.dim ? queryVector : compressVector(queryVector, target.dim);
      if (target.index) {
      try {
        const result = await target.index.query(targetQuery, {
          topK: Math.min(100, Math.max(topK * 4, topK)),
          namespace: namespaceFor(this.objectKey, sector, target.dim),
          returnMetadata: "all"
        });
        for (const hit of (result.matches || [])
          .map((match: VectorizeMatch): SearchHit | null => {
            const metadata = match.metadata || {};
            const memoryId = typeof metadata.memory_id === "string" ? metadata.memory_id : match.id.split(":").slice(-3, -2)[0];
            const matchUser = typeof metadata.user_id === "string" ? metadata.user_id : undefined;
            const matchProject = typeof metadata.project_id === "string" && metadata.project_id ? metadata.project_id : null;
            if (!memoryId) return null;
            if (userId && matchUser && matchUser !== userId) return null;
            if (projectId && matchProject && matchProject !== projectId && matchProject !== "system_global") return null;
            return { id: memoryId, score: typeof match.score === "number" ? match.score : 0, sector, dim: target.dim };
          })
          .filter((hit): hit is SearchHit => Boolean(hit))) {
          addHit(hit);
        }
      } catch (err) {
        console.warn("[openmemory-cf] Vectorize query failed, using local vector cache", err);
      }
    }

      for (const row of this.db.getVectorsBySector(sector, userId, projectId, target.dim)) {
        addHit({ id: row.id, score: cosineSimilarity(targetQuery, vectorFromRow(row)), sector, dim: target.dim });
      }
    }

    return Array.from(merged.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);
  }

  private async vectorsForMemory(id: string): Promise<Sector[]> {
    return this.db.getVectorsById(id).map((row) => row.sector);
  }

  private async retierMemoryVectors(memory: MemoryRow, target: VectorTarget): Promise<number> {
    const rows = this.db.getVectorsById(memory.id);
    let moved = 0;
    for (const row of rows) {
      if (row.dim === target.dim && row.tier === target.tier) continue;
      let source = vectorFromRow(row);
      if (!source.length || source.length < target.dim) {
        source = await embedForSector(this.env, this.config, memory.content, row.sector);
      }
      await this.storeVector(memory.id, row.sector, source, memory.user_id, memory.project_id, memory.primary_sector, target);
      moved++;
    }
    return moved;
  }

  private async createSingleWaypoint(id: string, mean: number[], userId: string, projectId: string | null): Promise<void> {
    const memories = this.db.memoriesByUser(userId, 1000, 0);
    let best: { id: string; similarity: number } | null = null;
    for (const memory of memories) {
      if (memory.id === id || !memory.mean_vec) continue;
      try {
        const existing = JSON.parse(memory.mean_vec) as number[];
        const similarity = cosineSimilarity(mean, existing);
        if (!best || similarity > best.similarity) best = { id: memory.id, similarity };
      } catch {
        continue;
      }
    }
    const now = Date.now();
    if (best) {
      this.db.upsertWaypoint(id, best.id, userId, projectId, clamp(best.similarity), now);
    } else {
      this.db.upsertWaypoint(id, id, userId, projectId, 1, now);
    }
  }

  private expandViaWaypoints(ids: string[], userId: string, maxExpansion: number): Expansion[] {
    const expanded: Expansion[] = [];
    const visited = new Set<string>();
    for (const id of ids) {
      expanded.push({ id, weight: 1, path: [id] });
      visited.add(id);
    }

    const queue = [...expanded];
    let count = 0;
    while (queue.length && count < maxExpansion) {
      const current = queue.shift()!;
      for (const neighbor of this.db.neighbors(current.id, userId)) {
        if (visited.has(neighbor.dst_id)) continue;
        const weight = current.weight * clamp(neighbor.weight) * 0.8;
        if (weight < 0.1) continue;
        const item = { id: neighbor.dst_id, weight, path: [...current.path, neighbor.dst_id] };
        expanded.push(item);
        queue.push(item);
        visited.add(neighbor.dst_id);
        count++;
      }
    }
    return expanded;
  }

  async addMemory(request: AddMemoryRequest): Promise<{ id: string; primary_sector: Sector; sectors: Sector[]; deduplicated?: boolean }> {
    if (!request.content?.trim()) throw new Error("content is required");
    const userId = request.user_id || "anonymous";
    const projectId = request.project_id || null;
    const metadata = request.metadata || {};
    const simhash = computeSimhash(request.content);
    const existing = this.db.getMemoryBySimhash(simhash);
    if (existing && existing.user_id === userId && hammingDistance(simhash, existing.simhash || "") <= 3) {
      this.db.updateSeen(existing.id, Date.now(), clamp(existing.salience + 0.15), Date.now());
      return { id: existing.id, primary_sector: existing.primary_sector, sectors: [existing.primary_sector], deduplicated: true };
    }

    this.db.ensureUser(userId);
    const classification = classifyContent(request.content, metadata);
    const allSectors = [classification.primary, ...classification.additional];
    const uniqueSectors = Array.from(new Set(allSectors)) as Sector[];
    const now = Date.now();
    let segment = this.db.maxSegment();
    if (this.db.countSegment(segment) >= this.config.segSize) segment++;
    const content = extractEssence(request.content, this.config.summaryMaxLength);
    const id = crypto.randomUUID();
    const initialSalience = clamp(0.4 + 0.1 * classification.additional.length);

    this.db.insertMemory({
      id,
      user_id: userId,
      project_id: projectId,
      segment,
      content,
      simhash,
      primary_sector: classification.primary,
      tags: safeJson(request.tags || []),
      meta: safeJson(metadata),
      created_at: now,
      updated_at: now,
      last_seen_at: now,
      salience: initialSalience,
      decay_lambda: sectorConfigs[classification.primary].decayLambda,
      version: 1,
      mean_dim: null,
      mean_vec: null,
      feedback_score: 0,
      summary: content
    });

    const embeddingResults = await embedManySectors(this.env, this.config, request.content, uniqueSectors);
    for (const result of embeddingResults) {
      await this.storeVector(id, result.sector, result.vector, userId, projectId, classification.primary);
    }
    const mean = meanVector(embeddingResults);
    this.db.updateMeanVector(id, mean);
    await this.createSingleWaypoint(id, mean, userId, projectId);
    await this.updateUserSummary(userId);

    return { id, primary_sector: classification.primary, sectors: uniqueSectors };
  }

  async queryMemory(request: QueryMemoryRequest): Promise<MemoryResult[]> {
    if (!request.query?.trim()) throw new Error("query is required");
    if (this.activeQueries >= this.config.maxActive) throw new Error("too many active queries");
    this.activeQueries++;
    try {
      const limit = Math.max(1, Math.min(100, request.k || request.limit || 10));
      const userId = request.filters?.user_id || request.user_id || "anonymous";
      const projectId = request.filters?.project_id || request.project_id || null;
      const queryClass = classifyContent(request.query);
      const queryTokens = canonicalTokenSet(request.query);
      const requestedSectors = request.filters?.sectors || (request.filters?.sector ? [request.filters.sector] : undefined);
      const searchSectors = requestedSectors?.length ? requestedSectors.filter(isSector) : sectors;
      const temporal = hasTemporalMarkers(request.query);

      const candidateScores = new Map<string, SearchHit>();
      for (const sector of searchSectors) {
        const queryVector = await embedForSector(this.env, this.config, request.query, sector);
        const hits = await this.searchSimilar(sector, queryVector, limit * 3, userId, projectId);
        for (const hit of hits) {
          const current = candidateScores.get(hit.id);
          if (!current || hit.score > current.score) candidateScores.set(hit.id, hit);
        }
      }

      if (!candidateScores.size) {
        const fallback = this.db.memoriesByUser(userId, Math.max(limit * 5, 25), 0);
        for (const memory of fallback) {
          const score = tokenOverlap(queryTokens, canonicalTokenSet(memory.content)) + keywordScore(request.query, memory.content) * 0.5;
          if (score > 0) candidateScores.set(memory.id, { id: memory.id, sector: memory.primary_sector, score, dim: this.config.vecDim });
        }
      }

      const ids = Array.from(candidateScores.keys());
      const expansions = this.expandViaWaypoints(ids, userId, limit * 2);
      const expansionById = new Map(expansions.map((item) => [item.id, item]));
      for (const expansion of expansions) {
        if (!candidateScores.has(expansion.id)) candidateScores.set(expansion.id, { id: expansion.id, sector: queryClass.primary, score: 0, dim: this.config.vecDim });
      }

      const results: MemoryResult[] = [];
      for (const [id, candidate] of candidateScores.entries()) {
        const memory = this.db.getMemory(id);
        if (!memory) continue;
        if (memory.user_id !== userId) continue;
        if (projectId && memory.project_id && memory.project_id !== projectId && memory.project_id !== "system_global") continue;
        if (request.filters?.min_score && memory.salience < request.filters.min_score) continue;
        if (request.startTime && memory.created_at < request.startTime) continue;
        if (request.endTime && memory.created_at > request.endTime) continue;
        if (request.filters?.startTime && memory.created_at < request.filters.startTime) continue;
        if (request.filters?.endTime && memory.created_at > request.filters.endTime) continue;

        const relationship = memory.primary_sector === queryClass.primary ? 1 : sectorRelationships[queryClass.primary][memory.primary_sector] || 0.35;
        const adjustedSimilarity = candidate.score * relationship;
        const overlap = tokenOverlap(queryTokens, canonicalTokenSet(memory.content));
        const expansion = expansionById.get(id);
        const recency = calcRecencyScore(memory.last_seen_at);
        const tags = parseJsonArray(memory.tags);
        const tagScore = tagMatchScore(tags, queryTokens);
        const keyword = keywordScore(request.query, memory.content) * 0.2;
        let score = computeHybridScore(adjustedSimilarity, overlap, expansion?.weight || 0, recency, tagScore, keyword);
        if (temporal && memory.primary_sector === "episodic") score = clamp(score + 0.08);
        if (projectId && memory.project_id === projectId) score = clamp(score + 0.05);

        const daysSince = (Date.now() - memory.last_seen_at) / 86_400_000;
        memory.salience = calcDecay(memory.primary_sector, memory.salience, daysSince);
        results.push(memoryToResult(memory, score, await this.vectorsForMemory(id), expansion?.path || [id]));
      }

      results.sort((a, b) => b.score - a.score);
      const top = results.slice(0, limit);
      const now = Date.now();
      for (const result of top) {
        const memory = this.db.getMemory(result.id);
        if (!memory) continue;
        const newFeedback = (memory.feedback_score || 0) * 0.9 + result.score * 0.1;
        this.db.updateFeedback(result.id, newFeedback);
        this.db.updateSeen(result.id, now, clamp(memory.salience + 0.08), now);
      }
      for (let i = 0; i < top.length; i++) {
        for (let j = i + 1; j < top.length; j++) {
          const a = top[i].id;
          const b = top[j].id;
          const existing = this.db.getWaypoint(a, b, userId);
          this.db.upsertWaypoint(a, b, userId, projectId, clamp((existing?.weight || 0) + 0.05), now);
        }
      }
      return top;
    } finally {
      this.activeQueries--;
    }
  }

  getMemory(id: string): MemoryRow | undefined {
    return this.db.getMemory(id);
  }

  async updateMemory(
    id: string,
    patch: { content?: string; tags?: string[]; metadata?: Record<string, unknown>; user_id?: string; project_id?: string }
  ): Promise<{ id: string; updated: boolean }> {
    const memory = this.db.getMemory(id);
    if (!memory) throw new Error("memory not found");
    const content = patch.content ?? memory.content;
    const metadata = patch.metadata ?? parseJsonObject(memory.meta);
    const tags = patch.tags ?? parseJsonArray(memory.tags);
    if (patch.content && patch.content !== memory.content) {
      const classification = classifyContent(content, metadata);
      const uniqueSectors = Array.from(new Set([classification.primary, ...classification.additional])) as Sector[];
      await this.deleteVectors(id);
      const embeddings = await embedManySectors(this.env, this.config, content, uniqueSectors);
      for (const result of embeddings) {
        await this.storeVector(id, result.sector, result.vector, memory.user_id, patch.project_id ?? memory.project_id, classification.primary);
      }
      this.db.updateMeanVector(id, meanVector(embeddings));
      this.db.updateMemoryCore(id, extractEssence(content, this.config.summaryMaxLength), classification.primary, safeJson(tags), safeJson(metadata), Date.now());
    } else {
      this.db.updateMemoryMeta(id, content, safeJson(tags), safeJson(metadata), Date.now());
    }
    return { id, updated: true };
  }

  async deleteMemory(id: string): Promise<boolean> {
    const memory = this.db.getMemory(id);
    if (!memory) return false;
    this.db.deleteMemory(id);
    this.db.deleteWaypoints(id);
    await this.deleteVectors(id);
    return true;
  }

  async reinforceMemory(id: string, boost = 0.1): Promise<void> {
    const memory = this.db.getMemory(id);
    if (!memory) throw new Error("memory not found");
    const salience = clamp(memory.salience + boost);
    this.db.updateSeen(id, Date.now(), salience, Date.now());
    await this.retierMemoryVectors({ ...memory, salience }, this.targetForSalience(salience));
    if (salience > 0.8) this.db.logMaintenance("consolidate", 1);
  }

  async runDecay(limit = this.config.maintenanceBatch): Promise<{ processed: number; decayed: number; summarized: number; compressed: number }> {
    const memories = this.db.allMemories(limit, 0);
    let processed = 0;
    let decayed = 0;
    let summarized = 0;
    let compressed = 0;
    const now = Date.now();
    for (const memory of memories) {
      const daysSince = (now - memory.last_seen_at) / 86_400_000;
      const nextSalience = calcDecay(memory.primary_sector, memory.salience, daysSince);
      if (Math.abs(nextSalience - memory.salience) > 0.001) {
        this.db.updateSeen(memory.id, memory.last_seen_at, nextSalience, now);
        decayed++;
      }
      if (nextSalience < 0.3) {
        const compact = topKeywords(memory.summary || memory.content, 5).join(" ");
        if (compact && compact !== memory.summary) {
          this.db.updateSummary(memory.id, compact);
          summarized++;
        }
      }
      compressed += await this.retierMemoryVectors({ ...memory, salience: nextSalience }, this.targetForDecay(nextSalience, daysSince));
      processed++;
    }
    if (decayed) this.db.logMaintenance("decay", decayed);
    if (compressed) this.db.logMaintenance("consolidate", compressed);
    return { processed, decayed, summarized, compressed };
  }

  async runReflection(userId = "anonymous"): Promise<{ created: number; clusters: number; reason?: string }> {
    const memories = this.db
      .memoriesByUser(userId, 100, 0)
      .filter((memory) => memory.primary_sector !== "reflective" && !parseJsonObject(memory.meta).consolidated);
    if (memories.length < this.config.reflectMinMemories) return { created: 0, clusters: 0, reason: "low" };

    const used = new Set<string>();
    const clusters: MemoryRow[][] = [];
    for (const memory of memories) {
      if (used.has(memory.id)) continue;
      const cluster = [memory];
      used.add(memory.id);
      const memoryTokens = canonicalTokenSet(memory.content);
      for (const other of memories) {
        if (used.has(other.id) || other.primary_sector !== memory.primary_sector) continue;
        if (tokenOverlap(memoryTokens, canonicalTokenSet(other.content)) > 0.55) {
          cluster.push(other);
          used.add(other.id);
        }
      }
      if (cluster.length >= 2) clusters.push(cluster);
    }

    let created = 0;
    for (const cluster of clusters) {
      const sector = cluster[0].primary_sector;
      const sources = cluster.map((memory) => memory.id);
      const content = `${cluster.length} ${sector} pattern: ${cluster.map((memory) => memory.content.slice(0, 80)).join("; ").slice(0, 500)}`;
      const projectId = cluster.find((memory) => memory.project_id)?.project_id || null;
      await this.addMemory({
        content,
        tags: ["reflect:auto"],
        metadata: { sector: "reflective", type: "auto_reflect", sources, freq: cluster.length, at: new Date().toISOString() },
        user_id: userId,
        project_id: projectId || undefined
      });
      for (const source of cluster) {
        const meta = parseJsonObject(source.meta);
        meta.consolidated = true;
        this.db.updateMemoryMeta(source.id, source.content, source.tags, safeJson(meta), Date.now());
        this.db.updateSeen(source.id, source.last_seen_at, clamp(source.salience * 1.1), Date.now());
      }
      created++;
    }

    if (created) this.db.logMaintenance("reflect", created);
    return { created, clusters: clusters.length };
  }

  generateUserSummary(userId: string): string {
    const memories = this.db.memoriesByUser(userId, 100, 0);
    if (!memories.length) return "User profile initializing... (No memories recorded yet)";
    const projects = new Set<string>();
    const languages = new Set<string>();
    const files = new Set<string>();
    let saves = 0;
    for (const memory of memories) {
      const meta = parseJsonObject(memory.meta);
      if (typeof meta.ide_project_name === "string") projects.add(meta.ide_project_name);
      if (typeof meta.language === "string") languages.add(meta.language);
      if (typeof meta.ide_file_path === "string") files.add(meta.ide_file_path.split(/[\\/]/).pop() || meta.ide_file_path);
      if (meta.ide_event_type === "save") saves++;
    }
    const projectText = projects.size ? Array.from(projects).join(", ") : "Unknown Project";
    const languageText = languages.size ? Array.from(languages).join(", ") : "General";
    const recentFiles = Array.from(files).slice(0, 3).join(", ") || "various files";
    const lastActive = new Date(memories[0].created_at).toISOString();
    const keywords = topKeywords(memories.map((memory) => memory.content).join(" "), 8).join(", ");
    return `Active in ${projectText} using ${languageText}. Focused on ${recentFiles}. Key memory themes: ${keywords || "general context"}. (${memories.length} memories, ${saves} saves). Last active: ${lastActive}.`;
  }

  async updateUserSummary(userId: string): Promise<{ user_id: string; summary: string }> {
    const summary = this.generateUserSummary(userId);
    this.db.updateUserSummary(userId, summary);
    return { user_id: userId, summary };
  }

  async updateAllUserSummaries(): Promise<{ updated: number }> {
    let updated = 0;
    for (const userId of this.db.userIds()) {
      await this.updateUserSummary(userId);
      updated++;
    }
    if (updated) this.db.logMaintenance("summary", updated);
    return { updated };
  }

  async runMaintenance(userId = "anonymous"): Promise<{
    decay: Awaited<ReturnType<MemoryRuntime["runDecay"]>>;
    reflection?: Awaited<ReturnType<MemoryRuntime["runReflection"]>>;
    summary: Awaited<ReturnType<MemoryRuntime["updateAllUserSummaries"]>>;
  }> {
    const decay = await this.runDecay();
    const reflection = this.config.autoReflect ? await this.runReflection(userId) : undefined;
    const summary = await this.updateAllUserSummaries();
    return { decay, reflection, summary };
  }
}
