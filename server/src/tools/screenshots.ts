import { z } from "zod";
import { saveScreenshotItemToFile, getWorkspaceRoot } from "../io/files.js";
import { defineTool } from "./def.js";
import type { ToolDef } from "./def.js";
import { createExportFormatSchema, createFigmaNodeIdSchema, fileKeyField } from "./primitives.js";
import { auditDesignTool, formatScreenshotResult, getScreenshotTool } from "./read.js";

export type ExportFormat = "PNG" | "SVG" | "JPG" | "PDF";

/** Forwards one get_screenshot request to the plugin and returns its data. */
export type ScreenshotCall = (
  nodeIds: string[],
  params: Record<string, unknown>
) => Promise<unknown>;

export interface ScreenshotExport {
  nodeId: string;
  nodeName: string;
  format: ExportFormat;
  base64: string;
  width: number;
  height: number;
}

export interface SaveScreenshotItemInput {
  nodeId: string;
  outputPath: string;
  format?: ExportFormat;
  scale?: number;
  clip?: boolean;
}

export interface SaveScreenshotItemResult {
  index: number;
  nodeId: string;
  nodeName?: string;
  outputPath: string;
  format?: ExportFormat;
  width?: number;
  height?: number;
  bytesWritten?: number;
  success: boolean;
  error?: string;
}

const saveScreenshotsShape = {
  items: z
    .array(
      z.object({
        nodeId: createFigmaNodeIdSchema().describe(
          "The node ID to export. Accepts top-level IDs like '4029:12345' and instance-child IDs like 'I12740:17806;12740:17793'."
        ),
        outputPath: z
          .string()
          .min(1)
          .describe(
            "Output file path (relative paths resolve from the MCP server current working directory)"
          ),
        format: createExportFormatSchema()
          .optional()
          .describe("Per-item export format override: PNG, SVG, JPG, or PDF"),
        scale: z.number().optional().describe("Per-item export scale override for raster formats"),
        clip: z
          .boolean()
          .optional()
          .describe(
            "Per-item clipping override. When true, PNGs are clipped to the node's logical bounds using Figma's absolute node bounds."
          ),
      })
    )
    .min(1)
    .describe("List of screenshot save operations to execute in batch"),
  format: createExportFormatSchema()
    .optional()
    .describe("Default export format: PNG (default) or SVG or JPG or PDF"),
  scale: z.number().optional().describe("Default export scale for raster formats (default 2)"),
  clip: z
    .boolean()
    .optional()
    .describe(
      "Default clipping behavior for saved screenshots. When true, PNGs are clipped to the node's logical bounds using Figma's absolute node bounds."
    ),
  fileKey: fileKeyField,
} satisfies z.ZodRawShape;

// Same shape, re-parsed only to type the handler: the SDK already validated the arguments.
const saveScreenshotsInput = z.object(saveScreenshotsShape);

/**
 * Saves screenshots for multiple nodes to the local filesystem in batch.
 * @param call - Forwards get_screenshot requests to the plugin.
 * @param items - Screenshot save operations to execute.
 * @param format - Default export format override.
 * @param scale - Default export scale override for raster formats.
 * @param clip - Default clipping override for saved screenshots.
 * @returns Aggregate result with per-item outcomes.
 */
export async function executeSaveScreenshots(
  call: ScreenshotCall,
  items: SaveScreenshotItemInput[],
  format?: ExportFormat,
  scale?: number,
  clip?: boolean
): Promise<{
  total: number;
  succeeded: number;
  failed: number;
  hasErrors: boolean;
  results: SaveScreenshotItemResult[];
}> {
  const results: SaveScreenshotItemResult[] = [];

  for (const [index, item] of items.entries()) {
    const result = await saveScreenshotItemToFile(
      call,
      item,
      index,
      getWorkspaceRoot(),
      format,
      scale,
      clip
    );
    results.push(result);
  }

  const succeeded = results.filter((r) => r.success).length;
  const failed = results.length - succeeded;

  return {
    total: results.length,
    succeeded,
    failed,
    hasErrors: failed > 0,
    results,
  };
}

const renderDesignShape = {
  nodeIds: z
    .array(createFigmaNodeIdSchema())
    .optional()
    .describe("Node IDs to render (omit to render current selection)"),
  scale: z.number().positive().max(4).optional().describe("Export scale (default 2)"),
  clip: z
    .boolean()
    .optional()
    .describe("Clip raster export to logical node bounds (default false)"),
  includeAudit: z
    .boolean()
    .optional()
    .describe(
      "Also run audit_design on the first nodeId in the same call (default true when nodeIds is provided)"
    ),
  fileKey: fileKeyField,
} satisfies z.ZodRawShape;

const renderDesignInput = z.object(renderDesignShape);

export const screenshotTools: ToolDef[] = [
  defineTool({
    name: "render_design",
    description:
      "Render one or more Figma nodes as inline PNG images for visual inspection, optionally paired with a deterministic structural audit (audit_design) in one round-trip. Always call this after creating or modifying a design to visually verify the result. Works in Figma and FigJam. When multiple files are connected, specify fileKey.",
    effect: "read",
    shape: renderDesignShape,
    wire: () => ({}),
    local: async (host, input) => {
      const { nodeIds, scale, clip, includeAudit, fileKey } = renderDesignInput.parse(input);
      const screenshotPromise = host.run(
        getScreenshotTool,
        {
          ...(nodeIds ? { nodeIds } : {}),
          format: "PNG",
          scale: scale ?? 2,
          ...(clip !== undefined ? { clip } : {}),
        },
        fileKey
      );
      const shouldAudit = includeAudit ?? (Array.isArray(nodeIds) && nodeIds.length > 0);
      const auditPromise =
        shouldAudit && nodeIds && nodeIds.length > 0
          ? host.run(auditDesignTool, { rootId: nodeIds[0] }, fileKey)
          : Promise.resolve(undefined);

      const [screenshotData, audit] = await Promise.all([screenshotPromise, auditPromise]);
      const payload =
        screenshotData && typeof screenshotData === "object"
          ? { ...(screenshotData as Record<string, unknown>), ...(audit ? { audit } : {}) }
          : screenshotData;
      return payload;
    },
    formatResult: formatScreenshotResult,
  }),
  defineTool({
    name: "save_screenshots",
    description:
      "Export screenshots for multiple nodes and save them directly to the local filesystem. Returns metadata only (no base64). When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: saveScreenshotsShape,
    wire: () => ({}),
    local: async (host, input) => {
      const { items, format, scale, clip, fileKey } = saveScreenshotsInput.parse(input);
      const call: ScreenshotCall = (nodeIds, params) =>
        host.run(getScreenshotTool, { nodeIds, ...params }, fileKey);
      return executeSaveScreenshots(call, items, format, scale, clip);
    },
  }),
];
