import {
  parseActrackProject,
  serializeActrackProject,
  type ActrackSerializeOptions,
  type TrackProject,
} from '@ac-studio/core';
import { sanitizeTrackProject } from '../store/validation';

export interface EncodedActrackDownload {
  bytes: Uint8Array;
  filename: string;
  mimeType: string;
  isZip: boolean;
}

export function isZipPayload(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

export function sanitizeDownloadBaseName(id: string): string {
  const cleaned = id.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned.length > 0 ? cleaned : 'ac_track_project';
}

export function encodeActrackDownload(
  project: TrackProject,
  options?: ActrackSerializeOptions,
): EncodedActrackDownload {
  const bytes = serializeActrackProject(project, options);
  const zip = isZipPayload(bytes);
  const baseName = sanitizeDownloadBaseName(project.id);
  return {
    bytes,
    filename: zip ? `${baseName}.actrack.zip` : `${baseName}.actrack.json`,
    mimeType: zip ? 'application/zip' : 'application/json',
    isZip: zip,
  };
}

export function downloadActrackProject(
  project: TrackProject,
  options?: ActrackSerializeOptions,
): EncodedActrackDownload {
  const encoded = encodeActrackDownload(project, options);
  const bufferCopy = new ArrayBuffer(encoded.bytes.byteLength);
  new Uint8Array(bufferCopy).set(encoded.bytes);
  const blob = new Blob([bufferCopy], { type: encoded.mimeType });
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = url;
  link.download = encoded.filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1500);

  return encoded;
}

export function parseActrackBytesSafe(bytes: Uint8Array):
  | { ok: true; project: TrackProject }
  | { ok: false; error: string } {
  try {
    const parsed = parseActrackProject(bytes);
    if (!parsed.mainSpline || !Array.isArray(parsed.mainSpline.nodes)) {
      return { ok: false, error: 'Invalid .actrack file: missing spline nodes' };
    }
    const minNodes = parsed.mainSpline.closed ? 3 : 2;
    if (parsed.mainSpline.nodes.length < minNodes) {
      return {
        ok: false,
        error: `Invalid .actrack file: expected at least ${minNodes} spline nodes`,
      };
    }
    return {
      ok: true,
      project: sanitizeTrackProject(parsed),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to parse .actrack file',
    };
  }
}

export async function importActrackFile(
  file: File,
): Promise<{ ok: true; project: TrackProject } | { ok: false; error: string }> {
  try {
    const buffer = await file.arrayBuffer();
    return parseActrackBytesSafe(new Uint8Array(buffer));
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to read .actrack file',
    };
  }
}
