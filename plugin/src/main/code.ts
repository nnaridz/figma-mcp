import { serializeNode } from "./serializer";
import type { SerializableNode } from "./serializer";
import { addLayersToFrame } from "../html-figma/figma";
import { getPrototypeConnections, scanPrototype, tracePrototypeFlow } from "./prototype";
import { buildGradientPaint, parseHexColor } from "./paint";
import type { GradientPaintType, GradientStopInput } from "./paint";
import { batchUpdateNodes, buildTree } from "./tree";
import { auditDesignTree } from "./audit";
import { createDesignSnapshot, listDesignSnapshots, restoreDesignSnapshot } from "./snapshots";

import type {
  BatchNodeUpdate,
  PluginToolName,
  TreeNodeSpec,
  WireRequest,
  WireResponse,
} from "@protocol";

type ServerRequestParams = Record<string, unknown> & {
  format?: "PNG" | "SVG" | "JPG" | "PDF";
  scale?: number;
  /**
   * When true, export the node using its absolute bounds (the same behavior
   * exposed by Figma REST image export via `use_absolute_bounds`). This clips
   * raster exports such as PNG to the node's logical bounds instead of the
   * rendered/tight bounds including overflow/effects.
   */
  clip?: boolean;
  depth?: number;
  maxNodes?: number;
  includeEmpty?: boolean;
  includePrototype?: boolean;
  maxScreens?: number;
  maxNodesPerScreen?: number;
  styleId?: string;
  animationStyleId?: string;
  animationStyleData?: Record<string, unknown>;
  field?: any;
  track?: any;
  timelineId?: string;
  duration?: number;
};

/** The plugin's narrowed view of a wire request: the type names a handler. */
type ServerRequest = Omit<WireRequest, "type" | "params"> & {
  type: PluginToolName;
  params?: ServerRequestParams;
};

type PluginResponse = Omit<WireResponse, "type"> & {
  type: PluginToolName;
};
let cachedFallbackFileKey: string | null = null;

const generateFallbackFileKey = (): string => {
  const random = Math.random().toString(36).slice(2, 10);
  return `unsaved-${Date.now().toString(36)}-${random}`;
};

const getFileKey = (): string => {
  // figma.fileKey is available for saved files; otherwise we generate a
  // session-scoped fallback so unsaved files (and files with duplicate names)
  // still get a stable, unique identifier for this plugin instance.
  try {
    if (typeof figma.fileKey === "string" && figma.fileKey) {
      return figma.fileKey;
    }
  } catch {
    // fileKey may not be available in all contexts
  }
  if (!cachedFallbackFileKey) {
    cachedFallbackFileKey = generateFallbackFileKey();
    console.warn(
      `[figma-mcp-bridge] figma.fileKey unavailable for "${figma.root.name}". ` +
        `Using session fallback key "${cachedFallbackFileKey}". ` +
        `If you encounter this in a built plugin, please report at ` +
        `https://github.com/gethopp/figma-mcp-bridge/issues with steps to reproduce.`
    );
  }
  return cachedFallbackFileKey;
};

const sendStatus = () => {
  figma.ui.postMessage({
    type: "plugin-status",
    payload: {
      fileName: figma.root.name,
      fileKey: getFileKey(),
      selectionCount: figma.currentPage.selection.length,
    },
  });
};

const serializeVariableValue = (value: VariableValue): unknown => {
  if (typeof value === "object" && value !== null) {
    if ("type" in value && value.type === "VARIABLE_ALIAS") {
      return { type: "VARIABLE_ALIAS", id: value.id };
    }
    if ("r" in value && "g" in value && "b" in value) {
      // It's an RGB or RGBA color
      const color = value as RGBA;
      return {
        type: "COLOR",
        r: color.r,
        g: color.g,
        b: color.b,
        a: "a" in color ? color.a : 1,
      };
    }
  }
  return value;
};

const isSceneNode = (node: BaseNode | null): node is SceneNode =>
  node !== null && node.type !== "DOCUMENT" && node.type !== "PAGE";

const CONSTRAINT_TYPES: readonly ConstraintType[] = ["MIN", "MAX", "CENTER", "STRETCH", "SCALE"];

const isConstraintType = (value: unknown): value is ConstraintType =>
  CONSTRAINT_TYPES.some((constraint) => constraint === value);

const getSceneNodeById = async (nodeId: string): Promise<SceneNode> => {
  const node = await figma.getNodeByIdAsync(nodeId);
  if (!isSceneNode(node)) {
    throw new Error(`Node not found: ${nodeId}`);
  }
  return node;
};

/**
 * A node whose text can be edited: a TEXT node itself, or the text sublayer of
 * a FigJam STICKY / SHAPE_WITH_TEXT node. `node` is the outer scene node (for
 * id/name/position), `text` is the editable target.
 */
type TextTarget =
  | { kind: "text"; node: TextNode; text: TextNode }
  | { kind: "sublayer"; node: StickyNode | ShapeWithTextNode; text: TextSublayerNode };

const getTextTargetById = async (nodeId: string, toolName: string): Promise<TextTarget> => {
  const node = await figma.getNodeByIdAsync(nodeId);
  if (!isSceneNode(node)) {
    throw new Error(`Node not found: ${nodeId}`);
  }
  if (node.type === "TEXT") {
    return { kind: "text", node, text: node };
  }
  if (node.type === "STICKY" || node.type === "SHAPE_WITH_TEXT") {
    return { kind: "sublayer", node, text: node.text };
  }
  throw new Error(
    `${toolName} supports TEXT, STICKY, and SHAPE_WITH_TEXT nodes (got ${node.type}: ${nodeId})`
  );
};

const supportsChildren = (node: BaseNode): node is BaseNode & ChildrenMixin =>
  "appendChild" in node;

const isMotionNode = (node: SceneNode): node is SceneNode & MotionNodeMixin =>
  "applyAnimationStyle" in node;

const getParentNodeById = async (parentId: string): Promise<BaseNode & ChildrenMixin> => {
  const parent = await figma.getNodeByIdAsync(parentId);
  if (!parent || parent.type === "DOCUMENT" || !supportsChildren(parent)) {
    throw new Error(`Parent does not support children: ${parentId}`);
  }
  // Under `documentAccess: "dynamic-page"` a page's children are inaccessible
  // until the page is explicitly loaded, so every caller would otherwise have
  // to guard before appending.
  if (parent.type === "PAGE") {
    await parent.loadAsync();
  }
  return parent;
};

const setSolidFill = (
  node: SceneNode,
  fillHex: string,
  fillOpacity?: number,
  target: "fill" | "stroke" = "fill"
): void => {
  const paint: SolidPaint = {
    type: "SOLID",
    color: parseHexColor(fillHex),
    opacity: fillOpacity ?? 1,
  };

  if (target === "stroke") {
    if (!("strokes" in node)) {
      throw new Error(`Node does not support strokes: ${node.id}`);
    }
    (node as GeometryMixin & { strokes: ReadonlyArray<Paint> }).strokes = [paint];
    return;
  }

  if (!("fills" in node)) {
    throw new Error(`Node does not support fills: ${node.id}`);
  }
  (node as GeometryMixin & { fills: ReadonlyArray<Paint> }).fills = [paint];
};

const loadFontsForTextNode = async (node: TextNode | TextSublayerNode): Promise<void> => {
  const fonts = new Map<string, FontName>();

  if (node.characters.length > 0) {
    for (const font of node.getRangeAllFontNames(0, node.characters.length)) {
      fonts.set(`${font.family}::${font.style}`, font);
    }
  } else if (typeof node.fontName !== "symbol") {
    fonts.set(`${node.fontName.family}::${node.fontName.style}`, node.fontName);
  } else {
    throw new Error(
      `Cannot determine font for empty mixed-font text node: ${"id" in node ? node.id : "text sublayer"}`
    );
  }

  await Promise.all([...fonts.values()].map((font) => figma.loadFontAsync(font)));
};

const ensureFont = async (family: string, style: string): Promise<FontName> => {
  const font: FontName = { family, style };
  await figma.loadFontAsync(font);
  return font;
};

const applyTextFill = (
  node: TextNode | TextSublayerNode,
  fillHex: string,
  fillOpacity?: number
): void => {
  node.fills = [
    {
      type: "SOLID",
      color: parseHexColor(fillHex),
      opacity: fillOpacity ?? 1,
    },
  ];
};

const positionNode = (node: SceneNode, x: unknown, y: unknown): void => {
  if ("x" in node && typeof x === "number") {
    node.x = x;
  }
  if ("y" in node && typeof y === "number") {
    node.y = y;
  }
};

const resizeNodeIfSupported = (node: SceneNode, width: unknown, height: unknown): void => {
  if (typeof width !== "number" && typeof height !== "number") {
    return;
  }
  if (!("resize" in node) || typeof node.resize !== "function") {
    throw new Error(`Node does not support resizing: ${node.id}`);
  }
  const nextWidth = typeof width === "number" ? width : node.width;
  const nextHeight = typeof height === "number" ? height : node.height;
  node.resize(nextWidth, nextHeight);
};

const appendToParentIfProvided = async (node: SceneNode, parentId: unknown): Promise<void> => {
  if (typeof parentId !== "string") {
    return;
  }
  const parent = await getParentNodeById(parentId);
  parent.appendChild(node);
};

const decodeBase64ToBytes = (base64: string): Uint8Array => {
  try {
    return figma.base64Decode(base64);
  } catch {
    throw new Error("Invalid base64 image payload");
  }
};

const isFigJam = (): boolean => figma.editorType === "figjam";

/**
 * Guards the FigJam-only `figma.create*` helpers. Returns a clear error when the
 * plugin is running outside FigJam or when the installed typings expose the API
 * but the loaded plugin build does not (e.g. a manifest whose `editorType` omits
 * "figjam"), which otherwise surfaces as an opaque "not a function".
 */
const requireFigJamApi = (toolName: string, apiName: string, api: unknown): void => {
  if (!isFigJam()) {
    throw new Error(`${toolName} is only available in FigJam`);
  }
  if (typeof api !== "function") {
    throw new Error(
      `${toolName} unavailable: figma.${apiName} is missing. Run the plugin in FigJam with "figjam" in the manifest editorType.`
    );
  }
};

const requireEditorMode = (toolName: PluginToolName): void => {
  // Dev Mode is read-only — every figma.create*/setter throws at runtime there,
  // and the resulting errors are confusing. Reject up front with a clear hint.
  if (figma.editorType === "dev") {
    throw new Error(
      `${toolName} requires the plugin to be opened in Figma's design editor (Dev Mode is read-only). Switch to the design editor and re-run.`
    );
  }
};

const requirePrototypes = (toolName: string): void => {
  if (isFigJam()) {
    throw new Error(`${toolName} is not available in FigJam (FigJam files have no prototypes)`);
  }
};

/**
 * combine_as_variants layout. figma.combineAsVariants leaves every variant at (0,0)
 * inside the new set, so the tool spaces them out; the padding keeps the set's
 * border off the variants.
 */
const DEFAULT_VARIANT_GAP = 100;
const VARIANT_SET_PADDING = 20;

