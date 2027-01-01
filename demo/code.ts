// The repository of the sample project, notes-app: a little code, so that the changes on the page are real ones.
export type Files = Record<string, string>;

export const MAIN: Files = {
  'README.md': '# notes-app\n\nNotes that work offline and sync between your devices.\n',
  'package.json': '{\n  "name": "notes-app",\n  "version": "1.1.0",\n  "type": "module",\n  "scripts": {\n    "dev": "vite",\n    "test": "node --test"\n  }\n}\n',
  'src/note.ts': `export type Note = {
  id: string;
  title: string;
  text: string;
  tags: string[];
  pinned: boolean;
  editedAt: number;
  device: string;
};
`,
  'src/ui/list.ts': `import type { Note } from '../note.ts';
import { loadNotes } from '../store.ts';

export class NoteList {
  notes: Note[] = [];

  constructor() {
    addEventListener('online', () => this.load());
    addEventListener('visibilitychange', () => this.load());
  }

  async load(): Promise<void> {
    this.notes = [...this.notes, ...(await loadNotes())];
  }
}
`,
  'src/store.ts': `import type { Note } from './note.ts';

const KEY = 'notes';

export async function loadNotes(): Promise<Note[]> {
  return JSON.parse(localStorage.getItem(KEY) ?? '[]');
}
export async function saveNotes(notes: Note[]): Promise<void> {
  localStorage.setItem(KEY, JSON.stringify(notes));
}
`,
  'src/sync/merge.ts': `import type { Note } from '../note.ts';

// Both sides of a note that was edited on two devices.
export function merge(here: Note, there: Note): Note[] {
  return [here.editedAt >= there.editedAt ? here : there];
}
`,
  'tests/list.test.ts': `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NoteList } from '../src/ui/list.ts';

test('the list shows every note', async () => {
  const list = new NoteList();
  await list.load();
  assert.equal(list.notes.length, 3);
});
`,
};

// went live earlier today
export const ACCOUNTS: Files = {
  'src/server/accounts.ts': `import { db } from './db.ts';

const KEEP_DAYS = 30;

// Out of sight at once, gone for good after thirty days; signing in again brings everything back.
export async function closeAccount(id: string): Promise<void> {
  await db.query('UPDATE accounts SET closed_at = now() WHERE id = $1', [id]);
}
export async function removeClosed(): Promise<number> {
  const { rowCount } = await db.query(
    \`DELETE FROM accounts WHERE closed_at < now() - interval '\${KEEP_DAYS} days'\`,
  );
  return rowCount;
}
`,
  'tests/accounts.test.ts': `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeAccount, removeClosed } from '../src/server/accounts.ts';

test('a closed account stays for thirty days', async () => {
  await closeAccount('a1');
  assert.equal(await removeClosed(), 0);
});
`,
};

// waits for a yes
export const LIST_FIX: Files = {
  'src/ui/list.ts': `import type { Note } from '../note.ts';
import { loadNotes } from '../store.ts';

export class NoteList {
  notes: Note[] = [];
  #loading: Promise<void> | null = null;

  constructor() {
    addEventListener('online', () => this.load());
    addEventListener('visibilitychange', () => document.hidden || this.load());
  }

  // Waking up sets off both events at once: the second one joins the load that is under way.
  load(): Promise<void> {
    this.#loading ??= loadNotes()
      .then((notes) => void (this.notes = notes))
      .finally(() => (this.#loading = null));
    return this.#loading;
  }
}
`,
  'tests/list.test.ts': `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NoteList } from '../src/ui/list.ts';

test('the list shows every note', async () => {
  const list = new NoteList();
  await list.load();
  assert.equal(list.notes.length, 3);
});

test('two loads at once show every note once', async () => {
  const list = new NoteList();
  await Promise.all([list.load(), list.load()]);
  assert.equal(list.notes.length, 3);
});
`,
};

export const WIDGET_1: Files = {
  'src/widget/pinned.ts': `import type { Note } from '../note.ts';

const ROOM = { small: 1, medium: 3, large: 6 } as const;
export type Size = keyof typeof ROOM;

// The pinned notes that a widget of this size has room for, the latest first.
export function pinnedFor(notes: Note[], size: Size): Note[] {
  return notes
    .filter((n) => n.pinned)
    .sort((a, b) => b.editedAt - a.editedAt)
    .slice(0, ROOM[size]);
}
`,
};
export const WIDGET_2: Files = {
  'src/widget/refresh.ts': `import { pinnedFor, type Size } from './pinned.ts';
import { loadNotes } from '../store.ts';

const EVERY_MINUTES = 15;

export async function timeline(size: Size, now = Date.now()) {
  const notes = pinnedFor(await loadNotes(), size);
  return { notes, next: now + EVERY_MINUTES * 60_000 };
}
`,
  'tests/widget.test.ts': `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pinnedFor } from '../src/widget/pinned.ts';
import { notes } from './sample.ts';

test('a small widget has room for one note', () => {
  assert.equal(pinnedFor(notes, 'small').length, 1);
});
test('only pinned notes are shown', () => {
  assert.ok(pinnedFor(notes, 'large').every((n) => n.pinned));
});
`,
};

