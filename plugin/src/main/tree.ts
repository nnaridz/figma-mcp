import type { BatchNodeUpdate, TreeEffect, TreeNodeSpec, TreePaint, TreeSizing } from "@protocol";
import { buildGradientPaint, gradientAngleTransform, parseHexColor } from "./paint";

const DEFAULT_FONT: FontName = { family: "Inter", style: "Regular" };

const fontOf = (spec: TreeNodeSpec): FontName => ({
  family: spec.text?.family ?? DEFAULT_FONT.family,
  style: spec.text?.style ?? DEFAULT_FONT.style,
});

const collectFonts = (spec: TreeNodeSpec, fonts: Map<string, FontName>): void => {
  if (spec.type === "TEXT") {
    const font = fontOf(spec);
    fonts.set(`${font.family}::${font.style}`, font);
  }
  for (const child of spec.children ?? []) collectFonts(child, fonts);
};

const toPaint = (paint: TreePaint): Paint => {
  if (typeof paint === "string") return { type: "SOLID", color: parseHexColor(paint) };
  if (paint.type === "SOLID") {
    return { type: "SOLID", color: parseHexColor(paint.hex), opacity: paint.opacity ?? 1 };
  }
  if (paint.type === "LINEAR") {
    return buildGradientPaint(
      "GRADIENT_LINEAR",
      paint.stops,
      gradientAngleTransform(paint.angle ?? 0),
      paint.opacity
    );
  }
  return buildGradientPaint("GRADIENT_RADIAL", paint.stops, undefined, paint.opacity);
};

const toPaints = (fill: TreePaint | TreePaint[]): Paint[] =>
  (Array.isArray(fill) ? fill : [fill]).map(toPaint);

// Shadow defaults match Figma's own "Drop shadow" preset (x0 y4 blur4, #000 25%).
const toEffect = (effect: TreeEffect): Effect => {
  if (effect.type === "LAYER_BLUR" || effect.type === "BACKGROUND_BLUR") {
    return { type: effect.type, blurType: "NORMAL", radius: effect.blur ?? 4, visible: true };
  }
  return {
    type: effect.type,
    color: { ...parseHexColor(effect.hex ?? "#000000"), a: effect.opacity ?? 0.25 },
    offset: { x: effect.x ?? 0, y: effect.y ?? 4 },
    radius: effect.blur ?? 4,
    spread: effect.spread ?? 0,
    visible: true,
    blendMode: "NORMAL",
  };
};

type BuiltNode = FrameNode | TextNode | RectangleNode | EllipseNode;

const createImagePaint = (base64: string, scaleMode?: "FILL" | "FIT"): ImagePaint => {
  const bytes = figma.base64Decode(base64);
  const image = figma.createImage(bytes);
  return {
    type: "IMAGE",
    imageHash: image.hash,
    scaleMode: scaleMode === "FIT" ? "FIT" : "FILL",
  };
};

const createBareNode = (spec: TreeNodeSpec): BuiltNode => {
  switch (spec.type) {
    case "FRAME": {
      const frame = figma.createFrame();
      frame.fills = [];
      return frame;
    }
    case "TEXT":
      return figma.createText();
    case "RECTANGLE":
      return figma.createRectangle();
    case "ELLIPSE":
      return figma.createEllipse();
    case "SVG":
      if (!spec.svg) throw new Error(`create_tree: SVG node "${spec.name ?? ""}" needs svg markup`);
      return figma.createNodeFromSvg(spec.svg);
    case "IMAGE": {
      if (!spec.imageBase64)
        throw new Error(`create_tree: IMAGE node "${spec.name ?? ""}" needs imageBase64`);
      const rect = figma.createRectangle();
      rect.fills = [createImagePaint(spec.imageBase64, spec.scaleMode)];
      return rect;
    }
  }
};

