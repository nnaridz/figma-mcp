import { z } from "zod";
import { getWorkspaceRoot, loadImageSourceAsBase64 } from "../io/files.js";
import type { BatchNodeUpdate, TreeNodeSpec, TreePaint } from "../protocol/index.js";
import { defineTool } from "./def.js";
import type { ToolDef } from "./def.js";
import {
  MAX_SVG_BYTES,
  createFigmaNodeIdSchema,
  createHexColorSchema,
  fileKeyField,
  gradientStop,
  imageScaleMode,
} from "./primitives.js";

/** Cap per call: keeps one request well under the plugin's message and undo limits. */
const MAX_TREE_NODES = 2000;
const MAX_BATCH_UPDATES = 500;

const hex = createHexColorSchema();
const unit = z.number().min(0).max(1);
const sizing = z.enum(["FIXED", "HUG", "FILL"]);
const quad = z.tuple([z.number().min(0), z.number().min(0), z.number().min(0), z.number().min(0)]);

const paint: z.ZodType<TreePaint> = z.union([
  hex,
  z.object({ type: z.literal("SOLID"), hex, opacity: unit.optional() }),
  z.object({
    type: z.enum(["LINEAR", "RADIAL"]),
    stops: z.array(gradientStop).min(2),
    angle: z.number().optional().describe("LINEAR only: 0 = left→right, 90 = top→bottom"),
    opacity: unit.optional(),
  }),
]);

const strokeSchema = z.object({
  paint,
  weight: z.number().positive().optional(),
  align: z.enum(["INSIDE", "OUTSIDE", "CENTER"]).optional(),
});

const effectSchema = z.object({
  type: z.enum(["DROP_SHADOW", "INNER_SHADOW", "LAYER_BLUR", "BACKGROUND_BLUR"]),
  hex: hex.optional(),
  opacity: unit.optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  blur: z.number().min(0).optional(),
  spread: z.number().optional(),
});

const layoutSchema = z.object({
  mode: z.enum(["HORIZONTAL", "VERTICAL"]),
  gap: z.number().optional(),
  padding: z
    .union([z.number().min(0), quad])
    .optional()
    .describe("One value, or [top, right, bottom, left]"),
  align: z.enum(["START", "CENTER", "END", "SPACE_BETWEEN"]).optional().describe("Main axis"),
  crossAlign: z.enum(["START", "CENTER", "END", "BASELINE"]).optional(),
  wrap: z.boolean().optional(),
});

const textSchema = z.object({
  characters: z.string(),
  family: z.string().optional().describe("Default Inter"),
  style: z.string().optional().describe("Default Regular, e.g. Bold, Semi Bold, Black"),
  size: z.number().positive().optional(),
  align: z.enum(["LEFT", "CENTER", "RIGHT", "JUSTIFIED"]).optional(),
  verticalAlign: z.enum(["TOP", "CENTER", "BOTTOM"]).optional(),
  lineHeight: z.number().positive().optional().describe("Pixels"),
  letterSpacing: z.number().optional().describe("Pixels"),
  textCase: z.enum(["ORIGINAL", "UPPER", "LOWER", "TITLE"]).optional(),
  autoResize: z.enum(["NONE", "WIDTH_AND_HEIGHT", "HEIGHT", "TRUNCATE"]).optional(),
});

