import { z } from "zod";
import { defineTool } from "./def.js";
import type { ToolDef } from "./def.js";
import { createFigmaNodeIdSchema, fileKeyField } from "./primitives.js";

const fitToContentInput = z.object({
  nodeId: createFigmaNodeIdSchema().describe(
    "Section node ID to resize around its children (SECTION nodes only)"
  ),
  padding: z
    .number()
    .min(0)
    .optional()
    .describe("Whitespace to leave around the content bounding box (default 0)"),
  fileKey: fileKeyField,
});

const distributeInput = z.object({
  nodeIds: z
    .array(createFigmaNodeIdSchema())
    .min(3)
    .describe("List of node IDs to distribute (at least 3)"),
  fileKey: fileKeyField,
});

const alignToGridInput = z.object({
  nodeIds: z.array(createFigmaNodeIdSchema()).min(1).describe("List of node IDs to align"),
  gridSize: z.number().positive().describe("Grid spacing to snap positions to"),
  fileKey: fileKeyField,
});

/** Both directions move one node against a reference node; only the edge differs. */
const placeRelativeInput = z.object({
  nodeId: createFigmaNodeIdSchema().describe("Node to move"),
  relativeToId: createFigmaNodeIdSchema().describe("Reference node to place against"),
  gap: z.number().min(0).optional().describe("Gap between the two nodes' edges (default 0)"),
  align: z
    .enum(["start", "center"])
    .optional()
    .describe("Alignment of the moved node against the reference edge (default start)"),
  fileKey: fileKeyField,
});

const duplicateWithOffsetInput = z.object({
  nodeIds: z.array(createFigmaNodeIdSchema()).min(1).describe("List of node IDs to duplicate"),
  offsetX: z.number().describe("Horizontal offset applied to each duplicate"),
  offsetY: z.number().describe("Vertical offset applied to each duplicate"),
  fileKey: fileKeyField,
});

const groupNodesInput = z.object({
  nodeIds: z
    .array(createFigmaNodeIdSchema())
    .min(1)
    .describe("Node IDs to group. Must share a common parent."),
  parentId: createFigmaNodeIdSchema()
    .optional()
    .describe(
      "Optional explicit parent for the new group. Defaults to the shared parent of the input nodes."
    ),
  name: z.string().optional().describe("Optional name for the new group"),
  fileKey: fileKeyField,
});

const ungroupNodeInput = z.object({
  nodeId: createFigmaNodeIdSchema().describe(
    "Group or frame to ungroup. Children move up to its parent and the wrapper is removed."
  ),
  fileKey: fileKeyField,
});

const setSelectionInput = z.object({
  nodeIds: z
    .array(createFigmaNodeIdSchema())
    .describe("Node IDs to select. Pass [] to clear the selection."),
  fileKey: fileKeyField,
});

const scrollAndZoomIntoViewInput = z.object({
  nodeIds: z.array(createFigmaNodeIdSchema()).min(1).describe("Node IDs to frame in the viewport"),
  fileKey: fileKeyField,
});

