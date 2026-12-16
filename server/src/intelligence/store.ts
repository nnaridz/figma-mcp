import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type MemoryKind = "project" | "preference" | "pattern" | "failure" | "evaluation";
export type EvidenceLevel =
  | "provisional"
  | "auto_validated"
  | "repeatedly_validated"
  | "human_approved"
  | "rejected"
  | "deprecated";

export interface DesignMemoryEntry {
  id: string;
  kind: MemoryKind;
  title: string;
  category: string;
  styleTags: string[];
  component?: string;
  content: Record<string, unknown>;
  evidence: EvidenceLevel;
  score?: number;
  createdAt: string;
  updatedAt: string;
}

export interface DesignReference {
  id: string;
  sourceName: string;
  sourceUrl: string;
  title: string;
  category: string;
  platform: string;
  styleTags: string[];
  componentTypes: string[];
  previewPath?: string;
  previewUrl?: string;
  license?: string;
  attribution?: string;
  qualityEstimate: number;
  analysis?: Record<string, unknown>;
  retrievedAt: string;
}

export interface ReferenceCollection {
  name: string;
  description?: string;
  referenceIds: string[];
  updatedAt: string;
}

interface MemoryStoreData {
  version: 1;
  entries: DesignMemoryEntry[];
}

interface ReferenceStoreData {
  version: 1;
  references: DesignReference[];
  collections: Record<string, ReferenceCollection>;
}

const dataDir = (): string =>
  process.env.FIGMA_BRIDGE_DATA_DIR || join(homedir(), ".figma-mcp-bridge");

const readJson = <T>(file: string, fallback: T): T => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
};

const writeJsonAtomic = (file: string, value: unknown): void => {
  const dir = dataDir();
  mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  renameSync(tmp, file);
};

const memoryFile = () => join(dataDir(), "memory.json");
const referencesFile = () => join(dataDir(), "references.json");

const tokenize = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);

const EVIDENCE_BOOST: Record<EvidenceLevel, number> = {
  human_approved: 1.5,
  repeatedly_validated: 1.3,
  auto_validated: 1.1,
  provisional: 1.0,
  rejected: 0.2,
  deprecated: 0.1,
};

const overlapScore = (queryTokens: string[], haystack: string[]): number => {
  if (queryTokens.length === 0) return 1;
  const hay = new Set(haystack.flatMap(tokenize));
  let hits = 0;
  for (const token of queryTokens) {
    if (hay.has(token)) hits++;
  }
  return hits / queryTokens.length;
};

