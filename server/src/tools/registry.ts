import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { PLUGIN_TOOLS } from "../protocol/index.js";
import type { Node } from "../node.js";
import { arrangeTools } from "./arrange.js";
import { componentTools } from "./components.js";
import { createTools } from "./create.js";
import type { ToolDef, ToolHost, ToolResult } from "./def.js";
import { assertEnabled, parseToolInput } from "./def.js";
import { fillTools } from "./fills.js";
import { BridgeHost } from "./host.js";
import { intelligenceTools } from "./intelligence.js";
import { motionTools } from "./motion.js";
import { propTools } from "./props.js";
import { prototypeTools } from "./prototype.js";
import { readTools } from "./read.js";
import { screenshotTools } from "./screenshots.js";
import { scriptTools } from "./script.js";
import { treeTools } from "./tree.js";

/** Every tool the bridge publishes, grouped by what it acts on. */
export const tools: ToolDef[] = [
  ...readTools,
  ...propTools,
  ...fillTools,
  ...componentTools,
  ...createTools,
  ...treeTools,
  ...arrangeTools,
  ...prototypeTools,
  ...motionTools,
  ...screenshotTools,
  ...intelligenceTools,
  ...scriptTools,
];

export const toolsByName: ReadonlyMap<string, ToolDef> = new Map(
  tools.map((tool) => [tool.name, tool])
);

/**
 * A tool the server forwards but the plugin does not handle would fail at call
 * time in the user's editor, with no build to catch it. Compare the two sets at
 * startup instead.
 */
export const assertPluginParity = (): void => {
  const forwarded = new Set(tools.filter((tool) => !tool.local).map((tool) => tool.name));
  const missing = PLUGIN_TOOLS.filter((name) => !forwarded.has(name));
  const extra = [...forwarded].filter(
    (name) => !(PLUGIN_TOOLS as readonly string[]).includes(name)
  );
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `Tool registry and plugin disagree. Not forwarded: ${missing.join(", ") || "none"}. Not handled by the plugin: ${extra.join(", ") || "none"}.`
    );
  }
};

/** The file a call targets; travels beside the plugin payload, never inside it. */
const fileKeyOf = (raw: Record<string, unknown>): string | undefined =>
  typeof raw.fileKey === "string" ? raw.fileKey : undefined;

/**
 * Runs one tool call. Every failure — bad input, a gated tool, a plugin error —
 * comes back as an error result rather than an exception, because MCP has no
 * other channel for it.
 */
export const invokeTool = async (
  host: ToolHost,
  tool: ToolDef,
  raw: Record<string, unknown>
): Promise<ToolResult> => {
  try {
    assertEnabled(tool);
    const input = parseToolInput(tool, raw);
    const data = tool.local
      ? await tool.local(host, input)
      : await host.run(tool, raw, fileKeyOf(raw));
    return tool.formatResult
      ? tool.formatResult(data)
      : { content: [{ type: "text", text: JSON.stringify(data) }] };
  } catch (err) {
    return {
      content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
      isError: true,
    };
  }
};

export function registerTools(server: McpServer, node: Node): void {
  assertPluginParity();
  const host = new BridgeHost(node);
  for (const tool of tools) {
    if (tool.enabled && !tool.enabled()) continue;
    server.tool(tool.name, tool.description, tool.shape, (args: Record<string, unknown>) =>
      invokeTool(host, tool, args)
    );
  }
}
