import { z } from "zod";
import { defineTool } from "./def.js";
import type { ToolContent, ToolDef, ToolResult } from "./def.js";
import { createExportFormatSchema, createFigmaNodeIdSchema, fileKeyField } from "./primitives.js";

interface RawScreenshotExport {
  nodeId: string;
  nodeName: string;
  format: "PNG" | "SVG" | "JPG" | "PDF";
  base64: string;
  width: number;
  height: number;
}

const IMAGE_MIME: Partial<Record<RawScreenshotExport["format"], string>> = {
  PNG: "image/png",
  JPG: "image/jpeg",
};

/**
 * Turns plugin screenshot exports into multimodal MCP content blocks so vision
 * models actually see PNG/JPG renders instead of reading raw base64 JSON text.
 */
export const formatScreenshotResult = (data: unknown): ToolResult => {
  const payload = data as { exports?: RawScreenshotExport[]; [key: string]: unknown } | null;
  if (!payload || !Array.isArray(payload.exports)) {
    return { content: [{ type: "text", text: JSON.stringify(data) }] };
  }

  const content: ToolContent[] = [];
  const metadata = payload.exports.map((exp) => {
    const mimeType = IMAGE_MIME[exp.format];
    if (mimeType && typeof exp.base64 === "string" && exp.base64.length > 0) {
      content.push({ type: "image", data: exp.base64, mimeType });
      return {
        nodeId: exp.nodeId,
        nodeName: exp.nodeName,
        format: exp.format,
        width: exp.width,
        height: exp.height,
      };
    }
    return exp;
  });

  const { exports: _exports, ...rest } = payload;
  content.unshift({
    type: "text",
    text: JSON.stringify({ ...rest, exports: metadata }),
  });
  return { content };
};

/** Nothing but a target file: these tools take no parameters of their own. */
const fileOnlyShape = { fileKey: fileKeyField };

export const getScreenshotTool = defineTool({
  name: "get_screenshot",
  description:
    "Export a screenshot of the selected nodes or specific nodes by ID. Returns inline MCP image content blocks for PNG/JPG so vision models can visually inspect the render, plus node metadata. Works in both Figma and FigJam. When multiple files are connected, specify fileKey.",
  effect: "read",
  shape: {
    nodeIds: z
      .array(createFigmaNodeIdSchema())
      .optional()
      .describe(
        "Optional list of node IDs to export. Accepts top-level IDs like '4029:12345' and instance-child IDs like 'I12740:17806;12740:17793'. Never use hyphens. If empty, exports the current selection."
      ),
    format: createExportFormatSchema()
      .optional()
      .describe("Export format: PNG (default) or SVG or JPG or PDF"),
    scale: z.number().optional().describe("Export scale for raster formats (default 2)"),
    clip: z
      .boolean()
      .optional()
      .describe(
        "When true, export using Figma's absolute node bounds (REST use_absolute_bounds / plugin useAbsoluteBounds) so PNGs are clipped to the node's logical bounds"
      ),
    fileKey: fileKeyField,
  },
  // Unset options are omitted so the plugin applies its own defaults.
  wire: ({ nodeIds, format, scale, clip, fileKey: _fileKey }) => {
    const params: Record<string, unknown> = {};
    if (format !== undefined) params.format = format;
    if (typeof scale === "number" && scale > 0) params.scale = scale;
    if (clip !== undefined) params.clip = clip;
    return { nodeIds: nodeIds as string[] | undefined, params };
  },
  formatResult: formatScreenshotResult,
});

export const auditDesignTool = defineTool({
  name: "audit_design",
  description:
    "Run deterministic structural and visual-hygiene checks on a node tree: degenerate sizes, clipped children outside clipsContent bounds, text truncation/tiny fonts, WCAG text contrast against opaque ancestor fills, unintended sibling overlaps, empty containers, and generic layer names. Returns a 0-100 structuralScore and actionable issues with node IDs. Works in Figma and FigJam. When multiple files are connected, specify fileKey.",
  effect: "read",
  shape: {
    rootId: createFigmaNodeIdSchema().describe("Root scene node ID to audit"),
    maxNodes: z
      .number()
      .int()
      .min(1)
      .max(10000)
      .optional()
      .describe("Max nodes to inspect (default 2000)"),
    fileKey: fileKeyField,
  },
  wire: ({ rootId, fileKey: _fileKey, ...params }) => ({
    nodeIds: [rootId as string],
    params,
  }),
});

