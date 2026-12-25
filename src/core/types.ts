export type Point = [number, number];
export type Line = Point[];

/** Selected area in Web Mercator units, where the world spans 0..1 and y grows southwards. */
export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Shape = 'rectangle' | 'circle';
/** `print`: everything 3D printed. `hybrid`: cut sheets plus printed blocks. `cut`: only cut sheets. */
export type Build = 'print' | 'hybrid' | 'cut';
/** `relief` raises each block by the average height of its buildings. */
export type BlockStyle = 'flat' | 'relief' | 'buildings';
export type Level = 'water' | 'parks' | 'roads' | 'land';
export type RoadDetail = 'auto' | 'all' | 'main' | 'avenues';

/** Text engraved on a plaque: contours relative to its centre, which sits at `x`,`y` mm from the bottom left. */
export interface Label {
  contours: Line[];
  width: number;
  height: number;
  x: number;
  y: number;
}

export interface ModelOptions {
  build: Build;
  /** Outer size of the piece, in mm. */
  width: number;
  height: number;
  shape: Shape;
  frame: boolean;
  roadDetail: RoadDetail;
  /** Multiplier over the default street widths. */
  roadScale: number;
  /** Thickness of each stacked level, in mm. */
  waterThickness: number;
  parkThickness: number;
  roadThickness: number;
  landThickness: number;
  parks: boolean;
  blocks: BlockStyle;
  /** Height of the tallest blocks or buildings above the flat ones, in mm. */
  reliefHeight: number;
  /** Thickness of the material used for cut sheets, in mm. */
  sheetThickness: number;
  label?: Label;
}

export interface Road {
  kind: string;
  ramp: boolean;
  line: Line;
}

/** Map features already projected to model millimetres, origin at the bottom left. */
export interface MapFeatures {
  water: Line[];
  waterways: Line[];
  parks: Line[];
  /** Footprints sharing a height, in real metres. */
  buildings: { height: number; rings: Line[] }[];
  roads: Road[];
  metersPerMm: number;
}

export interface MeshData {
  positions: Float32Array;
  indices: Uint32Array;
}

/** Flat drawing of one sheet to be laser or die cut, in mm with y growing upwards. */
export interface Sheet {
  level: Level;
  cuts: Line[];
  engraving: Line[];
  /** Separate pieces the sheet falls into once cut. */
  pieces: number;
}

/** `base` is the thin plate that joins the blocks when streets are a cut sheet. */
export interface PrintedPart {
  kind: Level | 'base';
  mesh: MeshData;
}

export interface CityModel {
  /** The assembled piece split by colour, for the preview and multi-filament printers. */
  levels: Record<Level, MeshData>;
  /** What has to be 3D printed, as one watertight mesh. Absent when everything is cut. */
  printed?: MeshData;
  /** The printed piece split so that each part can have its own filament. */
  parts: PrintedPart[];
  /** What has to be cut, bottom to top. */
  sheets: Sheet[];
}