/** Curated, verified public design reference sources (metadata only; no scraping). */
export const CURATED_REFERENCES: DesignReference[] = [
  {
    id: "curated:intelfy-ui-library",
    sourceName: "Intelfy UI Library",
    sourceUrl: "https://intelfy.co/ui-library",
    title: "Roblox & Mobile Game UI Packs (Simple & Refined Icon/HUD Sets)",
    category: "game_ui",
    platform: "mobile",
    styleTags: ["cartoon", "polished", "glossy", "colorful", "roblox", "casual"],
    componentTypes: ["button", "panel", "hud", "shop", "daily_rewards", "inventory", "icon"],
    license: "Independent Intelfy designs; attribute Intelfy",
    attribution: "Inspired by top games; independent artwork by Intelfy",
    qualityEstimate: 92,
    retrievedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "curated:game-ui-database",
    sourceName: "Game UI Database",
    sourceUrl: "https://www.gameuidatabase.com/",
    title: "Game UI Database — Categorized AAA & Mobile Game Screens",
    category: "game_ui",
    platform: "cross_platform",
    styleTags: ["fantasy", "sci-fi", "cartoon", "rpg", "minimalist", "hud"],
    componentTypes: ["hud", "inventory", "shop", "dialog", "progress_bar", "card", "tab"],
    license: "Reference only — do not copy copyrighted artwork",
    qualityEstimate: 95,
    retrievedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "curated:apple-hig-ios",
    sourceName: "Apple Human Interface Guidelines",
    sourceUrl: "https://developer.apple.com/design/human-interface-guidelines/",
    title: "Apple HIG — iOS, iPadOS & macOS Design Principles and Components",
    category: "ios",
    platform: "ios",
    styleTags: ["native", "clean", "minimal", "apple", "accessible"],
    componentTypes: ["navigation", "list", "sheet", "tab_bar", "button", "settings", "card"],
    license: "Official Apple documentation",
    qualityEstimate: 98,
    retrievedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "curated:apple-hig-visionos",
    sourceName: "Apple Human Interface Guidelines",
    sourceUrl:
      "https://developer.apple.com/design/human-interface-guidelines/designing-for-visionos",
    title: "Apple HIG — Designing for visionOS (Glass, Ornaments, Spatial Depth)",
    category: "visionos",
    platform: "visionos",
    styleTags: ["spatial", "glass", "translucent", "apple", "visionos", "floating"],
    componentTypes: ["window", "ornament", "tab_bar", "media_player", "button", "toolbar"],
    license: "Official Apple documentation",
    qualityEstimate: 98,
    retrievedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "curated:apple-design-resources",
    sourceName: "Apple Design Resources",
    sourceUrl: "https://developer.apple.com/design/resources/",
    title: "Official Apple Figma UI Kits (iOS, iPadOS, macOS, visionOS)",
    category: "design_system",
    platform: "ios",
    styleTags: ["native", "apple", "ios", "visionos", "macos", "tokens"],
    componentTypes: ["button", "navigation", "sheet", "control", "typography", "icon"],
    license: "Apple Design Resources License",
    qualityEstimate: 98,
    retrievedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "curated:figma-community",
    sourceName: "Figma Community",
    sourceUrl: "https://www.figma.com/community",
    title: "Figma Community — Editable UI Kits, Dashboards & Design Systems",
    category: "design_system",
    platform: "web",
    styleTags: ["saas", "dashboard", "mobile", "modern", "clean", "components"],
    componentTypes: ["dashboard", "card", "table", "chart", "button", "sidebar", "form"],
    license: "Varies by file (CC BY 4.0 typical); verify before production use",
    qualityEstimate: 88,
    retrievedAt: "2026-01-01T00:00:00.000Z",
  },
];

export const loadMemoryStore = (): MemoryStoreData =>
  readJson<MemoryStoreData>(memoryFile(), { version: 1, entries: [] });

export const upsertMemory = (
  entry: Omit<DesignMemoryEntry, "id" | "createdAt" | "updatedAt"> & { id?: string }
): DesignMemoryEntry => {
  const store = loadMemoryStore();
  const now = new Date().toISOString();
  const id =
    entry.id ??
    `${entry.kind}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const existingIdx = store.entries.findIndex((e) => e.id === id);
  const record: DesignMemoryEntry = {
    ...entry,
    id,
    createdAt: existingIdx >= 0 ? store.entries[existingIdx].createdAt : now,
    updatedAt: now,
  };
  if (existingIdx >= 0) store.entries[existingIdx] = record;
  else store.entries.push(record);
  writeJsonAtomic(memoryFile(), store);
  return record;
};

export const queryMemory = (opts: {
  query?: string;
  kind?: MemoryKind;
  category?: string;
  includeRejected?: boolean;
  limit?: number;
}): DesignMemoryEntry[] => {
  const store = loadMemoryStore();
  const tokens = tokenize(opts.query ?? "");
  const scored = store.entries
    .filter((e) => {
      if (opts.kind && e.kind !== opts.kind) return false;
      if (opts.category && e.category.toLowerCase() !== opts.category.toLowerCase()) return false;
      if (!opts.includeRejected && (e.evidence === "rejected" || e.evidence === "deprecated")) {
        return false;
      }
      return true;
    })
    .map((e) => {
      const textScore = overlapScore(tokens, [
        e.title,
        e.category,
        e.component ?? "",
        ...e.styleTags,
        JSON.stringify(e.content),
      ]);
      const boost = EVIDENCE_BOOST[e.evidence];
      return { entry: e, rank: textScore * boost };
    })
    .filter((x) => tokens.length === 0 || x.rank > 0)
    .sort((a, b) => b.rank - a.rank);

  return scored.slice(0, opts.limit ?? 15).map((x) => x.entry);
};

export const removeMemory = (id: string): boolean => {
  const store = loadMemoryStore();
  const before = store.entries.length;
  store.entries = store.entries.filter((e) => e.id !== id);
  if (store.entries.length === before) return false;
  writeJsonAtomic(memoryFile(), store);
  return true;
};

export const loadReferenceStore = (): ReferenceStoreData =>
  readJson<ReferenceStoreData>(referencesFile(), { version: 1, references: [], collections: {} });

export const saveReference = (
  ref: Omit<DesignReference, "id" | "retrievedAt"> & { id?: string }
): DesignReference => {
  const store = loadReferenceStore();
  const id = ref.id ?? `ref_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const record: DesignReference = {
    ...ref,
    id,
    retrievedAt: new Date().toISOString(),
  };
  const idx = store.references.findIndex((r) => r.id === id || r.sourceUrl === record.sourceUrl);
  if (idx >= 0) store.references[idx] = record;
  else store.references.push(record);
  writeJsonAtomic(referencesFile(), store);
  return record;
};

