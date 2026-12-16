import { z } from "zod";
import { defineTool } from "./def.js";
import type { ToolDef } from "./def.js";
import { createFigmaNodeIdSchema, fileKeyField, reactionInput } from "./primitives.js";

export const prototypeTools: ToolDef[] = [
  defineTool({
    name: "set_reactions",
    description:
      "Set prototype reactions (interactions) on a node, e.g. on-click navigation to another frame or an on-hover overlay. Replaces ALL existing reactions on the node with the given list (pass [] to clear) and returns previousReactions so they can be restored. Each reaction needs a trigger (ON_CLICK, ON_HOVER, AFTER_TIMEOUT, ...) and at least one action (NODE, BACK, CLOSE, URL, ...); Figma validates the remaining fields and destinations. Available in Figma Design, not FigJam or Dev Mode.",
    effect: "write",
    shape: {
      nodeId: createFigmaNodeIdSchema().describe(
        "Node to attach the prototype reactions to (e.g. a button, link, or card)."
      ),
      reactions: z
        .array(reactionInput)
        .describe(
          "Complete list of reactions for the node. Replaces every existing reaction (pass [] to clear them); the response includes previousReactions so they can be restored."
        ),
      fileKey: fileKeyField,
    },
    wire: ({ nodeId, fileKey: _fileKey, ...params }) => ({
      nodeIds: [nodeId as string],
      params,
    }),
  }),
];
