export type MachineMode = 'laser' | 'vinyl';

export interface MachineProfile {
  id: string;
  name: string;
  kind: MachineMode;
  widthMm: number;
  heightMm: number;
  maxS?: number;
  maxSpeedMmMin?: number;
  useM4?: boolean;
  protocol: string;
  port?: string;
}

export type ToolId =
  | 'select'
  | 'node'
  | 'rect'
  | 'ellipse'
  | 'polygon'
  | 'line'
  | 'pen'
  | 'text'
  | 'measure'
  | 'move-laser';

export type LayerMode = 'line' | 'fill' | 'offset-fill' | 'image';

export type DitherMode =
  | 'jarvis'
  | 'stucki'
  | 'atkinson'
  | 'floyd'
  | 'halftone'
  | 'threshold'
  | 'grayscale';

export interface CameraCalibration {
  opacity: number; // 0..1
  offsetX: number; // mm
  offsetY: number; // mm
  scaleX: number; // 0.5..1.5
  scaleY: number; // 0.5..1.5
  flipX: boolean;
  flipY: boolean;
  quad?: [Point, Point, Point, Point] | null; // 4 normalized corners (0..1) TL, TR, BR, BL
}

export interface JobHistoryEntry {
  id: string;
  machine: MachineMode;
  name: string;
  timestamp: number;
  durationSec: number;
  status: 'done' | 'stopped' | 'queued' | 'error';
}

export interface NotifyConfig {
  enabled: boolean;
  webhook_url: string;
}

export type StartFrom = 'absolute' | 'user-origin' | 'current';

export type OriginAnchor =
  | 'tl' | 'tc' | 'tr'
  | 'ml' | 'mc' | 'mr'
  | 'bl' | 'bc' | 'br';