const applyText = (node: TextNode, spec: TreeNodeSpec): void => {
  const text = spec.text;
  if (!text) throw new Error(`create_tree: TEXT node "${spec.name ?? ""}" needs text`);
  node.fontName = fontOf(spec);
  node.characters = text.characters;
  if (text.size !== undefined) node.fontSize = text.size;
  if (text.align) node.textAlignHorizontal = text.align;
  if (text.verticalAlign) node.textAlignVertical = text.verticalAlign;
  if (text.lineHeight !== undefined) node.lineHeight = { value: text.lineHeight, unit: "PIXELS" };
  if (text.letterSpacing !== undefined) {
    node.letterSpacing = { value: text.letterSpacing, unit: "PIXELS" };
  }
  if (text.textCase) node.textCase = text.textCase;
};

const applyLayout = (frame: FrameNode, spec: TreeNodeSpec): void => {
  const layout = spec.layout;
  if (!layout) return;
  frame.layoutMode = layout.mode;
  if (layout.gap !== undefined) frame.itemSpacing = layout.gap;
  if (layout.padding !== undefined) {
    const [top, right, bottom, left] =
      typeof layout.padding === "number" ? Array(4).fill(layout.padding) : layout.padding;
    frame.paddingTop = top;
    frame.paddingRight = right;
    frame.paddingBottom = bottom;
    frame.paddingLeft = left;
  }
  if (layout.align)
    frame.primaryAxisAlignItems =
      layout.align === "START" ? "MIN" : layout.align === "END" ? "MAX" : layout.align;
  if (layout.crossAlign) {
    frame.counterAxisAlignItems =
      layout.crossAlign === "START"
        ? "MIN"
        : layout.crossAlign === "END"
          ? "MAX"
          : layout.crossAlign;
  }
  if (layout.wrap) frame.layoutWrap = "WRAP";
};

const applyGeometry = (node: BuiltNode, spec: TreeNodeSpec): void => {
  if (spec.width !== undefined || spec.height !== undefined) {
    node.resize(spec.width ?? node.width, spec.height ?? node.height);
    // A sized text box wraps instead of growing sideways.
    if (node.type === "TEXT" && spec.width !== undefined && !spec.text?.autoResize) {
      node.textAutoResize = "HEIGHT";
    }
  }
  if (node.type === "TEXT" && spec.text?.autoResize) node.textAutoResize = spec.text.autoResize;
};

const applyStyle = (node: BuiltNode, spec: TreeNodeSpec): void => {
  if (spec.fill !== undefined) {
    node.fills = toPaints(spec.fill);
  }
  if (spec.stroke) {
    node.strokes = [toPaint(spec.stroke.paint)];
    node.strokeWeight = spec.stroke.weight ?? 1;
    if (spec.stroke.align) node.strokeAlign = spec.stroke.align;
  }
  if (spec.cornerRadius !== undefined) {
    if (!("topLeftRadius" in node))
      throw new Error(`create_tree: ${node.type} has no corner radius`);
    const [tl, tr, br, bl] =
      typeof spec.cornerRadius === "number" ? Array(4).fill(spec.cornerRadius) : spec.cornerRadius;
    node.topLeftRadius = tl;
    node.topRightRadius = tr;
    node.bottomRightRadius = br;
    node.bottomLeftRadius = bl;
  }
  if (spec.effects) {
    node.effects = spec.effects.map(toEffect);
  }
  if (spec.clipsContent !== undefined && node.type === "FRAME")
    node.clipsContent = spec.clipsContent;
  if (spec.opacity !== undefined) node.opacity = spec.opacity;
  if (spec.visible !== undefined) node.visible = spec.visible;
};

/** Auto-layout frames hug any axis they were not given a size for. */
const sizingFor = (spec: TreeNodeSpec, axis: "H" | "V"): TreeSizing | undefined => {
  const explicit = axis === "H" ? spec.sizingH : spec.sizingV;
  if (explicit) return explicit;
  if (!spec.layout) return undefined;
  return (axis === "H" ? spec.width : spec.height) === undefined ? "HUG" : "FIXED";
};

interface BuildState {
  ids: Record<string, string>;
  count: number;
}

