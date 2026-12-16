/**
 * The declarative node spec create_tree sends to the plugin. The server
 * validates it against a zod schema typed to this, so the plugin can trust it.
 */

export interface TreeGradientStop {
  position: number;
  hex: string;
  opacity?: number;
}

export type TreePaint =
  | string
  | { type: "SOLID"; hex: string; opacity?: number }
  | {
      type: "LINEAR" | "RADIAL";
      stops: TreeGradientStop[];
      /** Degrees; 0 runs left→right, 90 top→bottom. LINEAR only. */
      angle?: number;
      opacity?: number;
    };

export interface TreeStroke {
  paint: TreePaint;
  weight?: number;
  align?: "INSIDE" | "OUTSIDE" | "CENTER";
}

export interface TreeEffect {
  type: "DROP_SHADOW" | "INNER_SHADOW" | "LAYER_BLUR" | "BACKGROUND_BLUR";
  hex?: string;
  opacity?: number;
  x?: number;
  y?: number;
  blur?: number;
  spread?: number;
}

export type TreeSizing = "FIXED" | "HUG" | "FILL";

export interface TreeLayout {
  mode: "HORIZONTAL" | "VERTICAL";
  gap?: number;
  /** One value, or [top, right, bottom, left]. */
  padding?: number | [number, number, number, number];
  align?: "START" | "CENTER" | "END" | "SPACE_BETWEEN";
  crossAlign?: "START" | "CENTER" | "END" | "BASELINE";
  wrap?: boolean;
}

export interface TreeText {
  characters: string;
  family?: string;
  style?: string;
  size?: number;
  align?: "LEFT" | "CENTER" | "RIGHT" | "JUSTIFIED";
  verticalAlign?: "TOP" | "CENTER" | "BOTTOM";
  lineHeight?: number;
  letterSpacing?: number;
  textCase?: "ORIGINAL" | "UPPER" | "LOWER" | "TITLE";
  autoResize?: "NONE" | "WIDTH_AND_HEIGHT" | "HEIGHT" | "TRUNCATE";
}

export interface TreeNodeSpec {
  type: "FRAME" | "TEXT" | "RECTANGLE" | "ELLIPSE" | "SVG" | "IMAGE";
  name?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rotation?: number;
  opacity?: number;
  visible?: boolean;
  fill?: TreePaint | TreePaint[];
  stroke?: TreeStroke;
  /** One value, or [topLeft, topRight, bottomRight, bottomLeft]. */
  cornerRadius?: number | [number, number, number, number];
  effects?: TreeEffect[];
  clipsContent?: boolean;
  layout?: TreeLayout;
  sizingH?: TreeSizing;
  sizingV?: TreeSizing;
  /** Taken out of the parent's auto-layout flow and placed at x/y. */
  absolute?: boolean;
  text?: TreeText;
  svg?: string;
  /** Local file path, http/https URL, or data URI (resolved by server prepare). */
  imageSource?: string;
  /** Base64 image bytes populated by the server before forwarding to the plugin. */
  imageBase64?: string;
  scaleMode?: "FILL" | "FIT";
  children?: TreeNodeSpec[];
}

export interface BatchNodeUpdate {
  nodeId: string;
  name?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rotation?: number;
  opacity?: number;
  visible?: boolean;
  fill?: TreePaint | TreePaint[];
  stroke?: TreeStroke;
  cornerRadius?: number | [number, number, number, number];
  effects?: TreeEffect[];
  clipsContent?: boolean;
  layout?: TreeLayout;
  sizingH?: TreeSizing;
  sizingV?: TreeSizing;
  absolute?: boolean;
  text?: Partial<TreeText>;
  imageSource?: string;
  imageBase64?: string;
  scaleMode?: "FILL" | "FIT";
}
