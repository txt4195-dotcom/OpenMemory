export interface Env {
  OPENMEMORY_OBJECT: DurableObjectNamespace;
  OPENMEMORY_VECTOR?: VectorizeIndex;
  OPENMEMORY_VECTOR_HOT?: VectorizeIndex;
  OPENMEMORY_VECTOR_WARM?: VectorizeIndex;
  OPENMEMORY_VECTOR_COLD?: VectorizeIndex;
  OPENMEMORY_VECTOR_768?: VectorizeIndex;
  OPENMEMORY_VECTOR_128?: VectorizeIndex;
  OPENMEMORY_VECTOR_32?: VectorizeIndex;
  AI?: AiBinding;
  OM_API_KEY?: string;
  OM_VEC_DIM?: string;
  OM_WARM_VEC_DIM?: string;
  OM_COLD_VEC_DIM?: string;
  OM_VECTOR_DIMENSION_COMPRESSION?: string;
  OM_VECTOR_WARM_SALIENCE?: string;
  OM_VECTOR_COLD_SALIENCE?: string;
  OM_EMBEDDING_MODEL?: string;
  OM_EMBEDDINGS?: string;
  OM_MAX_ACTIVE?: string;
  OM_SEG_SIZE?: string;
  OM_SUMMARY_MAX_LENGTH?: string;
  OM_DECAY_INTERVAL_MINUTES?: string;
  OM_REFLECT_INTERVAL_MINUTES?: string;
  OM_USER_SUMMARY_INTERVAL_MINUTES?: string;
  OM_AUTO_REFLECT?: string;
  OM_REFLECT_MIN_MEMORIES?: string;
  OM_MAINTENANCE_BATCH?: string;
  OM_MIN_SCORE?: string;
}

export interface DurableObjectNamespace {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): DurableObjectStub;
}

export interface DurableObjectId {
  toString(): string;
}

export interface DurableObjectStub {
  fetch(request: Request): Promise<Response>;
}

export interface DurableObjectState {
  storage: DurableObjectStorage;
}

export interface DurableObjectStorage {
  sql: SqlStorage;
  setAlarm?(scheduledTime: number | Date): Promise<void>;
  getAlarm?(): Promise<number | null>;
  deleteAlarm?(): Promise<void>;
}

export interface SqlStorage {
  exec(query: string, ...bindings: unknown[]): SqlStorageCursor;
}

export interface SqlStorageCursor extends Iterable<Record<string, unknown>> {
  toArray?(): Record<string, unknown>[];
  one?(): Record<string, unknown>;
}

export interface AiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export interface VectorizeIndex {
  upsert(vectors: VectorizeVector[]): Promise<unknown>;
  insert?(vectors: VectorizeVector[]): Promise<unknown>;
  query(values: number[] | Float32Array, options?: VectorizeQueryOptions): Promise<VectorizeQueryResult>;
  getByIds?(ids: string[]): Promise<VectorizeVector[]>;
  deleteByIds(ids: string[]): Promise<unknown>;
  describe?(): Promise<unknown>;
}

export interface VectorizeVector {
  id: string;
  values: number[] | Float32Array;
  namespace?: string;
  metadata?: Record<string, string | number | boolean | null>;
}

export interface VectorizeQueryOptions {
  topK?: number;
  namespace?: string;
  returnValues?: boolean;
  returnMetadata?: "none" | "indexed" | "all" | boolean;
  filter?: Record<string, unknown>;
}

export interface VectorizeQueryResult {
  matches?: VectorizeMatch[];
  count?: number;
}

export interface VectorizeMatch {
  id: string;
  score?: number;
  values?: number[];
  metadata?: Record<string, unknown>;
}

export type Sector = "episodic" | "semantic" | "procedural" | "emotional" | "reflective";
export type VectorTier = "hot" | "warm" | "cold";

export interface MemoryRow {
  id: string;
  user_id: string;
  project_id: string | null;
  segment: number;
  content: string;
  simhash: string | null;
  primary_sector: Sector;
  tags: string | null;
  meta: string | null;
  created_at: number;
  updated_at: number;
  last_seen_at: number;
  salience: number;
  decay_lambda: number;
  version: number;
  mean_dim: number | null;
  mean_vec: string | null;
  feedback_score: number;
  summary: string | null;
}

export interface VectorCacheRow {
  vector_id: string;
  id: string;
  sector: Sector;
  user_id: string;
  project_id: string | null;
  dim: number;
  tier: VectorTier;
  v: string;
  created_at: number;
  updated_at: number;
}

export interface UserRow {
  user_id: string;
  summary: string;
  reflection_count: number;
  created_at: number;
  updated_at: number;
}

export interface MemoryResult {
  id: string;
  content: string;
  score: number;
  sectors: Sector[];
  primary_sector: Sector;
  path: string[];
  salience: number;
  last_seen_at: number;
  tags: string[];
  meta: Record<string, unknown>;
}

export interface AddMemoryRequest {
  content: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  user_id?: string;
  project_id?: string;
}

export interface QueryMemoryRequest {
  query: string;
  k?: number;
  limit?: number;
  user_id?: string;
  project_id?: string;
  filters?: {
    sector?: Sector;
    sectors?: Sector[];
    min_score?: number;
    user_id?: string;
    project_id?: string;
    startTime?: number;
    endTime?: number;
  };
  startTime?: number;
  endTime?: number;
}
