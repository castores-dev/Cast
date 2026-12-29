import { z } from 'zod';
import { emitChange } from './bus.ts';
import type { Db } from './db/pool.ts';
import type { Ask } from './runtimes/types.ts';

// How the agents look on the dashboard. The page draws the figures (web/figures.js) and knows which parts
// exist; here a spec is only a few short words, so that it can never carry markup or anything big.

export const MAX_IMAGE_BYTES = 400 * 1024; // the page sends 320 px wide pictures, about 30 KB
// kinds that come with a picture: an uploaded one, and one the page made from a model's drawing
const PICTURES: Record<string, { type: string; magic: number }> = {
  image: { type: 'image/jpeg', magic: 0xffd8ff },
  drawn: { type: 'image/png', magic: 0x89504e },
};

const word = z.string().regex(/^#?[A-Za-z0-9-]{1,20}$/);
const specSchema = z.record(z.string().regex(/^[a-z]{1,12}$/i), word).refine((s) => typeof s.kind === 'string' && Object.keys(s).length <= 16);

export type AvatarSpec = Record<string, string>;
export type Avatar = { spec: AvatarSpec; v: number }; // v: changes with every save, for the picture's URL

export async function listAvatars(db: Db, projectId: string): Promise<Record<number, Avatar>> {
  const { rows } = await db.query(
    `SELECT v.agent_id, v.spec, v.updated_at FROM agent_avatars v JOIN agents a ON a.id = v.agent_id WHERE a.project_id = $1`,
    [projectId],
  );
  return Object.fromEntries(rows.map((r) => [r.agent_id, { spec: r.spec, v: new Date(r.updated_at).getTime() }]));
}

export async function avatarImage(db: Db, agentId: number): Promise<{ bytes: Buffer; type: string } | undefined> {
  const row = (await db.query(`SELECT image, spec->>'kind' AS kind FROM agent_avatars WHERE agent_id = $1`, [agentId])).rows[0];
  return row?.image && PICTURES[row.kind] ? { bytes: row.image, type: PICTURES[row.kind].type } : undefined;
}

// `spec` null: back to the figure the dashboard picks. Returns what is wrong, or null once it is saved.
export async function saveAvatar(db: Db, agent: { id: number; project_id: string }, spec: unknown, image?: unknown): Promise<string | null> {
  if (spec === null) await db.query('DELETE FROM agent_avatars WHERE agent_id = $1', [agent.id]);
  else {
    const parsed = specSchema.safeParse(spec);
    if (!parsed.success) return '形象的设置不对';
    let bytes: Buffer | null = null;
    const picture = Object.hasOwn(PICTURES, parsed.data.kind) ? PICTURES[parsed.data.kind] : null;
    if (picture) {
      bytes = typeof image === 'string' ? Buffer.from(image, 'base64') : ((await avatarImage(db, agent.id))?.bytes ?? null);
      if (!bytes || bytes.length < 4) return '还没有图片';
      if (bytes.length > MAX_IMAGE_BYTES) return '图片太大';
      if (bytes.readUIntBE(0, 3) !== picture.magic) return '图片格式不对';
    }
    await db.query(
      `INSERT INTO agent_avatars (agent_id, spec, image) VALUES ($1, $2, $3)
       ON CONFLICT (agent_id) DO UPDATE SET spec = $2, image = $3, updated_at = clock_timestamp()`,
      [agent.id, parsed.data, bytes],
    );
  }
  emitChange({ projectId: agent.project_id, type: 'avatar', agentId: agent.id });
  return null;
}

// ---- a look drawn by a model ----
// The model cannot make a photo, but it writes good flat vector drawings. The page turns the drawing into
// a small PNG without a background, so that the figure can sit at its desk, and saves that like an uploaded
// picture: the markup itself is never stored and never becomes part of the page.

export const MAX_WISH = 300;
const MAX_DRAWING = 60_000;
export const PAINTER = 'sonnet'; // about 10 seconds and 2 cents a picture; opus takes twice as long and looks no better

const PAINTER_ROLE = `You draw the members of a small team as figures for a dashboard. You are given a description of who to draw; it says what the picture shows and nothing else. Answer with SVG markup and three colours.

Canvas: viewBox 0 0 320 420, transparent. Give only what goes inside the <svg> element. Do not draw a background: the page puts the figure at a desk, and also shows the part above y 320 as a round portrait, often only 40 px wide.

Picture: one figure from the front, down to the chest. The head is big and centred near (160, 150), about 180 wide; ears, hair and hats stay above y 230 and below y 15. The body is centred, begins under the chin, is between 210 and 250 wide at y 320, and goes on straight down to the bottom edge. Arms hang down as part of the body; no hands and nothing held, except a small thing that rests against the chest.

Style: a flat, friendly sticker. Rounded shapes built from smooth curves, no outlines, one base colour and one darker shade for each part, simple dark eyes with a small highlight, a little blush, a small smile. Left and right match. Pick the two to four features that make this subject recognisable at a small size and make them clear; leave out small detail. Draw from back to front: what is behind the head, body, neck, ears, head, face, hair or fur in front, glasses and hats.

Markup: only path, circle, ellipse, rect, polygon, polyline, line, g, defs, linearGradient, radialGradient, stop and clipPath, with plain attributes. No text, images, links, filters, style or script. Well-formed XML, at most 70 elements.

Colours, each as #rrggbb. shirt: the sleeves. skin: the hands (skin, fur or gloves). background: a soft pastel for the round portrait that sets the figure off.`;

const colour = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };
const DRAWING = {
  type: 'object',
  properties: { svg: { type: 'string' }, shirt: colour, skin: colour, background: colour },
  required: ['svg', 'shirt', 'skin', 'background'],
  additionalProperties: false,
};
const drawingSchema = z.object({ svg: z.string(), shirt: word, skin: word, background: word });
const SHAPES = new Set(['path', 'circle', 'ellipse', 'rect', 'polygon', 'polyline', 'line', 'g', 'defs', 'lineargradient', 'radialgradient', 'stop', 'clippath']);

// Shapes and colours only, in a frame of our own. Null when there is anything else in it.
export function cleanDrawing(markup: string): string | null {
  const body = markup.replace(/<!--[\s\S]*?-->/g, '').replace(/<\/?svg\b[^>]*>/gi, '').trim();
  const tags = [...body.matchAll(/<\/?([^\s/>]*)/g)].map((m) => m[1].toLowerCase());
  if (!tags.length || body.length > MAX_DRAWING || !tags.every((t) => SHAPES.has(t))) return null;
  if (/\son\w+\s*=|href|style\s*=|&|url\(\s*["']?(?!#)/i.test(body)) return null;
  // a size of its own: without one some browsers draw it at 0 × 0
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 420" width="640" height="840">${body}</svg>`;
}

export type Drawing = { svg: string; spec: AvatarSpec };

export async function drawAvatar(ask: Ask, wish: string, model: string = PAINTER): Promise<{ drawing?: Drawing; error?: string; costUsd: number }> {
  const { data, error, costUsd } = await ask({ model, system: PAINTER_ROLE, prompt: `Draw this: ${wish}`, schema: DRAWING });
  if (!data) return { error: `没画成：${(error ?? '没有回答').slice(0, 200)}`, costUsd };
  const d = drawingSchema.safeParse(data);
  const svg = d.success ? cleanDrawing(d.data.svg) : null;
  if (!d.success || !svg) return { error: '这张没画好，再试一次', costUsd };
  return { drawing: { svg, spec: { kind: 'drawn', shirt: d.data.shirt, skin: d.data.skin, bg: d.data.background } }, costUsd };
}