const node: z.ZodType<TreeNodeSpec> = z.lazy(() =>
  z.object({
    type: z.enum(["FRAME", "TEXT", "RECTANGLE", "ELLIPSE", "SVG", "IMAGE"]),
    name: z
      .string()
      .optional()
      .describe("Layer name; also the key for this node's ID in the result"),
    x: z.number().optional(),
    y: z.number().optional(),
    width: z.number().positive().optional(),
    height: z.number().positive().optional(),
    rotation: z.number().optional(),
    opacity: unit.optional(),
    visible: z.boolean().optional(),
    fill: z
      .union([paint, z.array(paint)])
      .optional()
      .describe(
        "Hex, solid or gradient paint, or a stack (bottom first). Frames default to no fill"
      ),
    stroke: strokeSchema.optional(),
    cornerRadius: z
      .union([z.number().min(0), quad])
      .optional()
      .describe("One radius, or [topLeft, topRight, bottomRight, bottomLeft]"),
    effects: z.array(effectSchema).optional(),
    clipsContent: z.boolean().optional(),
    layout: layoutSchema.optional().describe("FRAME only: turns on auto-layout"),
    sizingH: sizing
      .optional()
      .describe("HUG needs auto-layout on this node or text; FILL needs an auto-layout parent"),
    sizingV: sizing.optional(),
    absolute: z
      .boolean()
      .optional()
      .describe("Place at x/y inside an auto-layout parent instead of flowing"),
    text: textSchema.optional().describe("Required for TEXT. The text color comes from fill"),
    svg: z.string().max(MAX_SVG_BYTES).optional().describe("Required for SVG: raw SVG markup"),
    imageSource: z
      .string()
      .min(1)
      .optional()
      .describe("Required for IMAGE: local file path, http/https URL, or data URI"),
    imageBase64: z.string().min(1).optional(),
    scaleMode: imageScaleMode.optional().describe("IMAGE only: FILL (default) or FIT"),
    children: z.array(node).optional().describe("FRAME only"),
  })
);

const batchNodeUpdateSchema = z.object({
  nodeId: createFigmaNodeIdSchema().describe("Target node ID to patch"),
  name: z.string().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  rotation: z.number().optional(),
  opacity: unit.optional(),
  visible: z.boolean().optional(),
  fill: z.union([paint, z.array(paint)]).optional(),
  stroke: strokeSchema.optional(),
  cornerRadius: z.union([z.number().min(0), quad]).optional(),
  effects: z.array(effectSchema).optional(),
  clipsContent: z.boolean().optional(),
  layout: layoutSchema.optional(),
  sizingH: sizing.optional(),
  sizingV: sizing.optional(),
  absolute: z.boolean().optional(),
  text: textSchema.partial().optional(),
  imageSource: z.string().min(1).optional(),
  imageBase64: z.string().min(1).optional(),
  scaleMode: imageScaleMode.optional(),
});

// Flat JSON-Schema-safe shapes (no $ref/z.lazy, prefixItems/z.tuple, or mixed anyOf/z.union)
// so strict MCP clients like Gemini/Antigravity ingest the tools cleanly; full strict Zod
// validation still runs in `validate`.
const createTreeAdvertisedShape = {
  root: z
    .record(z.string(), z.unknown())
    .describe(
      "Root node spec: { type: 'FRAME'|'TEXT'|'RECTANGLE'|'ELLIPSE'|'SVG'|'IMAGE', name?, x?, y?, width?, height?, rotation?, opacity?, visible?, fill? (hex, {type:'SOLID',hex,opacity?}, {type:'LINEAR'|'RADIAL',stops,angle?}, or array), stroke? ({paint,weight?,align?}), cornerRadius? (number or [tl,tr,br,bl]), effects?, clipsContent?, layout? ({mode:'HORIZONTAL'|'VERTICAL',gap?,padding?,align?,crossAlign?,wrap?}), sizingH?/sizingV? ('FIXED'|'HUG'|'FILL'), absolute?, text? ({characters,family?,style?,size?,align?,verticalAlign?,lineHeight?,letterSpacing?,textCase?,autoResize?}), svg?, imageSource? (local path, URL, or data URI), scaleMode? ('FILL'|'FIT'), children?: [...] }"
    ),
  parentId: createFigmaNodeIdSchema()
    .optional()
    .describe("Parent to append the root into (default: current page)"),
  fileKey: fileKeyField,
};

