import { z } from "zod";
import { defineTool } from "./def.js";
import type { ToolDef } from "./def.js";
import { createFigmaNodeIdSchema, fileKeyField } from "./primitives.js";

export const motionTools: ToolDef[] = [
  defineTool({
    name: "get_motion_styles",
    description:
      "List all available animation presets in Figma (Motion API beta). When multiple files are connected, specify fileKey.",
    effect: "read",
    shape: {
      fileKey: fileKeyField,
    },
    wire: () => ({}),
  }),
  defineTool({
    name: "get_node_motion",
    description:
      "Read a node's current animationStyles, animations, manualKeyframeTracks, and timelines (Motion API beta). When multiple files are connected, specify fileKey.",
    effect: "read",
    shape: {
      nodeId: createFigmaNodeIdSchema().describe("The node ID to fetch motion properties for"),
      fileKey: fileKeyField,
    },
    wire: ({ nodeId, fileKey: _fileKey }) => ({
      nodeIds: [nodeId as string],
    }),
  }),
  defineTool({
    name: "apply_animation_style",
    description:
      "Apply a preset animation style to a node (Motion API beta). When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: {
      nodeId: createFigmaNodeIdSchema().describe("The node ID to apply the style to"),
      styleId: z.string().describe("The ID of the animation style to apply"),
      animationStyleData: z
        .record(z.unknown())
        .optional()
        .describe(
          "Optional values used to configure the applied animation style (e.g. duration, timelineOffset, axis, direction)"
        ),
      fileKey: fileKeyField,
    },
    wire: ({ nodeId, fileKey: _fileKey, ...params }) => ({
      nodeIds: [nodeId as string],
      params,
    }),
  }),
  defineTool({
    name: "remove_animation_style",
    description:
      "Remove an applied animation style from a node (Motion API beta). If no animationStyleId is provided, removes all styles. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: {
      nodeId: createFigmaNodeIdSchema().describe("The node ID to remove the style from"),
      animationStyleId: z
        .string()
        .optional()
        .describe(
          "The ID of the animation style to remove. If omitted, all animation styles are removed."
        ),
      fileKey: fileKeyField,
    },
    wire: ({ nodeId, fileKey: _fileKey, ...params }) => ({
      nodeIds: [nodeId as string],
      params,
    }),
  }),
  defineTool({
    name: "apply_manual_keyframe_track",
    description:
      "Applies or replaces the manual Motion keyframe track for a property, paint, or effect field on a node. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: {
      nodeId: createFigmaNodeIdSchema().describe("The node ID to apply the track to"),
      field: z
        .record(z.unknown())
        .describe(
          "The property, paint, or effect field to animate. Example: { type: 'PROPERTY', name: 'TRANSLATION_X' }"
        ),
      track: z
        .record(z.unknown())
        .describe("The manual keyframe track to write. Contains keyframes, baseValue, etc."),
      fileKey: fileKeyField,
    },
    wire: ({ nodeId, fileKey: _fileKey, ...params }) => ({
      nodeIds: [nodeId as string],
      params,
    }),
  }),
  defineTool({
    name: "remove_manual_keyframe_track",
    description:
      "Removes the manual Motion keyframe track for a property, paint, or effect field on a node. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: {
      nodeId: createFigmaNodeIdSchema().describe("The node ID to remove the track from"),
      field: z
        .record(z.unknown())
        .describe(
          "The property, paint, or effect field to remove. Example: { type: 'PROPERTY', name: 'TRANSLATION_X' }"
        ),
      fileKey: fileKeyField,
    },
    wire: ({ nodeId, fileKey: _fileKey, ...params }) => ({
      nodeIds: [nodeId as string],
      params,
    }),
  }),
  defineTool({
    name: "set_timeline_duration",
    description:
      "Sets the duration (in seconds) for a timeline. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: {
      nodeId: createFigmaNodeIdSchema().describe(
        "The node ID whose timeline duration will be changed"
      ),
      timelineId: z.string().describe("A timeline id read from the node's timelines array"),
      duration: z
        .number()
        .positive()
        .describe("The new timeline duration in seconds (must be greater than zero)"),
      fileKey: fileKeyField,
    },
    wire: ({ nodeId, fileKey: _fileKey, ...params }) => ({
      nodeIds: [nodeId as string],
      params,
    }),
  }),
];
