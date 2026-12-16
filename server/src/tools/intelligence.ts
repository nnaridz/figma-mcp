import { existsSync, readFileSync } from "node:fs";
import { extname, resolve } from "node:path";
import { z } from "zod";
import { getWorkspaceRoot } from "../io/files.js";
import { VISUAL_CRITIC_RUBRIC, selectDesignSkills } from "../intelligence/skills.js";
import {
  getReferenceCollectionByName,
  queryMemory,
  removeMemory,
  saveReference,
  searchStoredReferences,
  upsertMemory,
  upsertReferenceCollection,
} from "../intelligence/store.js";
import { defineTool } from "./def.js";
import type { ToolContent, ToolDef, ToolResult } from "./def.js";

const evidenceEnum = z.enum([
  "provisional",
  "auto_validated",
  "repeatedly_validated",
  "human_approved",
  "rejected",
  "deprecated",
]);

const memoryKindEnum = z.enum(["project", "preference", "pattern", "failure", "evaluation"]);

const IMAGE_EXT_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

const formatSearchReferencesResult = (data: unknown): ToolResult => {
  const payload = data as {
    includeImages?: boolean;
    references?: Array<{ id: string; title: string; previewPath?: string; [k: string]: unknown }>;
  };
  const content: ToolContent[] = [{ type: "text", text: JSON.stringify(payload) }];
  if (payload?.includeImages && Array.isArray(payload.references)) {
    for (const ref of payload.references.slice(0, 4)) {
      if (!ref.previewPath || !existsSync(ref.previewPath)) continue;
      const mimeType = IMAGE_EXT_MIME[extname(ref.previewPath).toLowerCase()];
      if (!mimeType) continue;
      try {
        const bytes = readFileSync(ref.previewPath);
        if (bytes.length <= 4 * 1024 * 1024) {
          content.push({ type: "image", data: bytes.toString("base64"), mimeType });
        }
      } catch {
        // Skip unreadable local preview.
      }
    }
  }
  return { content };
};