const batchUpdateAdvertisedShape = {
  updates: z
    .array(z.record(z.string(), z.unknown()))
    .min(1)
    .max(MAX_BATCH_UPDATES)
    .describe(
      "List of node patches: [{ nodeId, name?, x?, y?, width?, height?, rotation?, opacity?, visible?, fill?, stroke?, cornerRadius?, effects?, clipsContent?, layout?, sizingH?, sizingV?, absolute?, text?, imageSource?, scaleMode? }]"
    ),
  fileKey: fileKeyField,
};

const createTreeValidateSchema = z
  .object({
    root: node,
    parentId: createFigmaNodeIdSchema().optional(),
    fileKey: fileKeyField,
  })
  .superRefine((value, ctx) => {
    const issues: string[] = [];
    const count = checkNode(value.root, "root", issues);
    if (count > MAX_TREE_NODES)
      issues.push(`tree has ${count} nodes; the limit is ${MAX_TREE_NODES}`);
    for (const message of issues) ctx.addIssue({ code: z.ZodIssueCode.custom, message });
  });

const batchUpdateValidateSchema = z.object({
  updates: z.array(batchNodeUpdateSchema).min(1).max(MAX_BATCH_UPDATES),
  fileKey: fileKeyField,
});

const collectImageSources = (spec: TreeNodeSpec, sources: Set<string>): void => {
  if (spec.imageSource) sources.add(spec.imageSource);
  for (const child of spec.children ?? []) collectImageSources(child, sources);
};

const hydrateTreeImages = (
  spec: TreeNodeSpec,
  resolved: ReadonlyMap<string, string>
): TreeNodeSpec => {
  const { imageSource, children, ...rest } = spec;
  const next: TreeNodeSpec = { ...rest };
  if (imageSource) {
    next.imageBase64 = resolved.get(imageSource);
  }
  if (children) {
    next.children = children.map((child) => hydrateTreeImages(child, resolved));
  }
  return next;
};

const prepareTreeImages = async (
  input: Record<string, unknown>
): Promise<Record<string, unknown>> => {
  const root = input.root as TreeNodeSpec;
  const sources = new Set<string>();
  collectImageSources(root, sources);
  if (sources.size === 0) return input;

  const workspaceRoot = getWorkspaceRoot();
  const entries = await Promise.all(
    [...sources].map(
      async (src) => [src, await loadImageSourceAsBase64(src, workspaceRoot)] as const
    )
  );
  const resolved = new Map(entries);
  return { ...input, root: hydrateTreeImages(root, resolved) };
};

const prepareBatchImages = async (
  input: Record<string, unknown>
): Promise<Record<string, unknown>> => {
  const updates = input.updates as BatchNodeUpdate[];
  const sources = new Set<string>();
  for (const u of updates) {
    if (u.imageSource) sources.add(u.imageSource);
  }
  if (sources.size === 0) return input;

  const workspaceRoot = getWorkspaceRoot();
  const entries = await Promise.all(
    [...sources].map(
      async (src) => [src, await loadImageSourceAsBase64(src, workspaceRoot)] as const
    )
  );
  const resolved = new Map(entries);
  return {
    ...input,
    updates: updates.map((u) => {
      if (!u.imageSource) return u;
      const { imageSource, ...rest } = u;
      return { ...rest, imageBase64: resolved.get(imageSource) };
    }),
  };
};

const checkNode = (spec: TreeNodeSpec, path: string, issues: string[]): number => {
  const where = `${path} (${spec.name ?? spec.type})`;
  if (spec.type === "TEXT" && !spec.text) issues.push(`${where}: TEXT needs text`);
  if (spec.type !== "TEXT" && spec.text) issues.push(`${where}: text is only valid on TEXT`);
  if (spec.type === "SVG" && !spec.svg) issues.push(`${where}: SVG needs svg markup`);
  if (spec.type === "IMAGE" && !spec.imageSource && !spec.imageBase64)
    issues.push(`${where}: IMAGE needs imageSource`);
  if (
    spec.type !== "FRAME" &&
    (spec.layout || spec.children?.length || spec.clipsContent !== undefined)
  )
    issues.push(`${where}: layout, children and clipsContent are FRAME only`);
  return (
    1 +
    (spec.children ?? []).reduce(
      (n, child, i) => n + checkNode(child, `${path}.children[${i}]`, issues),
      0
    )
  );
};