export interface Point {
  x: number;
  y: number;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface BaseShape {
  id: string;
  name: string;
  layerId: number; // 0..29 (C00..C29)
  rotation: number; // degrees
  groupId?: string;
  locked?: boolean;
  hidden?: boolean;
}

export interface RectShape extends BaseShape {
  kind: 'rect';
  x: number;
  y: number;
  width: number;
  height: number;
  cornerRadius: number;
}

export interface EllipseShape extends BaseShape {
  kind: 'ellipse';
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

export interface PolygonShape extends BaseShape {
  kind: 'polygon';
  cx: number;
  cy: number;
  radius: number;
  sides: number;
}

export interface LineShape extends BaseShape {
  kind: 'line';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface PathShape extends BaseShape {
  kind: 'path';
  points: Point[];
  closed: boolean;
}

export interface TextShape extends BaseShape {
  kind: 'text';
  x: number;
  y: number;
  text: string;
  fontSize: number; // mm height
  fontFamily: string;
  letterSpacing: number;
  bold?: boolean;
  italic?: boolean;
  align?: 'left' | 'center' | 'right';
  lineHeight?: number; // faktor, std 1.2
  mirrored?: boolean; // spejlvendt om tekstens egen lodrette midte
}

export interface ImageShape extends BaseShape {
  kind: 'image';
  x: number;
  y: number;
  width: number;
  height: number;
  dataUrl: string;
  naturalWidth: number;
  naturalHeight: number;
  dither: DitherMode;
  dpi: number;
  contrast: number; // -100..100
  brightness: number; // -100..100
  gamma: number; // 0.2..3.0
  invert: boolean;
  threshold: number; // 0..255
  flipX?: boolean;
  flipY?: boolean;
}

export type CadShape =
  | RectShape
  | EllipseShape
  | PolygonShape
  | LineShape
  | PathShape
  | TextShape
  | ImageShape;

export interface SubLayerOp {
  id: string;
  mode: LayerMode;
  speed: number;
  power: number;
  passes: number;
  lineInterval: number;
  fillAngle: number;
  overscan: number;
  kerf: number;
  airAssist: boolean;
}

export interface LayerConfig {
  id: number;
  code: string; // C00..C29, T1, T2
  name: string;
  color: string;
  isTool?: boolean;
  order?: number;
  mode: LayerMode;
  speed: number; // mm/min
  power: number; // % (0..100)
  minPower: number; // % (0..100)
  passes: number;
  zStep: number; // mm per pass
  lineInterval: number; // mm (for fill)
  fillAngle: number; // degrees
  overscan: number; // % (0..20)
  kerf: number; // mm (-2..2)
  airAssist: boolean;
  output: boolean;
  show: boolean;
  tabsEnabled: boolean;
  tabSpacing: number; // mm
  tabSize: number; // mm
  tabCount?: number; // mindste antal broer pr. lukket kontur (std 2)
  leadIn?: number; // mm
  subLayers?: SubLayerOp[];
}

export interface VinylConfig {
  machineWidth: number;
  foilPreset: string;
  areaX: number;
  areaY: number;
  copies: number;
  columns: number;
  spacing: number;
  weed: number;
  overcut: number;
  bladeOffset?: number;
  insideFirst: boolean;
  returnToOrigin: boolean;
  mirrorX: boolean;
  weedingLines?: boolean;
  weedingVertical?: boolean;
  foilPricePerSqm?: number;
  rollLengthCm?: number;
  colorFilter?: number | null; // kun dette lag/farve skæres; null = alle
  tileOverlap?: number; // mm overlap ved bane-deling
}

export interface ParkedVinylJob {
  id: string;
  name: string;
  savedAt: number;
  shapes: CadShape[];
  config: VinylConfig;
}

export interface LaserJobOptions {
  startFrom: StartFrom;
  originAnchor: OriginAnchor;
  bedWidth: number;
  bedHeight: number;
  maxS: number;
  useM4: boolean;
  returnToOrigin: boolean;
  cutSelectedOnly?: boolean;
}

export interface MaterialPreset {
  id: string;
  material: string;
  thickness: string;
  operation: string;
  mode: LayerMode;
  speed: number;
  power: number;
  passes: number;
  lineInterval: number;
  airAssist: boolean;
}

export interface LaserPosition {
  state: string;
  machine: [number, number, number];
  power: number;
  raw: string;
}

export interface LaserProfile {
  firmware: string;
  settings: Record<string, number>;
  reports: Record<string, string[]>;
  read_at: number;
}

export type LaserJobKind = 'job' | 'frame' | 'test' | 'homing' | 'fire';

/** Altid til stede i GET /api/laser, også mens et job kører. */
export interface LaserJobState {
  active: boolean;
  kind: LaserJobKind | null;
  name: string;
  stopping: boolean;
  paused: boolean;
  completed: number;
  total: number;
  progress: number; // 0..1 efter bevægelsernes længde/tid
  elapsed_s: number;
  remaining_s: number | null;
  trail: [number, number][];
  /** Resultatet af det seneste afsluttede arbejde. seq stiger med 1 for hvert. */
  last: { seq: number; kind: LaserJobKind; name: string; status: 'done' | 'stopped' | 'error'; message: string; finished_at: number; duration_s: number } | null;
  /** Sekunder til fokus-prikken slukker af sig selv. null når den er slukket. */
  fire_off_in_s: number | null;
}

export type JobOriginMode = 'machine' | 'work' | 'current';

export interface RunGcodeRequest {
  gcode: string;
  name: string;
  kind: 'job' | 'frame' | 'test';
  /** machine: G-koden er i bordets mm. work/current: G-kodens (0,0) er jobbets ankerpunkt. */
  origin: JobOriginMode;
  /** Kun til lasere uden homing ($22=0): brugeren har bekræftet, at hovedet står rigtigt. */
  unhomed_ok?: boolean;
  estimate_s?: number;
}

export interface LaserView {
  connected: boolean;
  job: LaserJobState;
  homed: boolean;
  port: string;
  position: LaserPosition | null;
  /** Det gemte nulpunkt i bordets mm (y opad). null, når det ikke er kendt. */
  work_offset?: [number, number] | null;
  profile: LaserProfile | null;
}

export interface VinylJob {
  id: string;
  name: string;
  stage: string;
  progress: number;
  total: number;
  note?: string | null;
}

export interface SystemStatus {
  version?: string;
  connected: boolean;
  laser_connected?: boolean;
  simulate: boolean;
  port: string;
  jobs: VinylJob[];
}

export interface ToolsStatus {
  exhaust?: { configured: boolean; on: boolean | null; label?: string };
  air?: { configured: boolean; on: boolean | null; label?: string };
  camera?: { configured: boolean };
}

export interface NetworkInfo {
  available: boolean;
  can_modify: boolean;
  connection: string;
  device: string;
  method: 'auto' | 'manual' | string;
  ip: string;
  prefix: number;
  gateway: string;
  dns: string[];
  hostname: string;
}

export interface KerfboundProject {
  format: 'kerfbound-v2';
  name: string;
  mode: MachineMode;
  shapes: CadShape[];
  layers: Record<number, LayerConfig>;
  vinyl: VinylConfig;
  laserOptions: LaserJobOptions;
  notes?: string;
}

export type AiProvider = 'ollama' | 'gemini' | 'openai' | 'custom';

export interface AiConfig {
  enabled: boolean;
  provider: AiProvider;
  ollama_url: string;
  ollama_model: string;
  ollama_vision_model: string;
  gemini_model: string;
  has_gemini_key: boolean;
  openai_model: string;
  has_openai_key: boolean;
  custom_url: string;
  custom_model: string;
  has_custom_key: boolean;
}

export interface AiConfigUpdate {
  enabled?: boolean;
  provider?: AiProvider;
  ollama_url?: string;
  ollama_model?: string;
  ollama_vision_model?: string;
  gemini_model?: string;
  gemini_key?: string;
  clear_gemini_key?: boolean;
  openai_model?: string;
  openai_key?: string;
  clear_openai_key?: boolean;
  custom_url?: string;
  custom_model?: string;
  custom_key?: string;
  clear_custom_key?: boolean;
}

export interface AiModelsResponse {
  ollama_reachable: boolean;
  ollama_models: string[];
  gemini_models: string[];
  openai_models: string[];
}

export interface AiChatResponse {
  reply: string;
  provider: string;
  model: string;
}

export interface PiProjectSummary {
  id: string;
  name: string;
  mode: MachineMode;
  shape_count: number;
  notes: string;
  updated_at: number;
}
