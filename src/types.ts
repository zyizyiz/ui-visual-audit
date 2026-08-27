export interface Mask {
  x: number;
  y: number;
  width: number;
  height: number;
  reason?: string;
}

export type AdapterKind = "generic" | "android-adb" | "ios-idevice";
export type CompareMode = "strict" | "tolerant";

export interface TargetConfig {
  name: string;
  adapter: AdapterKind;
  command?: string;
  args?: string[];
  deviceId?: string;
  timeoutMs?: number;
}

export interface CompareConfig {
  mode?: CompareMode;
  threshold: number;
  pixelThreshold: number;
  includeAA: boolean;
  masks: Mask[];
}

export interface BaselineConfig {
  deviceModel?: string;
  osVersion?: string;
  viewport?: { width: number; height: number };
  devicePixelRatio?: number;
  fontAssets?: string[];
  appState?: string;
  locale?: string;
  colorScheme?: "light" | "dark";
  animationState?: string;
  networkState?: string;
}

export interface AuditConfig {
  reference: string;
  target: TargetConfig;
  baseline?: BaselineConfig;
  compare: CompareConfig;
  artifactsDir: string;
  maxIterations: number;
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DifferenceRegion extends Bounds {
  area: number;
}

export interface AuditReport {
  passed: boolean;
  referencePath: string;
  currentPath: string;
  overlayPath: string;
  diffPath: string;
  dimensions: { width: number; height: number };
  actualDimensions: { width: number; height: number };
  diffPixels: number;
  comparedPixels: number;
  diffRatio: number;
  threshold: number;
  pixelThreshold: number;
  differingBounds: Bounds | null;
  mode: CompareMode;
  maskedPixels: number;
  maskCoverage: number;
  regions: DifferenceRegion[];
  masks: Mask[];
  baseline?: BaselineConfig;
  target: TargetConfig;
  durationMs: number;
  referenceSha256: string;
  currentSha256: string;
  startedAt: string;
  finishedAt: string;
  error?: string;
}
