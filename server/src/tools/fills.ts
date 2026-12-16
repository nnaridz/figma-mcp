import { z } from "zod";
import { defineTool } from "./def.js";
import type { ToolDef } from "./def.js";
import {
  createFigmaNodeIdSchema,
  createHexColorSchema,
  effectInput,
  effectRuntimeSchema,
  fileKeyField,
  gradientStop,
  gradientTransform,
  solidFillTarget,
} from "./primitives.js";

/** Apply an existing local Figma Paint Style without flattening its style link. */
const applyPaintStyleShape = z.object({
  nodeId: createFigmaNodeIdSchema()
    .optional()
    .describe("Single node ID. Provide nodeId or nodeIds."),
  nodeIds: z
    .array(createFigmaNodeIdSchema())
    .min(1)
    .optional()
    .describe("Batch of nodes to link to the same local Paint Style."),
  styleId: z.string().min(1).describe("Local Paint Style ID returned by get_styles."),
  target: z
    .enum(["fill", "stroke"])
    .optional()
    .describe("Apply style to fill or stroke (default fill)."),
  fileKey: fileKeyField,
});

const setGradientFillInput = z.object({
  nodeId: createFigmaNodeIdSchema().describe("The node ID to update"),
  gradientType: z
    .enum(["LINEAR", "RADIAL", "ANGULAR", "DIAMOND"])
    .optional()
    .describe("Gradient family (default LINEAR)"),
  gradientStops: z
    .array(gradientStop)
    .min(2)
    .describe("Ordered list of gradient color stops (at least 2)"),
  gradientTransform: gradientTransform.optional(),
  opacity: z.number().min(0).max(1).optional().describe("Overall paint opacity (default 1)"),
  target: z
    .enum(["fill", "stroke"])
    .optional()
    .describe("Apply to fills or strokes (default fill)"),
  fileKey: fileKeyField,
});

/**
 * Advertised shape. `fillHex`/`fillOpacity` are declared so the MCP SDK keeps
 * them instead of stripping them as unknown keys; `setSolidFillInput`
 * normalises them onto `hex`/`opacity` before the request reaches the plugin.
 */
const setSolidFillShape = z.object({
  nodeId: createFigmaNodeIdSchema().describe("The node ID to update"),
  hex: createHexColorSchema()
    .optional()
    .describe("Solid color as hex (e.g. '#FFAA00'). Required unless fillHex is given."),
  fillHex: createHexColorSchema()
    .optional()
    .describe("Alias for hex, matching the create_* tools. Supply one of the two."),
  opacity: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe("Optional paint opacity from 0 to 1 (default 1)"),
  fillOpacity: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe("Alias for opacity, matching the create_* tools"),
  target: solidFillTarget,
  fileKey: fileKeyField,
});

/**
 * Normalises the create_* spellings onto the canonical fields. Derived from the
 * advertised shape so the two cannot drift; the canonical name wins when both
 * spellings are supplied.
 */
const setSolidFillInput = setSolidFillShape.transform(({ fillHex, fillOpacity, ...rest }, ctx) => {
  const hex = rest.hex ?? fillHex;
  if (hex === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["hex"],
      message: "hex is required (fillHex is accepted as an alias)",
    });
    return z.NEVER;
  }
  return { ...rest, hex, opacity: rest.opacity ?? fillOpacity };
});

const setEffectsShape = z.object({
  nodeId: createFigmaNodeIdSchema().describe("The node ID to update"),
  effects: z
    .array(effectInput)
    .describe(
      "Full replacement list of effects. Pass [] to clear all effects. Each entry is a drop/inner shadow or a layer/background blur."
    ),
  fileKey: fileKeyField,
});

const setEffectsInput = setEffectsShape.superRefine((value, ctx) => {
  value.effects.forEach((effect, index) => {
    const result = effectRuntimeSchema.safeParse(effect);
    if (result.success) return;

    for (const issue of result.error.issues) {
      ctx.addIssue({
        ...issue,
        path: ["effects", index, ...issue.path],
      });
    }
  });
});

