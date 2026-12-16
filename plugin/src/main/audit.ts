export type AuditSeverity = "critical" | "warning" | "info";

export interface AuditIssue {
  severity: AuditSeverity;
  code: string;
  nodeId: string;
  nodeName: string;
  message: string;
  suggestion: string;
}

export interface AuditResult {
  rootId: string;
  rootName: string;
  nodesInspected: number;
  truncated: boolean;
  structuralScore: number;
  passed: boolean;
  counts: { critical: number; warning: number; info: number };
  issues: AuditIssue[];
}

const GENERIC_NAME_RE = /^(Frame|Rectangle|Ellipse|Group|Vector|Polygon|Star|Line)\s+\d+$/;

const relativeLuminance = (c: RGB): number => {
  const lin = (v: number) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
};

const contrastRatio = (a: RGB, b: RGB): number => {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
};

const firstVisibleSolidFill = (node: SceneNode): { color: RGB; opacity: number } | null => {
  if (!("fills" in node) || !Array.isArray(node.fills)) return null;
  for (let i = node.fills.length - 1; i >= 0; i--) {
    const paint = node.fills[i];
    if (paint.visible !== false && paint.type === "SOLID") {
      return { color: paint.color, opacity: paint.opacity ?? 1 };
    }
  }
  return null;
};

const hasVisiblePaintOrEffect = (node: SceneNode): boolean => {
  if ("fills" in node && Array.isArray(node.fills) && node.fills.some((p) => p.visible !== false)) {
    return true;
  }
  if (
    "strokes" in node &&
    Array.isArray(node.strokes) &&
    node.strokes.some((p) => p.visible !== false)
  ) {
    return true;
  }
  if (
    "effects" in node &&
    Array.isArray(node.effects) &&
    node.effects.some((e) => e.visible !== false)
  ) {
    return true;
  }
  return false;
};

const intersectionArea = (a: Rect, b: Rect): number => {
  const x = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const y = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return x * y;
};

const isBackgroundLike = (child: Rect, parent: Rect): boolean =>
  parent.width > 0 &&
  parent.height > 0 &&
  (child.width * child.height) / (parent.width * parent.height) >= 0.8;

