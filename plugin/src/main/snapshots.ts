interface SnapshotMeta {
  snapshotId: string;
  sourceNodeId: string;
  sourceName: string;
  parentId: string;
  x: number;
  y: number;
  index: number;
  label?: string;
  createdAt: string;
}

const PLUGIN_DATA_KEY = "figma-mcp-snapshot";
const snapshots = new Map<string, { cloneId: string; meta: SnapshotMeta }>();

const makeSnapshotId = (): string =>
  `snap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

const findSnapshotClone = async (
  snapshotId: string
): Promise<{ clone: SceneNode; meta: SnapshotMeta }> => {
  const cached = snapshots.get(snapshotId);
  if (cached) {
    const node = await figma.getNodeByIdAsync(cached.cloneId);
    if (node && node.type !== "DOCUMENT" && node.type !== "PAGE") {
      return { clone: node, meta: cached.meta };
    }
    snapshots.delete(snapshotId);
  }

  for (const child of figma.currentPage.children) {
    const raw = child.getPluginData(PLUGIN_DATA_KEY);
    if (!raw) continue;
    try {
      const meta = JSON.parse(raw) as SnapshotMeta;
      if (meta.snapshotId === snapshotId) {
        snapshots.set(snapshotId, { cloneId: child.id, meta });
        return { clone: child, meta };
      }
    } catch {
      // Ignore malformed plugin data.
    }
  }

  throw new Error(`Snapshot not found: ${snapshotId}`);
};

export const createDesignSnapshot = async (nodeId: string, label?: string) => {
  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node || node.type === "DOCUMENT" || node.type === "PAGE") {
    throw new Error(
      `snapshot_design requires a scene node (got ${node?.type ?? "null"}: ${nodeId})`
    );
  }
  const parent = node.parent;
  if (!parent || !("children" in parent)) {
    throw new Error(`Node has no valid parent: ${nodeId}`);
  }

  const index = parent.children.indexOf(node);
  const snapshotId = makeSnapshotId();
  const clone = node.clone();
  figma.currentPage.appendChild(clone);
  clone.visible = false;
  clone.locked = true;
  clone.name = `__snapshot__:${snapshotId}:${label ?? node.name}`;

  const meta: SnapshotMeta = {
    snapshotId,
    sourceNodeId: node.id,
    sourceName: node.name,
    parentId: parent.id,
    x: node.x,
    y: node.y,
    index: Math.max(0, index),
    label,
    createdAt: new Date().toISOString(),
  };
  clone.setPluginData(PLUGIN_DATA_KEY, JSON.stringify(meta));
  snapshots.set(snapshotId, { cloneId: clone.id, meta });

  return {
    snapshotId,
    nodeId: node.id,
    nodeName: node.name,
    label: label ?? null,
    createdAt: meta.createdAt,
  };
};

export const restoreDesignSnapshot = async (snapshotId: string, removeCurrent = true) => {
  const { clone, meta } = await findSnapshotClone(snapshotId);
  const parentNode = await figma.getNodeByIdAsync(meta.parentId);
  const parent: BaseNode & ChildrenMixin =
    parentNode && parentNode.type !== "DOCUMENT" && "appendChild" in parentNode
      ? parentNode
      : figma.currentPage;

  let replacedNodeId: string | null = null;
  if (removeCurrent && meta.sourceNodeId) {
    const current = await figma.getNodeByIdAsync(meta.sourceNodeId);
    if (
      current &&
      current.type !== "DOCUMENT" &&
      current.type !== "PAGE" &&
      current.id !== clone.id
    ) {
      replacedNodeId = current.id;
      current.remove();
    }
  }

  const restored = clone.clone();
  restored.setPluginData(PLUGIN_DATA_KEY, "");
  restored.visible = true;
  restored.locked = false;
  restored.name = meta.sourceName;

  const insertAt = Math.min(meta.index, parent.children.length);
  parent.insertChild(insertAt, restored);
  restored.x = meta.x;
  restored.y = meta.y;

  meta.sourceNodeId = restored.id;
  clone.setPluginData(PLUGIN_DATA_KEY, JSON.stringify(meta));
  snapshots.set(snapshotId, { cloneId: clone.id, meta });

  return {
    snapshotId,
    restoredNodeId: restored.id,
    nodeName: restored.name,
    replacedNodeId,
  };
};

export const listDesignSnapshots = () => {
  const items: Array<{
    snapshotId: string;
    sourceNodeId: string;
    sourceName: string;
    label: string | null;
    createdAt: string;
  }> = [];

  for (const child of figma.currentPage.children) {
    const raw = child.getPluginData(PLUGIN_DATA_KEY);
    if (!raw) continue;
    try {
      const meta = JSON.parse(raw) as SnapshotMeta;
      if (meta.snapshotId) {
        items.push({
          snapshotId: meta.snapshotId,
          sourceNodeId: meta.sourceNodeId,
          sourceName: meta.sourceName,
          label: meta.label ?? null,
          createdAt: meta.createdAt,
        });
      }
    } catch {
      // Ignore malformed plugin data.
    }
  }

  return { count: items.length, snapshots: items };
};
