import type { Stats } from "node:fs";
import { mkdir, open, readFile, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { MAX_SVG_BYTES } from "../tools/primitives.js";
import type {
  ExportFormat,
  SaveScreenshotItemInput,
  SaveScreenshotItemResult,
  ScreenshotCall,
  ScreenshotExport,
} from "../tools/screenshots.js";
import { MAX_IMAGE_BYTES, fetchImageBytes } from "./http.js";

/** The MCP server working directory used to resolve relative local paths. */
export function getWorkspaceRoot(): string {
  return process.cwd();
}

/**
 * Resolves allowed directory roots from `FIGMA_BRIDGE_ALLOWED_DIRS` (delimited
 * by `path.delimiter` or `,`). Returns `null` when unrestricted (default or
 * `"*"`), allowing absolute local paths from any workspace on this machine.
 */
function getAllowedRoots(workspaceRoot: string): string[] | null {
  const raw = process.env.FIGMA_BRIDGE_ALLOWED_DIRS?.trim();
  if (!raw || raw === "*") return null;
  const dirs = raw
    .split(new RegExp(`[${path.delimiter === ";" ? ";" : ":"},]`))
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => path.resolve(d));
  return [path.resolve(workspaceRoot), ...dirs];
}

function assertPathAllowed(candidate: string, workspaceRoot: string, label: string): void {
  const roots = getAllowedRoots(workspaceRoot);
  if (roots === null) return;
  if (!roots.some((root) => isPathInside(candidate, root))) {
    throw new Error(`${label} must be inside an allowed directory: ${roots.join(", ")}`);
  }
}

/**
 * Resolves an output path relative to the workspace (or absolute) and validates
 * it against `FIGMA_BRIDGE_ALLOWED_DIRS` when configured.
 */
export function resolveAndValidateOutputPath(outputPath: string, workspaceRoot: string): string {
  const resolvedRoot = path.resolve(workspaceRoot);
  const resolvedPath = path.resolve(resolvedRoot, outputPath);
  assertPathAllowed(resolvedPath, workspaceRoot, "outputPath");
  return resolvedPath;
}

const SVG_PROLOG_TOKENS: ReadonlyArray<readonly [open: string, close: string]> = [
  ["<?xml", "?>"],
  ["<!--", "-->"],
  ["<!DOCTYPE", ">"],
];

function stripLeadingBomAndWhitespace(source: string): string {
  return source.replace(/^\uFEFF/, "").trimStart();
}

/** File paths never start with `<`, so anything that does is treated as inline markup. */
function isInlineMarkup(source: string): boolean {
  return stripLeadingBomAndWhitespace(source).startsWith("<");
}

/**
 * Checks whether text has an `<svg>` root after the XML prolog vector editors
 * emit: an optional BOM, XML declaration, comments, and DOCTYPE. This is a
 * cheap pre-check for a clear error; Figma performs the full parse.
 */
function hasSvgRoot(source: string): boolean {
  let rest = stripLeadingBomAndWhitespace(source);
  for (;;) {
    const token = SVG_PROLOG_TOKENS.find(([open]) => rest.startsWith(open));
    if (!token) break;
    const [open, close] = token;
    const end = rest.indexOf(close, open.length);
    if (end === -1) return false;
    rest = rest.slice(end + close.length).trimStart();
  }
  return /^<svg[\s/>]/.test(rest);
}

/** Returns true when candidate is the root itself or a descendant of it. */
function isPathInside(candidate: string, root: string): boolean {
  const relativePath = path.relative(root, candidate);
  return relativePath === "" || (!relativePath.startsWith("..") && !path.isAbsolute(relativePath));
}

/**
 * Compares filesystem identities rather than path strings. Node exposes the
 * device and inode/file-index values through Stats on both POSIX and Windows.
 */
function isSameFile(opened: Stats, current: Stats): boolean {
  return opened.dev === current.dev && opened.ino === current.ino;
}

/**
 * Resolves inline SVG markup or reads a workspace-contained SVG file and
 * validates its size and document root before forwarding it to Figma.
 */