const build = (
  spec: TreeNodeSpec,
  parent: BaseNode & ChildrenMixin,
  inAutoLayout: boolean,
  state: BuildState
): BuiltNode => {
  const node = createBareNode(spec);
  parent.appendChild(node);
  state.count++;
  if (spec.name) {
    node.name = spec.name;
    let key = spec.name;
    for (let n = 2; key in state.ids; n++) key = `${spec.name}#${n}`;
    state.ids[key] = node.id;
  }

  if (node.type === "TEXT") applyText(node, spec);
  if (node.type === "FRAME") applyLayout(node, spec);
  applyGeometry(node, spec);
  applyStyle(node, spec);

  if (inAutoLayout && spec.absolute) node.layoutPositioning = "ABSOLUTE";
  if (!inAutoLayout || spec.absolute) {
    if (spec.x !== undefined) node.x = spec.x;
    if (spec.y !== undefined) node.y = spec.y;
  }
  if (spec.rotation !== undefined) node.rotation = spec.rotation;

  if (node.type === "FRAME") {
    for (const child of spec.children ?? []) build(child, node, spec.layout !== undefined, state);
  }

  // Sizing goes last: FILL needs the node inside its auto-layout parent, HUG needs its children.
  const h = sizingFor(spec, "H");
  const v = sizingFor(spec, "V");
  if (h) node.layoutSizingHorizontal = h;
  if (v) node.layoutSizingVertical = v;
  return node;
};

/** Builds the whole tree, or nothing: a failure removes the partial result before rethrowing. */
export const buildTree = async (spec: TreeNodeSpec, parent: BaseNode & ChildrenMixin) => {
  const fonts = new Map<string, FontName>();
  collectFonts(spec, fonts);
  await Promise.all([...fonts.values()].map((font) => figma.loadFontAsync(font)));

  const state: BuildState = { ids: {}, count: 0 };
  const parentIsAutoLayout = "layoutMode" in parent && parent.layoutMode !== "NONE";
  const before = new Set(parent.children.map((child) => child.id));
  try {
    const root = build(spec, parent, parentIsAutoLayout, state);
    return {
      rootId: root.id,
      nodeCount: state.count,
      width: root.width,
      height: root.height,
      ids: state.ids,
    };
  } catch (err) {
    for (const child of parent.children) if (!before.has(child.id)) child.remove();
    throw err;
  }
};