export const treeTools: ToolDef[] = [
  defineTool({
    name: "create_tree",
    description:
      "Build a whole styled layer tree in ONE call — prefer it over chains of create_frame/create_text/create_image/set_* calls for any screen or component. Nodes: FRAME (with optional auto-layout: mode, gap, padding, align, crossAlign, wrap; children; clipsContent), TEXT (font family/style/size, lineHeight, letterSpacing, textCase, alignment), RECTANGLE, ELLIPSE, SVG (raw markup), IMAGE (imageSource: local file path, URL, or data URI; scaleMode: FILL or FIT). Every node accepts fill (hex, solid, LINEAR/RADIAL gradient with angle, or a stack), stroke, per-corner cornerRadius, effects (drop/inner shadow, blurs), opacity, rotation, and auto-layout child sizing (sizingH/sizingV: FIXED, HUG, FILL; absolute). Fonts load in parallel up front. Returns rootId and the ID of every named node. Up to 2000 nodes. Not available in FigJam or Dev Mode. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: createTreeAdvertisedShape,
    validate: createTreeValidateSchema,
    prepare: prepareTreeImages,
    wire: ({ fileKey: _fileKey, ...params }) => ({ params }),
  }),
  defineTool({
    name: "batch_update_nodes",
    description:
      "Patch up to 500 existing Figma nodes in a single round-trip using the same styling schema as create_tree (fill, stroke, cornerRadius, effects, layout, text, imageSource/scaleMode, sizingH/sizingV, x/y/width/height, opacity, visibility). Loads all needed fonts in parallel and reports per-node success/failure. Ideal for executing visual critique refinements cleanly. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: batchUpdateAdvertisedShape,
    validate: batchUpdateValidateSchema,
    prepare: prepareBatchImages,
    wire: ({ fileKey: _fileKey, ...params }) => ({ params }),
  }),
  defineTool({
    name: "snapshot_design",
    description:
      "Save a hidden, full-fidelity clone of a Figma node before risky or iterative edits so you can roll back cleanly with restore_design_snapshot if a refinement regresses visual quality. Returns snapshotId. Works in Figma and FigJam. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: {
      nodeId: createFigmaNodeIdSchema().describe("Node ID to snapshot"),
      label: z
        .string()
        .max(120)
        .optional()
        .describe("Optional human-readable label (e.g. 'iter-2-score-84')"),
      fileKey: fileKeyField,
    },
    wire: ({ nodeId, fileKey: _fileKey, ...params }) => ({
      nodeIds: [nodeId as string],
      params,
    }),
  }),
  defineTool({
    name: "restore_design_snapshot",
    description:
      "Restore a previously saved snapshot created by snapshot_design, reinstating the node at its original parent, z-order, and coordinates. By default removes the degraded current version while keeping the snapshot reusable. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: {
      snapshotId: z.string().min(1).describe("Snapshot ID returned by snapshot_design"),
      removeCurrent: z
        .boolean()
        .optional()
        .describe("Remove the current modified node when restoring (default true)"),
      fileKey: fileKeyField,
    },
    wire: ({ fileKey: _fileKey, ...params }) => ({ params }),
  }),
  defineTool({
    name: "list_design_snapshots",
    description:
      "List active design snapshots stored on the current page. When multiple files are connected, specify fileKey.",
    effect: "read",
    shape: {
      fileKey: fileKeyField,
    },
    wire: ({ fileKey: _fileKey, ...params }) => ({ params }),
  }),
];
