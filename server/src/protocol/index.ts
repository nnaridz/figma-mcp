/**
 * The wire between the MCP server and the Figma plugin.
 *
 * Shared by the server transport and the plugin, so a request that one side
 * sends is the shape the other side handles.
 */

/** A request forwarded to the plugin. */
export interface WireRequest {
  type: string;
  requestId: string;
  nodeIds?: string[];
  params?: Record<string, unknown>;
}

/** The plugin's answer to a WireRequest. */
export interface WireResponse {
  type: string;
  requestId: string;
  data?: unknown;
  error?: string;
}

export type BridgeRequest = WireRequest;
export type BridgeResponse = WireResponse;

/**
 * Follower → leader call on /rpc: a payload already reduced to the plugin's
 * wire form, so the leader only has to choose the connection.
 */
export interface RpcRequest {
  tool: string;
  nodeIds?: string[];
  params?: Record<string, unknown>;
  fileKey?: string;
}

/** The leader's /rpc answer. */
export interface RpcResponse {
  data?: unknown;
  error?: string;
}

/** A Figma file with the plugin currently connected. */
export interface ConnectedFile {
  fileKey: string;
  fileName: string;
}

export { PLUGIN_TOOLS } from "./tools.js";
export type { PluginToolName } from "./tools.js";
export type * from "./tree.js";