export async function loadSvgSource(source: string, workspaceRoot: string): Promise<string> {
  let svgText: string;

  if (isInlineMarkup(source)) {
    svgText = source;
  } else {
    const resolvedRoot = await realpath(path.resolve(workspaceRoot));
    const lexicalPath = path.resolve(resolvedRoot, source);
    assertPathAllowed(lexicalPath, workspaceRoot, "SVG source");

    let resolvedPath: string;
    try {
      resolvedPath = await realpath(lexicalPath);
    } catch {
      throw new Error("SVG source not found: " + source);
    }

    assertPathAllowed(resolvedPath, workspaceRoot, "SVG source");

    const file = await open(resolvedPath, "r");
    try {
      const openedInfo = await file.stat();
      if (!openedInfo.isFile()) {
        throw new Error("SVG source is not a regular file: " + source);
      }
      if (openedInfo.size > MAX_SVG_BYTES) {
        throw new Error("SVG source exceeds the " + MAX_SVG_BYTES + " byte bridge limit");
      }

      let currentPath: string;
      try {
        currentPath = await realpath(lexicalPath);
      } catch {
        throw new Error("SVG source changed while it was being opened: " + source);
      }
      assertPathAllowed(currentPath, workspaceRoot, "SVG source");

      const currentInfo = await stat(currentPath);
      if (!isSameFile(openedInfo, currentInfo)) {
        throw new Error("SVG source changed while it was being opened: " + source);
      }

      svgText = await file.readFile({ encoding: "utf8" });
    } finally {
      await file.close();
    }
  }

  if (Buffer.byteLength(svgText, "utf8") > MAX_SVG_BYTES) {
    throw new Error("SVG source exceeds the " + MAX_SVG_BYTES + " byte bridge limit");
  }
  if (!hasSvgRoot(svgText)) {
    throw new Error("SVG source must begin with an <svg> element");
  }
  return svgText;
}

const MAX_LAYERS_JSON_BYTES = 16 * 1024 * 1024;

/**
 * Reads and parses an html-figma layer-tree JSON file from inside the
 * workspace root. Mirrors the local-path rules of loadImageSourceAsBase64.
 * @param source - JSON file path (absolute or relative to the workspace root).
 * @param workspaceRoot - The MCP server working directory.
 * @returns The parsed layer tree (root LayerNode).
 */
export async function loadLayersJson(
  source: string,
  workspaceRoot: string
): Promise<Record<string, unknown>> {
  const resolvedRoot = await realpath(path.resolve(workspaceRoot));
  const lexicalPath = path.resolve(resolvedRoot, source);
  let resolvedPath: string;
  try {
    resolvedPath = await realpath(lexicalPath);
  } catch {
    throw new Error(`Layers source not found: ${source}`);
  }
  assertPathAllowed(resolvedPath, workspaceRoot, "layers source");
  // Check the size before reading so an oversized file is rejected without
  // allocating its contents.
  const info = await stat(resolvedPath);
  if (!info.isFile()) {
    throw new Error(`Layers source is not a regular file: ${source}`);
  }
  if (info.size > MAX_LAYERS_JSON_BYTES) {
    throw new Error(`Layers JSON exceeds ${MAX_LAYERS_JSON_BYTES} bytes`);
  }
  const bytes = await readFile(resolvedPath);
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Error(`Layers source is not valid JSON: ${source}`);
  }
  // htmlToFigma() returns a single root LayerNode; tolerate a one-element array.
  const root = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!root || typeof root !== "object" || typeof (root as { type?: unknown }).type !== "string") {
    throw new Error(
      "Layers JSON must be an html-figma LayerNode tree (object with a `type` field)"
    );
  }
  return root as Record<string, unknown>;
}

/**
 * Loads an image source as a base64 string from a URL, data URI, or local file.
 * @param source - Image source: URL, data URI, or local file path.
 * @param workspaceRoot - Root directory for resolving relative local paths.
 * @returns Base64-encoded image bytes.
 */
export async function loadImageSourceAsBase64(
  source: string,
  workspaceRoot: string
): Promise<string> {
  if (/^https?:\/\//i.test(source)) {
    const bytes = await fetchImageBytes(source);
    return bytes.toString("base64");
  }

  const dataUrlMatch = source.match(/^data:.*?;base64,(.+)$/);
  if (dataUrlMatch) {
    return dataUrlMatch[1];
  }

  const resolvedRoot = path.resolve(workspaceRoot);
  const resolvedPath = path.resolve(resolvedRoot, source);
  assertPathAllowed(resolvedPath, workspaceRoot, "image source");
  const bytes = await readFile(resolvedPath);
  if (bytes.length > MAX_IMAGE_BYTES) {
    throw new Error(`Image exceeds ${MAX_IMAGE_BYTES} bytes`);
  }
  return bytes.toString("base64");
}

/**
 * Infers an export format from a file path extension.
 * @param outputPath - Output file path.
 * @returns Export format, or null if the extension is unrecognized.
 */
function inferFormatFromPath(outputPath: string): ExportFormat | null {
  const ext = path.extname(outputPath).toLowerCase();
  switch (ext) {
    case ".png":
      return "PNG";
    case ".svg":
      return "SVG";
    case ".jpg":
    case ".jpeg":
      return "JPG";
    case ".pdf":
      return "PDF";
    default:
      return null;
  }
}

/**
 * Resolves the final export format, ensuring it does not conflict with the file extension.
 * @param format - Explicitly requested format.
 * @param inferredFormat - Format inferred from the output path extension.
 * @returns Resolved export format.
 */
