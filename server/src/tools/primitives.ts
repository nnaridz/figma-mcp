import { z } from "zod";
import type {
  Action,
  ShapeWithTextNode,
  Trigger,
} from "@figma/plugin-typings/plugin-api-standalone.js";

/**
 * Input-schema vocabulary shared by more than one tool.
 *
 * A field defined here changes for its own reason (a new colour form, a new
 * blend mode). A field used by a single tool lives in that tool's file.
 */

export const MAX_SVG_BYTES = 2 * 1024 * 1024;

/**
 * Figma node IDs:
 *   - top-level node:        "4029:12345"
 *   - child inside INSTANCE: "I12740:17806;12740:17793" (and deeper, semicolon-separated)
 *
 * Both forms are valid for figma.getNodeById and are returned as-is by the plugin
 * from get_selection / get_design_context.
 */

/**
 * Creates a Zod schema that validates a Figma node ID string.
 * @returns A Zod string schema for node IDs.
 */
export const createFigmaNodeIdSchema = () =>
  z
    .string()
    .regex(
      /^(\d+:\d+|I\d+:\d+(;\d+:\d+)+)$/,
      "Node ID must use colon format, e.g. '4029:12345', or instance-child format 'I12740:17806;12740:17793'"
    );

/**
 * Creates a Zod schema that validates a screenshot export format.
 * @returns A Zod enum schema for export formats.
 */
export const createExportFormatSchema = () => z.enum(["PNG", "SVG", "JPG", "PDF"]);

/**
 * Creates a Zod schema that validates a CSS-style hex color string.
 * @returns A Zod string schema for hex colors.
 */
export const createHexColorSchema = () =>
  z
    .string()
    .regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, "Color must be a hex value like '#FFAA00'");

export const textAlignHorizontal = z.enum(["LEFT", "CENTER", "RIGHT", "JUSTIFIED"]);
export const textAlignVertical = z.enum(["TOP", "CENTER", "BOTTOM"]);
export const textAutoResize = z.enum(["NONE", "WIDTH_AND_HEIGHT", "HEIGHT", "TRUNCATE"]);
export const shapeType = z.enum(["RECTANGLE", "ELLIPSE", "LINE"]);

type FigJamShapeType = ShapeWithTextNode["shapeType"];

export const FIGJAM_SHAPE_TYPES = [
  "SQUARE",
  "ELLIPSE",
  "ROUNDED_RECTANGLE",
  "DIAMOND",
  "TRIANGLE_UP",
  "TRIANGLE_DOWN",
  "PARALLELOGRAM_RIGHT",
  "PARALLELOGRAM_LEFT",
  "ENG_DATABASE",
  "ENG_QUEUE",
  "ENG_FILE",
  "ENG_FOLDER",
  "TRAPEZOID",
  "PREDEFINED_PROCESS",
  "SHIELD",
  "DOCUMENT_SINGLE",
  "DOCUMENT_MULTIPLE",
  "MANUAL_INPUT",
  "HEXAGON",
  "CHEVRON",
  "PENTAGON",
  "OCTAGON",
  "STAR",
  "PLUS",
  "ARROW_LEFT",
  "ARROW_RIGHT",
  "SUMMING_JUNCTION",
  "OR",
  "SPEECH_BUBBLE",
  "INTERNAL_STORAGE",
] as const satisfies readonly FigJamShapeType[];

/* Type gymnastics to ensure all shape types are listed on transpile time */
type UnlistedShapeType = Exclude<FigJamShapeType, (typeof FIGJAM_SHAPE_TYPES)[number]>;
export const allShapeTypesListed: [UnlistedShapeType] extends [never] ? true : UnlistedShapeType =
  true;

export const figJamShapeType = z.enum(FIGJAM_SHAPE_TYPES);
export const imageScaleMode = z.enum(["FILL", "FIT"]);

export const fileKeyField = z
  .string()
  .optional()
  .describe(
    "The fileKey of the Figma file to query. Required when multiple files are connected. Use list_files to see connected files."
  );

export const gradientStop = z.object({
  position: z
    .number()
    .min(0)
    .max(1)
    .describe("Stop position from 0 (start of gradient) to 1 (end)"),
  hex: createHexColorSchema().describe("Stop color as hex"),
  opacity: z.number().min(0).max(1).optional().describe("Optional per-stop alpha (default 1)"),
});

export const gradientTransform = z
  .array(z.array(z.number()).length(3))
  .length(2)
  .describe(
    "2x3 affine matrix [[a,b,tx],[c,d,ty]] mapping the unit gradient onto the shape (Figma's gradientTransform). Defaults to identity (horizontal left→right)."
  );

