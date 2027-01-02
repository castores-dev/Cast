import { specOf } from './catalog.ts';
import type { AskRequest } from './types.ts';

// A plain question (types.ts). Most tools have no switch for the shape of an answer: for them the shape goes along in
// words, and the answer is looked for in what comes back. Whoever asks checks it against what they need.

export const ASK_TIMEOUT_MS = 5 * 60_000;

// The model for it; null: the tool's own choice.
export const modelFor = (vendor: string, size: AskRequest['size']): string | null => (size === 'small' ? specOf(vendor).probeModel : specOf(vendor).plain) || null;

export const inWords = ({ system, prompt, schema }: AskRequest): string =>
  [
    system,
    `Answer with one JSON object that follows this JSON Schema, and with nothing else: no explanation, no code fence. Use no tools and no files; all that you need is here.\n\n${JSON.stringify(schema)}`,
    prompt,
  ].join('\n\n---\n\n');

// The object in an answer that may have a fence or a sentence around it; null: there is none.
const TRIES = 5;
export function objectIn(text: string | null | undefined): object | null {
  const s = text ?? '';
  const end = s.lastIndexOf('}') + 1;
  for (let from = s.indexOf('{'), i = 0; from >= 0 && from < end && i < TRIES; from = s.indexOf('{', from + 1), i++) {
    try {
      return JSON.parse(s.slice(from, end));
    } catch {
      // it begins further on
    }
  }
  return null;
}