/** Read-only geometry, deliberately independent of screenshot export. */
async function getLayoutTree(rootId: string, maxNodes = 2000) {
  const root = await figma.getNodeByIdAsync(rootId);
  if (!root || root.type === "DOCUMENT" || root.type === "PAGE")
    throw new Error("Scene root required");
  const nodes: unknown[] = [];
  let truncated = false;
  function visit(node: SceneNode, depth: number) {
    if (nodes.length >= maxNodes || depth > 100) {
      truncated = true;
      return;
    }
    nodes.push({
      id: node.id,
      parentId: node.parent?.id,
      name: node.name,
      type: node.type,
      visible: node.visible,
      localSize: { width: node.width, height: node.height },
      absoluteTransform: node.absoluteTransform,
      absoluteBoundingBox: node.absoluteBoundingBox,
      absoluteRenderBounds: "absoluteRenderBounds" in node ? node.absoluteRenderBounds : null,
      clipsContent: "clipsContent" in node ? node.clipsContent : false,
    });
    if ("children" in node) for (const child of node.children) visit(child, depth + 1);
  }
  visit(root, 0);
  return {
    schemaVersion: 1,
    snapshotId: new Date().toISOString(),
    atomicWithScreenshot: false,
    fileKey: figma.fileKey ?? null,
    fileName: figma.root.name,
    pageId: figma.currentPage.id,
    rootId,
    truncated,
    nodes,
    capture: {
      coordinateSpace: "document-absolute",
      window: root.absoluteBoundingBox,
      exportSettings: {
        format: "PNG",
        contentsOnly: true,
        useAbsoluteBounds: true,
        constraint: { type: "SCALE", value: 1 },
      },
      dimensionsAreMeasuredFromImage: false,
      clipping:
        "Rectangles are layout AABBs; ancestor masks and painted visibility are not evaluated.",
    },
  };
}

type Handler = {
  /** Write tools are rejected up front in Dev Mode, which is read-only. */
  effect: "read" | "write";
  run: (request: ServerRequest) => Promise<unknown> | unknown;
};

/** Shared by distribute_horizontally and distribute_vertically: the body reads request.type to pick the axis. */
const distribute_horizontallyHandler: Handler = {
  effect: "write",
  run: async (request) => {
    const horizontal = request.type === "distribute_horizontally";
    const nodeIds = request.nodeIds;
    if (!nodeIds || nodeIds.length < 3) {
      throw new Error(`${request.type} requires at least 3 nodeIds`);
    }

    const nodes = await Promise.all(nodeIds.map((id) => getSceneNodeById(id)));
    const pos = (n: SceneNode): number => (horizontal ? n.x : n.y);
    const size = (n: SceneNode): number => (horizontal ? n.width : n.height);
    const setPos = (n: SceneNode, value: number): void => {
      if (horizontal) n.x = value;
      else n.y = value;
    };

    const sorted = [...nodes].sort((a, b) => pos(a) - pos(b));
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const span = pos(last) + size(last) - pos(first);
    const totalSize = sorted.reduce((sum, n) => sum + size(n), 0);
    const gap = (span - totalSize) / (sorted.length - 1);

    // First and last stay put; everything in between is repositioned so the
    // gaps between consecutive edges are equal.
    let cursor = pos(first) + size(first);
    const results = [];
    for (let i = 1; i < sorted.length; i++) {
      const node = sorted[i];
      const next = cursor + gap;
      setPos(node, next);
      results.push({ nodeId: node.id, [horizontal ? "x" : "y"]: next });
      cursor = next + size(node);
    }

    return {
      axis: horizontal ? "horizontal" : "vertical",
      gap,
      movedCount: results.length,
      results,
    };
  },
};

/** Shared by place_below and place_right_of: the body reads request.type to pick the axis. */
const place_belowHandler: Handler = {
  effect: "write",
  run: async (request) => {
    const below = request.type === "place_below";
    const nodeId = request.nodeIds && request.nodeIds[0];
    if (!nodeId) {
      throw new Error(`nodeIds is required for ${request.type}`);
    }
    const params = request.params ?? {};
    const relativeToId = params.relativeToId;
    if (typeof relativeToId !== "string") {
      throw new Error(`relativeToId is required for ${request.type}`);
    }
    const gap = typeof params.gap === "number" ? params.gap : 0;
    const align = params.align === "center" ? "center" : "start";

    const target = await getSceneNodeById(nodeId);
    const relativeTo = await getSceneNodeById(relativeToId);

    if (below) {
      target.y = relativeTo.y + relativeTo.height + gap;
      target.x =
        align === "center" ? relativeTo.x + (relativeTo.width - target.width) / 2 : relativeTo.x;
    } else {
      target.x = relativeTo.x + relativeTo.width + gap;
      target.y =
        align === "center" ? relativeTo.y + (relativeTo.height - target.height) / 2 : relativeTo.y;
    }

    return {
      nodeId: target.id,
      nodeName: target.name,
      x: target.x,
      y: target.y,
    };
  },
};