export const auditDesignTree = async (rootId: string, maxNodes = 2000): Promise<AuditResult> => {
  const root = await figma.getNodeByIdAsync(rootId);
  if (!root || root.type === "DOCUMENT" || root.type === "PAGE") {
    throw new Error(`audit_design requires a scene node (got ${root?.type ?? "null"}: ${rootId})`);
  }

  const issues: AuditIssue[] = [];
  let nodesInspected = 0;
  let truncated = false;

  const push = (
    severity: AuditSeverity,
    code: string,
    node: SceneNode,
    message: string,
    suggestion: string
  ) => {
    issues.push({ severity, code, nodeId: node.id, nodeName: node.name, message, suggestion });
  };

  const visit = (
    node: SceneNode,
    depth: number,
    clipBox: Rect | null,
    ancestorBg: RGB | null
  ): void => {
    if (!node.visible) return;
    if (nodesInspected >= maxNodes || depth > 100) {
      truncated = true;
      return;
    }
    nodesInspected++;

    const box = node.absoluteBoundingBox;

    const isAxisAlignedVector = node.type === "VECTOR" && (node.width > 0.01 || node.height > 0.01);
    if (
      node.type !== "LINE" &&
      !isAxisAlignedVector &&
      (node.width <= 0.01 || node.height <= 0.01)
    ) {
      push(
        "critical",
        "DEGENERATE_SIZE",
        node,
        `Node has zero/degenerate size (${node.width.toFixed(1)}x${node.height.toFixed(1)}).`,
        "Set explicit positive width and height or check HUG/FILL sizing."
      );
    }

    if (clipBox && box) {
      const tol = 2;
      const overflowLeft = clipBox.x - box.x;
      const overflowTop = clipBox.y - box.y;
      const overflowRight = box.x + box.width - (clipBox.x + clipBox.width);
      const overflowBottom = box.y + box.height - (clipBox.y + clipBox.height);
      const maxOverflow = Math.max(overflowLeft, overflowTop, overflowRight, overflowBottom);
      if (maxOverflow > tol) {
        push(
          "critical",
          "CLIPPED_CHILD",
          node,
          `Extends ${Math.round(maxOverflow)}px past a clipsContent ancestor.`,
          "Resize the container, switch to HUG sizing, or reposition this layer inside bounds."
        );
      }
    }

    if (GENERIC_NAME_RE.test(node.name)) {
      push(
        "info",
        "GENERIC_NAME",
        node,
        `Uses default Figma layer name "${node.name}".`,
        "Rename semantically (e.g. 'Primary Button', 'Header Title')."
      );
    }

    const solidFill = firstVisibleSolidFill(node);
    const nextBg = solidFill && solidFill.opacity >= 0.85 ? solidFill.color : ancestorBg;

    if (node.type === "TEXT") {
      if (typeof node.fontSize === "number") {
        if (node.fontSize < 10) {
          push(
            "warning",
            "TINY_TEXT",
            node,
            `Font size ${node.fontSize}px is hard to read at gameplay/mobile scale.`,
            "Increase fontSize to at least 11–12px for captions and 14–16px for body."
          );
        }
        if (
          (node.textAutoResize === "NONE" || node.textAutoResize === "TRUNCATE") &&
          node.height < node.fontSize * 1.15
        ) {
          push(
            "warning",
            "TEXT_TRUNCATION_RISK",
            node,
            `Fixed text box height (${Math.round(node.height)}px) is tighter than fontSize (${node.fontSize}px).`,
            "Use textAutoResize 'WIDTH_AND_HEIGHT' or 'HEIGHT', or increase the box height."
          );
        }
      }

      if (solidFill && ancestorBg) {
        const ratio = contrastRatio(solidFill.color, ancestorBg);
        const fontSize = typeof node.fontSize === "number" ? node.fontSize : 14;
        const minRatio = fontSize >= 18 ? 3.0 : 4.5;
        if (ratio < minRatio) {
          push(
            "warning",
            "LOW_CONTRAST",
            node,
            `Text contrast ratio is ${ratio.toFixed(2)}:1 (target >= ${minRatio}:1 for ${fontSize}px text).`,
            "Lighten/darken the text fill or add a darker backing surface or outline."
          );
        }
      }
    }

    if ("children" in node) {
      if (
        (node.type === "FRAME" || node.type === "GROUP") &&
        node.children.length === 0 &&
        !hasVisiblePaintOrEffect(node)
      ) {
        push(
          "warning",
          "EMPTY_CONTAINER",
          node,
          `Empty ${node.type.toLowerCase()} with no fill, stroke, effect, or children.`,
          "Remove unused spacer/container or give it explicit styling."
        );
      }

      const isManualFrame =
        node.type === "FRAME" && node.layoutMode === "NONE" && node.children.length > 1;
      if (isManualFrame && box) {
        const candidates = node.children.filter(
          (c) =>
            c.visible &&
            c.absoluteBoundingBox &&
            !isBackgroundLike(c.absoluteBoundingBox, box) &&
            (c.type === "TEXT" ||
              c.type === "FRAME" ||
              c.type === "COMPONENT" ||
              c.type === "INSTANCE")
        );
        for (let i = 0; i < candidates.length; i++) {
          const a = candidates[i];
          const ab = a.absoluteBoundingBox!;
          const aArea = ab.width * ab.height;
          if (aArea <= 0) continue;
          for (let j = i + 1; j < candidates.length; j++) {
            const b = candidates[j];
            const bb = b.absoluteBoundingBox!;
            const bArea = bb.width * bb.height;
            if (bArea <= 0) continue;
            const overlap = intersectionArea(ab, bb) / Math.min(aArea, bArea);
            if (overlap > 0.25) {
              push(
                "warning",
                "UNINTENDED_OVERLAP",
                b,
                `Overlaps sibling "${a.name}" (${a.id}) by ${Math.round(overlap * 100)}% inside non-auto-layout frame "${node.name}".`,
                "Use auto-layout on the parent or adjust x/y coordinates."
              );
            }
          }
        }
      }

      const nextClip = "clipsContent" in node && node.clipsContent && box ? box : clipBox;
      for (const child of node.children) {
        visit(child, depth + 1, nextClip, nextBg);
      }
    }
  };

  visit(root, 0, null, null);

  let critical = 0;
  let warning = 0;
  let info = 0;
  for (const issue of issues) {
    if (issue.severity === "critical") critical++;
    else if (issue.severity === "warning") warning++;
    else info++;
  }
  const structuralScore = Math.max(0, 100 - critical * 15 - warning * 5 - info);

  return {
    rootId: root.id,
    rootName: root.name,
    nodesInspected,
    truncated,
    structuralScore,
    passed: critical === 0 && structuralScore >= 80,
    counts: { critical, warning, info },
    issues,
  };
};
