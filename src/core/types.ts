// Core optical model types — pure TypeScript, no DOM dependencies (runs in Node verify).

export type Vec3 = [number, number, number];

/** Surface interaction class. */
export type SurfaceKind = 'mirror' | 'refractor' | 'detector';

/**
 * An optical surface is a conicoid of revolution in a local frame:
 *   local z axis = `axis` (unit), vertex = `center`
 *   r^2 - 2 R z + (1 + K) z^2 = 0
 * i.e. sag z(r) = r^2 / (R * (1 + sqrt(1 - (1+K) r^2 / R^2))) + asphere terms
 *
 * R is signed in the LOCAL frame (centre of curvature at local z = R).
 * R = +/-Infinity means a plane (or a base plane carrying only asphere terms).
 *
 * For mirrors `axis` also points to the coated/reflective side (the side from
 * which the useful imaging rays arrive). Rays hitting the opposite face are
 * treated as blocked by the mirror back / mount (central obstruction).
 */
export interface Surface {
  id: string;
  name: string;
  kind: SurfaceKind;
  /** Vertex position in global millimetres. */
  center: Vec3;
  /** Local +sag axis / mirror coated-face normal / detector plane normal. */
  axis: Vec3;
  /** Signed radius of curvature (mm, local frame); Infinity = plane base. */
  R: number;
  /** Conic constant. */
  K: number;
  /** Clear aperture diameter (mm). */
  diameter: number;
  /** Central obscuration / hole diameter (mm), 0 = none. */
  obscuration: number;
  /**
   * Extra even asphere sag coefficients: sag += a4*r^4 + a6*r^6 + a8*r^8 + a10*r^10.
   * Array index 0 -> r^4, 1 -> r^6, ...
   */
  asphere?: number[];
  /** Refractive index of the medium BEFORE the surface (resolved via glass/wavelength). */
  nBefore?: number;
  /** Refractive index of the medium AFTER the surface. */
  nAfter?: number;
  /** Glass ids (resolved with the wavelength when nBefore/nAfter are not set). */
  glassBeforeId?: string;
  glassAfterId?: string;
  /** Functional role used by paraxial formulas and the UI. */
  role:
    | 'primary'
    | 'secondary'
    | 'diagonal'
    | 'correctorFront'
    | 'correctorBack'
    | 'image'
    | 'window'
    | 'generic';
  /** Whether the layout page allows dragging this element. */
  draggable?: boolean;
  /** Drag constraint axis in global coords: 'z' (axial spacing) or 'x' (side focuser). */
  dragAxis?: 'z' | 'x' | 'y';
  /** Optional colour hint for the layout renderer. */
  color?: string;
}

export interface Glass {
  id: string;
  name: string;
  /** Refractive index at the d line (587.56 nm). */
  nD: number;
  /** Abbe number. */
  abbe: number;
  /** Cauchy coefficients n(λ in µm) = A + B/λ² + C/λ⁴. */
  cauchy: [number, number, number];
  note?: string;
}

export type ConfigKind = 'newtonian' | 'cassegrain' | 'sct';

export interface TubeSpec {
  /** Tube physical length along the main axis (mm). */
  length: number;
  /** Inner tube diameter (mm). */
  innerDiameter: number;
  /** Number of spider vanes (0/2/3/4). */
  spiderVanes: number;
  /** Spider vane width (mm). */
  spiderWidth: number;
  /** Focuser / side opening description. */
  focuser?: string;
  /** Baffle diameters along the tube (mm), optional. */
  baffles?: number[];
}

export interface FieldPoint {
  /** Field angle along system basis U (degrees). */
  u: number;
  /** Field angle along system basis V (degrees). */
  v: number;
  /** Label, e.g. "0.5°". */
  label?: string;
}

export interface OpticalSystem {
  id: string;
  name: string;
  config: ConfigKind;
  description: string;
  /** Design wavelength (nm) used for refractive indices / diffraction. */
  wavelengthNm: number;
  /** Incoming-light propagation axis (object -> instrument), unit. */
  sysAxis: Vec3;
  /** Transverse reference basis for field angles and the pupil plane. */
  sysU: Vec3;
  sysV: Vec3;
  /** Entrance pupil sampling plane. */
  pupilCenter: Vec3;
  pupilRadius: number;
  pupilU: Vec3;
  pupilV: Vec3;
  surfaces: Surface[];
  tube: TubeSpec;
  /** Fields analysed on the spot page (degrees). */
  fields: FieldPoint[];
  /** Nominal analytical effective focal length (mm), design intent. */
  targetEFL: number;
  /** Built-in test design (not deletable). */
  builtin?: boolean;
  createdAt?: number;
  updatedAt?: number;
}

/** Status of a traced batch ray. */
export const RayStatus = {
  DETECTOR: 0,
  BLOCKED: 1, // hit a mirror back / mount / obstruction face
  ESCAPED: 2, // no detector hit
  TIR: 3, // total internal reflection (rare)
} as const;

export type RayStatusCode = (typeof RayStatus)[keyof typeof RayStatus];

export interface BatchTraceOptions {
  /** Number of rays. */
  count: number;
  /** Pupil sampling pattern. */
  pattern?: 'disk' | 'grid';
  /** Grid side length for pattern 'grid' (default ceil(sqrt(count))). */
  gridN?: number;
  /** Field angle along pupil U / V in degrees. */
  fieldU?: number;
  fieldV?: number;
  /** Deterministic seed for the disk sampler. */
  seed?: number;
  /** Detector shift along its normal (mm) for through-focus scans. */
  focusShift?: number;
  /** Multiplier on sys.pupilRadius (used for paraxial-limit measurements). */
  pupilScale?: number;
  /** Maximum bounces. */
  maxBounces?: number;
}

export interface BatchTraceResult {
  count: number;
  /** Rays that reached the detector. */
  hitCount: number;
  /** Detector hit global coordinates (mm), length count. */
  px: Float64Array;
  py: Float64Array;
  pz: Float64Array;
  /** Detector-plane image coordinates (mm), length count. */
  ix: Float64Array;
  iy: Float64Array;
  /** Normalised pupil coordinates (-1..1), length count. */
  pu: Float32Array;
  pv: Float32Array;
  /** RayStatus per ray. */
  status: Uint8Array;
  /** Bounce count per ray. */
  bounces: Uint8Array;
  /** Elapsed ms (kernel only). */
  elapsedMs: number;
  /** Backend used. */
  backend: 'cpu' | 'webgpu';
}

export interface PathSegment {
  a: Vec3;
  b: Vec3;
  /** Surface id where the segment ends (or null for escape). */
  endSurfaceId: string | null;
  kind: 'air' | 'glass' | 'reflect';
}

export interface RayPathResult {
  segments: PathSegment[];
  status: RayStatusCode;
  detectorPoint: Vec3 | null;
  /** Image-plane coordinates at the detector. */
  image: Vec3 | null;
  bounces: number;
  reason?: string;
}