export const intelligenceTools: ToolDef[] = [
  defineTool({
    name: "get_design_guidance",
    description:
      "Load relevant design skills, construction recipes, recommended tokens, and the 100-point visual critic rubric for a design request (e.g. game UI cartoon/fantasy, iOS, visionOS, web dashboard). Call this during DISCOVER/DIRECT before creating substantial UI so you follow domain-specific craft instead of generic rectangles.",
    effect: "read",
    shape: {
      query: z.string().min(1).describe("Short description of the design task or aesthetic"),
      category: z
        .string()
        .optional()
        .describe("Optional category: game_ui, ios, visionos, dashboard, web"),
      platform: z
        .string()
        .optional()
        .describe("Optional platform: mobile, ios, visionos, web, cross_platform"),
    },
    wire: () => ({}),
    local: async (_host, input) => {
      const query = String(input.query ?? "");
      const category = typeof input.category === "string" ? input.category : undefined;
      const platform = typeof input.platform === "string" ? input.platform : undefined;
      return {
        skills: selectDesignSkills(query, category, platform),
        rubric: VISUAL_CRITIC_RUBRIC,
      };
    },
  }),
  defineTool({
    name: "search_references",
    description:
      "Search indexed local design references and curated public reference catalogs (Intelfy UI Library, Game UI Database, Apple HIG, Apple Design Resources, Figma Community) ranked by visual relevance, style compatibility, and quality estimate. When includeImages is true and local preview images exist, returns inline MCP image blocks.",
    effect: "read",
    shape: {
      query: z
        .string()
        .optional()
        .describe("Search query (e.g. 'colorful mobile RPG game UI buttons')"),
      category: z
        .string()
        .optional()
        .describe("Design category (game_ui, ios, visionos, dashboard, design_system, etc.)"),
      platform: z
        .string()
        .optional()
        .describe("Target platform (mobile, ios, visionos, web, cross_platform)"),
      styles: z
        .array(z.string())
        .optional()
        .describe("Style tags (e.g. ['cartoon', 'polished', 'glossy'])"),
      componentTypes: z
        .array(z.string())
        .optional()
        .describe("Component types (e.g. ['button', 'panel', 'icon'])"),
      limit: z.number().int().min(1).max(30).optional().describe("Max results (default 12)"),
      includeImages: z
        .boolean()
        .optional()
        .describe("Attach up to 4 local preview images as MCP image blocks"),
    },
    wire: () => ({}),
    local: async (_host, input) => {
      const references = searchStoredReferences({
        query: typeof input.query === "string" ? input.query : undefined,
        category: typeof input.category === "string" ? input.category : undefined,
        platform: typeof input.platform === "string" ? input.platform : undefined,
        styles: Array.isArray(input.styles) ? (input.styles as string[]) : undefined,
        componentTypes: Array.isArray(input.componentTypes)
          ? (input.componentTypes as string[])
          : undefined,
        limit: typeof input.limit === "number" ? input.limit : 12,
      });
      return {
        count: references.length,
        includeImages: input.includeImages === true,
        references,
      };
    },
    formatResult: formatSearchReferencesResult,
  }),
  defineTool({
    name: "ingest_reference",
    description:
      "Ingest a user-supplied design reference (URL, local screenshot path inside workspace, or Figma frame) with structured visual analysis (palette, typography, radii, shadows, component types, license) into the persistent local reference index.",
    effect: "write",
    shape: {
      title: z.string().min(1).describe("Reference title"),
      sourceName: z
        .string()
        .min(1)
        .describe("Source name (e.g. 'Local Screenshot', 'Figma Community', 'Apple HIG')"),
      sourceUrl: z.string().min(1).describe("Canonical URL or local identifier"),
      category: z.string().min(1).describe("Category (game_ui, ios, visionos, dashboard, etc.)"),
      platform: z.string().min(1).describe("Platform (mobile, ios, visionos, web, etc.)"),
      styleTags: z.array(z.string()).default([]).describe("Style tags"),
      componentTypes: z.array(z.string()).default([]).describe("Component types shown"),
      previewPath: z
        .string()
        .optional()
        .describe("Optional local image path (relative to workspace)"),
      previewUrl: z.string().optional().describe("Optional authorized preview image URL"),
      license: z.string().optional().describe("License or usage rights"),
      attribution: z.string().optional().describe("Required attribution"),
      qualityEstimate: z
        .number()
        .min(0)
        .max(100)
        .optional()
        .describe("Estimated reference quality 0-100 (default 85)"),
      analysis: z
        .record(z.unknown())
        .optional()
        .describe("Structured visual breakdown (colors, typography, shadows, spacing)"),
    },
    wire: () => ({}),
    local: async (_host, input) => {
      let resolvedPreviewPath: string | undefined;
      if (typeof input.previewPath === "string" && input.previewPath.length > 0) {
        const root = resolve(getWorkspaceRoot());
        const candidate = resolve(root, input.previewPath);
        if (!candidate.startsWith(root)) {
          throw new Error("previewPath must stay inside the MCP server working directory");
        }
        resolvedPreviewPath = candidate;
      }
      return saveReference({
        title: String(input.title),
        sourceName: String(input.sourceName),
        sourceUrl: String(input.sourceUrl),
        category: String(input.category),
        platform: String(input.platform),
        styleTags: Array.isArray(input.styleTags) ? (input.styleTags as string[]) : [],
        componentTypes: Array.isArray(input.componentTypes)
          ? (input.componentTypes as string[])
          : [],
        previewPath: resolvedPreviewPath,
        previewUrl: typeof input.previewUrl === "string" ? input.previewUrl : undefined,
        license: typeof input.license === "string" ? input.license : undefined,
        attribution: typeof input.attribution === "string" ? input.attribution : undefined,
        qualityEstimate: typeof input.qualityEstimate === "number" ? input.qualityEstimate : 85,
        analysis:
          input.analysis && typeof input.analysis === "object"
            ? (input.analysis as Record<string, unknown>)
            : undefined,
      });
    },
  }),
  defineTool({
    name: "save_reference_collection",
    description: "Create or update a named collection (mood board) of reference IDs.",
    effect: "write",
    shape: {
      name: z.string().min(1).describe("Collection name"),
      referenceIds: z.array(z.string().min(1)).min(1).describe("Reference IDs to include"),
      description: z.string().optional().describe("Optional collection notes"),
    },
    wire: () => ({}),
    local: async (_host, input) =>
      upsertReferenceCollection(
        String(input.name),
        input.referenceIds as string[],
        typeof input.description === "string" ? input.description : undefined
      ),
  }),
  defineTool({
    name: "get_reference_collection",
    description: "Retrieve a named reference collection and its resolved reference entries.",
    effect: "read",
    shape: {
      name: z.string().min(1).describe("Collection name"),
    },
    wire: () => ({}),
    local: async (_host, input) => {
      const found = getReferenceCollectionByName(String(input.name));
      if (!found) throw new Error(`Reference collection not found: ${String(input.name)}`);
      return found;
    },
  }),
  defineTool({
    name: "retrieve_design_memory",
    description:
      "Retrieve relevant persistent design memories (validated component patterns, user preferences, project tokens, failure lessons, and past evaluations) ranked by relevance and evidence level (human_approved > repeatedly_validated > auto_validated > provisional).",
    effect: "read",
    shape: {
      query: z
        .string()
        .optional()
        .describe("Keywords describing the task, component, or aesthetic"),
      kind: memoryKindEnum.optional().describe("Filter by memory category"),
      category: z
        .string()
        .optional()
        .describe("Filter by design category (game_ui, ios, visionos, web)"),
      includeRejected: z
        .boolean()
        .optional()
        .describe("Include rejected/deprecated entries (default false)"),
      limit: z.number().int().min(1).max(50).optional().describe("Max entries (default 15)"),
    },
    wire: () => ({}),
    local: async (_host, input) => {
      const entries = queryMemory({
        query: typeof input.query === "string" ? input.query : undefined,
        kind:
          typeof input.kind === "string"
            ? (input.kind as z.infer<typeof memoryKindEnum>)
            : undefined,
        category: typeof input.category === "string" ? input.category : undefined,
        includeRejected: input.includeRejected === true,
        limit: typeof input.limit === "number" ? input.limit : 15,
      });
      return { count: entries.length, entries };
    },
  }),
  defineTool({
    name: "save_design_pattern",
    description:
      "Save a reusable component construction pattern or project design rule into persistent memory for future sessions.",
    effect: "write",
    shape: {
      id: z.string().optional().describe("Optional stable ID to update an existing pattern"),
      title: z.string().min(1).describe("Short pattern title"),
      category: z.string().min(1).describe("Category (game_ui, ios, visionos, web)"),
      component: z
        .string()
        .optional()
        .describe("Component type (e.g. primary_button, dialog_panel)"),
      styleTags: z.array(z.string()).default([]).describe("Style tags"),
      construction: z.record(z.unknown()).describe("Structured layer/token recipe"),
      evidence: evidenceEnum.optional().describe("Evidence level (default provisional)"),
      score: z.number().min(0).max(100).optional().describe("Associated visual quality score"),
    },
    wire: () => ({}),
    local: async (_host, input) =>
      upsertMemory({
        id: typeof input.id === "string" ? input.id : undefined,
        kind: "pattern",
        title: String(input.title),
        category: String(input.category),
        component: typeof input.component === "string" ? input.component : undefined,
        styleTags: Array.isArray(input.styleTags) ? (input.styleTags as string[]) : [],
        content: input.construction as Record<string, unknown>,
        evidence:
          typeof input.evidence === "string"
            ? (input.evidence as z.infer<typeof evidenceEnum>)
            : "provisional",
        score: typeof input.score === "number" ? input.score : undefined,
      }),
  }),
  defineTool({
    name: "record_design_failure",
    description:
      "Record an unsuccessful design approach and its root cause so future design sessions avoid repeating the same mistake.",
    effect: "write",
    shape: {
      title: z.string().min(1).describe("Short failure summary"),
      category: z.string().min(1).describe("Category (game_ui, ios, visionos, web)"),
      styleTags: z.array(z.string()).default([]).describe("Relevant style tags"),
      cause: z.string().min(1).describe("What went wrong and why"),
      avoidance: z.string().min(1).describe("Concrete rule to prevent recurrence"),
    },
    wire: () => ({}),
    local: async (_host, input) =>
      upsertMemory({
        kind: "failure",
        title: String(input.title),
        category: String(input.category),
        styleTags: Array.isArray(input.styleTags) ? (input.styleTags as string[]) : [],
        content: { cause: String(input.cause), avoidance: String(input.avoidance) },
        evidence: "auto_validated",
      }),
  }),
  defineTool({
    name: "record_design_feedback",
    description:
      "Record explicit user preference or critic evaluation results (scores, fixes applied, human approval/rejection) into persistent design memory.",
    effect: "write",
    shape: {
      kind: z.enum(["preference", "evaluation", "project"]).describe("Feedback memory category"),
      title: z.string().min(1).describe("Short summary"),
      category: z.string().min(1).describe("Design category"),
      styleTags: z.array(z.string()).default([]),
      details: z.record(z.unknown()).describe("Structured feedback, preference, or rubric scores"),
      evidence: evidenceEnum
        .optional()
        .describe(
          "Evidence level (default human_approved for preference, auto_validated for evaluation)"
        ),
      score: z.number().min(0).max(100).optional(),
    },
    wire: () => ({}),
    local: async (_host, input) => {
      const kind = input.kind as "preference" | "evaluation" | "project";
      const defaultEvidence = kind === "preference" ? "human_approved" : "auto_validated";
      return upsertMemory({
        kind,
        title: String(input.title),
        category: String(input.category),
        styleTags: Array.isArray(input.styleTags) ? (input.styleTags as string[]) : [],
        content: input.details as Record<string, unknown>,
        evidence:
          typeof input.evidence === "string"
            ? (input.evidence as z.infer<typeof evidenceEnum>)
            : defaultEvidence,
        score: typeof input.score === "number" ? input.score : undefined,
      });
    },
  }),
  defineTool({
    name: "remove_design_memory",
    description: "Delete a design memory entry by ID.",
    effect: "write",
    shape: {
      id: z.string().min(1).describe("Memory entry ID to remove"),
    },
    wire: () => ({}),
    local: async (_host, input) => ({
      id: String(input.id),
      removed: removeMemory(String(input.id)),
    }),
  }),
];
