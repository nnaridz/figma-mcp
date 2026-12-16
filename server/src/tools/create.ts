import { z } from "zod";
import {
  getWorkspaceRoot,
  loadImageSourceAsBase64,
  loadLayersJson,
  loadSvgSource,
} from "../io/files.js";
import { defineTool } from "./def.js";
import type { ToolDef } from "./def.js";
import {
  createFigmaNodeIdSchema,
  createHexColorSchema,
  figJamShapeType,
  fileKeyField,
  imageScaleMode,
  shapeType,
  textAlignHorizontal,
  textAutoResize,
} from "./primitives.js";

const createPageInput = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Optional page name (defaults to Figma's 'Page N')"),
  setAsCurrent: z
    .boolean()
    .optional()
    .describe("When true, switch the editor to the new page after creating it (default false)"),
  fileKey: fileKeyField,
});

const createFrameInput = z.object({
  name: z.string().optional().describe("Optional frame name"),
  parentId: createFigmaNodeIdSchema()
    .optional()
    .describe("Optional parent node ID to append the frame into"),
  x: z.number().optional().describe("Optional x position"),
  y: z.number().optional().describe("Optional y position"),
  width: z.number().positive().optional().describe("Frame width"),
  height: z.number().positive().optional().describe("Frame height"),
  fillHex: createHexColorSchema().optional().describe("Optional solid fill color as hex"),
  fillOpacity: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe("Optional solid fill opacity from 0 to 1"),
  fileKey: fileKeyField,
});

const createSectionShape = z.object({
  name: z.string().optional().describe("Optional section name"),
  parentId: createFigmaNodeIdSchema()
    .optional()
    .describe("Optional parent node ID to append the section into"),
  x: z.number().optional().describe("Optional x position"),
  y: z.number().optional().describe("Optional y position"),
  width: z.number().positive().optional().describe("Section width (default 100)"),
  height: z.number().positive().optional().describe("Section height (default 100)"),
  fillHex: createHexColorSchema().optional().describe("Optional solid fill color as hex"),
  fillOpacity: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe("Optional solid fill opacity from 0 to 1"),
  sectionContentsHidden: z
    .boolean()
    .optional()
    .describe("Whether the section's contents are marked as hidden"),
  fileKey: fileKeyField,
});

const createSectionInput = createSectionShape.refine(
  (value) => value.fillOpacity === undefined || value.fillHex !== undefined,
  "fillHex is required when fillOpacity is provided"
);

