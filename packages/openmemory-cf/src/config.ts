import type { Env } from "./types";

export interface RuntimeConfig {
  vecDim: number;
  warmVecDim: number;
  coldVecDim: number;
  vectorDimensionCompression: boolean;
  vectorWarmSalience: number;
  vectorColdSalience: number;
  embeddingModel: string;
  embeddings: "workers-ai" | "synthetic";
  maxActive: number;
  segSize: number;
  summaryMaxLength: number;
  decayIntervalMinutes: number;
  reflectIntervalMinutes: number;
  userSummaryIntervalMinutes: number;
  autoReflect: boolean;
  reflectMinMemories: number;
  maintenanceBatch: number;
  minScore: number;
}

const num = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const bool = (value: string | undefined, fallback: boolean): boolean => {
  if (value === undefined) return fallback;
  return value === "true" || value === "1" || value.toLowerCase() === "yes";
};

export function getConfig(env: Env): RuntimeConfig {
  const embeddings = env.OM_EMBEDDINGS === "synthetic" || !env.AI ? "synthetic" : "workers-ai";
  const vecDim = num(env.OM_VEC_DIM, 768);
  const warmVecDim = Math.max(2, Math.min(vecDim, num(env.OM_WARM_VEC_DIM, 128)));
  const coldVecDim = Math.max(2, Math.min(warmVecDim, num(env.OM_COLD_VEC_DIM, 32)));
  return {
    vecDim,
    warmVecDim,
    coldVecDim,
    vectorDimensionCompression: bool(env.OM_VECTOR_DIMENSION_COMPRESSION, true),
    vectorWarmSalience: num(env.OM_VECTOR_WARM_SALIENCE, 0.5),
    vectorColdSalience: num(env.OM_VECTOR_COLD_SALIENCE, 0.25),
    embeddingModel: env.OM_EMBEDDING_MODEL || "@cf/baai/bge-base-en-v1.5",
    embeddings,
    maxActive: num(env.OM_MAX_ACTIVE, 64),
    segSize: num(env.OM_SEG_SIZE, 10000),
    summaryMaxLength: num(env.OM_SUMMARY_MAX_LENGTH, 200),
    decayIntervalMinutes: num(env.OM_DECAY_INTERVAL_MINUTES, 1440),
    reflectIntervalMinutes: num(env.OM_REFLECT_INTERVAL_MINUTES, 60),
    userSummaryIntervalMinutes: num(env.OM_USER_SUMMARY_INTERVAL_MINUTES, 30),
    autoReflect: bool(env.OM_AUTO_REFLECT, true),
    reflectMinMemories: num(env.OM_REFLECT_MIN_MEMORIES, 20),
    maintenanceBatch: num(env.OM_MAINTENANCE_BATCH, 500),
    minScore: num(env.OM_MIN_SCORE, 0.15)
  };
}
