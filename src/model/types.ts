// Document model. All lengths are millimetres, angles are degrees (clockwise, y down).

export type Unit = 'mm' | 'cm' | 'in' | 'pt' | 'px';

export interface Style {
  fill: string | null;          // '#rrggbb' or null
  fillOpacity: number;          // 0..1
  stroke: string | null;
  strokeWidth: number;          // mm
  strokeOpacity: number;
  dash: number[];               // mm, [] = solid
  cap: 'butt' | 'round' | 'square';
  join: 'miter' | 'round' | 'bevel';
  opacity: number;              // whole object
  fillRule: 'nonzero' | 'evenodd';
}

export type NodeMode = 'corner' | 'smooth' | 'mirror';
/** Path node with absolute handle positions. A handle equal to the anchor means "no handle". */
export interface PathNode {
  x: number; y: number;
  ix: number; iy: number;       // incoming handle
  ox: number; oy: number;       // outgoing handle
  mode: NodeMode;
}
export interface SubPath { nodes: PathNode[]; closed: boolean }

interface ShapeBase {
  id: string;
  name?: string;
  style: Style;
  hidden?: boolean;
  locked?: boolean;
}

/** Shapes defined by a local box [0,w]x[0,h], rotated by rot about its centre, optionally mirrored. */
interface BoxBase extends ShapeBase {
  x: number; y: number; w: number; h: number;
  rot: number;
  flip?: boolean;               // mirror on local y axis (applied before rotation)
}

export type CornerType = 'round' | 'inverse' | 'chamfer' | 'inset';

export interface RectShape extends BoxBase { type: 'rect'; radii: [number, number, number, number]; corner: CornerType }
export interface EllipseShape extends BoxBase { type: 'ellipse' }
export interface PolygonShape extends BoxBase { type: 'polygon'; sides: number }
export interface StarShape extends BoxBase { type: 'star'; points: number; inner: number }
export interface TextShape extends BoxBase {
  type: 'text';
  text: string;
  fontSize: number;             // pt
  align: 'left' | 'center' | 'right';
  lineHeight: number;           // multiple of font size
}
export interface ImageShape extends BoxBase {
  type: 'image'; href: string;
  /** visible part of the image as fractions [u0, v0, u1, v1]; the box shows only this part */
  crop?: [number, number, number, number];
}
export interface PathShape extends ShapeBase { type: 'path'; subpaths: SubPath[] }
export interface DimShape extends ShapeBase {
  type: 'dim';
  x1: number; y1: number; x2: number; y2: number;
  offset: number;               // perpendicular distance of the dimension line (mm)
  text: string;                 // '' = automatic measurement; '{d}' is replaced by measured value
  fontSize: number;             // pt
  precision: number;            // decimals
  boxed: boolean;               // draw a frame around the label
}
export interface GroupShape extends ShapeBase { type: 'group'; children: Shape[] }

export type BoxShape = RectShape | EllipseShape | PolygonShape | StarShape | TextShape | ImageShape;
export type Shape = BoxShape | PathShape | DimShape | GroupShape;
export type ShapeType = Shape['type'];

export interface Layer {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  children: Shape[];
}

export interface Page {
  id: string;
  name: string;
  w: number; h: number;         // mm
  layers: Layer[];
  guides: { x: number[]; y: number[] };
  color: string;
}

export interface DocSettings {
  unit: Unit;
  gridSize: number;             // mm
  gridSubdiv: number;
  showGrid: boolean;
  showRulers: boolean;
  showGuides: boolean;
  snap: boolean;
  snapGrid: boolean;
  snapGuides: boolean;
  snapObjects: boolean;
  snapPage: boolean;
  nudge: number;                // mm
  precision: number;            // decimals shown in inspector
  outline: boolean;             // outline (wireframe) view
  noteLang?: NoteLang;          // language of inserted pattern notes (default Japanese)
}
export type NoteLang = 'ja' | 'en';

export interface Doc {
  format: 'uchi-vector';
  version: 1;
  name: string;
  pages: Page[];
  settings: DocSettings;
}
