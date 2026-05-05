import type { Sector } from "./types";

export interface SectorConfig {
  decayLambda: number;
  weight: number;
  patterns: RegExp[];
}

export interface SectorClass {
  primary: Sector;
  additional: Sector[];
  confidence: number;
}

export const sectorConfigs: Record<Sector, SectorConfig> = {
  episodic: {
    decayLambda: 0.015,
    weight: 1.2,
    patterns: [
      /\b(today|yesterday|tomorrow|last\s+(week|month|year)|next\s+(week|month|year))\b/i,
      /\b(remember\s+when|recall|that\s+time|when\s+I|I\s+was|we\s+were)\b/i,
      /\b(went|saw|met|felt|heard|visited|attended|participated)\b/i,
      /\b(event|moment|experience|incident|occurrence|happened)\b/i
    ]
  },
  semantic: {
    decayLambda: 0.005,
    weight: 1,
    patterns: [
      /\b(is\s+a|represents|means|stands\s+for|defined\s+as)\b/i,
      /\b(concept|theory|principle|law|hypothesis|theorem|axiom)\b/i,
      /\b(fact|statistic|data|evidence|proof|research|study|report)\b/i,
      /\b(know|understand|learn|read|write|speak)\b/i
    ]
  },
  procedural: {
    decayLambda: 0.008,
    weight: 1.1,
    patterns: [
      /\b(how\s+to|step\s+by\s+step|guide|tutorial|manual|instructions)\b/i,
      /\b(first|second|then|next|finally|afterwards|lastly)\b/i,
      /\b(install|run|execute|compile|build|deploy|configure|setup)\b/i,
      /\b(method|function|class|algorithm|routine|recipe)\b/i
    ]
  },
  emotional: {
    decayLambda: 0.02,
    weight: 1.3,
    patterns: [
      /\b(feel|feeling|felt|emotions?|mood|vibe)\b/i,
      /\b(happy|sad|angry|mad|excited|scared|anxious|nervous|depressed)\b/i,
      /\b(love|hate|like|dislike|adore|detest|enjoy|loathe)\b/i,
      /\b(frustrated|confused|overwhelmed|stressed|relaxed|calm)\b/i,
      /[!]{2,}/
    ]
  },
  reflective: {
    decayLambda: 0.001,
    weight: 0.8,
    patterns: [
      /\b(realize|realized|realization|insight|epiphany)\b/i,
      /\b(think|thought|thinking|ponder|contemplate|reflect)\b/i,
      /\b(pattern|trend|connection|link|relationship|correlation)\b/i,
      /\b(lesson|takeaway|conclusion|summary|implication)\b/i,
      /\b(improve|grow|change|adapt|evolve)\b/i
    ]
  }
};

export const sectors = Object.keys(sectorConfigs) as Sector[];

export const sectorRelationships: Record<Sector, Partial<Record<Sector, number>>> = {
  semantic: { procedural: 0.8, episodic: 0.6, reflective: 0.7, emotional: 0.4 },
  procedural: { semantic: 0.8, episodic: 0.6, reflective: 0.6, emotional: 0.3 },
  episodic: { reflective: 0.8, semantic: 0.6, procedural: 0.6, emotional: 0.7 },
  reflective: { episodic: 0.8, semantic: 0.7, procedural: 0.6, emotional: 0.6 },
  emotional: { episodic: 0.7, reflective: 0.6, semantic: 0.4, procedural: 0.3 }
};

export function isSector(value: unknown): value is Sector {
  return typeof value === "string" && sectors.includes(value as Sector);
}

export function classifyContent(content: string, metadata?: Record<string, unknown>): SectorClass {
  if (isSector(metadata?.sector)) {
    return { primary: metadata.sector, additional: [], confidence: 1 };
  }

  const scores = new Map<Sector, number>();
  for (const sector of sectors) {
    let score = 0;
    for (const pattern of sectorConfigs[sector].patterns) {
      const matches = content.match(pattern);
      if (matches) score += matches.length * sectorConfigs[sector].weight;
    }
    scores.set(sector, score);
  }

  const sorted = Array.from(scores.entries()).sort((a, b) => b[1] - a[1]);
  const [primary, primaryScore] = sorted[0];
  const threshold = Math.max(1, primaryScore * 0.3);
  const additional = sorted
    .slice(1)
    .filter(([, score]) => score > 0 && score >= threshold)
    .map(([sector]) => sector);
  const confidence = primaryScore > 0 ? Math.min(1, primaryScore / (primaryScore + (sorted[1]?.[1] || 0) + 1)) : 0.2;

  return {
    primary: primaryScore > 0 ? primary : "semantic",
    additional,
    confidence
  };
}

export function calcDecay(sector: Sector, initialSalience: number, daysSince: number): number {
  const lambda = sectorConfigs[sector].decayLambda;
  const decayed = initialSalience * Math.exp(-lambda * daysSince);
  const reinforcement = 0.08 * (1 - Math.exp(-lambda * daysSince));
  return Math.max(0, Math.min(1, decayed + reinforcement));
}

export function calcRecencyScore(lastSeenAt: number): number {
  const daysSince = (Date.now() - lastSeenAt) / 86_400_000;
  return Math.max(0, Math.exp(-daysSince / 7) * (1 - daysSince / 60));
}
