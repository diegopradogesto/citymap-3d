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
  roadThickness: number;
  landThickness: number;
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
  roads: Road[];
  metersPerMm: number;
}

export interface MeshData {
  positions: Float32Array;
  indices: Uint32Array;
}

export interface CityModel {
  /** One watertight piece, for single-filament printers. */
  solid: MeshData;
  /** The same piece split by colour, for multi-filament printers. */
  water: MeshData;
  roads: MeshData;
  land: MeshData;
}
