const synonymGroups = [
  ["prefer", "like", "love", "enjoy", "favor"],
  ["theme", "mode", "style", "layout"],
  ["meeting", "meet", "session", "call", "sync"],
  ["dark", "night", "black"],
  ["light", "bright", "day"],
  ["user", "person", "people", "customer"],
  ["task", "todo", "job"],
  ["note", "memo", "reminder"],
  ["time", "schedule", "when", "date"],
  ["project", "initiative", "plan"],
  ["issue", "problem", "bug"],
  ["document", "doc", "file"],
  ["question", "query", "ask"]
];

const canonicalMap = new Map<string, string>();
const synonymLookup = new Map<string, Set<string>>();

for (const group of synonymGroups) {
  const canonical = group[0];
  const values = new Set(group);
  for (const word of group) {
    canonicalMap.set(word, canonical);
    synonymLookup.set(canonical, values);
  }
}

const stemRules: Array<[RegExp, string]> = [
  [/ies$/, "y"],
  [/ing$/, ""],
  [/ers?$/, "er"],
  [/ed$/, ""],
  [/s$/, ""]
];

const cjkPattern = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/u;
const tokenPattern = /[a-z0-9]+|[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/giu;

function expandCjkToken(token: string): string[] {
  if (token.length <= 1) return [token];
  const expanded: string[] = [];
  for (let i = 0; i < token.length - 1; i++) expanded.push(token.slice(i, i + 2));
  return expanded;
}

export function tokenize(text: string): string[] {
  const tokens: string[] = [];
  let match: RegExpExecArray | null;
  tokenPattern.lastIndex = 0;
  while ((match = tokenPattern.exec(text))) {
    const token = match[0];
    if (cjkPattern.test(token)) {
      tokens.push(...expandCjkToken(token));
    } else {
      tokens.push(token.toLowerCase());
    }
  }
  return tokens;
}

function stem(token: string): string {
  if (token.length <= 3) return token;
  for (const [pattern, replacement] of stemRules) {
    if (pattern.test(token)) {
      const stemmed = token.replace(pattern, replacement);
      if (stemmed.length >= 3) return stemmed;
    }
  }
  return token;
}

export function canonicalizeToken(token: string): string {
  const lower = token.toLowerCase();
  if (canonicalMap.has(lower)) return canonicalMap.get(lower)!;
  const stemmed = stem(lower);
  return canonicalMap.get(stemmed) || stemmed;
}

export function canonicalTokensFromText(text: string): string[] {
  const result: string[] = [];
  for (const token of tokenize(text)) {
    const canonical = canonicalizeToken(token);
    if (canonical.length > 1) result.push(canonical);
  }
  return result;
}

export function canonicalTokenSet(text: string): Set<string> {
  return new Set(canonicalTokensFromText(text));
}

export function addSynonymTokens(tokens: Iterable<string>): Set<string> {
  const result = new Set<string>();
  for (const token of tokens) {
    result.add(token);
    const synonyms = synonymLookup.get(token);
    if (synonyms) synonyms.forEach((value) => result.add(canonicalizeToken(value)));
  }
  return result;
}

export function topKeywords(text: string, limit = 5): string[] {
  const stop = new Set([
    "the", "a", "an", "to", "of", "and", "or", "in", "on", "for", "with", "at", "by",
    "is", "it", "be", "as", "are", "was", "were", "from", "that", "this", "these",
    "those", "but", "if", "then", "so", "than", "into", "over", "under", "about",
    "via", "not"
  ]);
  const freq = new Map<string, number>();
  for (const token of canonicalTokensFromText(text)) {
    if (stop.has(token)) continue;
    freq.set(token, (freq.get(token) || 0) + 1);
  }
  return Array.from(freq.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([word]) => word);
}

function fnv64(input: string): bigint {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < input.length; i++) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = BigInt.asUintN(64, hash * prime);
  }
  return hash;
}

export function stableTextHash(text: string): string {
  return fnv64(text).toString(16).padStart(16, "0").slice(0, 16);
}

export function computeSimhash(text: string): string {
  const tokens = canonicalTokenSet(text);
  if (!tokens.size) return stableTextHash(text);
  const vector = new Array<number>(64).fill(0);
  for (const token of tokens) {
    const hash = fnv64(token);
    for (let bit = 0; bit < 64; bit++) {
      vector[bit] += (hash & (1n << BigInt(bit))) !== 0n ? 1 : -1;
    }
  }
  let result = "";
  for (let i = 0; i < 64; i += 4) {
    const nibble =
      (vector[i] > 0 ? 8 : 0) +
      (vector[i + 1] > 0 ? 4 : 0) +
      (vector[i + 2] > 0 ? 2 : 0) +
      (vector[i + 3] > 0 ? 1 : 0);
    result += nibble.toString(16);
  }
  return result;
}

export function hammingDistance(hashA: string, hashB: string): number {
  let distance = 0;
  const length = Math.min(hashA.length, hashB.length);
  for (let i = 0; i < length; i++) {
    const xor = parseInt(hashA[i], 16) ^ parseInt(hashB[i], 16);
    distance += (xor & 8 ? 1 : 0) + (xor & 4 ? 1 : 0) + (xor & 2 ? 1 : 0) + (xor & 1 ? 1 : 0);
  }
  return distance + Math.abs(hashA.length - hashB.length) * 4;
}

export function tokenOverlap(queryTokens: Set<string>, memoryTokens: Set<string>): number {
  if (!queryTokens.size) return 0;
  let overlap = 0;
  for (const token of queryTokens) if (memoryTokens.has(token)) overlap++;
  return overlap / queryTokens.size;
}

export function summarizeQuick(text: string, maxLength = 200): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLength) return trimmed;
  const sentences = trimmed.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length > 10);
  if (!sentences.length) return trimmed.slice(0, maxLength).trimEnd();
  const scored = sentences.map((sentence, index) => {
    let score = index === 0 ? 10 : 0;
    if (/^#+\s/.test(sentence)) score += 8;
    if (/\b(implemented|created|updated|fixed|learned|decided|prefers?|needs?)\b/i.test(sentence)) score += 5;
    if (/\d{4}-\d{2}-\d{2}/.test(sentence)) score += 4;
    if (sentence.length < 90) score += 2;
    return { sentence, index, score };
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  const selected: typeof scored = [];
  let length = 0;
  for (const item of scored) {
    if (length + item.sentence.length + 1 > maxLength) continue;
    selected.push(item);
    length += item.sentence.length + 1;
  }
  selected.sort((a, b) => a.index - b.index);
  return (selected.map((item) => item.sentence).join(" ") || trimmed.slice(0, maxLength)).trim();
}

export function parseJsonObject(value: string | null): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function parseJsonArray(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}