export const searchStoredReferences = (opts: {
  query?: string;
  category?: string;
  platform?: string;
  styles?: string[];
  componentTypes?: string[];
  limit?: number;
}): Array<DesignReference & { relevanceScore: number }> => {
  const store = loadReferenceStore();
  const merged = [...store.references];
  const seenUrls = new Set(merged.map((r) => r.sourceUrl));
  for (const curated of CURATED_REFERENCES) {
    if (!seenUrls.has(curated.sourceUrl)) merged.push(curated);
  }

  const queryTokens = tokenize(
    [opts.query ?? "", ...(opts.styles ?? []), ...(opts.componentTypes ?? [])].join(" ")
  );

  return merged
    .map((ref) => {
      let score = overlapScore(queryTokens, [
        ref.title,
        ref.sourceName,
        ref.category,
        ref.platform,
        ...ref.styleTags,
        ...ref.componentTypes,
      ]);
      if (opts.category && ref.category.toLowerCase() === opts.category.toLowerCase()) score += 0.5;
      if (opts.platform && ref.platform.toLowerCase() === opts.platform.toLowerCase()) score += 0.3;
      const qualityFactor = ref.qualityEstimate / 100;
      const relevanceScore = Math.round(score * qualityFactor * 100) / 100;
      return { ...ref, relevanceScore };
    })
    .filter((r) => r.relevanceScore > 0 || queryTokens.length === 0)
    .sort((a, b) => b.relevanceScore - a.relevanceScore)
    .slice(0, opts.limit ?? 12);
};

export const upsertReferenceCollection = (
  name: string,
  referenceIds: string[],
  description?: string
): ReferenceCollection => {
  const store = loadReferenceStore();
  const collection: ReferenceCollection = {
    name,
    description,
    referenceIds: [...new Set(referenceIds)],
    updatedAt: new Date().toISOString(),
  };
  store.collections[name] = collection;
  writeJsonAtomic(referencesFile(), store);
  return collection;
};

export const getReferenceCollectionByName = (
  name: string
): { collection: ReferenceCollection; references: DesignReference[] } | null => {
  const store = loadReferenceStore();
  const collection = store.collections[name];
  if (!collection) return null;
  const all = new Map<string, DesignReference>();
  for (const r of CURATED_REFERENCES) all.set(r.id, r);
  for (const r of store.references) all.set(r.id, r);
  const references = collection.referenceIds
    .map((id) => all.get(id))
    .filter((r): r is DesignReference => r !== undefined);
  return { collection, references };
};
