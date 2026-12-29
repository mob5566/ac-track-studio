import type { AudioSourceConfig, IniEntry, IniSection } from '../types/index.js';
import {
  appendExtraEntries,
  formatIniNumber,
  getEntry,
  getUnknownEntries,
  parseIni,
  parseIniFloat,
  serializeIni,
} from './ini.js';

const AUDIO_KNOWN = new Set(['filename', 'volume', 'volume_scale']);

export function parseAudioSourcesIni(text: string): AudioSourceConfig[] {
  const doc = parseIni(text);
  return doc.sections.map((sec) => {
    const extras = getUnknownEntries(sec, AUDIO_KNOWN);
    return {
      name: sec.name,
      filename: getEntry(sec, 'FILENAME') ?? '',
      volume: parseIniFloat(getEntry(sec, 'VOLUME'), 1),
      volumeScale: parseIniFloat(getEntry(sec, 'VOLUME_SCALE'), 0.01),
      ...(extras ? { extras } : {}),
    };
  });
}

export function serializeAudioSourcesIni(sources: AudioSourceConfig[]): string {
  const sections: IniSection[] = sources.map((s) => {
    const entries: IniEntry[] = [];
    const isReverbSection = /^REVERB/i.test(s.name);
    const isNonAudioSection =
      (isReverbSection && s.filename.trim().length === 0) ||
      (!/^AC_AUDIO/i.test(s.name) &&
        s.filename.trim().length === 0 &&
        s.extras !== undefined &&
        Object.keys(s.extras).length > 0);
    if (!isNonAudioSection) {
      entries.push(
        { key: 'FILENAME', value: s.filename },
        { key: 'VOLUME', value: formatIniNumber(s.volume) },
        { key: 'VOLUME_SCALE', value: formatIniNumber(s.volumeScale) }
      );
    }
    appendExtraEntries(entries, s.extras);
    return { name: s.name, entries };
  });
  return serializeIni({ rootEntries: [], sections });
}
