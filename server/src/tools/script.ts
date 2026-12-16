import { z } from "zod";
import { defineTool } from "./def.js";
import type { ToolDef } from "./def.js";
import { fileKeyField } from "./primitives.js";

/** `run_script` executes arbitrary code in the user's file, so it stays off unless explicitly enabled. */
export function isRunScriptEnabled(): boolean {
  return process.env.FIGMA_BRIDGE_ENABLE_RUN_SCRIPT === "1";
}

export const scriptTools: ToolDef[] = [
  defineTool({
    name: "run_script",
    description:
      "Run Plugin API JavaScript in the Figma plugin sandbox. The code is the body of an async function with `figma` in scope; `return` a JSON-serializable value. Calls to .remove() are rejected unless allowRemove is true. Prefer batching related edits into one script. When multiple files are connected, specify fileKey.",
    effect: "write",
    enabled: isRunScriptEnabled,
    shape: {
      code: z
        .string()
        .min(1)
        .describe(
          "Body of an async function run in the plugin sandbox with `figma` in scope. Use `return` to send a JSON-serializable result back."
        ),
      allowRemove: z
        .boolean()
        .optional()
        .describe("Must be true when the code calls .remove(); otherwise the script is rejected"),
      fileKey: fileKeyField,
    },
    wire: ({ code, allowRemove, fileKey: _fileKey }) => ({
      params: { code, allowRemove },
    }),
  }),
];