const createTextShape = z.object({
  name: z.string().optional().describe("Optional text node name"),
  parentId: createFigmaNodeIdSchema()
    .optional()
    .describe("Optional parent node ID to append the text into"),
  characters: z.string().optional().describe("Initial text content"),
  fontFamily: z.string().optional().describe("Font family, defaults to Inter"),
  fontStyle: z.string().optional().describe("Font style, defaults to Regular"),
  fontSize: z.number().positive().optional().describe("Optional font size"),
  textAlignHorizontal: textAlignHorizontal.optional().describe("Optional horizontal alignment"),
  textAutoResize: textAutoResize.optional().describe("Optional text auto-resize mode"),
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

const createTextInput = createTextShape.refine(
  (value) => value.fillOpacity === undefined || value.fillHex !== undefined,
  "fillHex is required when fillOpacity is provided"
);

const createShapeShape = z.object({
  shapeType: shapeType.describe("Shape type to create"),
  name: z.string().optional().describe("Optional shape name"),
  parentId: createFigmaNodeIdSchema()
    .optional()
    .describe("Optional parent node ID to append the shape into"),
  x: z.number().optional().describe("Optional x position"),
  y: z.number().optional().describe("Optional y position"),
  width: z.number().positive().optional().describe("Optional width"),
  height: z.number().positive().optional().describe("Optional height"),
  rotation: z.number().optional().describe("Optional rotation in degrees"),
  cornerRadius: z
    .number()
    .min(0)
    .optional()
    .describe("Optional corner radius for supported shapes"),
  fillHex: createHexColorSchema().optional().describe("Optional fill color as hex"),
  fillOpacity: z.number().min(0).max(1).optional().describe("Optional fill opacity from 0 to 1"),
  strokeHex: createHexColorSchema().optional().describe("Optional stroke color as hex"),
  strokeOpacity: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe("Optional stroke opacity from 0 to 1"),
  strokeWeight: z.number().positive().optional().describe("Optional stroke weight"),
  fileKey: fileKeyField,
});

const createShapeInput = createShapeShape
  .refine(
    (value) => value.fillOpacity === undefined || value.fillHex !== undefined,
    "fillHex is required when fillOpacity is provided"
  )
  .refine(
    (value) => value.strokeOpacity === undefined || value.strokeHex !== undefined,
    "strokeHex is required when strokeOpacity is provided"
  )
  .refine(
    (value) => value.shapeType !== "LINE" || value.fillHex === undefined,
    "LINE shapes do not support fillHex — use strokeHex instead"
  )
  .refine(
    (value) => value.shapeType !== "LINE" || value.strokeHex !== undefined,
    "LINE shapes require strokeHex (lines have no fill and would be invisible otherwise)"
  );

const createShapeWithTextShape = z.object({
  shapeType: figJamShapeType.optional().describe("FigJam shape type (default ROUNDED_RECTANGLE)"),
  name: z.string().optional().describe("Optional shape name"),
  parentId: createFigmaNodeIdSchema()
    .optional()
    .describe("Optional parent node ID to append the shape into"),
  characters: z.string().optional().describe("Text content rendered inside the shape"),
  fontFamily: z.string().optional().describe("Font family, defaults to Inter"),
  fontStyle: z.string().optional().describe("Font style, defaults to Regular"),
  fontSize: z.number().positive().optional().describe("Optional font size"),
  x: z.number().optional().describe("Optional x position"),
  y: z.number().optional().describe("Optional y position"),
  width: z.number().positive().optional().describe("Optional width"),
  height: z.number().positive().optional().describe("Optional height"),
  rotation: z.number().optional().describe("Optional rotation in degrees"),
  fillHex: createHexColorSchema().optional().describe("Optional fill color as hex"),
  fillOpacity: z.number().min(0).max(1).optional().describe("Optional fill opacity from 0 to 1"),
  strokeHex: createHexColorSchema().optional().describe("Optional stroke color as hex"),
  strokeOpacity: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe("Optional stroke opacity from 0 to 1"),
  strokeWeight: z.number().positive().optional().describe("Optional stroke weight"),
  textFillHex: createHexColorSchema().optional().describe("Optional text label fill color as hex"),
  textFillOpacity: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe("Optional text label fill opacity from 0 to 1"),
  fileKey: fileKeyField,
});

const createShapeWithTextInput = createShapeWithTextShape
  .refine(
    (value) => value.fillOpacity === undefined || value.fillHex !== undefined,
    "fillHex is required when fillOpacity is provided"
  )
  .refine(
    (value) => value.strokeOpacity === undefined || value.strokeHex !== undefined,
    "strokeHex is required when strokeOpacity is provided"
  )
  .refine(
    (value) => value.textFillOpacity === undefined || value.textFillHex !== undefined,
    "textFillHex is required when textFillOpacity is provided"
  );

const createImageInput = z.object({
  source: z
    .string()
    .min(1)
    .describe(
      "Image source. Accepts a local file path (absolute or relative to the MCP server cwd), an http/https URL, or a data URI."
    ),
  name: z.string().optional().describe("Optional image node name"),
  parentId: createFigmaNodeIdSchema()
    .optional()
    .describe("Optional parent node ID to append the image into"),
  x: z.number().optional().describe("Optional x position"),
  y: z.number().optional().describe("Optional y position"),
  width: z.number().positive().optional().describe("Optional width"),
  height: z.number().positive().optional().describe("Optional height"),
  cornerRadius: z.number().min(0).optional().describe("Optional corner radius"),
  scaleMode: imageScaleMode
    .optional()
    .describe("How the image should fit its bounds: FILL (default) or FIT"),
  fileKey: fileKeyField,
});

const createSvgInput = z.object({
  source: z
    .string()
    .min(1)
    .describe(
      "SVG source. Accepts raw <svg> markup or a local SVG file path inside the MCP server working directory."
    ),
  name: z.string().optional().describe("Optional SVG node name"),
  parentId: createFigmaNodeIdSchema()
    .optional()
    .describe("Optional parent node ID to append the editable SVG into"),
  x: z.number().optional().describe("Optional x position"),
  y: z.number().optional().describe("Optional y position"),
  width: z.number().positive().optional().describe("Optional width"),
  height: z.number().positive().optional().describe("Optional height"),
  fileKey: fileKeyField,
});

const importHtmlLayersInput = z.object({
  source: z
    .string()
    .min(1)
    .describe(
      "Path to a JSON file containing an html-figma htmlToFigma() layer tree, relative to the MCP server cwd (absolute paths must stay inside it)."
    ),
  name: z
    .string()
    .optional()
    .describe("Optional name for the wrapper frame (default: 'imported layers')"),
  parentId: createFigmaNodeIdSchema()
    .optional()
    .describe(
      "Optional parent node ID (frame/section) to append the wrapper frame into. x/y become relative to that parent."
    ),
  x: z.number().optional().describe("Optional x position of the wrapper frame"),
  y: z.number().optional().describe("Optional y position of the wrapper frame"),
  fileKey: fileKeyField,
});

const createStickyShape = z.object({
  name: z.string().optional().describe("Optional sticky note name"),
  parentId: createFigmaNodeIdSchema()
    .optional()
    .describe("Optional parent node ID to append the sticky into"),
  characters: z.string().optional().describe("Initial text content for the sticky note"),
  x: z.number().optional().describe("Optional x position"),
  y: z.number().optional().describe("Optional y position"),
  isWideWidth: z
    .boolean()
    .optional()
    .describe("Set to true for the wide sticky shape (default false)"),
  fileKey: fileKeyField,
});

const connectorAnchor = z
  .enum(["top", "bottom", "left", "right", "auto"])
  .describe("Attachment side of a connector endpoint on its node");

const createConnectorBase = z.object({
  name: z.string().optional().describe("Optional connector name"),
  parentId: createFigmaNodeIdSchema()
    .optional()
    .describe("Optional parent node ID to append the connector into"),
  startNodeId: createFigmaNodeIdSchema()
    .optional()
    .describe("Node ID to connect from (start point)"),
  endNodeId: createFigmaNodeIdSchema().optional().describe("Node ID to connect to (end point)"),
  startX: z.number().optional().describe("Start X position (used if startNodeId not provided)"),
  startY: z.number().optional().describe("Start Y position (used if startNodeId not provided)"),
  endX: z.number().optional().describe("End X position (used if endNodeId not provided)"),
  endY: z.number().optional().describe("End Y position (used if endNodeId not provided)"),
  startAnchor: connectorAnchor
    .optional()
    .describe("Attachment side on the start node (requires startNodeId; default auto)"),
  endAnchor: connectorAnchor
    .optional()
    .describe("Attachment side on the end node (requires endNodeId; default auto)"),
  strokeWeight: z.number().positive().optional().describe("Optional connector stroke weight"),
  strokeHex: createHexColorSchema().optional().describe("Optional connector stroke color as hex"),
  fileKey: fileKeyField,
});

const createConnectorInput = createConnectorBase
  .refine(
    (v) =>
      typeof v.startNodeId === "string" ||
      (typeof v.startX === "number" && typeof v.startY === "number"),
    "Either startNodeId or both startX and startY are required"
  )
  .refine(
    (v) =>
      typeof v.endNodeId === "string" || (typeof v.endX === "number" && typeof v.endY === "number"),
    "Either endNodeId or both endX and endY are required"
  )
  .refine(
    (v) => v.startAnchor === undefined || typeof v.startNodeId === "string",
    "startAnchor requires startNodeId"
  )
  .refine(
    (v) => v.endAnchor === undefined || typeof v.endNodeId === "string",
    "endAnchor requires endNodeId"
  );

/**
 * Replaces `source` with the content the plugin expects. Runs before `wire` on
 * whichever server received the call, so a follower forwards what a leader would.
 */
const resolveSource = async (
  input: Record<string, unknown>,
  field: "imageBase64" | "svgText" | "layers",
  load: (source: string, workspaceRoot: string) => Promise<unknown>
): Promise<Record<string, unknown>> => {
  const { source, ...rest } = input;
  // Every prepare-bearing shape declares source; the wire input is untyped.
  if (typeof source !== "string") throw new Error("source must be a string");
  return { ...rest, [field]: await load(source, getWorkspaceRoot()) };
};

export const createTools: ToolDef[] = [
  defineTool({
    name: "create_page",
    description:
      "Create a new page in the Figma document, optionally naming it and switching the editor to it. Returns the new page's ID, which can be passed as parentId to create_frame / create_text / create_shape / create_image to author content on that page. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: createPageInput.shape,
    wire: ({ fileKey: _fileKey, ...params }) => ({ params }),
  }),
  defineTool({
    name: "create_frame",
    description:
      "Create a new frame, optionally inside a specified parent. You can set name, size, position, and a solid fill. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: createFrameInput.shape,
    validate: createFrameInput.refine(
      (value) => value.fillOpacity === undefined || value.fillHex !== undefined,
      "fillHex is required when fillOpacity is provided"
    ),
    wire: ({ fileKey: _fileKey, ...params }) => ({ params }),
  }),
  defineTool({
    name: "create_section",
    description:
      "Create a new section — a named container with its own background, resizable independently of its contents. Works in Figma and FigJam. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: createSectionShape.shape,
    validate: createSectionInput,
    wire: ({ fileKey: _fileKey, ...params }) => ({ params }),
  }),
  defineTool({
    name: "create_text",
    description:
      "Create a new text node, optionally inside a specified parent. You can set its content, font, size, alignment, color, position, and bounds. Works in both Figma and FigJam. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: createTextShape.shape,
    validate: createTextInput,
    wire: ({ fileKey: _fileKey, ...params }) => ({ params }),
  }),
  defineTool({
    name: "create_shape",
    description:
      "Create a rectangle, ellipse, or line, optionally inside a specified parent. You can set its size, position, rotation, fill, and stroke. Works in both Figma and FigJam. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: createShapeShape.shape,
    validate: createShapeInput,
    wire: ({ fileKey: _fileKey, ...params }) => ({ params }),
  }),
  defineTool({
    name: "create_shape_with_text",
    description:
      "Create a FigJam shape that carries its own text label (SHAPE_WITH_TEXT), e.g. ROUNDED_RECTANGLE, DIAMOND, or ENG_DATABASE. You can set its shape type, text (and text fill via textFillHex), fill, stroke, position, and size. Only available in FigJam. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: createShapeWithTextShape.shape,
    validate: createShapeWithTextInput,
    wire: ({ fileKey: _fileKey, ...params }) => ({ params }),
  }),
  defineTool({
    name: "create_image",
    description:
      "Create an image-backed rectangle from a local file path, remote URL, or data URI. You can set its parent, position, size, corner radius, and fit mode. Works in both Figma and FigJam. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: createImageInput.shape,
    prepare: (input) => resolveSource(input, "imageBase64", loadImageSourceAsBase64),
    wire: ({ fileKey: _fileKey, ...params }) => ({ params }),
  }),
  defineTool({
    name: "create_svg",
    description:
      "Insert raw SVG markup or a workspace-local SVG file as editable Figma vector layers using figma.createNodeFromSvg. You can set its parent, position, size, and semantic name. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: createSvgInput.shape,
    prepare: (input) => resolveSource(input, "svgText", loadSvgSource),
    wire: ({ fileKey: _fileKey, ...params }) => ({ params }),
  }),
  defineTool({
    name: "import_html_layers",
    description:
      "Import a DOM serialization (JSON produced by html-figma's browser htmlToFigma()) as editable Figma layers inside a new wrapper frame — frames, text, rectangles, and SVG vectors in one call. Source must be a JSON file path inside the MCP server working directory. Optionally append the wrapper into an existing frame/section via parentId. Requires the plugin to be open in the design editor. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: importHtmlLayersInput.shape,
    prepare: (input) => resolveSource(input, "layers", loadLayersJson),
    wire: ({ fileKey: _fileKey, ...params }) => ({ params }),
  }),
  defineTool({
    name: "create_sticky",
    description:
      "Create a new sticky note in FigJam. You can set its text content, position, and whether it uses the wide shape (isWideWidth). Only available in FigJam. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: createStickyShape.shape,
    wire: ({ fileKey: _fileKey, ...params }) => ({ params }),
  }),
  defineTool({
    name: "create_connector",
    description:
      "Create a connector between two nodes in FigJam. You can specify start/end node IDs or absolute positions, plus the attachment side on each node (startAnchor/endAnchor: top, bottom, left, right, auto). Only available in FigJam. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: createConnectorBase.shape,
    validate: createConnectorInput,
    wire: ({ fileKey: _fileKey, ...params }) => ({ params }),
  }),
];