export const readTools: ToolDef[] = [
  defineTool({
    name: "list_files",
    description:
      "List all currently connected Figma/FigJam files. Returns fileKey and fileName for each. Use the fileKey to target a specific file in other tools.",
    effect: "read",
    shape: {},
    wire: () => ({}),
    local: (host) => host.files(),
  }),
  defineTool({
    name: "get_document",
    description:
      "Get the current Figma/FigJam page document tree. When multiple files are connected, specify fileKey.",
    effect: "read",
    shape: fileOnlyShape,
    wire: ({ fileKey: _fileKey, ...params }) => ({ params }),
  }),
  defineTool({
    name: "get_selection",
    description:
      "Get the currently selected nodes in Figma/FigJam. When multiple files are connected, specify fileKey.",
    effect: "read",
    shape: fileOnlyShape,
    wire: ({ fileKey: _fileKey, ...params }) => ({ params }),
  }),
  defineTool({
    name: "get_layout_tree",
    description:
      "Read absolute node transforms and layout bounds for a capture root. Separate screenshot calls are non-atomic.",
    effect: "read",
    shape: {
      rootId: createFigmaNodeIdSchema(),
      maxNodes: z.number().int().min(1).max(10000).optional(),
      fileKey: fileKeyField,
    },
    wire: ({ rootId, fileKey: _fileKey, ...params }) => ({
      nodeIds: [rootId as string],
      params,
    }),
  }),
  defineTool({
    name: "get_node",
    description:
      "Get a specific Figma/FigJam node by ID. Accepts top-level IDs like '4029:12345' and instance-child IDs like 'I12740:17806;12740:17793'. Never use hyphens. Pass includePrototype: true to also get the prototype interactions on the node and its descendants. When multiple files are connected, specify fileKey.",
    effect: "read",
    shape: {
      nodeId: createFigmaNodeIdSchema().describe(
        "The node ID to fetch. Accepts top-level IDs like '4029:12345' and instance-child IDs like 'I12740:17806;12740:17793'."
      ),
      includePrototype: z
        .boolean()
        .optional()
        .describe(
          "When true, adds a `prototype` field with the reactions on this node and its descendants (the scan get_prototype_connections returns). Not available in FigJam."
        ),
      fileKey: fileKeyField,
    },
    wire: ({ nodeId, fileKey: _fileKey, ...params }) => ({
      nodeIds: [nodeId as string],
      params,
    }),
  }),
  defineTool({
    name: "get_prototype_connections",
    description:
      "Read-only. List the prototype interactions on a node and all its descendants, including instance sublayers. Each reaction is Figma's own trigger and actions (navigate/swap/overlay/scroll-to/change-to, back, close, URL, set variable/mode, conditional blocks, media), with each destination resolved to its name, screen, and page, and variables and modes resolved to names. Also returns the page's flow starting points. Not available in FigJam. When multiple files are connected, specify fileKey.",
    effect: "read",
    shape: {
      nodeId: createFigmaNodeIdSchema()
        .optional()
        .describe(
          "Root to scan (a page, screen, button, or instance). The node and all descendants, including instance sublayers, are inspected. Omit to scan the current page."
        ),
      maxNodes: z
        .number()
        .int()
        .min(1)
        .max(50000)
        .optional()
        .describe("Stop after inspecting this many nodes (default 5000); `truncated` reports it."),
      includeEmpty: z
        .boolean()
        .optional()
        .describe("Also list nodes that support reactions but have none (default false)."),
      fileKey: fileKeyField,
    },
    wire: ({ nodeId, fileKey: _fileKey, ...params }) => ({
      ...(nodeId !== undefined ? { nodeIds: [nodeId as string] } : {}),
      params,
    }),
  }),
  defineTool({
    name: "trace_prototype_flow",
    description:
      "Read-only. Follow prototype navigation breadth-first from a screen: returns the screens reached (with depth and the node that reached them) and every interaction edge with its source node, trigger, action, enclosing conditional branches, and destination screen. Screens reached again are marked as revisits; unresolvable destinations are listed. Not available in FigJam. When multiple files are connected, specify fileKey.",
    effect: "read",
    shape: {
      nodeId: createFigmaNodeIdSchema().describe(
        "Screen (or any node inside one) to start from. Screen-to-screen navigation is followed breadth-first."
      ),
      maxScreens: z
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .describe("Maximum screens to expand (default 25); the rest are listed in `pending`."),
      maxNodesPerScreen: z
        .number()
        .int()
        .min(1)
        .max(50000)
        .optional()
        .describe("Maximum nodes to inspect on each screen (default 5000)."),
      fileKey: fileKeyField,
    },
    wire: ({ nodeId, fileKey: _fileKey, ...params }) => ({
      nodeIds: [nodeId as string],
      params,
    }),
  }),
  defineTool({
    name: "get_styles",
    description:
      "Get all local styles in the document. When multiple files are connected, specify fileKey.",
    effect: "read",
    shape: fileOnlyShape,
    wire: ({ fileKey: _fileKey, ...params }) => ({ params }),
  }),
  defineTool({
    name: "get_metadata",
    description:
      "Get metadata about the current Figma/FigJam document including file name, pages, and current page info. When multiple files are connected, specify fileKey.",
    effect: "read",
    shape: fileOnlyShape,
    wire: ({ fileKey: _fileKey, ...params }) => ({ params }),
  }),
  defineTool({
    name: "get_design_context",
    description:
      "Get the design context for the current selection or page. Returns a summarized tree structure optimized for understanding the current design context. Works in both Figma and FigJam. When multiple files are connected, specify fileKey.",
    effect: "read",
    shape: {
      depth: z
        .number()
        .optional()
        .describe("How many levels deep to traverse the node tree (default 2)"),
      fileKey: fileKeyField,
    },
    // A depth of 0 asks for the plugin's default, so it is left off the wire.
    wire: ({ depth, fileKey: _fileKey }) => ({
      params: typeof depth === "number" && depth > 0 ? { depth } : {},
    }),
  }),
  defineTool({
    name: "get_variable_defs",
    description:
      "Get all local variable definitions including variable collections, modes, and variable values. Variables are Figma's system for design tokens (colors, numbers, strings, booleans). When multiple files are connected, specify fileKey.",
    effect: "read",
    shape: fileOnlyShape,
    wire: ({ fileKey: _fileKey, ...params }) => ({ params }),
  }),
  getScreenshotTool,
  auditDesignTool,
];
