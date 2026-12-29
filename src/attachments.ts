import { mkdirSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { Db } from './db/pool.ts';
import { paths } from './project.ts';

// Files attached to ideas and to the CEO's answers. What agents can read with their own tools: text and markdown as text,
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
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_FILES = 8;

export type Upload = { name: string; data: string }; // data: base64

export function attachmentsDir(projectId: string): string {
  return join(paths(projectId).base, 'attachments');
}

function ownerDir(projectId: string, ideaId: number | null, decisionId: number | null): string {
  return join(attachmentsDir(projectId), ideaId !== null ? `idea-${ideaId}` : `decision-${decisionId}`);
}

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

// A file belongs either to an idea or to the CEO's answer on a decision card.
export type Owner = { idea: number } | { decision: number };
export type Saved = { id: number; name: string; path: string };

export async function saveAttachments(db: Db, projectId: string, owner: Owner, files: Upload[]): Promise<Saved[]> {
  const [ideaId, decisionId] = 'idea' in owner ? [owner.idea, null] : [null, owner.decision];
  const dir = ownerDir(projectId, ideaId, decisionId);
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
      'INSERT INTO idea_attachments (idea_id, decision_id, filename, mime, size, path) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [ideaId, decisionId, name, ALLOWED[extname(name).toLowerCase()], bytes.length, path],
    );
    saved.push({ id: Number(rows[0].id), name, path });
  }
  return saved;
}

// Where a file is follows from its owner and the workspace of this machine. The stored path is only what
// it was when the file came in: it is wrong once the workspace has moved (Windows to Mac, 2026-12-23).
const SELECT = `SELECT a.id, a.idea_id, a.decision_id, a.filename, a.mime, a.size, COALESCE(i.project_id, d.project_id) AS project_id
  FROM idea_attachments a LEFT JOIN ideas i ON i.id = a.idea_id LEFT JOIN decisions d ON d.id = a.decision_id`;

function located({ project_id, ...row }: any): any {
  return { ...row, path: join(ownerDir(project_id, row.idea_id, row.decision_id), row.filename) };
}

export async function attachmentsFor(db: Db, ideaIds: number[]): Promise<Map<number, any[]>> {
  const out = new Map<number, any[]>();
  if (!ideaIds.length) return out;
  const { rows } = await db.query(`${SELECT} WHERE a.idea_id = ANY($1) ORDER BY a.id`, [ideaIds]);
  for (const r of rows) out.set(r.idea_id, [...(out.get(r.idea_id) ?? []), located(r)]);
  return out;
}

export async function getAttachment(db: Db, id: number): Promise<any | undefined> {
  const { rows } = await db.query(`${SELECT} WHERE a.id = $1`, [id]);
  return rows[0] && located(rows[0]);
}