const setStrokePropertiesInput = z.object({
  nodeId: createFigmaNodeIdSchema().describe("The node ID to update"),
  strokeWeight: z.number().min(0).optional().describe("Stroke thickness in pixels"),
  strokeAlign: z
    .enum(["INSIDE", "OUTSIDE", "CENTER"])
    .optional()
    .describe("How the stroke is positioned relative to the geometry edge"),
  dashPattern: z
    .array(z.number().min(0))
    .optional()
    .describe("Dash pattern as [dash, gap, dash, gap, ...] in pixels. Pass [] for a solid stroke."),
  strokeCap: z
    .enum(["NONE", "ROUND", "SQUARE", "ARROW_LINES", "ARROW_EQUILATERAL"])
    .optional()
    .describe("End-cap style (only meaningful on open paths/lines)"),
  strokeJoin: z.enum(["MITER", "BEVEL", "ROUND"]).optional().describe("Corner join style"),
  fileKey: fileKeyField,
});

export const fillTools: ToolDef[] = [
  defineTool({
    name: "set_node_visibility",
    description:
      "Show or hide specific Figma nodes. Returns previous visibility for each node so you can restore them after. Useful for isolating a single layer before exporting: hide all siblings, export the frame, then restore visibility.",
    effect: "write",
    shape: {
      items: z
        .array(
          z.object({
            nodeId: createFigmaNodeIdSchema().describe("The node ID to modify"),
            visible: z.boolean().describe("true to show, false to hide"),
          })
        )
        .min(1)
        .describe("List of nodes with their target visibility"),
      fileKey: fileKeyField,
    },
    // No nodeIds: the plugin reads every id from `items`.
    wire: ({ items, fileKey: _fileKey }) => ({ params: { items } }),
  }),
  defineTool({
    name: "apply_paint_style",
    description:
      "Link an existing local Figma Paint Style to fills or strokes, preserving native style association. Supports nodeId or nodeIds; validates compatible nodes and returns verified style IDs with per-node errors for batches. Available in Figma Design, not FigJam or Dev Mode.",
    effect: "write",
    shape: applyPaintStyleShape.shape,
    validate: applyPaintStyleShape.refine(
      (value) => value.nodeId !== undefined || value.nodeIds !== undefined,
      "Either nodeId or nodeIds is required"
    ),
    wire: ({ nodeId, nodeIds, fileKey: _fileKey, ...params }) => ({
      nodeIds:
        (nodeIds as string[] | undefined) ?? (nodeId !== undefined ? [nodeId as string] : []),
      params,
    }),
  }),
  defineTool({
    name: "set_solid_fill",
    description:
      "Replace a node's fill (or stroke) with a single solid paint. Provide a hex color and optional paint opacity — fillHex/fillOpacity are accepted as aliases. Use set_gradient_fill for gradient paints.",
    effect: "write",
    shape: setSolidFillShape.shape,
    validate: setSolidFillInput,
    wire: ({ nodeId, fileKey: _fileKey, ...params }) => ({
      nodeIds: [nodeId as string],
      params,
    }),
  }),
  defineTool({
    name: "set_gradient_fill",
    description:
      "Replace a node's fill (or stroke) with a gradient paint. Provide ordered stops (position 0..1, hex color, optional alpha) and an optional 2x3 gradientTransform matching Figma's gradientTransform format. Useful for setting linear/radial/angular/diamond gradients programmatically.",
    effect: "write",
    shape: setGradientFillInput.shape,
    wire: ({ nodeId, fileKey: _fileKey, ...params }) => ({
      nodeIds: [nodeId as string],
      params,
    }),
  }),
  defineTool({
    name: "set_effects",
    description:
      "Replace a node's effects list (drop/inner shadows, layer/background blurs). Pass an empty array to clear all effects. Each entry mirrors the shape returned by get_node's `effects` field.",
    effect: "write",
    shape: setEffectsShape.shape,
    validate: setEffectsInput,
    wire: ({ nodeId, fileKey: _fileKey, ...params }) => ({
      nodeIds: [nodeId as string],
      params,
    }),
  }),
  defineTool({
    name: "set_stroke_properties",
    description:
      "Patch stroke geometry properties: weight, align, dash pattern, cap, join. Use set_solid_fill/set_gradient_fill with target='stroke' to set the paint itself.",
    effect: "write",
    shape: setStrokePropertiesInput.shape,
    validate: setStrokePropertiesInput.refine(
      (value) =>
        value.strokeWeight !== undefined ||
        value.strokeAlign !== undefined ||
        value.dashPattern !== undefined ||
        value.strokeCap !== undefined ||
        value.strokeJoin !== undefined,
      "At least one stroke property must be provided"
    ),
    wire: ({ nodeId, fileKey: _fileKey, ...params }) => ({
      nodeIds: [nodeId as string],
      params,
    }),
  }),
];