/** Patches multiple existing nodes in one plugin round-trip, loading all needed fonts in parallel. */
export const batchUpdateNodes = async (updates: BatchNodeUpdate[]) => {
  const fetched = await Promise.all(
    updates.map(async (u) => ({
      update: u,
      node: await figma.getNodeByIdAsync(u.nodeId),
    }))
  );

  const fonts = new Map<string, FontName>();
  for (const { update, node } of fetched) {
    if (!update.text || !node || node.type !== "TEXT") continue;
    if (node.characters.length > 0) {
      for (const f of node.getRangeAllFontNames(0, node.characters.length)) {
        fonts.set(`${f.family}::${f.style}`, f);
      }
    } else if (typeof node.fontName !== "symbol") {
      fonts.set(`${node.fontName.family}::${node.fontName.style}`, node.fontName);
    }
    if (update.text.family || update.text.style) {
      const cur = typeof node.fontName !== "symbol" ? node.fontName : DEFAULT_FONT;
      const next: FontName = {
        family: update.text.family ?? cur.family,
        style: update.text.style ?? cur.style,
      };
      fonts.set(`${next.family}::${next.style}`, next);
    }
  }
  if (fonts.size > 0) {
    await Promise.all([...fonts.values()].map((f) => figma.loadFontAsync(f)));
  }

  const results: Array<{ nodeId: string; ok: boolean; error?: string }> = [];

  for (const { update, node } of fetched) {
    try {
      if (!node || node.type === "DOCUMENT" || node.type === "PAGE") {
        throw new Error(`Node not found: ${update.nodeId}`);
      }
      if (update.name !== undefined) node.name = update.name;
      if (update.visible !== undefined) node.visible = update.visible;
      if (update.opacity !== undefined && "opacity" in node) node.opacity = update.opacity;
      if (update.rotation !== undefined && "rotation" in node) node.rotation = update.rotation;

      if (update.width !== undefined || update.height !== undefined) {
        if (!("resize" in node)) throw new Error(`${node.type} cannot be resized`);
        node.resize(update.width ?? node.width, update.height ?? node.height);
      }
      if (update.x !== undefined && "x" in node) node.x = update.x;
      if (update.y !== undefined && "y" in node) node.y = update.y;

      if (update.imageBase64 !== undefined) {
        if (!("fills" in node)) throw new Error(`${node.type} has no fills`);
        node.fills = [createImagePaint(update.imageBase64, update.scaleMode)];
      } else if (update.fill !== undefined) {
        if (!("fills" in node)) throw new Error(`${node.type} has no fills`);
        node.fills = toPaints(update.fill);
      }
      if (update.stroke) {
        if (!("strokes" in node)) throw new Error(`${node.type} has no strokes`);
        node.strokes = [toPaint(update.stroke.paint)];
        if (update.stroke.weight !== undefined) node.strokeWeight = update.stroke.weight;
        if (update.stroke.align) node.strokeAlign = update.stroke.align;
      }
      if (update.cornerRadius !== undefined) {
        if (!("topLeftRadius" in node)) throw new Error(`${node.type} has no cornerRadius`);
        const [tl, tr, br, bl] =
          typeof update.cornerRadius === "number"
            ? Array(4).fill(update.cornerRadius)
            : update.cornerRadius;
        node.topLeftRadius = tl;
        node.topRightRadius = tr;
        node.bottomRightRadius = br;
        node.bottomLeftRadius = bl;
      }
      if (update.effects) {
        if (!("effects" in node)) throw new Error(`${node.type} has no effects`);
        node.effects = update.effects.map(toEffect);
      }
      if (update.clipsContent !== undefined && node.type === "FRAME") {
        node.clipsContent = update.clipsContent;
      }
      if (update.layout && node.type === "FRAME") {
        applyLayout(node, { type: "FRAME", layout: update.layout });
      }
      if (update.text) {
        if (node.type !== "TEXT")
          throw new Error(`text update requires TEXT node (got ${node.type})`);
        const cur = typeof node.fontName !== "symbol" ? node.fontName : DEFAULT_FONT;
        if (update.text.family || update.text.style) {
          node.fontName = {
            family: update.text.family ?? cur.family,
            style: update.text.style ?? cur.style,
          };
        }
        if (update.text.characters !== undefined) node.characters = update.text.characters;
        if (update.text.size !== undefined) node.fontSize = update.text.size;
        if (update.text.align) node.textAlignHorizontal = update.text.align;
        if (update.text.verticalAlign) node.textAlignVertical = update.text.verticalAlign;
        if (update.text.lineHeight !== undefined) {
          node.lineHeight = { value: update.text.lineHeight, unit: "PIXELS" };
        }
        if (update.text.letterSpacing !== undefined) {
          node.letterSpacing = { value: update.text.letterSpacing, unit: "PIXELS" };
        }
        if (update.text.textCase) node.textCase = update.text.textCase;
        if (update.text.autoResize) node.textAutoResize = update.text.autoResize;
      }
      if (update.absolute !== undefined && "layoutPositioning" in node) {
        node.layoutPositioning = update.absolute ? "ABSOLUTE" : "AUTO";
      }
      if (update.sizingH && "layoutSizingHorizontal" in node) {
        node.layoutSizingHorizontal = update.sizingH;
      }
      if (update.sizingV && "layoutSizingVertical" in node) {
        node.layoutSizingVertical = update.sizingV;
      }

      results.push({ nodeId: update.nodeId, ok: true });
    } catch (err) {
      results.push({
        nodeId: update.nodeId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const succeeded = results.filter((r) => r.ok).length;
  return {
    total: results.length,
    succeeded,
    failed: results.length - succeeded,
    results,
  };
};
