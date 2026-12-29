import type { IniDocument, IniEntry, IniSection, Vec2, Vec3, Vec4 } from '../types/index.js';

/**
 * Strips `;` and whitespace-preceded `//` comments outside quoted strings,
 * preserving URLs like `https://example.com`.
 */
export function stripIniComment(line: string): string {
  const eqIdx = line.indexOf('=');
  let valueStart = -1;
  if (eqIdx >= 0) {
    valueStart = eqIdx + 1;
    while (valueStart < line.length && (line[valueStart] === ' ' || line[valueStart] === '\t')) {
      valueStart++;
    }
  }
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote !== null) {
      if (ch === quote && line[i - 1] !== '\\') {
        quote = null;
      }
      continue;
    }
    if (ch === '"') {
      quote = '"';
      continue;
    }
    if (ch === "'" && i === valueStart) {
      quote = "'";
      continue;
    }
    if (ch === ';') {
      return line.slice(0, i);
    }
    if (ch === '/' && line[i + 1] === '/') {
      if (i === 0 || /\s/.test(line[i - 1]!)) {
        return line.slice(0, i);
      }
    }
  }
  return line;
}

/**
 * Lenient Assetto Corsa / CSP INI parser supporting:
 * - UTF-8 BOM & mixed CRLF/LF line endings
 * - `;` and `//` comments (preserving `http://` / `https://`)
 * - Duplicate section names (e.g., CSP `[LIGHT_SERIES_...]`)
 * - Duplicate keys within a section (e.g., `INCLUDE=`, `HIDE=`)
 * - Values containing `=`
 */
export function parseIni(text: string): IniDocument {
  const clean = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const lines = clean.split(/\r\n|\r|\n/);

  const rootEntries: IniEntry[] = [];
  const sections: IniSection[] = [];
  let current: IniSection | null = null;

  for (const rawLine of lines) {
    const stripped = stripIniComment(rawLine).trim();
    if (stripped.length === 0) {
      continue;
    }

    const secMatch = /^\[([^\]]+)\]\s*$/.exec(stripped);
    if (secMatch) {
      current = {
        name: secMatch[1]!.trim(),
        entries: [],
      };
      sections.push(current);
      continue;
    }

    const eqIdx = stripped.indexOf('=');
    if (eqIdx > 0) {
      const key = stripped.slice(0, eqIdx).trim();
      const value = stripped.slice(eqIdx + 1).trim();
      if (key.length > 0) {
        const entry: IniEntry = { key, value };
        if (current) {
          current.entries.push(entry);
        } else {
          rootEntries.push(entry);
        }
      }
    }
  }

  return { rootEntries, sections };
}

export function serializeIni(doc: IniDocument): string {
  const blocks: string[] = [];

  if (doc.rootEntries.length > 0) {
    blocks.push(doc.rootEntries.map((e) => `${e.key}=${e.value}`).join('\n'));
  }

  for (const section of doc.sections) {
    const lines = [`[${section.name}]`];
    for (const entry of section.entries) {
      lines.push(`${entry.key}=${entry.value}`);
    }
    blocks.push(lines.join('\n'));
  }

  if (blocks.length === 0) {
    return '';
  }
  return `${blocks.join('\n\n')}\n`;
}

export function getSection(doc: IniDocument, name: string): IniSection | undefined {
  const target = name.toLowerCase();
  return doc.sections.find((s) => s.name.toLowerCase() === target);
}