const handlers: Record<PluginToolName, Handler> = {
  get_document: {
    effect: "read",
    run: async (request) => {
      return serializeNode(figma.currentPage);
    },
  },
  get_selection: {
    effect: "read",
    run: async (request) => {
      return figma.currentPage.selection.map((node) => serializeNode(node));
    },
  },
  get_layout_tree: {
    effect: "read",
    run: async (request) => {
      const rootId = request.nodeIds?.[0];
      if (!rootId) throw new Error("rootId is required");
      return await getLayoutTree(rootId, Number(request.params?.maxNodes ?? 2000));
    },
  },
  audit_design: {
    effect: "read",
    run: async (request) => {
      const rootId = request.nodeIds?.[0];
      if (!rootId) throw new Error("rootId is required for audit_design");
      return await auditDesignTree(rootId, Number(request.params?.maxNodes ?? 2000));
    },
  },
  get_node: {
    effect: "read",
    run: async (request) => {
      const nodeId = request.nodeIds && request.nodeIds[0];
      if (!nodeId) {
        throw new Error("nodeIds is required for get_node");
      }
      const node = await figma.getNodeByIdAsync(nodeId);
      if (!node || node.type === "DOCUMENT") {
        throw new Error(`Node not found: ${nodeId}`);
      }
      const data = serializeNode(node as SceneNode);
      if (!request.params?.includePrototype) {
        return data;
      }
      requirePrototypes("get_node includePrototype");
      return { ...data, prototype: await scanPrototype(node) };
    },
  },
  get_prototype_connections: {
    effect: "read",
    run: async (request) => {
      requirePrototypes(request.type);
      const nodeId = request.nodeIds?.[0];
      const root = nodeId ? await figma.getNodeByIdAsync(nodeId) : figma.currentPage;
      if (!root || root.type === "DOCUMENT") {
        throw new Error(`Node not found: ${nodeId}`);
      }
      return await getPrototypeConnections(root, request.params);
    },
  },
  trace_prototype_flow: {
    effect: "read",
    run: async (request) => {
      requirePrototypes(request.type);
      const nodeId = request.nodeIds?.[0];
      if (!nodeId) {
        throw new Error("nodeId is required for trace_prototype_flow");
      }
      return await tracePrototypeFlow(await getSceneNodeById(nodeId), request.params);
    },
  },
  set_reactions: {
    effect: "write",
    run: async (request) => {
      requirePrototypes(request.type);
      const nodeId = request.nodeIds?.[0];
      if (!nodeId) {
        throw new Error("nodeIds is required for set_reactions");
      }
      const reactions = request.params?.reactions;
      if (!Array.isArray(reactions)) {
        throw new Error("reactions (array) is required for set_reactions");
      }

      const node = await getSceneNodeById(nodeId);
      if (!("setReactionsAsync" in node)) {
        throw new Error(
          `set_reactions: node does not support reactions: ${node.id} (${node.type})`
        );
      }
      const previousReactions = node.reactions;
      // With documentAccess "dynamic-page" the `reactions` property is read-only;
      // setReactionsAsync is the supported way to write it.
      await node.setReactionsAsync(reactions);

      return {
        nodeId: node.id,
        nodeName: node.name,
        previousReactions,
        reactions: node.reactions,
      };
    },
  },
  get_styles: {
    effect: "read",
    run: async (request) => {
      if (isFigJam()) {
        // FigJam has a limited style API — paint/text/effect/grid style
        // collections may not be available. Return what we can.
        let paintStyles: PaintStyle[] = [];
        let textStyles: TextStyle[] = [];
        let effectStyles: EffectStyle[] = [];
        try {
          paintStyles = await figma.getLocalPaintStylesAsync();
        } catch {
          // Paint styles may not be available in FigJam
        }
        try {
          textStyles = await figma.getLocalTextStylesAsync();
        } catch {
          // Text styles may not be available in FigJam
        }
        try {
          effectStyles = await figma.getLocalEffectStylesAsync();
        } catch {
          // Effect styles may not be available in FigJam
        }
        return {
          paints: paintStyles.map((style) => ({
            id: style.id,
            name: style.name,
            paints: style.paints,
          })),
          text: textStyles.map((style) => ({
            id: style.id,
            name: style.name,
            fontSize: style.fontSize,
            fontName: style.fontName,
            textDecoration: style.textDecoration,
            lineHeight: style.lineHeight,
            letterSpacing: style.letterSpacing,
          })),
          effects: effectStyles.map((style) => ({
            id: style.id,
            name: style.name,
            effects: style.effects,
          })),
          grids: [],
        };
      }

      const [paintStyles, textStyles, effectStyles, gridStyles] = await Promise.all([
        figma.getLocalPaintStylesAsync(),
        figma.getLocalTextStylesAsync(),
        figma.getLocalEffectStylesAsync(),
        figma.getLocalGridStylesAsync(),
      ]);
      return {
        paints: paintStyles.map((style) => ({
          id: style.id,
          name: style.name,
          paints: style.paints,
        })),
        text: textStyles.map((style) => ({
          id: style.id,
          name: style.name,
          fontSize: style.fontSize,
          fontName: style.fontName,
          textDecoration: style.textDecoration,
          lineHeight: style.lineHeight,
          letterSpacing: style.letterSpacing,
        })),
        effects: effectStyles.map((style) => ({
          id: style.id,
          name: style.name,
          effects: style.effects,
        })),
        grids: gridStyles.map((style) => ({
          id: style.id,
          name: style.name,
          layoutGrids: style.layoutGrids,
        })),
      };
    },
  },
  get_metadata: {
    effect: "read",
    run: async (request) => {
      return {
        editorType: figma.editorType,
        fileName: figma.root.name,
        currentPageId: figma.currentPage.id,
        currentPageName: figma.currentPage.name,
        pageCount: figma.root.children.length,
        pages: figma.root.children.map((page) => ({
          id: page.id,
          name: page.name,
        })),
      };
    },
  },
  get_design_context: {
    effect: "read",
    run: async (request) => {
      const depth = typeof request.params?.depth === "number" ? request.params.depth : 2;
      const serializeWithDepth = async (
        node: SerializableNode,
        currentDepth: number
      ): Promise<ReturnType<typeof serializeNode>> => {
        const serialized = serializeNode(node);
        if (currentDepth >= depth && serialized.children) {
          return {
            ...serialized,
            children: undefined,
            childCount:
              (node as ChildrenMixin & SceneNode).children?.filter((c) => c.visible !== false)
                .length ?? 0,
          } as ReturnType<typeof serializeNode> & { childCount: number };
        }
        if (serialized.children) {
          const childNodes = await Promise.all(
            serialized.children.map((child) => figma.getNodeByIdAsync(child.id))
          );
          const serializedChildren = await Promise.all(
            childNodes
              .filter(
                (n): n is SceneNode =>
                  n !== null && n.type !== "DOCUMENT" && "visible" in n && n.visible !== false
              )
              .map((n) => serializeWithDepth(n, currentDepth + 1))
          );
          return {
            ...serialized,
            children: serializedChildren,
          };
        }
        return serialized;
      };

      const selection = figma.currentPage.selection;
      const contextNodes =
        selection.length > 0
          ? await Promise.all(selection.map((node) => serializeWithDepth(node, 0)))
          : [await serializeWithDepth(figma.currentPage, 0)];

      return {
        fileName: figma.root.name,
        currentPage: {
          id: figma.currentPage.id,
          name: figma.currentPage.name,
        },
        selectionCount: selection.length,
        context: contextNodes,
      };
    },
  },
  get_variable_defs: {
    effect: "read",
    run: async (request) => {
      if (isFigJam()) {
        // FigJam may not support the full variables API.
        try {
          const collections = await figma.variables.getLocalVariableCollectionsAsync();
          const variableData = await Promise.all(
            collections.map(async (collection) => {
              const variables = await Promise.all(
                collection.variableIds.map((id) => figma.variables.getVariableByIdAsync(id))
              );
              return {
                id: collection.id,
                name: collection.name,
                modes: collection.modes.map((mode) => ({
                  modeId: mode.modeId,
                  name: mode.name,
                })),
                variables: variables
                  .filter((v): v is Variable => v !== null)
                  .map((variable) => ({
                    id: variable.id,
                    name: variable.name,
                    resolvedType: variable.resolvedType,
                    valuesByMode: Object.fromEntries(
                      Object.entries(variable.valuesByMode).map(([modeId, value]) => [
                        modeId,
                        serializeVariableValue(value),
                      ])
                    ),
                  })),
              };
            })
          );
          return {
            collections: variableData,
          };
        } catch {
          return {
            collections: [],
            note: "Variables are not available in FigJam",
          };
        }
      }

      const collections = await figma.variables.getLocalVariableCollectionsAsync();
      const variableData = await Promise.all(
        collections.map(async (collection) => {
          const variables = await Promise.all(
            collection.variableIds.map((id) => figma.variables.getVariableByIdAsync(id))
          );
          return {
            id: collection.id,
            name: collection.name,
            modes: collection.modes.map((mode) => ({
              modeId: mode.modeId,
              name: mode.name,
            })),
            variables: variables
              .filter((v): v is Variable => v !== null)
              .map((variable) => ({
                id: variable.id,
                name: variable.name,
                resolvedType: variable.resolvedType,
                valuesByMode: Object.fromEntries(
                  Object.entries(variable.valuesByMode).map(([modeId, value]) => [
                    modeId,
                    serializeVariableValue(value),
                  ])
                ),
              })),
          };
        })
      );
      return {
        collections: variableData,
      };
    },
  },
  get_screenshot: {
    effect: "read",
    run: async (request) => {
      const format =
        request.params?.format === "SVG" ||
        request.params?.format === "PDF" ||
        request.params?.format === "JPG" ||
        request.params?.format === "PNG"
          ? request.params.format
          : "PNG";
      const scale = typeof request.params?.scale === "number" ? request.params.scale : 2;
      const clip = request.params?.clip === true;

      let targetNodes: SceneNode[];
      if (request.nodeIds && request.nodeIds.length > 0) {
        const nodes = await Promise.all(request.nodeIds.map((id) => figma.getNodeByIdAsync(id)));
        targetNodes = nodes.filter(
          (node): node is SceneNode =>
            node !== null && node.type !== "DOCUMENT" && node.type !== "PAGE"
        );
      } else {
        targetNodes = [...figma.currentPage.selection];
      }

      if (targetNodes.length === 0) {
        throw new Error("No nodes to export. Select nodes or provide nodeIds.");
      }

      const exports = await Promise.all(
        targetNodes.map(async (node) => {
          const commonSettings = clip ? { contentsOnly: true, useAbsoluteBounds: true } : {};
          const settings: ExportSettings =
            format === "SVG"
              ? { format: "SVG", ...commonSettings }
              : format === "PDF"
                ? { format: "PDF", ...commonSettings }
                : format === "JPG"
                  ? {
                      format: "JPG",
                      constraint: { type: "SCALE", value: scale },
                      ...commonSettings,
                    }
                  : {
                      format: "PNG",
                      constraint: { type: "SCALE", value: scale },
                      ...commonSettings,
                    };

          const bytes = await node.exportAsync(settings);
          const base64 = figma.base64Encode(bytes);
          return {
            nodeId: node.id,
            nodeName: node.name,
            format,
            base64,
            width: node.width,
            height: node.height,
          };
        })
      );

      return {
        exports,
      };
    },
  },
  set_node_visibility: {
    effect: "write",
    run: async (request) => {
      const rawItems = request.params?.items;
      if (!Array.isArray(rawItems) || rawItems.length === 0) {
        throw new Error("items is required for set_node_visibility");
      }
      const items = rawItems as Array<{ nodeId: string; visible: boolean }>;
      const results: Array<
        | { nodeId: string; previousVisible: boolean; visible: boolean }
        | { nodeId: string; error: string }
      > = [];
      for (const { nodeId, visible } of items) {
        const node = await figma.getNodeByIdAsync(nodeId);
        if (!node || node.type === "DOCUMENT" || node.type === "PAGE") {
          results.push({ nodeId, error: `Node not found: ${nodeId}` });
          continue;
        }
        const sceneNode = node as SceneNode;
        const previousVisible = sceneNode.visible;
        sceneNode.visible = visible;
        results.push({ nodeId, previousVisible, visible });
      }
      return { results };
    },
  },
  set_text_content: {
    effect: "write",
    run: async (request) => {
      const nodeId = request.nodeIds && request.nodeIds[0];
      const text = request.params?.text;
      if (!nodeId) {
        throw new Error("nodeIds is required for set_text_content");
      }
      if (typeof text !== "string") {
        throw new Error("text is required for set_text_content");
      }

      const target = await getTextTargetById(nodeId, "set_text_content");
      await loadFontsForTextNode(target.text);

      const previousCharacters = target.text.characters;
      target.text.characters = text;

      return {
        nodeId: target.node.id,
        nodeName: target.node.name,
        previousCharacters,
        characters: target.text.characters,
      };
    },
  },
  set_text_properties: {
    effect: "write",
    run: async (request) => {
      const nodeId = request.nodeIds && request.nodeIds[0];
      if (!nodeId) {
        throw new Error("nodeIds is required for set_text_properties");
      }

      const target = await getTextTargetById(nodeId, "set_text_properties");
      const text = target.text;
      const params = request.params ?? {};
      const applied: Record<string, unknown> = {};

      await loadFontsForTextNode(text);

      if (typeof params.fontFamily === "string" || typeof params.fontStyle === "string") {
        const currentFontName = typeof text.fontName === "symbol" ? null : text.fontName;
        const nextFamily =
          typeof params.fontFamily === "string" ? params.fontFamily : currentFontName?.family;
        const nextStyle =
          typeof params.fontStyle === "string" ? params.fontStyle : currentFontName?.style;

        if (!nextFamily || !nextStyle) {
          throw new Error(
            "fontFamily and fontStyle must resolve to a concrete font for set_text_properties"
          );
        }

        text.fontName = await ensureFont(nextFamily, nextStyle);
        applied.fontName = text.fontName;
      }

      if (typeof params.fontSize === "number") {
        text.fontSize = params.fontSize;
        applied.fontSize = text.fontSize;
      }

      if (
        params.textAlignHorizontal !== undefined ||
        params.textAlignVertical !== undefined ||
        params.textAutoResize !== undefined
      ) {
        if (target.kind !== "text") {
          throw new Error(
            "textAlignHorizontal/textAlignVertical/textAutoResize are only supported on TEXT nodes — they do not exist on STICKY/SHAPE_WITH_TEXT text"
          );
        }
        const node = target.node;
        if (
          params.textAlignHorizontal === "LEFT" ||
          params.textAlignHorizontal === "CENTER" ||
          params.textAlignHorizontal === "RIGHT" ||
          params.textAlignHorizontal === "JUSTIFIED"
        ) {
          node.textAlignHorizontal = params.textAlignHorizontal;
          applied.textAlignHorizontal = node.textAlignHorizontal;
        }

        if (
          params.textAlignVertical === "TOP" ||
          params.textAlignVertical === "CENTER" ||
          params.textAlignVertical === "BOTTOM"
        ) {
          node.textAlignVertical = params.textAlignVertical;
          applied.textAlignVertical = node.textAlignVertical;
        }

        if (
          params.textAutoResize === "NONE" ||
          params.textAutoResize === "WIDTH_AND_HEIGHT" ||
          params.textAutoResize === "HEIGHT" ||
          params.textAutoResize === "TRUNCATE"
        ) {
          node.textAutoResize = params.textAutoResize;
          applied.textAutoResize = node.textAutoResize;
        }
      }

      if (typeof params.lineHeightPx === "number") {
        text.lineHeight = {
          unit: "PIXELS",
          value: params.lineHeightPx,
        };
        applied.lineHeight = text.lineHeight;
      }

      if (typeof params.letterSpacingPx === "number") {
        text.letterSpacing = {
          unit: "PIXELS",
          value: params.letterSpacingPx,
        };
        applied.letterSpacing = text.letterSpacing;
      }

      if (typeof params.fillHex === "string") {
        const fillOpacity = typeof params.fillOpacity === "number" ? params.fillOpacity : undefined;
        applyTextFill(text, params.fillHex, fillOpacity);
        applied.fillHex = params.fillHex;
        applied.fillOpacity = fillOpacity ?? 1;
      }

      const node = target.node;
      if (typeof params.x === "number" || typeof params.y === "number") {
        positionNode(node, params.x, params.y);
        applied.x = node.x;
        applied.y = node.y;
      }

      resizeNodeIfSupported(node, params.width, params.height);
      if (typeof params.width === "number" || typeof params.height === "number") {
        applied.width = node.width;
        applied.height = node.height;
      }

      return {
        nodeId: node.id,
        nodeName: node.name,
        applied,
      };
    },
  },
  set_node_properties: {
    effect: "write",
    run: async (request) => {
      const nodeIds = request.nodeIds;
      if (!nodeIds || nodeIds.length === 0) {
        throw new Error("nodeIds is required for set_node_properties");
      }

      // Transport/meta keys are not node properties.
      const { nodeIds: _batchIds, fileKey: _fileKey, ...params } = request.params ?? {};
      const hasUpdates = Object.keys(params).length > 0;

      if (!hasUpdates) {
        throw new Error("At least one property is required for set_node_properties");
      }

      // Resolve every node before mutating so a missing id cannot leave a
      // partial batch applied.
      const nodes = await Promise.all(nodeIds.map((id) => getSceneNodeById(id)));

      const applyUpdates = (node: SceneNode): Record<string, unknown> => {
        const applied: Record<string, unknown> = {};

        // Capture the id before the `in` narrowing below: when a property
        // exists on every SceneNode the else-branch narrows to `never`.
        const id = node.id;

        if (typeof params.name === "string") {
          node.name = params.name;
          applied.name = node.name;
        }

        if (typeof params.visible === "boolean") {
          node.visible = params.visible;
          applied.visible = node.visible;
        }

        if (typeof params.x === "number" || typeof params.y === "number") {
          if (!("x" in node) || !("y" in node)) {
            throw new Error(`Node does not support x/y positioning: ${id}`);
          }
          positionNode(node, params.x, params.y);
          applied.x = node.x;
          applied.y = node.y;
        }

        if (typeof params.width === "number" || typeof params.height === "number") {
          resizeNodeIfSupported(node, params.width, params.height);
          applied.width = node.width;
          applied.height = node.height;
        }

        if (typeof params.rotation === "number") {
          if (!("rotation" in node)) {
            throw new Error(`Node does not support rotation: ${id}`);
          }
          node.rotation = params.rotation;
          applied.rotation = node.rotation;
        }

        if (typeof params.opacity === "number") {
          if (!("opacity" in node)) {
            throw new Error(`Node does not support opacity: ${id}`);
          }
          node.opacity = params.opacity;
          applied.opacity = node.opacity;
        }

        if (typeof params.cornerRadius === "number") {
          if (!("cornerRadius" in node)) {
            throw new Error(`Node does not support cornerRadius: ${id}`);
          }
          const cornerNode = node as CornerMixin;
          cornerNode.cornerRadius = params.cornerRadius;
          applied.cornerRadius = cornerNode.cornerRadius;
        }

        return applied;
      };

      if (nodes.length === 1) {
        const node = nodes[0];
        const applied = applyUpdates(node);
        return {
          nodeId: node.id,
          nodeName: node.name,
          applied,
        };
      }

      const results = nodes.map((node) => ({
        nodeId: node.id,
        nodeName: node.name,
        applied: applyUpdates(node),
      }));
      return {
        updatedCount: results.length,
        results,
      };
    },
  },
  set_node_constraints: {
    effect: "write",
    run: async (request) => {
      if (isFigJam()) {
        throw new Error("set_node_constraints is not available in FigJam");
      }

      const nodeIds = request.nodeIds ?? [];
      if (nodeIds.length === 0) {
        throw new Error("nodeIds is required for set_node_constraints");
      }

      const horizontal = request.params?.horizontal;
      const vertical = request.params?.vertical;
      if (horizontal === undefined && vertical === undefined) {
        throw new Error("At least one of horizontal or vertical must be provided");
      }
      if (horizontal !== undefined && !isConstraintType(horizontal)) {
        throw new Error(`Invalid horizontal constraint: ${String(horizontal)}`);
      }
      if (vertical !== undefined && !isConstraintType(vertical)) {
        throw new Error(`Invalid vertical constraint: ${String(vertical)}`);
      }

      // Preflight every node before writing to avoid partial batch updates
      // caused by incompatible parents or unsupported node types.
      const nodes = await Promise.all(nodeIds.map((id) => getSceneNodeById(id)));
      const targets = nodes.map((node) => {
        if (!("constraints" in node)) {
          throw new Error(`Node does not support constraints: ${node.id} (${node.type})`);
        }
        // Constraints are relative to the containing frame. Group and boolean
        // operation nodes do not expose constraints themselves, but their
        // descendants can still use them.
        let containingFrame = node.parent;
        while (
          containingFrame &&
          containingFrame.type !== "FRAME" &&
          containingFrame.type !== "COMPONENT" &&
          containingFrame.type !== "INSTANCE"
        ) {
          containingFrame = containingFrame.parent;
        }
        if (!containingFrame) {
          throw new Error(`Constraints require a containing frame: ${node.id}`);
        }

        // Direct children in Auto Layout must be absolutely positioned for
        // constraints to take effect; do not implicitly change layoutPositioning.
        if (
          node.parent === containingFrame &&
          containingFrame.layoutMode !== "NONE" &&
          (!("layoutPositioning" in node) || node.layoutPositioning !== "ABSOLUTE")
        ) {
          throw new Error(
            `Constraints are not effective for auto-layout children unless layoutPositioning is ABSOLUTE: ${node.id}`
          );
        }
        return node;
      });

      const previous = targets.map((node) => ({ ...node.constraints }));
      let attemptedIndex = -1;
      try {
        for (let i = 0; i < targets.length; i++) {
          attemptedIndex = i;
          // Assigning native constraints does not resize or reposition the node.
          targets[i].constraints = {
            horizontal: horizontal ?? previous[i].horizontal,
            vertical: vertical ?? previous[i].vertical,
          };
        }
      } catch (err) {
        // Roll back best-effort if Figma rejects a setter mid-batch.
        for (let i = attemptedIndex; i >= 0; i--) {
          try {
            targets[i].constraints = previous[i];
          } catch {
            // Keep the original error; some nodes may prohibit reverting.
          }
        }
        throw err;
      }

      const results = targets.map((node, index) => ({
        nodeId: node.id,
        nodeName: node.name,
        previous: previous[index],
        constraints: { ...node.constraints },
      }));
      return results.length === 1 ? results[0] : { updatedCount: results.length, results };
    },
  },
  apply_paint_style: {
    effect: "write",
    run: async (request) => {
      if (figma.editorType !== "figma") {
        throw new Error("apply_paint_style is only available in Figma Design");
      }

      const nodeIds = request.nodeIds ?? [];
      if (nodeIds.length === 0) {
        throw new Error("nodeIds is required for apply_paint_style");
      }

      const styleId = request.params?.styleId;
      if (typeof styleId !== "string" || !styleId.trim()) {
        throw new Error("styleId is required for apply_paint_style");
      }
      const target = request.params?.target ?? "fill";
      if (target !== "fill" && target !== "stroke") {
        throw new Error("target must be fill or stroke");
      }

      const style = await figma.getStyleByIdAsync(styleId);
      if (!style || style.type !== "PAINT") {
        throw new Error(`Paint Style not found: ${styleId}`);
      }
      const localStyles = await figma.getLocalPaintStylesAsync();
      if (!localStyles.some((localStyle) => localStyle.id === style.id)) {
        throw new Error(`Paint Style is not local to this file: ${styleId}`);
      }

      const applyToNode = async (nodeId: string) => {
        const node = await getSceneNodeById(nodeId);
        let previousStyleId: string | "mixed";
        let linkedStyleId: string | "mixed";

        if (target === "fill") {
          if (
            !("setFillStyleIdAsync" in node) ||
            typeof node.setFillStyleIdAsync !== "function" ||
            !("fillStyleId" in node)
          ) {
            throw new Error(`Node does not support fill styles: ${node.id} (${node.type})`);
          }
          previousStyleId = typeof node.fillStyleId === "symbol" ? "mixed" : node.fillStyleId;
          await node.setFillStyleIdAsync(style.id);
          linkedStyleId = typeof node.fillStyleId === "symbol" ? "mixed" : node.fillStyleId;
        } else {
          if (
            !("setStrokeStyleIdAsync" in node) ||
            typeof node.setStrokeStyleIdAsync !== "function" ||
            !("strokeStyleId" in node)
          ) {
            throw new Error(`Node does not support stroke styles: ${node.id} (${node.type})`);
          }
          previousStyleId = typeof node.strokeStyleId === "symbol" ? "mixed" : node.strokeStyleId;
          await node.setStrokeStyleIdAsync(style.id);
          linkedStyleId = typeof node.strokeStyleId === "symbol" ? "mixed" : node.strokeStyleId;
        }

        if (linkedStyleId !== style.id) {
          throw new Error(`Figma did not confirm the ${target} style link on ${node.id}`);
        }
        return {
          nodeId: node.id,
          nodeName: node.name,
          target,
          styleId: style.id,
          styleName: style.name,
          previousStyleId,
          linkedStyleId,
          verified: true,
        };
      };

      if (nodeIds.length === 1) {
        return await applyToNode(nodeIds[0]);
      }

      // Batch failures are independent, matching other per-item editing tools.
      const results = [];
      for (const nodeId of nodeIds) {
        try {
          results.push(await applyToNode(nodeId));
        } catch (error) {
          results.push({
            nodeId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return {
        updatedCount: results.filter((result) => "verified" in result).length,
        failedCount: results.filter((result) => "error" in result).length,
        results,
      };
    },
  },
  set_solid_fill: {
    effect: "write",
    run: async (request) => {
      const nodeId = request.nodeIds && request.nodeIds[0];
      if (!nodeId) {
        throw new Error("nodeIds is required for set_solid_fill");
      }

      const node = await getSceneNodeById(nodeId);
      const params = request.params ?? {};

      if (typeof params.hex !== "string") {
        throw new Error("hex is required");
      }
      const target = params.target === "stroke" ? "stroke" : "fill";
      const opacity = typeof params.opacity === "number" ? params.opacity : undefined;

      setSolidFill(node, params.hex, opacity, target);

      return {
        nodeId: node.id,
        nodeName: node.name,
        applied: {
          target,
          hex: params.hex,
          opacity: opacity ?? 1,
        },
      };
    },
  },
  set_gradient_fill: {
    effect: "write",
    run: async (request) => {
      const nodeId = request.nodeIds && request.nodeIds[0];
      if (!nodeId) {
        throw new Error("nodeIds is required for set_gradient_fill");
      }

      const node = await getSceneNodeById(nodeId);
      const params = request.params ?? {};

      const target = params.target === "stroke" ? "stroke" : "fill";
      if (target === "fill" && !("fills" in node)) {
        throw new Error(`Node does not support fills: ${node.id}`);
      }
      if (target === "stroke" && !("strokes" in node)) {
        throw new Error(`Node does not support strokes: ${node.id}`);
      }

      const gradientType =
        typeof params.gradientType === "string" ? (params.gradientType as string) : "LINEAR";
      const paintType = `GRADIENT_${gradientType}` as GradientPaintType;
      if (
        paintType !== "GRADIENT_LINEAR" &&
        paintType !== "GRADIENT_RADIAL" &&
        paintType !== "GRADIENT_ANGULAR" &&
        paintType !== "GRADIENT_DIAMOND"
      ) {
        throw new Error(`Unsupported gradient type: ${gradientType}`);
      }

      if (!Array.isArray(params.gradientStops) || params.gradientStops.length < 2) {
        throw new Error("gradientStops must have at least 2 entries");
      }
      const stops = params.gradientStops as GradientStopInput[];

      const transform =
        Array.isArray(params.gradientTransform) && params.gradientTransform.length === 2
          ? (params.gradientTransform as Transform)
          : undefined;

      const opacity = typeof params.opacity === "number" ? params.opacity : undefined;

      const paint = buildGradientPaint(paintType, stops, transform, opacity);

      if (target === "fill") {
        (node as GeometryMixin & { fills: ReadonlyArray<Paint> }).fills = [paint];
      } else {
        (node as GeometryMixin & { strokes: ReadonlyArray<Paint> }).strokes = [paint];
      }

      return {
        nodeId: node.id,
        nodeName: node.name,
        applied: {
          target,
          gradientType: paintType,
          stops: paint.gradientStops.length,
        },
      };
    },
  },
  set_effects: {
    effect: "write",
    run: async (request) => {
      const nodeId = request.nodeIds && request.nodeIds[0];
      if (!nodeId) {
        throw new Error("nodeIds is required for set_effects");
      }

      const node = await getSceneNodeById(nodeId);
      if (!("effects" in node)) {
        throw new Error(`Node does not support effects: ${node.id}`);
      }

      const params = request.params ?? {};
      if (!Array.isArray(params.effects)) {
        throw new Error("effects must be an array (pass [] to clear)");
      }

      const built = (params.effects as Array<Record<string, unknown>>).map((raw, i): Effect => {
        const type = raw.type;
        if (type === "DROP_SHADOW" || type === "INNER_SHADOW") {
          if (typeof raw.color !== "string") {
            throw new Error(`effects[${i}].color must be a hex string`);
          }
          const offset = raw.offset as { x?: unknown; y?: unknown } | undefined;
          if (!offset || typeof offset.x !== "number" || typeof offset.y !== "number") {
            throw new Error(`effects[${i}].offset must be {x,y} numbers`);
          }
          if (typeof raw.radius !== "number") {
            throw new Error(`effects[${i}].radius must be a number`);
          }
          const rgb = parseHexColor(raw.color);
          const alpha = typeof raw.opacity === "number" ? raw.opacity : 1;
          return {
            type,
            color: { r: rgb.r, g: rgb.g, b: rgb.b, a: alpha },
            offset: { x: offset.x, y: offset.y },
            radius: raw.radius,
            spread: typeof raw.spread === "number" ? raw.spread : 0,
            visible: raw.visible === undefined ? true : Boolean(raw.visible),
            blendMode: typeof raw.blendMode === "string" ? (raw.blendMode as BlendMode) : "NORMAL",
          };
        }
        if (type === "LAYER_BLUR" || type === "BACKGROUND_BLUR") {
          if (typeof raw.radius !== "number") {
            throw new Error(`effects[${i}].radius must be a number`);
          }
          return {
            type,
            radius: raw.radius,
            visible: raw.visible === undefined ? true : Boolean(raw.visible),
          } as Effect;
        }
        throw new Error(`Unsupported effect type at effects[${i}]: ${String(type)}`);
      });

      (node as BlendMixin & { effects: ReadonlyArray<Effect> }).effects = built;

      return {
        nodeId: node.id,
        nodeName: node.name,
        applied: { count: built.length },
      };
    },
  },
  set_stroke_properties: {
    effect: "write",
    run: async (request) => {
      const nodeId = request.nodeIds && request.nodeIds[0];
      if (!nodeId) {
        throw new Error("nodeIds is required for set_stroke_properties");
      }

      const node = await getSceneNodeById(nodeId);
      const params = request.params ?? {};
      const applied: Record<string, unknown> = {};

      if (typeof params.strokeWeight === "number") {
        if (!("strokeWeight" in node)) {
          throw new Error(`Node does not support strokeWeight: ${node.id}`);
        }
        (node as MinimalStrokesMixin).strokeWeight = params.strokeWeight;
        applied.strokeWeight = params.strokeWeight;
      }

      if (
        params.strokeAlign === "INSIDE" ||
        params.strokeAlign === "OUTSIDE" ||
        params.strokeAlign === "CENTER"
      ) {
        if (!("strokeAlign" in node)) {
          throw new Error(`Node does not support strokeAlign: ${node.id}`);
        }
        (node as MinimalStrokesMixin).strokeAlign = params.strokeAlign;
        applied.strokeAlign = params.strokeAlign;
      }

      if (Array.isArray(params.dashPattern)) {
        if (!("dashPattern" in node)) {
          throw new Error(`Node does not support dashPattern: ${node.id}`);
        }
        const pattern = (params.dashPattern as unknown[]).map((n, i) => {
          if (typeof n !== "number" || n < 0) {
            throw new Error(`dashPattern[${i}] must be a non-negative number`);
          }
          return n;
        });
        (node as MinimalStrokesMixin).dashPattern = pattern;
        applied.dashPattern = pattern;
      }

      if (typeof params.strokeCap === "string") {
        if (!("strokeCap" in node)) {
          throw new Error(`Node does not support strokeCap: ${node.id}`);
        }
        (node as SceneNode & { strokeCap: StrokeCap }).strokeCap = params.strokeCap as StrokeCap;
        applied.strokeCap = params.strokeCap;
      }

      if (typeof params.strokeJoin === "string") {
        if (!("strokeJoin" in node)) {
          throw new Error(`Node does not support strokeJoin: ${node.id}`);
        }
        (node as SceneNode & { strokeJoin: StrokeJoin }).strokeJoin =
          params.strokeJoin as StrokeJoin;
        applied.strokeJoin = params.strokeJoin;
      }

      return {
        nodeId: node.id,
        nodeName: node.name,
        applied,
      };
    },
  },
  set_auto_layout: {
    effect: "write",
    run: async (request) => {
      if (isFigJam()) {
        throw new Error("set_auto_layout is not available in FigJam");
      }
      const nodeId = request.nodeIds && request.nodeIds[0];
      if (!nodeId) {
        throw new Error("nodeIds is required for set_auto_layout");
      }

      const node = await getSceneNodeById(nodeId);
      if (node.type === "SECTION") {
        throw new Error(`Auto-layout is not supported on sections in Figma's API: ${node.id}`);
      }
      if (!("layoutMode" in node)) {
        throw new Error(`Node does not support auto-layout: ${node.id}`);
      }
      const frame = node as FrameNode;
      const params = request.params ?? {};
      const applied: Record<string, unknown> = {};

      if (
        params.layoutMode === "NONE" ||
        params.layoutMode === "HORIZONTAL" ||
        params.layoutMode === "VERTICAL"
      ) {
        frame.layoutMode = params.layoutMode;
        applied.layoutMode = params.layoutMode;
      }

      if (typeof params.itemSpacing === "number") {
        frame.itemSpacing = params.itemSpacing;
        applied.itemSpacing = params.itemSpacing;
      }
      if (typeof params.counterAxisSpacing === "number") {
        (frame as FrameNode & { counterAxisSpacing: number }).counterAxisSpacing =
          params.counterAxisSpacing;
        applied.counterAxisSpacing = params.counterAxisSpacing;
      }

      if (typeof params.paddingTop === "number") {
        frame.paddingTop = params.paddingTop;
        applied.paddingTop = params.paddingTop;
      }
      if (typeof params.paddingRight === "number") {
        frame.paddingRight = params.paddingRight;
        applied.paddingRight = params.paddingRight;
      }
      if (typeof params.paddingBottom === "number") {
        frame.paddingBottom = params.paddingBottom;
        applied.paddingBottom = params.paddingBottom;
      }
      if (typeof params.paddingLeft === "number") {
        frame.paddingLeft = params.paddingLeft;
        applied.paddingLeft = params.paddingLeft;
      }

      if (
        params.primaryAxisAlignItems === "MIN" ||
        params.primaryAxisAlignItems === "MAX" ||
        params.primaryAxisAlignItems === "CENTER" ||
        params.primaryAxisAlignItems === "SPACE_BETWEEN"
      ) {
        frame.primaryAxisAlignItems = params.primaryAxisAlignItems;
        applied.primaryAxisAlignItems = params.primaryAxisAlignItems;
      }
      if (
        params.counterAxisAlignItems === "MIN" ||
        params.counterAxisAlignItems === "MAX" ||
        params.counterAxisAlignItems === "CENTER" ||
        params.counterAxisAlignItems === "BASELINE"
      ) {
        frame.counterAxisAlignItems = params.counterAxisAlignItems;
        applied.counterAxisAlignItems = params.counterAxisAlignItems;
      }

      if (params.primaryAxisSizingMode === "FIXED" || params.primaryAxisSizingMode === "AUTO") {
        frame.primaryAxisSizingMode = params.primaryAxisSizingMode;
        applied.primaryAxisSizingMode = params.primaryAxisSizingMode;
      }
      if (params.counterAxisSizingMode === "FIXED" || params.counterAxisSizingMode === "AUTO") {
        frame.counterAxisSizingMode = params.counterAxisSizingMode;
        applied.counterAxisSizingMode = params.counterAxisSizingMode;
      }

      if (params.layoutWrap === "NO_WRAP" || params.layoutWrap === "WRAP") {
        (frame as FrameNode & { layoutWrap: "NO_WRAP" | "WRAP" }).layoutWrap = params.layoutWrap;
        applied.layoutWrap = params.layoutWrap;
      }

      return {
        nodeId: node.id,
        nodeName: node.name,
        applied,
      };
    },
  },
  create_page: {
    effect: "write",
    run: async (request) => {
      const params = request.params ?? {};
      const page = figma.createPage();

      if (typeof params.name === "string") {
        page.name = params.name;
      }

      // The document is loaded with `documentAccess: "dynamic-page"`, so the
      // page must be switched with the async setter — assigning
      // `figma.currentPage` directly throws there.
      if (params.setAsCurrent === true) {
        await figma.setCurrentPageAsync(page);
      }

      return {
        pageId: page.id,
        pageName: page.name,
        index: figma.root.children.indexOf(page),
        isCurrentPage: figma.currentPage.id === page.id,
      };
    },
  },
  create_frame: {
    effect: "write",
    run: async (request) => {
      const params = request.params ?? {};
      const frame = figma.createFrame();

      if (typeof params.name === "string") {
        frame.name = params.name;
      }

      const width = typeof params.width === "number" ? params.width : 100;
      const height = typeof params.height === "number" ? params.height : 100;
      frame.resize(width, height);

      if (typeof params.fillHex === "string") {
        const fillOpacity = typeof params.fillOpacity === "number" ? params.fillOpacity : undefined;
        setSolidFill(frame, params.fillHex, fillOpacity);
      }

      await appendToParentIfProvided(frame, params.parentId);
      positionNode(frame, params.x, params.y);

      return {
        nodeId: frame.id,
        nodeName: frame.name,
        parentId: frame.parent?.id,
        x: frame.x,
        y: frame.y,
        width: frame.width,
        height: frame.height,
      };
    },
  },
  create_section: {
    effect: "write",
    run: async (request) => {
      const params = request.params ?? {};
      const section = figma.createSection();

      if (typeof params.name === "string") {
        section.name = params.name;
      }

      const width = typeof params.width === "number" ? params.width : 100;
      const height = typeof params.height === "number" ? params.height : 100;
      section.resize(Math.max(width, 0.01), Math.max(height, 0.01));

      if (typeof params.fillHex === "string") {
        const fillOpacity = typeof params.fillOpacity === "number" ? params.fillOpacity : undefined;
        setSolidFill(section, params.fillHex, fillOpacity);
      }

      if (typeof params.sectionContentsHidden === "boolean") {
        section.sectionContentsHidden = params.sectionContentsHidden;
      }

      try {
        await appendToParentIfProvided(section, params.parentId);
      } catch (e) {
        section.remove();
        throw new Error(
          `Failed to append section to parent: ${e instanceof Error ? e.message : String(e)}`
        );
      }
      positionNode(section, params.x, params.y);

      return {
        nodeId: section.id,
        nodeName: section.name,
        parentId: section.parent?.id,
        x: section.x,
        y: section.y,
        width: section.width,
        height: section.height,
      };
    },
  },
  create_text: {
    effect: "write",
    run: async (request) => {
      const params = request.params ?? {};
      const text = figma.createText();

      const fontFamily = typeof params.fontFamily === "string" ? params.fontFamily : "Inter";
      const fontStyle = typeof params.fontStyle === "string" ? params.fontStyle : "Regular";
      text.fontName = await ensureFont(fontFamily, fontStyle);

      if (typeof params.name === "string") {
        text.name = params.name;
      }
      if (typeof params.characters === "string") {
        text.characters = params.characters;
      }
      if (typeof params.fontSize === "number") {
        text.fontSize = params.fontSize;
      }
      if (typeof params.fillHex === "string") {
        const fillOpacity = typeof params.fillOpacity === "number" ? params.fillOpacity : undefined;
        applyTextFill(text, params.fillHex, fillOpacity);
      }

      if (
        params.textAlignHorizontal === "LEFT" ||
        params.textAlignHorizontal === "CENTER" ||
        params.textAlignHorizontal === "RIGHT" ||
        params.textAlignHorizontal === "JUSTIFIED"
      ) {
        text.textAlignHorizontal = params.textAlignHorizontal;
      }

      if (
        params.textAutoResize === "NONE" ||
        params.textAutoResize === "WIDTH_AND_HEIGHT" ||
        params.textAutoResize === "HEIGHT" ||
        params.textAutoResize === "TRUNCATE"
      ) {
        text.textAutoResize = params.textAutoResize;
      }

      resizeNodeIfSupported(text, params.width, params.height);
      await appendToParentIfProvided(text, params.parentId);
      positionNode(text, params.x, params.y);

      return {
        nodeId: text.id,
        nodeName: text.name,
        parentId: text.parent?.id,
        characters: text.characters,
        x: text.x,
        y: text.y,
        width: text.width,
        height: text.height,
      };
    },
  },
  create_shape: {
    effect: "write",
    run: async (request) => {
      const params = request.params ?? {};
      const shapeType = params.shapeType;
      let node: SceneNode;

      if (shapeType === "ELLIPSE") {
        node = figma.createEllipse();
      } else if (shapeType === "LINE") {
        node = figma.createLine();
      } else {
        node = figma.createRectangle();
      }

      if (typeof params.name === "string") {
        node.name = params.name;
      }

      resizeNodeIfSupported(node, params.width, params.height);

      if (typeof params.rotation === "number" && "rotation" in node) {
        node.rotation = params.rotation;
      }

      if (shapeType === "LINE" && typeof params.fillHex === "string") {
        throw new Error("LINE shapes do not support fillHex — use strokeHex instead");
      }

      if (typeof params.fillHex === "string") {
        const fillOpacity = typeof params.fillOpacity === "number" ? params.fillOpacity : undefined;
        setSolidFill(node, params.fillHex, fillOpacity);
      }

      if (shapeType === "LINE" && typeof params.strokeHex !== "string") {
        throw new Error(
          "LINE shapes require strokeHex (lines have no fill, so without a stroke they are invisible)"
        );
      }

      if (typeof params.strokeHex === "string") {
        // Captured before the guard: every shape created above has `strokes`,
        // so TypeScript narrows `node` to `never` inside it.
        const shapeId = node.id;
        if (!("strokes" in node)) {
          throw new Error(`Node does not support strokes: ${shapeId}`);
        }
        const strokeOpacity =
          typeof params.strokeOpacity === "number" ? params.strokeOpacity : undefined;
        setSolidFill(node, params.strokeHex, strokeOpacity, "stroke");
      }

      if ("strokeWeight" in node && typeof params.strokeWeight === "number") {
        node.strokeWeight = params.strokeWeight;
      }

      if (typeof params.cornerRadius === "number" && "cornerRadius" in node) {
        node.cornerRadius = params.cornerRadius;
      }

      await appendToParentIfProvided(node, params.parentId);
      positionNode(node, params.x, params.y);

      return {
        nodeId: node.id,
        nodeName: node.name,
        shapeType,
        parentId: node.parent?.id,
        x: "x" in node ? node.x : undefined,
        y: "y" in node ? node.y : undefined,
        width: "width" in node ? node.width : undefined,
        height: "height" in node ? node.height : undefined,
      };
    },
  },
  create_image: {
    effect: "write",
    run: async (request) => {
      const params = request.params ?? {};
      if (typeof params.imageBase64 !== "string" || params.imageBase64.length === 0) {
        throw new Error("imageBase64 is required for create_image");
      }

      const image = figma.createImage(decodeBase64ToBytes(params.imageBase64));
      const imageSize = await image.getSizeAsync();
      const node = figma.createRectangle();

      if (typeof params.name === "string") {
        node.name = params.name;
      }

      const aspectRatio = imageSize.width / imageSize.height;
      const width =
        typeof params.width === "number"
          ? params.width
          : typeof params.height === "number"
            ? params.height * aspectRatio
            : imageSize.width;
      const height =
        typeof params.height === "number"
          ? params.height
          : typeof params.width === "number"
            ? params.width / aspectRatio
            : imageSize.height;

      node.resize(width, height);
      node.fills = [
        {
          type: "IMAGE",
          imageHash: image.hash,
          scaleMode: params.scaleMode === "FIT" ? "FIT" : "FILL",
        },
      ];

      if (typeof params.cornerRadius === "number") {
        node.cornerRadius = params.cornerRadius;
      }

      await appendToParentIfProvided(node, params.parentId);
      positionNode(node, params.x, params.y);

      return {
        nodeId: node.id,
        nodeName: node.name,
        parentId: node.parent?.id,
        x: node.x,
        y: node.y,
        width: node.width,
        height: node.height,
        imageHash: image.hash,
      };
    },
  },
  create_svg: {
    effect: "write",
    run: async (request) => {
      const params = request.params ?? {};
      if (typeof params.svgText !== "string" || params.svgText.trim().length === 0) {
        throw new Error("svgText is required for create_svg");
      }

      // Validate the destination before creating anything. createNodeFromSvg
      // immediately inserts a node on the current page, so resolving the
      // parent afterwards could leave an orphan behind when parentId is bad.
      const parent =
        typeof params.parentId === "string" ? await getParentNodeById(params.parentId) : undefined;

      const node = figma.createNodeFromSvg(params.svgText);
      try {
        if (typeof params.name === "string") {
          node.name = params.name;
        }

        resizeNodeIfSupported(node, params.width, params.height);
        parent?.appendChild(node);
        positionNode(node, params.x, params.y);
      } catch (error) {
        node.remove();
        throw error;
      }

      return {
        nodeId: node.id,
        nodeName: node.name,
        nodeType: node.type,
        parentId: node.parent?.id,
        x: node.x,
        y: node.y,
        width: node.width,
        height: node.height,
        childCount: node.children.length,
      };
    },
  },
  create_sticky: {
    effect: "write",
    run: async (request) => {
      requireFigJamApi("create_sticky", "createSticky", figma.createSticky);

      const sticky = figma.createSticky();
      const params = request.params ?? {};

      if (typeof params.name === "string") {
        sticky.name = params.name;
      }
      if (typeof params.characters === "string") {
        try {
          const currentFont = sticky.text.fontName;
          if (typeof currentFont !== "symbol") {
            await figma.loadFontAsync(currentFont);
          }
          sticky.text.characters = params.characters;
        } catch (e) {
          sticky.remove();
          throw new Error(
            `Failed to set sticky text: ${e instanceof Error ? e.message : String(e)}`
          );
        }
      }

      if (typeof params.isWideWidth === "boolean") {
        sticky.isWideWidth = params.isWideWidth;
      }

      try {
        await appendToParentIfProvided(sticky, params.parentId);
      } catch (e) {
        sticky.remove();
        throw new Error(
          `Failed to append sticky to parent: ${e instanceof Error ? e.message : String(e)}`
        );
      }
      positionNode(sticky, params.x, params.y);

      return {
        nodeId: sticky.id,
        nodeName: sticky.name,
        parentId: sticky.parent?.id,
        x: sticky.x,
        y: sticky.y,
        width: sticky.width,
        height: sticky.height,
      };
    },
  },
  create_shape_with_text: {
    effect: "write",
    run: async (request) => {
      requireFigJamApi("create_shape_with_text", "createShapeWithText", figma.createShapeWithText);

      const params = request.params ?? {};
      const shape = figma.createShapeWithText();

      if (typeof params.name === "string") {
        shape.name = params.name;
      }

      if (typeof params.shapeType === "string") {
        shape.shapeType = params.shapeType as ShapeWithTextNode["shapeType"];
      }

      resizeNodeIfSupported(shape, params.width, params.height);

      if (typeof params.rotation === "number") {
        shape.rotation = params.rotation;
      }

      if (typeof params.fillHex === "string") {
        const fillOpacity = typeof params.fillOpacity === "number" ? params.fillOpacity : undefined;
        setSolidFill(shape, params.fillHex, fillOpacity);
      }

      if (typeof params.strokeHex === "string") {
        const strokeOpacity =
          typeof params.strokeOpacity === "number" ? params.strokeOpacity : undefined;
        setSolidFill(shape, params.strokeHex, strokeOpacity, "stroke");
      }
      if (typeof params.strokeWeight === "number") {
        shape.strokeWeight = params.strokeWeight;
      }

      if (typeof params.textFillHex === "string") {
        const textFillOpacity =
          typeof params.textFillOpacity === "number" ? params.textFillOpacity : undefined;
        applyTextFill(shape.text, params.textFillHex, textFillOpacity);
      }

      if (typeof params.characters === "string") {
        try {
          // The sublayer's current font must be loaded before any text edit.
          const currentFont = shape.text.fontName;
          if (typeof currentFont !== "symbol") {
            await figma.loadFontAsync(currentFont);
          }
          if (typeof params.fontFamily === "string" || typeof params.fontStyle === "string") {
            shape.text.fontName = await ensureFont(
              typeof params.fontFamily === "string" ? params.fontFamily : "Inter",
              typeof params.fontStyle === "string" ? params.fontStyle : "Regular"
            );
          }
          shape.text.characters = params.characters;
          if (typeof params.fontSize === "number") {
            shape.text.fontSize = params.fontSize;
          }
        } catch (e) {
          shape.remove();
          throw new Error(
            `Failed to set shape text: ${e instanceof Error ? e.message : String(e)}`
          );
        }
      }

      try {
        await appendToParentIfProvided(shape, params.parentId);
      } catch (e) {
        shape.remove();
        throw new Error(
          `Failed to append shape to parent: ${e instanceof Error ? e.message : String(e)}`
        );
      }
      positionNode(shape, params.x, params.y);

      return {
        nodeId: shape.id,
        nodeName: shape.name,
        parentId: shape.parent?.id,
        shapeType: shape.shapeType,
        characters: shape.text.characters,
        x: shape.x,
        y: shape.y,
        width: shape.width,
        height: shape.height,
      };
    },
  },
  create_tree: {
    effect: "write",
    run: async (request) => {
      if (isFigJam()) throw new Error("create_tree is not available in FigJam");
      const params = request.params ?? {};
      const parent =
        typeof params.parentId === "string"
          ? await getParentNodeById(params.parentId)
          : figma.currentPage;
      // The server validated root against TreeNodeSpec's zod schema.
      return buildTree(params.root as TreeNodeSpec, parent);
    },
  },
  batch_update_nodes: {
    effect: "write",
    run: async (request) => {
      const updates = request.params?.updates;
      if (!Array.isArray(updates) || updates.length === 0) {
        throw new Error("batch_update_nodes requires a non-empty updates array");
      }
      return batchUpdateNodes(updates as BatchNodeUpdate[]);
    },
  },
  snapshot_design: {
    effect: "write",
    run: async (request) => {
      const nodeId = request.nodeIds?.[0];
      if (!nodeId) throw new Error("nodeId is required for snapshot_design");
      const label = typeof request.params?.label === "string" ? request.params.label : undefined;
      return createDesignSnapshot(nodeId, label);
    },
  },
  restore_design_snapshot: {
    effect: "write",
    run: async (request) => {
      const snapshotId = request.params?.snapshotId;
      if (typeof snapshotId !== "string" || !snapshotId) {
        throw new Error("snapshotId is required for restore_design_snapshot");
      }
      const removeCurrent = request.params?.removeCurrent !== false;
      return restoreDesignSnapshot(snapshotId, removeCurrent);
    },
  },
  list_design_snapshots: {
    effect: "read",
    run: async () => listDesignSnapshots(),
  },
  create_connector: {
    effect: "write",
    run: async (request) => {
      requireFigJamApi("create_connector", "createConnector", figma.createConnector);

      const connector = figma.createConnector();
      const params = request.params ?? {};

      if (typeof params.name === "string") {
        connector.name = params.name;
      }

      try {
        // Schema-level refines already require anchors to come with their
        // nodeId; this guard protects direct requests that skip them.
        const anchorMagnet = (
          anchor: unknown
        ): "NONE" | "AUTO" | "TOP" | "LEFT" | "BOTTOM" | "RIGHT" | "CENTER" => {
          if (anchor === "top") return "TOP";
          if (anchor === "bottom") return "BOTTOM";
          if (anchor === "left") return "LEFT";
          if (anchor === "right") return "RIGHT";
          return "AUTO";
        };

        if (typeof params.startNodeId === "string") {
          connector.connectorStart = {
            endpointNodeId: params.startNodeId,
            magnet: anchorMagnet(params.startAnchor),
          };
        } else if (params.startAnchor !== undefined) {
          throw new Error("startAnchor requires startNodeId");
        } else if (typeof params.startX === "number" && typeof params.startY === "number") {
          connector.connectorStart = {
            position: { x: params.startX, y: params.startY },
          };
        }

        if (typeof params.endNodeId === "string") {
          connector.connectorEnd = {
            endpointNodeId: params.endNodeId,
            magnet: anchorMagnet(params.endAnchor),
          };
        } else if (params.endAnchor !== undefined) {
          throw new Error("endAnchor requires endNodeId");
        } else if (typeof params.endX === "number" && typeof params.endY === "number") {
          connector.connectorEnd = {
            position: { x: params.endX, y: params.endY },
          };
        }

        if (typeof params.strokeWeight === "number") {
          connector.strokeWeight = params.strokeWeight;
        }
        if (typeof params.strokeHex === "string") {
          setSolidFill(connector, params.strokeHex, undefined, "stroke");
        }

        await appendToParentIfProvided(connector, params.parentId);
      } catch (e) {
        connector.remove();
        throw new Error(
          `Failed to create connector: ${e instanceof Error ? e.message : String(e)}`
        );
      }

      return {
        nodeId: connector.id,
        nodeName: connector.name,
        parentId: connector.parent?.id,
      };
    },
  },
  import_html_layers: {
    effect: "write",
    run: async (request) => {
      const params = request.params ?? {};
      const root = params.layers as
        { type?: unknown; width?: unknown; height?: unknown } | undefined;
      if (!root || typeof root !== "object" || typeof root.type !== "string") {
        throw new Error("layers (an html-figma LayerNode tree) is required for import_html_layers");
      }

      const wrapper = figma.createFrame();
      wrapper.name =
        typeof params.name === "string" && params.name.length > 0 ? params.name : "imported layers";
      const rootWidth = typeof root.width === "number" ? root.width : 100;
      const rootHeight = typeof root.height === "number" ? root.height : 100;
      wrapper.resize(Math.max(rootWidth, 1), Math.max(rootHeight, 1));
      wrapper.fills = [];
      wrapper.clipsContent = true;
      // Same contract as the create_* tools: when parentId is given the
      // wrapper is appended into it and x/y are relative to that parent.
      await appendToParentIfProvided(wrapper, params.parentId);
      positionNode(wrapper, params.x, params.y);

      // html-figma catches per-layer render errors internally and keeps
      // going, so a failed layer would otherwise be silent. Count the tree
      // up front and compare with how many layers actually rendered.
      const countLayers = (layer: unknown): number => {
        if (!layer || typeof layer !== "object") return 0;
        const children = (layer as { children?: unknown }).children;
        let total = 1;
        if (Array.isArray(children)) {
          for (const child of children) total += countLayers(child);
        }
        return total;
      };
      const expectedLayerCount = countLayers(root);

      let layerCount = 0;
      // html-figma renderer: walks the tree, creates frames/text/rects/SVG
      // vectors, matches installed fonts (including weights carried by the
      // serialization), and resolves image fills.
      await addLayersToFrame([root as never], wrapper, () => {
        layerCount += 1;
      });

      return {
        nodeId: wrapper.id,
        nodeName: wrapper.name,
        parentId: wrapper.parent?.id,
        x: wrapper.x,
        y: wrapper.y,
        width: wrapper.width,
        height: wrapper.height,
        layerCount,
        expectedLayerCount,
        ...(layerCount < expectedLayerCount
          ? {
              warning: `Partial import: ${expectedLayerCount - layerCount} of ${expectedLayerCount} layers failed to render (see the plugin console for per-layer errors). Delete node ${wrapper.id} and retry if completeness matters.`,
            }
          : {}),
      };
    },
  },
  duplicate_nodes: {
    effect: "write",
    run: async (request) => {
      if (!request.nodeIds || request.nodeIds.length === 0) {
        throw new Error("nodeIds is required for duplicate_nodes");
      }

      const duplicates = [];
      for (const nodeId of request.nodeIds) {
        const node = await getSceneNodeById(nodeId);
        if (!("clone" in node) || typeof node.clone !== "function") {
          throw new Error(`Node does not support duplication: ${node.id}`);
        }
        const clone = node.clone();
        duplicates.push({
          sourceNodeId: node.id,
          nodeId: clone.id,
          nodeName: clone.name,
          parentId: clone.parent?.id,
        });
      }

      return {
        duplicatedCount: duplicates.length,
        duplicates,
      };
    },
  },
  duplicate_with_offset: {
    effect: "write",
    run: async (request) => {
      const nodeIds = request.nodeIds;
      if (!nodeIds || nodeIds.length === 0) {
        throw new Error("nodeIds is required for duplicate_with_offset");
      }
      const offsetX = request.params?.offsetX;
      const offsetY = request.params?.offsetY;
      if (typeof offsetX !== "number" || typeof offsetY !== "number") {
        throw new Error("offsetX and offsetY are required for duplicate_with_offset");
      }

      const duplicates = [];
      for (const nodeId of nodeIds) {
        const node = await getSceneNodeById(nodeId);
        if (!("clone" in node) || typeof node.clone !== "function") {
          throw new Error(`Node does not support duplication: ${node.id}`);
        }
        const clone = node.clone();
        if ("x" in clone && "y" in clone) {
          clone.x = clone.x + offsetX;
          clone.y = clone.y + offsetY;
        }
        duplicates.push({
          sourceNodeId: node.id,
          nodeId: clone.id,
          nodeName: clone.name,
          parentId: clone.parent?.id,
          x: "x" in clone ? clone.x : undefined,
          y: "y" in clone ? clone.y : undefined,
        });
      }

      return {
        duplicatedCount: duplicates.length,
        duplicates,
      };
    },
  },
  fit_to_content: {
    effect: "write",
    run: async (request) => {
      const nodeId = request.nodeIds && request.nodeIds[0];
      if (!nodeId) {
        throw new Error("nodeIds is required for fit_to_content");
      }

      const node = await getSceneNodeById(nodeId);
      if (node.type !== "SECTION") {
        throw new Error(`fit_to_content only supports SECTION nodes (got ${node.type}: ${nodeId})`);
      }

      const paddingParam = request.params?.padding;
      const padding = typeof paddingParam === "number" ? paddingParam : 0;
      if (!(padding >= 0)) {
        throw new Error("padding must be >= 0 for fit_to_content");
      }

      const children = node.children;
      if (children.length > 0) {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const child of children) {
          minX = Math.min(minX, child.x);
          minY = Math.min(minY, child.y);
          maxX = Math.max(maxX, child.x + child.width);
          maxY = Math.max(maxY, child.y + child.height);
        }
        const shiftX = padding - minX;
        const shiftY = padding - minY;
        if (shiftX !== 0 || shiftY !== 0) {
          for (const child of children) {
            child.x = child.x + shiftX;
            child.y = child.y + shiftY;
          }
        }
        const width = maxX - minX + padding * 2;
        const height = maxY - minY + padding * 2;
        node.resizeWithoutConstraints(Math.max(width, 0.01), Math.max(height, 0.01));
      } else {
        const size = Math.max(padding * 2, 0.01);
        node.resizeWithoutConstraints(size, size);
      }

      return {
        nodeId: node.id,
        nodeName: node.name,
        x: node.x,
        y: node.y,
        width: node.width,
        height: node.height,
        childCount: children.length,
      };
    },
  },
  distribute_horizontally: distribute_horizontallyHandler,
  distribute_vertically: distribute_horizontallyHandler,
  align_to_grid: {
    effect: "write",
    run: async (request) => {
      const nodeIds = request.nodeIds;
      if (!nodeIds || nodeIds.length === 0) {
        throw new Error("nodeIds is required for align_to_grid");
      }
      const gridSize = request.params?.gridSize;
      if (typeof gridSize !== "number" || !(gridSize > 0)) {
        throw new Error("gridSize must be a positive number for align_to_grid");
      }

      const nodes = await Promise.all(nodeIds.map((id) => getSceneNodeById(id)));
      const results = nodes.map((node) => {
        node.x = Math.round(node.x / gridSize) * gridSize;
        node.y = Math.round(node.y / gridSize) * gridSize;
        return { nodeId: node.id, x: node.x, y: node.y };
      });

      return {
        gridSize,
        updatedCount: results.length,
        results,
      };
    },
  },
  place_below: place_belowHandler,
  place_right_of: place_belowHandler,
  reparent_nodes: {
    effect: "write",
    run: async (request) => {
      if (!request.nodeIds || request.nodeIds.length === 0) {
        throw new Error("nodeIds is required for reparent_nodes");
      }
      const parentId = request.params?.parentId;
      if (typeof parentId !== "string") {
        throw new Error("parentId is required for reparent_nodes");
      }

      const parent = await getParentNodeById(parentId);
      const moved = [];

      for (const nodeId of request.nodeIds) {
        const node = await getSceneNodeById(nodeId);
        parent.appendChild(node);
        moved.push({
          nodeId: node.id,
          nodeName: node.name,
          parentId: node.parent?.id,
        });
      }

      return {
        movedCount: moved.length,
        moved,
      };
    },
  },
  group_nodes: {
    effect: "write",
    run: async (request) => {
      if (!request.nodeIds || request.nodeIds.length === 0) {
        throw new Error("nodeIds is required for group_nodes");
      }

      const nodes = await Promise.all(request.nodeIds.map((nodeId) => getSceneNodeById(nodeId)));

      const explicitParentId = request.params?.parentId;
      let parent: BaseNode & ChildrenMixin;
      if (typeof explicitParentId === "string") {
        parent = await getParentNodeById(explicitParentId);
      } else {
        const parents = new Set(nodes.map((n) => n.parent?.id));
        if (parents.size !== 1 || parents.has(undefined)) {
          throw new Error(
            "group_nodes requires all nodes to share a parent, or pass parentId explicitly"
          );
        }
        const sharedParent = nodes[0].parent;
        if (!sharedParent || !supportsChildren(sharedParent)) {
          throw new Error("Shared parent does not support children");
        }
        parent = sharedParent;
      }

      const group = figma.group(nodes, parent);
      const name = request.params?.name;
      if (typeof name === "string") {
        group.name = name;
      }

      return {
        nodeId: group.id,
        nodeName: group.name,
        parentId: group.parent?.id,
        childIds: group.children.map((c) => c.id),
      };
    },
  },
  ungroup_node: {
    effect: "write",
    run: async (request) => {
      const nodeId = request.nodeIds && request.nodeIds[0];
      if (!nodeId) {
        throw new Error("nodeIds is required for ungroup_node");
      }

      const node = await getSceneNodeById(nodeId);
      if (node.type !== "GROUP" && node.type !== "FRAME") {
        throw new Error(`ungroup_node only works on GROUP or FRAME nodes, got ${node.type}`);
      }

      const parentId = node.parent?.id;
      const orphans = figma.ungroup(node as GroupNode | FrameNode);

      return {
        parentId,
        orphanIds: orphans.map((o) => o.id),
      };
    },
  },
  create_component_from_node: {
    effect: "write",
    run: async (request) => {
      if (figma.editorType !== "figma") {
        throw new Error("create_component_from_node is only available in Figma Design");
      }
      const nodeId = request.nodeIds?.[0];
      if (!nodeId) {
        throw new Error("nodeIds is required for create_component_from_node");
      }

      const node = await getSceneNodeById(nodeId);
      // Restrictions documented on figma.createComponentFromNode, which otherwise
      // fails with a generic "Cannot create component from node".
      if (node.type === "COMPONENT" || node.type === "COMPONENT_SET") {
        throw new Error(`create_component_from_node: ${nodeId} is already a ${node.type}`);
      }
      for (let ancestor = node.parent; ancestor; ancestor = ancestor.parent) {
        if (
          ancestor.type === "COMPONENT" ||
          ancestor.type === "COMPONENT_SET" ||
          ancestor.type === "INSTANCE"
        ) {
          throw new Error(
            `create_component_from_node: ${nodeId} is inside a ${ancestor.type} (${ancestor.id}); move it out first`
          );
        }
      }

      const previousType = node.type;
      const component = figma.createComponentFromNode(node);
      const name = request.params?.name;
      if (typeof name === "string") {
        component.name = name;
      }

      return {
        previousNodeId: nodeId,
        previousType,
        nodeId: component.id,
        nodeName: component.name,
        parentId: component.parent?.id,
        x: component.x,
        y: component.y,
        width: component.width,
        height: component.height,
      };
    },
  },
  combine_as_variants: {
    effect: "write",
    run: async (request) => {
      if (figma.editorType !== "figma") {
        throw new Error("combine_as_variants is only available in Figma Design");
      }
      const nodeIds = request.nodeIds ?? [];
      if (nodeIds.length < 2) {
        throw new Error("combine_as_variants requires at least 2 nodeIds");
      }

      const nodes = await Promise.all(nodeIds.map((id) => getSceneNodeById(id)));
      const components = nodes.filter((node): node is ComponentNode => node.type === "COMPONENT");
      if (components.length !== nodes.length) {
        const invalid = nodes
          .filter((node) => node.type !== "COMPONENT")
          .map((node) => `${node.id} (${node.type})`);
        throw new Error(
          `combine_as_variants requires COMPONENT nodes, got ${invalid.join(", ")}. Convert them with create_component_from_node first.`
        );
      }
      const alreadyInSet = components.filter(
        (component) => component.parent?.type === "COMPONENT_SET"
      );
      if (alreadyInSet.length > 0) {
        throw new Error(
          `combine_as_variants: ${alreadyInSet.map((component) => component.id).join(", ")} already belong to a Component Set`
        );
      }

      const parentId = request.params?.parentId;
      const parent =
        typeof parentId === "string"
          ? await getParentNodeById(parentId)
          : (components[0].parent ?? figma.currentPage);
      const set = figma.combineAsVariants(components, parent);
      const name = request.params?.name;
      if (typeof name === "string") {
        set.name = name;
      }

      const layout = request.params?.layout === "COLUMN" ? "COLUMN" : "ROW";
      const requestedGap = request.params?.gap;
      const gap =
        typeof requestedGap === "number" && requestedGap >= 0 ? requestedGap : DEFAULT_VARIANT_GAP;
      let offset = VARIANT_SET_PADDING;
      let crossSize = 0;
      for (const variant of set.children) {
        if (layout === "ROW") {
          variant.x = offset;
          variant.y = VARIANT_SET_PADDING;
          offset += variant.width + gap;
          crossSize = Math.max(crossSize, variant.height);
        } else {
          variant.x = VARIANT_SET_PADDING;
          variant.y = offset;
          offset += variant.height + gap;
          crossSize = Math.max(crossSize, variant.width);
        }
      }
      const mainSize = offset - gap + VARIANT_SET_PADDING;
      crossSize += VARIANT_SET_PADDING * 2;
      set.resizeWithoutConstraints(
        layout === "ROW" ? mainSize : crossSize,
        layout === "ROW" ? crossSize : mainSize
      );

      return {
        componentSetId: set.id,
        nodeName: set.name,
        parentId: set.parent?.id,
        layout,
        gap,
        variants: set.children.map((variant) => ({
          nodeId: variant.id,
          nodeName: variant.name,
          x: variant.x,
          y: variant.y,
        })),
        x: set.x,
        y: set.y,
        width: set.width,
        height: set.height,
      };
    },
  },
  set_selection: {
    effect: "read",
    run: async (request) => {
      const ids = request.nodeIds ?? [];
      const nodes: SceneNode[] = [];
      for (const id of ids) {
        nodes.push(await getSceneNodeById(id));
      }
      figma.currentPage.selection = nodes;

      return {
        selectedCount: nodes.length,
        selectedIds: nodes.map((n) => n.id),
      };
    },
  },
  scroll_and_zoom_into_view: {
    effect: "read",
    run: async (request) => {
      if (!request.nodeIds || request.nodeIds.length === 0) {
        throw new Error("nodeIds is required for scroll_and_zoom_into_view");
      }

      const nodes = await Promise.all(request.nodeIds.map((nodeId) => getSceneNodeById(nodeId)));
      figma.viewport.scrollAndZoomIntoView(nodes);

      return {
        framedCount: nodes.length,
        framedIds: nodes.map((n) => n.id),
      };
    },
  },
  delete_nodes: {
    effect: "write",
    run: async (request) => {
      if (request.params?.confirm !== true) {
        throw new Error("delete_nodes requires confirm: true");
      }
      if (!request.nodeIds || request.nodeIds.length === 0) {
        throw new Error("nodeIds is required for delete_nodes");
      }

      const nodes = await Promise.all(request.nodeIds.map((nodeId) => getSceneNodeById(nodeId)));
      const deletions = nodes.map((node) => ({
        nodeId: node.id,
        nodeName: node.name,
        parentId: node.parent?.id,
      }));

      for (const node of nodes) {
        node.remove();
      }

      return {
        deletedCount: deletions.length,
        deletions,
      };
    },
  },
  run_script: {
    effect: "write",
    run: async (request) => {
      const code = request.params?.code;
      if (typeof code !== "string" || code.trim() === "") {
        throw new Error("code is required for run_script");
      }
      // Cheap guard against accidental deletions; not a security boundary.
      if (/\.remove\s*(?:\?\.)?\s*\(/.test(code) && request.params?.allowRemove !== true) {
        throw new Error("run_script: code calls .remove(); pass allowRemove: true to confirm");
      }
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
      const result = await new AsyncFunction("figma", code)(figma);
      let serialized: string | undefined;
      try {
        // Symbols such as figma.mixed would otherwise be dropped or turned into null silently.
        serialized = JSON.stringify(result, (_key, value: unknown) => {
          if (typeof value === "symbol") {
            throw new TypeError("symbol");
          }
          return value;
        });
      } catch {
        throw new Error("run_script: return value must be JSON-serializable");
      }
      return { result: serialized === undefined ? null : JSON.parse(serialized) };
    },
  },
  get_motion_styles: {
    effect: "read",
    run: async (request) => {
      if (isFigJam()) {
        throw new Error("Motion/animation is not available in FigJam");
      }
      const motion = figma.motion;
      if (!motion || typeof motion.figmaAnimationStyles !== "function") {
        throw new Error("figma.motion.figmaAnimationStyles is not available in this Figma version");
      }
      return {
        styles: motion.figmaAnimationStyles(),
      };
    },
  },
  get_node_motion: {
    effect: "read",
    run: async (request) => {
      if (isFigJam()) {
        throw new Error("Motion/animation is not available in FigJam");
      }
      const nodeId = request.nodeIds && request.nodeIds[0];
      if (!nodeId) throw new Error("nodeIds is required for get_node_motion");
      const node = await getSceneNodeById(nodeId);
      if (!isMotionNode(node)) {
        throw new Error(`Node does not support animations: ${nodeId}`);
      }
      return {
        animationStyles: node.animationStyles,
        animations: node.animations,
        manualKeyframeTracks: node.manualKeyframeTracks,
        timelines: node.timelines,
      };
    },
  },
  apply_animation_style: {
    effect: "write",
    run: async (request) => {
      if (isFigJam()) {
        throw new Error("Motion/animation is not available in FigJam");
      }
      const nodeId = request.nodeIds && request.nodeIds[0];
      if (!nodeId) throw new Error("nodeIds is required for apply_animation_style");
      const styleId = request.params?.styleId;
      if (typeof styleId !== "string")
        throw new Error("styleId is required for apply_animation_style");
      const node = await getSceneNodeById(nodeId);
      if (!isMotionNode(node)) {
        throw new Error(`Node does not support applyAnimationStyle: ${nodeId}`);
      }
      const animationStyleData = request.params?.animationStyleData as
        AnimationStyleConfiguration | undefined;
      node.applyAnimationStyle(styleId, animationStyleData);
      return {
        nodeId: node.id,
        animationStyles: node.animationStyles,
      };
    },
  },
  remove_animation_style: {
    effect: "write",
    run: async (request) => {
      if (isFigJam()) {
        throw new Error("Motion/animation is not available in FigJam");
      }
      const nodeId = request.nodeIds && request.nodeIds[0];
      if (!nodeId) throw new Error("nodeIds is required for remove_animation_style");
      const node = await getSceneNodeById(nodeId);
      if (!isMotionNode(node)) {
        throw new Error(`Node does not support removeAnimationStyle: ${nodeId}`);
      }
      const animationStyleId = request.params?.animationStyleId;
      if (typeof animationStyleId === "string") {
        node.removeAnimationStyle(animationStyleId);
      } else {
        const appliedStyles = node.animationStyles || [];
        for (const style of appliedStyles) {
          node.removeAnimationStyle(style.id);
        }
      }
      return {
        nodeId: node.id,
        animationStyles: node.animationStyles,
      };
    },
  },
  apply_manual_keyframe_track: {
    effect: "write",
    run: async (request) => {
      if (isFigJam()) {
        throw new Error("Motion/animation is not available in FigJam");
      }
      const nodeId = request.nodeIds && request.nodeIds[0];
      if (!nodeId) throw new Error("nodeIds is required for apply_manual_keyframe_track");
      const field = request.params?.field;
      const track = request.params?.track;
      if (!field || !track)
        throw new Error("field and track are required for apply_manual_keyframe_track");

      const node = await getSceneNodeById(nodeId);
      if (!isMotionNode(node)) {
        throw new Error(`Node does not support applyManualKeyframeTrack: ${nodeId}`);
      }
      node.applyManualKeyframeTrack(field as KeyframeField, track as ManualKeyframeTrackInput);
      return {
        nodeId: node.id,
        manualKeyframeTracks: node.manualKeyframeTracks,
      };
    },
  },
  remove_manual_keyframe_track: {
    effect: "write",
    run: async (request) => {
      if (isFigJam()) {
        throw new Error("Motion/animation is not available in FigJam");
      }
      const nodeId = request.nodeIds && request.nodeIds[0];
      if (!nodeId) throw new Error("nodeIds is required for remove_manual_keyframe_track");
      const field = request.params?.field;
      if (!field) throw new Error("field is required for remove_manual_keyframe_track");

      const node = await getSceneNodeById(nodeId);
      if (!isMotionNode(node)) {
        throw new Error(`Node does not support removeManualKeyframeTrack: ${nodeId}`);
      }
      node.removeManualKeyframeTrack(field as KeyframeField);
      return {
        nodeId: node.id,
        manualKeyframeTracks: node.manualKeyframeTracks,
      };
    },
  },
  set_timeline_duration: {
    effect: "write",
    run: async (request) => {
      if (isFigJam()) {
        throw new Error("Motion/animation is not available in FigJam");
      }
      const nodeId = request.nodeIds && request.nodeIds[0];
      if (!nodeId) throw new Error("nodeIds is required for set_timeline_duration");
      const timelineId = request.params?.timelineId;
      const duration = request.params?.duration;
      if (typeof timelineId !== "string" || typeof duration !== "number") {
        throw new Error("timelineId and duration are required for set_timeline_duration");
      }

      const node = await getSceneNodeById(nodeId);
      if (!isMotionNode(node)) {
        throw new Error(`Node does not support setTimelineDuration: ${nodeId}`);
      }
      node.setTimelineDuration(timelineId, duration);
      return {
        nodeId: node.id,
        timelines: node.timelines,
      };
    },
  },
};

/** The request arrives as JSON, so its type is only a compile-time promise. */
const findHandler = (type: string): Handler | undefined =>
  (handlers as Record<string, Handler | undefined>)[type];

const handleRequest = async (request: ServerRequest): Promise<PluginResponse> => {
  const handler = findHandler(request.type);
  if (!handler) {
    return {
      type: request.type,
      requestId: request.requestId,
      error: `Unknown request type: ${request.type}`,
    };
  }

  try {
    if (handler.effect === "write") requireEditorMode(request.type);
    return {
      type: request.type,
      requestId: request.requestId,
      data: await handler.run(request),
    };
  } catch (error) {
    return {
      type: request.type,
      requestId: request.requestId,
      error: error instanceof Error ? error.message : String(error),
    };
  }
};

const UI_WIDTH = 260;
const UI_EXPANDED_HEIGHT = 96;
/** Just the status bar: the collapsed ("minimized") window. */
const UI_COLLAPSED_HEIGHT = 36;
const UI_COLLAPSED_KEY = "ui-collapsed";

let uiCollapsed = false;

const applyUiSize = () => {
  figma.ui.resize(UI_WIDTH, uiCollapsed ? UI_COLLAPSED_HEIGHT : UI_EXPANDED_HEIGHT);
};

const postUiCollapseState = () => {
  figma.ui.postMessage({ type: "ui-collapse-state", payload: { collapsed: uiCollapsed } });
};

// Start hidden so the window never flashes at full height before the stored
// collapsed state is restored. The iframe still loads and runs while hidden.
figma.showUI(__html__, {
  width: UI_WIDTH,
  height: UI_EXPANDED_HEIGHT,
  visible: false,
  themeColors: true,
});

figma.clientStorage
  .getAsync(UI_COLLAPSED_KEY)
  .then((stored) => {
    uiCollapsed = stored === true;
  })
  .catch(() => {
    uiCollapsed = false;
  })
  .then(() => {
    applyUiSize();
    postUiCollapseState();
    figma.ui.show();
  });
sendStatus();

figma.on("selectionchange", () => {
  sendStatus();
});

figma.ui.onmessage = async (message) => {
  if (message.type === "ui-ready") {
    sendStatus();
    return;
  }

  if (message.type === "request-ui-state") {
    postUiCollapseState();
    sendStatus();
    return;
  }

  if (message.type === "set-ui-collapsed") {
    uiCollapsed = message.collapsed === true;
    applyUiSize();
    figma.clientStorage.setAsync(UI_COLLAPSED_KEY, uiCollapsed).catch(() => {
      // Persisting the preference is best-effort; the window is already resized.
    });
    return;
  }

  if (message.type === "server-request") {
    const response = await handleRequest(message.payload as ServerRequest);
    try {
      figma.ui.postMessage(response);
    } catch (err) {
      figma.ui.postMessage({
        type: response.type,
        requestId: response.requestId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
};