/** Figma's native constraint values (UI: Left/Top=MIN, Right/Bottom=MAX, Left & Right/Top & Bottom=STRETCH). */
export const nodeConstraint = z.enum(["MIN", "MAX", "CENTER", "STRETCH", "SCALE"]);

export const solidFillTarget = z
  .enum(["fill", "stroke"])
  .optional()
  .describe("Apply to fills or strokes (default fill)");

export const blendMode = z.enum([
  "PASS_THROUGH",
  "NORMAL",
  "DARKEN",
  "MULTIPLY",
  "LINEAR_BURN",
  "COLOR_BURN",
  "LIGHTEN",
  "SCREEN",
  "LINEAR_DODGE",
  "COLOR_DODGE",
  "OVERLAY",
  "SOFT_LIGHT",
  "HARD_LIGHT",
  "DIFFERENCE",
  "EXCLUSION",
  "HUE",
  "SATURATION",
  "COLOR",
  "LUMINOSITY",
]);

export const shadowEffect = z.object({
  type: z.enum(["DROP_SHADOW", "INNER_SHADOW"]),
  color: createHexColorSchema().describe("Shadow color as hex"),
  opacity: z.number().min(0).max(1).optional().describe("Shadow alpha 0..1 (default 1)"),
  offset: z
    .object({
      x: z.number(),
      y: z.number(),
    })
    .describe("Shadow offset in pixels"),
  radius: z.number().min(0).describe("Blur radius (>= 0)"),
  spread: z
    .number()
    .optional()
    .describe(
      "Expand/contract distance (default 0). Only honored on rects/ellipses, or on frames/components/instances with visible fills and clipsContent."
    ),
  blendMode: blendMode.optional().describe("Default NORMAL"),
  visible: z.boolean().optional().describe("Default true"),
});

export const blurEffect = z.object({
  type: z.enum(["LAYER_BLUR", "BACKGROUND_BLUR"]),
  radius: z.number().min(0).describe("Blur radius (>= 0)"),
  visible: z.boolean().optional().describe("Default true"),
});

export const effectInput = z.object({
  type: z
    .enum(["DROP_SHADOW", "INNER_SHADOW", "LAYER_BLUR", "BACKGROUND_BLUR"])
    .describe("Effect type"),
  color: createHexColorSchema().optional().describe("Required for shadow effects"),
  opacity: z.number().min(0).max(1).optional().describe("Shadow alpha 0..1 (default 1)"),
  offset: z
    .object({
      x: z.number(),
      y: z.number(),
    })
    .optional()
    .describe("Required for shadow effects"),
  radius: z.number().min(0).optional().describe("Required blur radius"),
  spread: z
    .number()
    .optional()
    .describe(
      "Expand/contract distance (default 0). Only honored on rects/ellipses, or on frames/components/instances with visible fills and clipsContent."
    ),
  blendMode: blendMode.optional().describe("Default NORMAL"),
  visible: z.boolean().optional().describe("Default true"),
});

export const effectRuntimeSchema = z.discriminatedUnion("type", [shadowEffect, blurEffect]);

export const REACTION_TRIGGER_TYPES = [
  "ON_CLICK",
  "ON_HOVER",
  "ON_PRESS",
  "ON_DRAG",
  "AFTER_TIMEOUT",
  "MOUSE_UP",
  "MOUSE_DOWN",
  "MOUSE_ENTER",
  "MOUSE_LEAVE",
  "ON_KEY_DOWN",
  "ON_MEDIA_HIT",
  "ON_MEDIA_END",
] as const satisfies readonly Trigger["type"][];

export const REACTION_ACTION_TYPES = [
  "BACK",
  "CLOSE",
  "URL",
  "UPDATE_MEDIA_RUNTIME",
  "SET_VARIABLE",
  "SET_VARIABLE_MODE",
  "CONDITIONAL",
  "NODE",
] as const satisfies readonly Action["type"][];

/**
 * Only the discriminating `type` fields are checked here. Figma validates the
 * rest of each trigger/action (destinations, transitions, ...) in
 * setReactionsAsync and reports what is wrong.
 */
export const reactionInput = z.object({
  trigger: z
    .object({ type: z.enum(REACTION_TRIGGER_TYPES) })
    .passthrough()
    .nullable()
    .describe(
      "What starts the interaction, e.g. { type: 'ON_CLICK' } or { type: 'AFTER_TIMEOUT', timeout: 0.8 } (seconds)."
    ),
  actions: z
    .array(z.object({ type: z.enum(REACTION_ACTION_TYPES) }).passthrough())
    .min(1)
    .describe(
      "Actions to run, e.g. [{ type: 'NODE', destinationId: '12:34', navigation: 'NAVIGATE', transition: null }] or [{ type: 'BACK' }]."
    ),
});