function resolveExportFormat(
  format: ExportFormat | undefined,
  inferredFormat: ExportFormat | null
): ExportFormat {
  if (format && inferredFormat && format !== inferredFormat) {
    throw new Error(`format ${format} conflicts with outputPath extension (${inferredFormat})`);
  }
  return format ?? inferredFormat ?? "PNG";
}

/**
 * Extracts and validates the first screenshot export from plugin response data.
 * @param data - Plugin response payload.
 * @returns Validated screenshot export object.
 */
function getSingleScreenshotExport(data: unknown): ScreenshotExport {
  if (!data || typeof data !== "object") {
    throw new Error("Invalid screenshot response from plugin");
  }

  const exports = (data as { exports?: unknown }).exports;
  if (!Array.isArray(exports) || exports.length === 0) {
    throw new Error("No screenshot export returned by plugin");
  }

  const first = exports[0];
  if (
    !first ||
    typeof first !== "object" ||
    typeof (first as { nodeId?: unknown }).nodeId !== "string" ||
    typeof (first as { nodeName?: unknown }).nodeName !== "string" ||
    typeof (first as { base64?: unknown }).base64 !== "string" ||
    typeof (first as { width?: unknown }).width !== "number" ||
    typeof (first as { height?: unknown }).height !== "number"
  ) {
    throw new Error("Malformed screenshot export payload");
  }

  const screenshot = first as ScreenshotExport;
  return screenshot;
}

/**
 * Saves a single screenshot item to the local filesystem.
 * @param call - Forwards a get_screenshot request to the plugin for one node.
 * @param item - Screenshot save request.
 * @param index - Index of this item in the batch.
 * @param workspaceRoot - Root directory for resolving output paths.
 * @param defaultFormat - Default export format override.
 * @param defaultScale - Default export scale override.
 * @param defaultClip - Default clipping override.
 * @returns Result of the save operation.
 */
export async function saveScreenshotItemToFile(
  call: ScreenshotCall,
  item: SaveScreenshotItemInput,
  index: number,
  workspaceRoot: string,
  defaultFormat?: ExportFormat,
  defaultScale?: number,
  defaultClip?: boolean
): Promise<SaveScreenshotItemResult> {
  let resolvedOutputPath = item.outputPath;

  try {
    resolvedOutputPath = resolveAndValidateOutputPath(item.outputPath, workspaceRoot);
    const inferredFormat = inferFormatFromPath(resolvedOutputPath);
    const resolvedFormat = resolveExportFormat(item.format ?? defaultFormat, inferredFormat);
    const resolvedScale = resolveScale(item.scale, defaultScale);
    const resolvedClip = item.clip ?? defaultClip;

    const params: Record<string, unknown> = { format: resolvedFormat };
    if (resolvedScale !== undefined) {
      params.scale = resolvedScale;
    }
    if (resolvedClip !== undefined) {
      params.clip = resolvedClip;
    }

    const data = await call([item.nodeId], params);
    const screenshotExport = getSingleScreenshotExport(data);
    const bytesWritten = await writeBase64ToFile(screenshotExport.base64, resolvedOutputPath);

    return {
      index,
      nodeId: screenshotExport.nodeId,
      nodeName: screenshotExport.nodeName,
      outputPath: resolvedOutputPath,
      format: resolvedFormat,
      width: screenshotExport.width,
      height: screenshotExport.height,
      bytesWritten,
      success: true,
    };
  } catch (err) {
    return {
      index,
      nodeId: item.nodeId,
      outputPath: resolvedOutputPath,
      success: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Writes base64-encoded bytes to a file, creating parent directories as needed.
 * @param base64 - Base64-encoded file contents.
 * @param outputPath - Destination file path.
 * @returns Number of bytes written.
 */
export async function writeBase64ToFile(base64: string, outputPath: string): Promise<number> {
  const bytes = Buffer.from(base64, "base64");
  await mkdir(path.dirname(outputPath), { recursive: true });
  try {
    await writeFile(outputPath, bytes, { flag: "wx" });
  } catch (err) {
    if (isNodeError(err) && err.code === "EEXIST") {
      throw new Error(`File already exists at outputPath: ${outputPath}`);
    }
    throw err;
  }
  return bytes.length;
}

/**
 * Resolves the effective screenshot scale from item and default values.
 * @param itemScale - Scale specified for the item.
 * @param defaultScale - Default scale for the batch.
 * @returns Positive scale value, or undefined if not applicable.
 */
function resolveScale(itemScale?: number, defaultScale?: number): number | undefined {
  const resolvedScale = itemScale ?? defaultScale;
  if (resolvedScale === undefined || resolvedScale <= 0) {
    return undefined;
  }
  return resolvedScale;
}

/**
 * Type guard that checks whether a value is a NodeJS error with an optional code.
 * @param err - Value to check.
 * @returns True when the value is an Error instance.
 */
function isNodeError(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error;
}
