import type { UiTrackJson } from '../types/index.js';

/**
 * Sanitizes real-world Kunos/mod ui_track.json quirks:
 * - UTF-8 BOM
 * - Raw unescaped control chars (\r, \n, \t) inside string literals
 * - Trailing commas before `}` or `]` outside strings
 */
function sanitizeLenientJson(rawText: string): string {
  const text = rawText.startsWith('\uFEFF') ? rawText.slice(1) : rawText;

  // Step 1: Escape raw control chars inside JSON string literals
  let escaped = '';
  let inString = false;
  let prevBackslash = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (prevBackslash) {
        escaped += ch;
        prevBackslash = false;
        continue;
      }
      if (ch === '\\') {
        escaped += ch;
        prevBackslash = true;
        continue;
      }
      if (ch === '"') {
        escaped += ch;
        inString = false;
        continue;
      }
      if (ch === '\r') {
        escaped += '\\r';
        continue;
      }
      if (ch === '\n') {
        escaped += '\\n';
        continue;
      }
      if (ch === '\t') {
        escaped += '\\t';
        continue;
      }
      const code = ch.charCodeAt(0);
      if (code < 0x20) {
        escaped += `\\u${code.toString(16).padStart(4, '0')}`;
        continue;
      }
      escaped += ch;
    } else {
      if (ch === '"') {
        inString = true;
      }
      escaped += ch;
    }
  }

  // Step 2: Remove trailing commas outside string literals
  let out = '';
  inString = false;
  prevBackslash = false;

  for (let i = 0; i < escaped.length; i++) {
    const ch = escaped[i]!;
    if (inString) {
      out += ch;
      if (prevBackslash) {
        prevBackslash = false;
      } else if (ch === '\\') {
        prevBackslash = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ',') {
      // Look ahead past whitespace for `}` or `]`
      let j = i + 1;
      while (j < escaped.length && /\s/.test(escaped[j]!)) {
        j++;
      }
      const next = escaped[j];
      if (next === '}' || next === ']') {
        continue; // Drop trailing comma
      }
    }
    out += ch;
  }

  return out;
}

export function parseUiTrackJson(text: string): UiTrackJson {
  const sanitized = sanitizeLenientJson(text);
  const parsed = JSON.parse(sanitized) as Record<string, unknown>;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid ui_track.json: expected JSON object');
  }

  const tags = Array.isArray(parsed['tags']) ? parsed['tags'].map((v) => String(v)) : [];
  const geotags = Array.isArray(parsed['geotags']) ? parsed['geotags'].map((v) => String(v)) : [];

  const result: UiTrackJson = {
    ...parsed,
    name: typeof parsed['name'] === 'string' ? parsed['name'] : String(parsed['name'] ?? ''),
    description:
      typeof parsed['description'] === 'string'
        ? parsed['description']
        : String(parsed['description'] ?? ''),
    tags,
    geotags,
    country: typeof parsed['country'] === 'string' ? parsed['country'] : String(parsed['country'] ?? ''),
    city: typeof parsed['city'] === 'string' ? parsed['city'] : String(parsed['city'] ?? ''),
    length: parsed['length'] !== undefined && parsed['length'] !== null ? String(parsed['length']) : '0',
    width: parsed['width'] !== undefined && parsed['width'] !== null ? String(parsed['width']) : '0',
    pitboxes:
      parsed['pitboxes'] !== undefined && parsed['pitboxes'] !== null
        ? String(parsed['pitboxes'])
        : '1',
    run: typeof parsed['run'] === 'string' ? parsed['run'] : 'clockwise',
  };

  return result;
}

export function serializeUiTrackJson(ui: UiTrackJson): string {
  const normalized: UiTrackJson = {
    ...ui,
    tags: Array.isArray(ui.tags) ? ui.tags.map(String) : [],
    geotags: Array.isArray(ui.geotags) ? ui.geotags.map(String) : [],
    length: String(ui.length ?? '0'),
    width: String(ui.width ?? '0'),
    pitboxes: String(ui.pitboxes ?? '1'),
  };
  return `${JSON.stringify(normalized, null, 2)}\n`;
}
