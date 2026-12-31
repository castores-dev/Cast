import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { Db } from './db/pool.ts';
import { paths } from './project.ts';

// Files that come with what the CEO writes: messages, ideas and answers. What agents can read with their own tools: text and markdown as text,
// PDFs and images (PNG/JPEG/GIF/WebP) natively. Photos arrive already resized to JPEG by the dashboard.
export const ALLOWED: Record<string, string> = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};
// What the main agent may put into the conversation besides: the CEO looks at it there or downloads it.
export const SENDABLE: Record<string, string> = {
  ...ALLOWED,
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.html': 'text/html',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.zip': 'application/zip',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_FILES = 8;

export type Upload = { name: string; data: string }; // data: base64

export function attachmentsDir(projectId: string): string {
  return join(paths(projectId).base, 'attachments');
}

// A file belongs to a message in the conversation, to an idea, or to the CEO's answer on a decision card.
const OWNERS = ['idea', 'decision', 'talk'] as const;
type OwnerKind = (typeof OWNERS)[number];
export type Owner = { idea: number } | { decision: number } | { talk: number };
const kindAndId = (owner: Owner) => Object.entries(owner)[0] as [OwnerKind, number];
const ownerDir = (projectId: string, [kind, id]: [OwnerKind, number]): string => join(attachmentsDir(projectId), `${kind}-${id}`);

// Keeps letters (any script), digits, dot, dash and underscore; never a path.
export function safeName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'file';
  const cleaned = base.replace(/[^\p{L}\p{N}._-]+/gu, '_').replace(/^\.+/, '').slice(0, 100);
  return cleaned || 'file';
}

export function checkUploads(files: Upload[]): string | null {
  if (files.length > MAX_FILES) return `一次最多 ${MAX_FILES} 个附件`;
  for (const f of files) {
    if (!ALLOWED[extname(f.name).toLowerCase()]) return `不支持 ${f.name}：只支持文本、Markdown、PDF 和图片（png/jpg/gif/webp）`;
    if (Buffer.byteLength(f.data, 'base64') > MAX_FILE_BYTES) return `${f.name} 超过 20 MB`;
  }
  return null;
}

export type Saved = { id: number; name: string; path: string };

export async function saveAttachments(db: Db, projectId: string, owner: Owner, files: Upload[]): Promise<Saved[]> {
  const [kind, id] = kindAndId(owner);
  const dir = ownerDir(projectId, [kind, id]);
  mkdirSync(dir, { recursive: true });
  const used = new Set<string>();
  const saved: Saved[] = [];
  for (const f of files) {
    let name = safeName(f.name);
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${i}-${safeName(f.name)}`;
    used.add(name.toLowerCase());
    const bytes = Buffer.from(f.data, 'base64');
    const path = join(dir, name);
    writeFileSync(path, bytes);
    const { rows } = await db.query(
      `INSERT INTO idea_attachments (${kind}_id, filename, mime, size, path) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [id, name, SENDABLE[extname(name).toLowerCase()], bytes.length, path],
    );
    saved.push({ id: Number(rows[0].id), name, path });
  }
  return saved;
}

// The pictures that show what there is to choose from on a decision card. Their names have a + in them, which no name
// of an upload has: the files that come with the answer lie in the same place.
export async function saveOptionPictures(db: Db, projectId: string, decision: number, pictures: { data: Buffer; type: string }[]): Promise<Saved[]> {
  const dir = ownerDir(projectId, ['decision', decision]);
  mkdirSync(dir, { recursive: true });
  const saved: Saved[] = [];
  for (const [i, { data, type }] of pictures.entries()) {
    const name = `option+${i + 1}${type}`;
    writeFileSync(join(dir, name), data);
    const { rows } = await db.query(
      'INSERT INTO idea_attachments (decision_id, filename, mime, size, path) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [decision, name, ALLOWED[type], data.length, join(dir, name)],
    );
    saved.push({ id: Number(rows[0].id), name, path: join(dir, name) });
  }
  return saved;
}

// What came with one of the CEO's texts goes along when that becomes another one.
export async function moveAttachments(db: Db, projectId: string, from: Owner, to: Owner): Promise<void> {
  const [a, b] = [kindAndId(from), kindAndId(to)];
  const [old, dir] = [ownerDir(projectId, a), ownerDir(projectId, b)];
  if (!existsSync(old)) return;
  renameSync(old, dir);
  await db.query(`UPDATE idea_attachments SET ${a[0]}_id = NULL, ${b[0]}_id = $2 WHERE ${a[0]}_id = $1`, [a[1], b[1]]);
}

export async function dropAttachments(db: Db, projectId: string, owner: Owner): Promise<void> {
  const [kind, id] = kindAndId(owner);
  await db.query(`DELETE FROM idea_attachments WHERE ${kind}_id = $1`, [id]);
  rmSync(ownerDir(projectId, [kind, id]), { recursive: true, force: true });
}

// Where a file is follows from its owner and the workspace of this machine. The stored path is only what
// it was when the file came in: it is wrong once the workspace has moved (Windows to Mac, 2026-12-23).
const SELECT = `SELECT a.id, a.idea_id, a.decision_id, a.talk_id, a.filename, a.mime, a.size, COALESCE(i.project_id, d.project_id, t.project_id) AS project_id
  FROM idea_attachments a LEFT JOIN ideas i ON i.id = a.idea_id LEFT JOIN decisions d ON d.id = a.decision_id LEFT JOIN talk t ON t.id = a.talk_id`;

function located({ project_id, ...row }: any): any {
  const kind = OWNERS.find((k) => row[`${k}_id`] !== null)!;
  return { ...row, path: join(ownerDir(project_id, [kind, row[`${kind}_id`]]), row.filename) };
}

export async function attachmentsOf(db: Db, kind: OwnerKind, ids: number[]): Promise<Map<number, any[]>> {
  const out = new Map<number, any[]>();
  if (!ids.length) return out;
  const { rows } = await db.query(`${SELECT} WHERE a.${kind}_id = ANY($1) ORDER BY a.id`, [ids]);
  for (const r of rows) out.set(r[`${kind}_id`], [...(out.get(r[`${kind}_id`]) ?? []), located(r)]);
  return out;
}

export async function getAttachment(db: Db, id: number): Promise<any | undefined> {
  const { rows } = await db.query(`${SELECT} WHERE a.id = $1`, [id]);
  return rows[0] && located(rows[0]);
}
