export interface TrackBundle {
  trackId: string;
  layoutId?: string;
  /** Paths are always forward-slash normalized, relative to the track root. */
  files: Map<string, Uint8Array>;
}

export interface LayoutPaths {
  dataDir: string;
  aiDir: string;
  uiDir: string;
  mapPath: string;
  modelsIniPath: string;
}

export type ValidationSeverity = 'error' | 'warning';

export interface ValidationIssue {
  code: string;
  severity: ValidationSeverity;
  message: string;
  path?: string;
  autoFixId?: string;
}

export interface ValidationReport {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export interface ValidateTrackOptions {
  target?: 'vanilla' | 'csp';
}

export interface PackZipOptions {
  includeRootFolder?: boolean; // default: true -> "<trackId>/<relPath>"
  compressionLevel?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9; // default: 6
}

export interface ActrackSerializeOptions {
  format?: 'auto' | 'json' | 'zip';
}
