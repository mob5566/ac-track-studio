import type {
  CompileOptions,
  CompiledTrackResult,
  Kn5ParseResult,
  Kn5Scene,
  Kn5WriteOptions,
  ModelsIniConfig,
  OverlayCompileResult,
  OverlayObject,
  PackZipOptions,
  TrackBundle,
  TrackProject,
  ValidateTrackOptions,
  ValidationReport,
} from '@ac-studio/core';

export interface WorkerOpMap {
  parseKn5: {
    params: { bytes: Uint8Array };
    result: Kn5ParseResult;
  };
  writeKn5: {
    params: { scene: Kn5Scene; options?: Kn5WriteOptions };
    result: Uint8Array;
  };
  unpackTrackZip: {
    params: { bytes: Uint8Array };
    result: TrackBundle;
  };
  packTrackZip: {
    params: { bundle: TrackBundle; options?: PackZipOptions };
    result: Uint8Array;
  };
  compileTrackProject: {
    params: { project: TrackProject; options?: CompileOptions };
    result: CompiledTrackResult;
  };
  compileOverlayKn5: {
    params: {
      overlayObjects: OverlayObject[];
      baseTrackId: string;
      layoutId: string;
      existingModelsIni?: ModelsIniConfig;
    };
    result: OverlayCompileResult;
  };
  exportKn5ToGlb: {
    params: { scene: Kn5Scene };
    result: Uint8Array;
  };
  validateTrackBundle: {
    params: { bundle: TrackBundle; options?: ValidateTrackOptions };
    result: ValidationReport;
  };
  applyValidationAutoFix: {
    params: { bundle: TrackBundle; fixId: string };
    result: TrackBundle;
  };
}

export type WorkerOpName = keyof WorkerOpMap;

export type WorkerRequest = {
  [K in WorkerOpName]: {
    id: number;
    op: K;
    params: WorkerOpMap[K]['params'];
  };
}[WorkerOpName];

export type WorkerSuccessResponse = {
  [K in WorkerOpName]: {
    id: number;
    ok: true;
    op: K;
    result: WorkerOpMap[K]['result'];
  };
}[WorkerOpName];

export interface WorkerErrorResponse {
  id: number;
  ok: false;
  error: string;
}

export type WorkerResponse = WorkerSuccessResponse | WorkerErrorResponse;

export interface WorkerCallOptions {
  signal?: AbortSignal;
}