export const EXPORT_1: Files = {
  'src/export/markdown.ts': `import type { Note } from '../note.ts';

export function toMarkdown(note: Note): string {
  const tags = note.tags.map((t) => \`#\${t}\`).join(' ');
  return \`# \${note.title}\\n\\n\${note.text}\\n\${tags && \`\\n\${tags}\\n\`}\`;
}
`,
};
export const EXPORT_2: Files = {
  'src/export/markdown.ts': `import type { Note } from '../note.ts';

export function toMarkdown(note: Note): string {
  const tags = note.tags.map((t) => \`#\${t}\`).join(' ');
  return \`# \${note.title}\\n\\n\${note.text}\\n\${tags && \`\\n\${tags}\\n\`}\`;
}

// Two notes with one title get files of their own.
export function fileNames(notes: Note[]): string[] {
  const seen = new Map<string, number>();
  return notes.map((n) => {
    const name = n.title.replace(/[\\\\/:*?"<>|]/g, ' ').trim() || 'Untitled';
    const nth = (seen.get(name) ?? 0) + 1;
    seen.set(name, nth);
    return nth > 1 ? \`\${name} \${nth}.md\` : \`\${name}.md\`;
  });
}
`,
  'tests/export.test.ts': `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileNames } from '../src/export/markdown.ts';
import { notes } from './sample.ts';

test('every note gets a file of its own', () => {
  const names = fileNames([...notes, notes[0]]);
  assert.equal(new Set(names).size, names.length);
});
`,
};

export const SYNC_1: Files = {
  'src/sync/overlap.ts': `import type { Note } from '../note.ts';

// Edited on both sides since they last agreed, and not to the same text.
export const overlaps = (here: Note, there: Note, agreedAt: number): boolean =>
  here.editedAt > agreedAt && there.editedAt > agreedAt && here.text !== there.text;
`,
};
// one for each way to settle a conflict
const COPIES = `import type { Note } from '../note.ts';
import { overlaps } from './overlap.ts';

// Both sides of a note that was edited on two devices. Where the edits overlap, both stay: the later one keeps its
// place, the other one becomes a note of its own with the name of its device.
export function merge(here: Note, there: Note, agreedAt: number): Note[] {
  const [last, first] = here.editedAt >= there.editedAt ? [here, there] : [there, here];
  if (!overlaps(here, there, agreedAt)) return [last];
  return [last, { ...first, id: \`\${first.id}-\${first.device}\`, title: \`\${first.title} (\${first.device})\` }];
}
`;
const PARAGRAPHS = `import type { Note } from '../note.ts';
import { overlaps } from './overlap.ts';

const parts = (text: string): string[] => text.split(/\\n{2,}/);

// Both sides of a note that was edited on two devices. Paragraph by paragraph: what only one side has is added, and
// of a paragraph that both have changed the later one comes first.
export function merge(here: Note, there: Note, agreedAt: number): Note[] {
  const [last, first] = here.editedAt >= there.editedAt ? [here, there] : [there, here];
  if (!overlaps(here, there, agreedAt)) return [last];
  const kept = parts(last.text);
  const added = parts(first.text).filter((p) => !kept.includes(p));
  return [{ ...last, text: [...kept, ...added].join('\\n\\n') }];
}
`;
const LATEST = `import type { Note } from '../note.ts';
import { overlaps } from './overlap.ts';

// Both sides of a note that was edited on two devices. The later edit counts; the log says that another one was there.
export function merge(here: Note, there: Note, agreedAt: number): Note[] {
  const [last, first] = here.editedAt >= there.editedAt ? [here, there] : [there, here];
  if (overlaps(here, there, agreedAt)) console.info(\`\${last.title}: the edit on \${first.device} was replaced\`);
  return [last];
}
`;
const mergeTest = (name: string, left: number) => `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { merge } from '../src/sync/merge.ts';
import { phone, laptop } from './sample.ts';

test('${name}', () => {
  assert.equal(merge(phone, laptop, 0).length, ${left});
});
test('an edit on one device is taken over', () => {
  assert.deepEqual(merge(phone, { ...laptop, editedAt: 0 }, 1), [phone]);
});
`;
export const SYNC_2: Record<string, Files> = {
  A: { 'src/sync/merge.ts': COPIES, 'tests/merge.test.ts': mergeTest('edits on two devices keep both copies', 2) },
  B: { 'src/sync/merge.ts': PARAGRAPHS, 'tests/merge.test.ts': mergeTest('edits on two devices become one note', 1) },
  C: { 'src/sync/merge.ts': LATEST, 'tests/merge.test.ts': mergeTest('the later edit counts', 1) },
};