export const arrangeTools: ToolDef[] = [
  defineTool({
    name: "duplicate_nodes",
    description:
      "Duplicate one or more nodes in place. The duplicates remain under the same parent as the originals. Works in both Figma and FigJam. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: {
      nodeIds: z.array(createFigmaNodeIdSchema()).min(1).describe("List of node IDs to duplicate"),
      fileKey: fileKeyField,
    },
    wire: ({ nodeIds, fileKey: _fileKey }) => ({ nodeIds: nodeIds as string[] | undefined }),
  }),
  defineTool({
    name: "duplicate_with_offset",
    description:
      "Duplicate nodes and move each duplicate by a fixed offset in one call. Returns the mapping from source node IDs to duplicate node IDs. Works in both Figma and FigJam. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: duplicateWithOffsetInput.shape,
    wire: ({ nodeIds, offsetX, offsetY, fileKey: _fileKey }) => ({
      nodeIds: nodeIds as string[] | undefined,
      params: { offsetX, offsetY },
    }),
  }),
  defineTool({
    name: "fit_to_content",
    description:
      "Resize a SECTION so it tightly wraps its children with optional padding: children are shifted so their bounding box starts at the padding, then the section is resized to bbox + 2×padding. SECTION nodes only — Figma's API has no equivalent for other containers. Works in Figma and FigJam. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: fitToContentInput.shape,
    wire: ({ nodeId, padding, fileKey: _fileKey }) => ({
      nodeIds: [nodeId as string],
      params: typeof padding === "number" ? { padding } : {},
    }),
  }),
  defineTool({
    name: "distribute_horizontally",
    description:
      "Space three or more nodes with equal horizontal gaps, keeping the leftmost and rightmost nodes fixed. Works in both Figma and FigJam. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: distributeInput.shape,
    wire: ({ nodeIds, fileKey: _fileKey }) => ({ nodeIds: nodeIds as string[] | undefined }),
  }),
  defineTool({
    name: "distribute_vertically",
    description:
      "Space three or more nodes with equal vertical gaps, keeping the topmost and bottommost nodes fixed. Works in both Figma and FigJam. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: distributeInput.shape,
    wire: ({ nodeIds, fileKey: _fileKey }) => ({ nodeIds: nodeIds as string[] | undefined }),
  }),
  defineTool({
    name: "align_to_grid",
    description:
      "Snap each node's x/y position to a grid of the given size. Works in both Figma and FigJam. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: alignToGridInput.shape,
    wire: ({ nodeIds, gridSize, fileKey: _fileKey }) => ({
      nodeIds: nodeIds as string[] | undefined,
      params: { gridSize },
    }),
  }),
  defineTool({
    name: "place_below",
    description:
      "Move a node directly below a reference node with an optional gap and start/center alignment across the reference's width. Works in both Figma and FigJam. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: placeRelativeInput.shape,
    // Unset gap/align are omitted so the plugin applies its own defaults.
    wire: ({ nodeId, relativeToId, gap, align, fileKey: _fileKey }) => {
      const params: Record<string, unknown> = { relativeToId };
      if (gap !== undefined) params.gap = gap;
      if (align !== undefined) params.align = align;
      return { nodeIds: [nodeId as string], params };
    },
  }),
  defineTool({
    name: "place_right_of",
    description:
      "Move a node directly to the right of a reference node with an optional gap and start/center alignment across the reference's height. Works in both Figma and FigJam. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: placeRelativeInput.shape,
    wire: ({ nodeId, relativeToId, gap, align, fileKey: _fileKey }) => {
      const params: Record<string, unknown> = { relativeToId };
      if (gap !== undefined) params.gap = gap;
      if (align !== undefined) params.align = align;
      return { nodeIds: [nodeId as string], params };
    },
  }),
  defineTool({
    name: "reparent_nodes",
    description:
      "Move one or more nodes into a different parent container. Works in both Figma and FigJam. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: {
      nodeIds: z.array(createFigmaNodeIdSchema()).min(1).describe("List of node IDs to move"),
      parentId: createFigmaNodeIdSchema().describe("Destination parent node ID"),
      fileKey: fileKeyField,
    },
    wire: ({ nodeIds, parentId, fileKey: _fileKey }) => ({
      nodeIds: nodeIds as string[] | undefined,
      params: { parentId },
    }),
  }),
  defineTool({
    name: "group_nodes",
    description:
      "Wrap a list of nodes in a new group. Nodes must share a common parent (or supply parentId explicitly). Returns the new group's node ID.",
    effect: "write",
    shape: groupNodesInput.shape,
    wire: ({ nodeIds, parentId, name, fileKey: _fileKey }) => {
      const params: Record<string, unknown> = {};
      if (parentId !== undefined) params.parentId = parentId;
      if (name !== undefined) params.name = name;
      return { nodeIds: nodeIds as string[] | undefined, params };
    },
  }),
  defineTool({
    name: "ungroup_node",
    description:
      "Ungroup a group or frame — its children move up to its parent and the wrapper is removed. Returns the IDs of the orphaned children in their new parent.",
    effect: "write",
    shape: ungroupNodeInput.shape,
    wire: ({ nodeId, fileKey: _fileKey }) => ({ nodeIds: [nodeId as string] }),
  }),
  defineTool({
    name: "set_selection",
    description:
      "Set the current page selection to a list of node IDs. Pass an empty array to clear the selection. Works in Figma design editor, Dev Mode, and FigJam.",
    effect: "write",
    shape: setSelectionInput.shape,
    wire: ({ nodeIds, fileKey: _fileKey }) => ({ nodeIds: nodeIds as string[] | undefined }),
  }),
  defineTool({
    name: "scroll_and_zoom_into_view",
    description:
      "Scroll and zoom the Figma/FigJam viewport so the given nodes are framed in view. Works in Figma design editor, Dev Mode, and FigJam.",
    effect: "write",
    shape: scrollAndZoomIntoViewInput.shape,
    wire: ({ nodeIds, fileKey: _fileKey }) => ({ nodeIds: nodeIds as string[] | undefined }),
  }),
  defineTool({
    name: "delete_nodes",
    description:
      "Delete one or more nodes. This is destructive and requires confirm: true. Page and document nodes cannot be deleted through this tool. Works in both Figma and FigJam. When multiple files are connected, specify fileKey.",
    effect: "write",
    shape: {
      nodeIds: z.array(createFigmaNodeIdSchema()).min(1).describe("List of node IDs to delete"),
      confirm: z.boolean().describe("Must be true to confirm deletion"),
      fileKey: fileKeyField,
    },
    wire: ({ nodeIds, confirm, fileKey: _fileKey }) => ({
      nodeIds: nodeIds as string[] | undefined,
      params: { confirm },
    }),
  }),
];
