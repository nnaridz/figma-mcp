import { z } from "zod";
import { defineTool } from "./def.js";
import type { ToolDef } from "./def.js";
import {
  createFigmaNodeIdSchema,
  createHexColorSchema,
  fileKeyField,
  nodeConstraint,
  textAlignHorizontal,
  textAlignVertical,
  textAutoResize,
} from "./primitives.js";

/**
 * Advertised shape. `characters` is declared so the MCP SDK keeps it instead of
 * stripping it as an unknown key; `setTextContentInput` normalises it onto
 * `text` before the request reaches the plugin.
 */
const setTextContentShape = z.object({
  nodeId: createFigmaNodeIdSchema().describe("The text node ID to update"),
  text: z
    .string()
    .optional()
    .describe("The new text content. Required unless characters is given."),
  characters: z
    .string()
    .optional()
    .describe("Alias for text, matching create_text. Supply one of the two."),
  fileKey: fileKeyField,
});

/**
 * Normalises `characters` onto `text`. Derived from the advertised shape so the
 * two cannot drift; `text` wins when both spellings are supplied.
 */
const setTextContentInput = setTextContentShape.transform(({ characters, ...rest }, ctx) => {
  const text = rest.text ?? characters;
  if (text === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["text"],
      message: "text is required (characters is accepted as an alias)",
    });
    return z.NEVER;
  }
  return { ...rest, text };
});

const setTextPropertiesShape = z.object({
  nodeId: createFigmaNodeIdSchema().describe("The text node ID to update"),
  fontFamily: z.string().optional().describe("Optional font family"),
  fontStyle: z.string().optional().describe("Optional font style"),
  fontSize: z.number().positive().optional().describe("Optional font size"),
  textAlignHorizontal: textAlignHorizontal.optional().describe("Optional horizontal alignment"),
  textAlignVertical: textAlignVertical.optional().describe("Optional vertical alignment"),
  textAutoResize: textAutoResize.optional().describe("Optional text auto-resize mode"),
  lineHeightPx: z.number().positive().optional().describe("Optional line height in pixels"),
  letterSpacingPx: z.number().optional().describe("Optional letter spacing in pixels"),
  fillHex: createHexColorSchema().optional().describe("Optional text fill color as hex"),
  fillOpacity: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe("Optional text fill opacity from 0 to 1"),
  x: z.number().optional().describe("Optional x position"),
  y: z.number().optional().describe("Optional y position"),
  width: z.number().positive().optional().describe("Optional width"),
  height: z.number().positive().optional().describe("Optional height"),
  fileKey: fileKeyField,
});

const setTextPropertiesInput = setTextPropertiesShape
  .refine(
    (value) =>
      value.fontFamily !== undefined ||
      value.fontStyle !== undefined ||
      value.fontSize !== undefined ||
      value.textAlignHorizontal !== undefined ||
      value.textAlignVertical !== undefined ||
      value.textAutoResize !== undefined ||
      value.lineHeightPx !== undefined ||
      value.letterSpacingPx !== undefined ||
      value.fillHex !== undefined ||
      value.fillOpacity !== undefined ||
      value.x !== undefined ||
      value.y !== undefined ||
      value.width !== undefined ||
      value.height !== undefined,
    "At least one text property must be provided"
  )
  .refine(
    (value) => value.fillOpacity === undefined || value.fillHex !== undefined,
    "fillHex is required when fillOpacity is provided"
  );

const setNodePropertiesShape = z.object({
  nodeId: createFigmaNodeIdSchema()
    .optional()
    .describe("The node ID to update. Required unless nodeIds is given."),
  nodeIds: z
    .array(createFigmaNodeIdSchema())
    .min(1)
    .optional()
    .describe(
      "Batch: apply the same property changes to multiple nodes. Required unless nodeId is given."
    ),
  name: z.string().optional().describe("Optional new node name"),
  x: z.number().optional().describe("Optional x position"),
  y: z.number().optional().describe("Optional y position"),
  width: z.number().positive().optional().describe("Optional width"),
  height: z.number().positive().optional().describe("Optional height"),
  rotation: z.number().optional().describe("Optional rotation in degrees"),
  opacity: z.number().min(0).max(1).optional().describe("Optional opacity from 0 to 1"),
  visible: z.boolean().optional().describe("Optional visibility"),
  cornerRadius: z.number().min(0).optional().describe("Optional corner radius"),
  fileKey: fileKeyField,
});

const setNodePropertiesInput = setNodePropertiesShape
  .refine(
    (value) => value.nodeId !== undefined || value.nodeIds !== undefined,
    "Either nodeId or nodeIds is required"
  )
  .refine(
    (value) =>
      value.name !== undefined ||
      value.x !== undefined ||
      value.y !== undefined ||
      value.width !== undefined ||
      value.height !== undefined ||
      value.rotation !== undefined ||
      value.opacity !== undefined ||
      value.visible !== undefined ||
      value.cornerRadius !== undefined,
    "At least one property must be provided"
  );

const setNodeConstraintsShape = z.object({
  nodeId: createFigmaNodeIdSchema()
    .optional()
    .describe("Single node to update. Required unless nodeIds is provided."),
  nodeIds: z
    .array(createFigmaNodeIdSchema())
    .min(1)
    .optional()
    .describe("Optional batch of nodes to apply the same constraints."),
  horizontal: nodeConstraint
    .optional()
    .describe("Horizontal: MIN (Left), MAX (Right), CENTER, STRETCH (Left & Right), SCALE."),
  vertical: nodeConstraint
    .optional()
    .describe("Vertical: MIN (Top), MAX (Bottom), CENTER, STRETCH (Top & Bottom), SCALE."),
  fileKey: fileKeyField,
});

