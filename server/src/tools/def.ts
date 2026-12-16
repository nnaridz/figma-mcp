import type { z } from "zod";
import type { ConnectedFile } from "../protocol/index.js";

/**
 * What a tool is allowed to do.
 *
 * Tools never touch the transport, the env-gated registration, or the leader
 * election directly. They receive a ToolHost and describe their payload; the
 * host decides where it goes.
 */
export interface ToolHost {
  /** Runs a forwarded tool on the plugin and returns its data, or throws. */
  run(tool: ToolDef, input: Record<string, unknown>, fileKey?: string): Promise<unknown>;
  /** Files with a plugin currently connected. */
  files(): Promise<ConnectedFile[]>;
}

/** The payload a tool forwards to the plugin. */
export interface Wire {
  nodeIds?: string[];
  params?: Record<string, unknown>;
}

/** Read tools are permitted in Dev Mode; write tools are rejected there. */
export type ToolEffect = "read" | "write";

/** A single MCP tool content block (text or inline raster image for vision models). */
export type ToolContent =
  { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

/** An MCP tool result. The open index signature is what the SDK's own type requires. */
export interface ToolResult {
  [key: string]: unknown;
  content: ToolContent[];
  isError?: boolean;
}

export interface ToolDef {
  name: string;
  /** The text the MCP client shows the model. State what it does, what it accepts, and where it is unavailable. */
  description: string;
  effect: ToolEffect;
  /**
   * The advertised input schema. The MCP SDK validates raw arguments against
   * this before the handler runs, and derives the tool's JSON Schema from it.
   */
  shape: z.ZodRawShape;
  /**
   * Stricter validation, only when the input needs a refinement or transform
   * the shape cannot express (cross-field rules, field aliases). Its output is
   * what `wire` receives.
   */
  validate?: z.ZodType<Record<string, unknown>, z.ZodTypeDef, unknown>;
  /** Tools that stay unregistered unless this returns true (env-gated). */
  enabled?: () => boolean;
  /**
   * Optional async step before `wire`: resolves what cannot travel as-is
   * (a local file path or URL that must be read into base64/SVG/JSON).
   * Runs on the server that received the call, never on the plugin.
   */
  prepare?: (input: Record<string, unknown>) => Promise<Record<string, unknown>>;
  /**
   * Maps validated input to the plugin's payload. Declared per tool so the
   * "which field carries the node id" contract sits next to the tool instead of
   * in a shared lookup table.
   */
  wire: (input: Record<string, unknown>) => Wire;
  /**
   * When present the server answers the tool itself and nothing is forwarded.
   * Replaces the transport's by-name special cases for list_files and
   * save_screenshots.
   */
  local?: (host: ToolHost, input: Record<string, unknown>) => Promise<unknown>;
  /**
   * Optional custom formatter for MCP output (e.g. returning multimodal
   * `{ type: "image", data, mimeType }` blocks alongside metadata text).
   */
  formatResult?: (data: unknown) => ToolResult;
}

/**
 * Identity helper that preserves the literal `name` type, so the plugin can
 * import the union of tool names from the registry and typecheck that it
 * handles every one of them.
 */
export const defineTool = <const T extends ToolDef>(tool: T): T => tool;

/** A caller's arguments did not satisfy the tool's input schema. */
export class ToolInputError extends Error {}

/** A tool exists but this process may not run it. */
export class ToolDisabledError extends Error {}

/**
 * Validates raw arguments against the tool's stricter schema, when it declares
 * one. Tools whose shape already says everything are returned as-is.
 *
 * Runs on whichever process received the call, and again on the leader, which
 * is the only process that talks to the plugin.
 */
export const parseToolInput = (
  tool: ToolDef,
  raw: Record<string, unknown>
): Record<string, unknown> => {
  if (!tool.validate) return raw;
  const result = tool.validate.safeParse(raw);
  if (!result.success) throw new ToolInputError(result.error.issues[0].message);
  return result.data;
};

/**
 * Rejects a tool this process is not allowed to run. Gated tools are also left
 * unregistered, so a caller normally never reaches this; a follower started
 * with a different environment than the leader is the case it exists for.
 */
export const assertEnabled = (tool: ToolDef): void => {
  if (tool.enabled && !tool.enabled()) {
    throw new ToolDisabledError(
      `${tool.name} is disabled. Enable it in every MCP client config that runs the bridge, then restart them.`
    );
  }
};
