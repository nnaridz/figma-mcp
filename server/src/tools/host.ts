import type { Node } from "../node.js";
import type { ToolDef, ToolHost, Wire } from "./def.js";
import { assertEnabled, parseToolInput } from "./def.js";

/** Reduces raw tool arguments to the payload the plugin receives. */
export const toWire = async (tool: ToolDef, input: Record<string, unknown>): Promise<Wire> => {
  const prepared = tool.prepare ? await tool.prepare(input) : input;
  return tool.wire(prepared);
};

/**
 * Answers a tool by forwarding it to the plugin, through the leader that owns
 * the WebSocket when this process is a follower.
 */
export class BridgeHost implements ToolHost {
  constructor(private node: Node) {}

  /**
   * Takes the caller's raw arguments, not a validated object: validation and
   * per-tool payload mapping stay in one place, next to the tool definition, so
   * a follower forwards exactly what a leader would.
   */
  async run(tool: ToolDef, input: Record<string, unknown>, fileKey?: string): Promise<unknown> {
    assertEnabled(tool);
    const wire = await toWire(tool, parseToolInput(tool, input));
    const resp = await this.node.sendWithParams(tool.name, wire.nodeIds, wire.params, fileKey);
    if (resp.error) throw new Error(resp.error);
    return resp.data;
  }

  files() {
    return this.node.files();
  }
}
