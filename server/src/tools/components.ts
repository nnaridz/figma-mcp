import { z } from "zod";
import { defineTool } from "./def.js";
import type { ToolDef } from "./def.js";
import { createFigmaNodeIdSchema, fileKeyField } from "./primitives.js";

export const componentTools: ToolDef[] = [
  defineTool({
    name: "create_component_from_node",
    description:
      "Convert an existing frame (or other eligible node) into a Figma Component in place, keeping its children, position, and size. The node ID changes, so use the returned nodeId afterwards. Rejects nodes that are already components or component sets, or that sit inside a component, component set, or instance. Use before combine_as_variants. Available in Figma Design, not FigJam or Dev Mode.",
    effect: "write",
    shape: {
      nodeId: createFigmaNodeIdSchema().describe(
        "Frame (or other eligible node) to convert into a Component in place. It must not already be a component or component set, nor sit inside a component, component set, or instance."
      ),
      name: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Optional new name for the component. Use 'Property=Value' (e.g. 'State=Hover') to prepare it for combine_as_variants."
        ),
      fileKey: fileKeyField,
    },
    wire: ({ nodeId, fileKey: _fileKey, ...params }) => ({
      nodeIds: [nodeId as string],
      params,
    }),
  }),
  defineTool({
    name: "combine_as_variants",
    description:
      "Combine two or more Components into one Component Set (native Figma Variants). Each input must be a COMPONENT not already in a set; convert frames first with create_component_from_node. Component names like 'State=Hover' become variant properties. Figma stacks the variants at (0,0), so this tool lays them out in a row or column with the given gap and resizes the set to fit. Returns the set ID and each variant's ID and position. Available in Figma Design, not FigJam or Dev Mode.",
    effect: "write",
    shape: {
      nodeIds: z
        .array(createFigmaNodeIdSchema())
        .min(2)
        .describe(
          "Component node IDs to combine into one Component Set. Each must be a COMPONENT that is not already in a set (convert frames with create_component_from_node first). Names such as 'State=Default' / 'State=Hover' become the variant properties."
        ),
      parentId: createFigmaNodeIdSchema()
        .optional()
        .describe(
          "Optional parent for the new Component Set. Defaults to the parent of the first component."
        ),
      name: z
        .string()
        .min(1)
        .optional()
        .describe("Optional name for the Component Set, e.g. 'Button'."),
      layout: z
        .enum(["ROW", "COLUMN"])
        .optional()
        .describe("Direction used to lay out the variants inside the set (default ROW)."),
      gap: z.number().min(0).optional().describe("Gap in pixels between variants (default 100)."),
      fileKey: fileKeyField,
    },
    wire: ({ nodeIds, fileKey: _fileKey, ...params }) => ({
      nodeIds: nodeIds as string[],
      params,
    }),
  }),
];