const setNodeConstraintsInput = setNodeConstraintsShape
  .refine(
    (value) => value.nodeId !== undefined || value.nodeIds !== undefined,
    "Either nodeId or nodeIds is required"
  )
  .refine(
    (value) => value.horizontal !== undefined || value.vertical !== undefined,
    "At least one of horizontal or vertical must be provided"
  );

const setAutoLayoutInput = z.object({
  nodeId: createFigmaNodeIdSchema().describe("The node ID to update (must be a frame)"),
  layoutMode: z
    .enum(["NONE", "HORIZONTAL", "VERTICAL"])
    .optional()
    .describe("Auto-layout direction. 'NONE' disables auto-layout."),
  itemSpacing: z
    .number()
    .optional()
    .describe("Gap between children along the primary axis (pixels)"),
  counterAxisSpacing: z
    .number()
    .optional()
    .describe("Gap between wrapped rows/columns (only when layoutWrap=WRAP)"),
  paddingTop: z.number().min(0).optional(),
  paddingRight: z.number().min(0).optional(),
  paddingBottom: z.number().min(0).optional(),
  paddingLeft: z.number().min(0).optional(),
  primaryAxisAlignItems: z
    .enum(["MIN", "MAX", "CENTER", "SPACE_BETWEEN"])
    .optional()
    .describe("Alignment along the primary axis"),
  counterAxisAlignItems: z
    .enum(["MIN", "MAX", "CENTER", "BASELINE"])
    .optional()
    .describe("Alignment along the counter axis"),
  primaryAxisSizingMode: z
    .enum(["FIXED", "AUTO"])
    .optional()
    .describe("AUTO = hug contents along primary axis"),
  counterAxisSizingMode: z
    .enum(["FIXED", "AUTO"])
    .optional()
    .describe("AUTO = hug contents along counter axis"),
  layoutWrap: z
    .enum(["NO_WRAP", "WRAP"])
    .optional()
    .describe("Allow children to wrap onto multiple rows/columns"),
  fileKey: fileKeyField,
});

export const propTools: ToolDef[] = [
  defineTool({
    name: "set_text_content",
    description:
      "Update the contents of a text node. Works on TEXT nodes plus FigJam STICKY and SHAPE_WITH_TEXT nodes (their text sublayer). The plugin loads the node's fonts before applying the new text. Accepts either text or characters. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: setTextContentShape.shape,
    validate: setTextContentInput,
    wire: ({ nodeId, text, fileKey: _fileKey }) => ({
      nodeIds: [nodeId as string],
      params: { text },
    }),
  }),
  defineTool({
    name: "set_text_properties",
    description:
      "Patch common text properties such as font family/style, size, line height, letter spacing, and fill color, plus alignment, auto-resize, and bounds on TEXT nodes. Also targets FigJam STICKY and SHAPE_WITH_TEXT text sublayers (alignment/auto-resize are TEXT-only). When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: setTextPropertiesShape.shape,
    validate: setTextPropertiesInput,
    wire: ({ nodeId, fileKey: _fileKey, ...params }) => ({
      nodeIds: [nodeId as string],
      params,
    }),
  }),
  defineTool({
    name: "set_node_properties",
    description:
      "Patch common node properties such as name, position, size, visibility, opacity, and corner radius. Accepts either a single nodeId or a nodeIds array to apply the same changes to multiple nodes in one call. Only supported properties for the target node type may be changed. Use set_solid_fill or set_gradient_fill to change paints. Works in both Figma and FigJam. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: setNodePropertiesShape.shape,
    validate: setNodePropertiesInput,
    wire: ({ nodeId, nodeIds, fileKey: _fileKey, ...params }) => ({
      nodeIds:
        (nodeIds as string[] | undefined) ?? (nodeId !== undefined ? [nodeId as string] : []),
      params,
    }),
  }),
  defineTool({
    name: "set_node_constraints",
    description:
      "Set native Figma horizontal and/or vertical constraints on layers inside frames, components, or instances. Values: MIN, MAX, CENTER, STRETCH, SCALE. Rejects incompatible Auto Layout children (unless absolute positioned) and FigJam nodes. Accepts nodeId or nodeIds, preserves the unspecified axis, and returns previous and applied constraints.",
    effect: "write",
    shape: setNodeConstraintsShape.shape,
    validate: setNodeConstraintsInput,
    wire: ({ nodeId, nodeIds, fileKey: _fileKey, ...params }) => ({
      nodeIds:
        (nodeIds as string[] | undefined) ?? (nodeId !== undefined ? [nodeId as string] : []),
      params,
    }),
  }),
  defineTool({
    name: "set_auto_layout",
    description:
      "Configure auto-layout on a frame: direction, gap, padding, alignment, sizing modes, wrap. Set layoutMode='NONE' to disable auto-layout on the frame. Not supported on SECTION nodes (Figma's API has no section auto-layout).",
    effect: "write",
    shape: setAutoLayoutInput.shape,
    validate: setAutoLayoutInput.refine(
      (value) =>
        value.layoutMode !== undefined ||
        value.itemSpacing !== undefined ||
        value.counterAxisSpacing !== undefined ||
        value.paddingTop !== undefined ||
        value.paddingRight !== undefined ||
        value.paddingBottom !== undefined ||
        value.paddingLeft !== undefined ||
        value.primaryAxisAlignItems !== undefined ||
        value.counterAxisAlignItems !== undefined ||
        value.primaryAxisSizingMode !== undefined ||
        value.counterAxisSizingMode !== undefined ||
        value.layoutWrap !== undefined,
      "At least one auto-layout property must be provided"
    ),
    wire: ({ nodeId, fileKey: _fileKey, ...params }) => ({
      nodeIds: [nodeId as string],
      params,
    }),
  }),
];