export function getSectionsByPrefix(doc: IniDocument, prefix: string): IniSection[] {
  const lowerPrefix = prefix.toLowerCase();
  const matched = doc.sections
    .map((section, fileIndex) => ({ section, fileIndex }))
    .filter(({ section }) => section.name.toLowerCase().startsWith(lowerPrefix));

  // If all matched sections have numeric suffixes after the prefix, sort numerically;
  // otherwise preserve exact file order (crucial for CSP wildcard [LIGHT_SERIES_...]).
  const numRegex = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d+)$`, 'i');
  const allNumeric = matched.length > 0 && matched.every(({ section }) => numRegex.test(section.name));

  if (allNumeric) {
    matched.sort((a, b) => {
      const na = Number(numRegex.exec(a.section.name)![1]!);
      const nb = Number(numRegex.exec(b.section.name)![1]!);
      return na !== nb ? na - nb : a.fileIndex - b.fileIndex;
    });
  }

  return matched.map((m) => m.section);
}

export function getEntry(section: IniSection | undefined, key: string): string | undefined {
  if (!section) return undefined;
  const target = key.toLowerCase();
  let found: string | undefined;
  for (const entry of section.entries) {
    if (entry.key.toLowerCase() === target) {
      found = entry.value;
    }
  }
  return found;
}

export function getAllEntries(section: IniSection | undefined, key: string): string[] {
  if (!section) return [];
  const target = key.toLowerCase();
  const out: string[] = [];
  for (const entry of section.entries) {
    if (entry.key.toLowerCase() === target) {
      out.push(entry.value);
    }
  }
  return out;
}

export function getUnknownEntries(
  section: IniSection,
  knownKeysLower: ReadonlySet<string>
): Record<string, string> | undefined {
  let extras: Record<string, string> | undefined;
  for (const entry of section.entries) {
    if (!knownKeysLower.has(entry.key.toLowerCase())) {
      if (!extras) extras = {};
      extras[entry.key] = entry.value;
    }
  }
  return extras;
}

export function appendExtraEntries(
  entries: IniEntry[],
  extras: Record<string, string> | undefined
): void {
  if (!extras) return;
  for (const [key, value] of Object.entries(extras)) {
    entries.push({ key, value });
  }
}

export function parseIniFloat(val: string | undefined, fallback: number): number {
  if (val === undefined || val.trim() === '') return fallback;
  const n = Number(val.trim());
  return Number.isFinite(n) ? n : fallback;
}

export function parseIniInt(val: string | undefined, fallback: number): number {
  if (val === undefined || val.trim() === '') return fallback;
  const n = Number(val.trim());
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

export function parseIniBool(val: string | undefined, fallback: boolean): boolean {
  if (val === undefined) return fallback;
  const norm = val.trim().toLowerCase();
  if (norm === '1' || norm === 'true' || norm === 'yes' || norm === 'on') return true;
  if (norm === '0' || norm === 'false' || norm === 'no' || norm === 'off') return false;
  return fallback;
}

export function parseIniVec2(val: string | undefined, fallback: Vec2): Vec2 {
  if (!val) return [fallback[0], fallback[1]];
  const parts = val.split(',').map((s) => Number(s.trim()));
  if (parts.length >= 2 && Number.isFinite(parts[0]!) && Number.isFinite(parts[1]!)) {
    return [parts[0]!, parts[1]!];
  }
  return [fallback[0], fallback[1]];
}

export function parseIniVec3(val: string | undefined, fallback: Vec3): Vec3 {
  if (!val) return [fallback[0], fallback[1], fallback[2]];
  const parts = val.split(',').map((s) => Number(s.trim()));
  if (
    parts.length >= 3 &&
    Number.isFinite(parts[0]!) &&
    Number.isFinite(parts[1]!) &&
    Number.isFinite(parts[2]!)
  ) {
    return [parts[0]!, parts[1]!, parts[2]!];
  }
  return [fallback[0], fallback[1], fallback[2]];
}

export function parseIniVec4(val: string | undefined, fallback: Vec4): Vec4 {
  if (!val) return [fallback[0], fallback[1], fallback[2], fallback[3]];
  const parts = val.split(',').map((s) => Number(s.trim()));
  if (
    parts.length >= 4 &&
    Number.isFinite(parts[0]!) &&
    Number.isFinite(parts[1]!) &&
    Number.isFinite(parts[2]!) &&
    Number.isFinite(parts[3]!)
  ) {
    return [parts[0]!, parts[1]!, parts[2]!, parts[3]!];
  }
  return [fallback[0], fallback[1], fallback[2], fallback[3]];
}

export function parseIniCsv(val: string | undefined): string[] {
  if (!val) return [];
  return val
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function formatIniNumber(n: number, maxDecimals = 6): string {
  if (!Number.isFinite(n)) return '0';
  const rounded = Number(n.toFixed(maxDecimals));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

export function formatIniVec(v: readonly number[], separator = ','): string {
  return v.map((n) => formatIniNumber(n)).join(separator);
}
