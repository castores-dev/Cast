import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, sep } from 'node:path';
import { git } from './git.ts';

// A one-shot agent that draws hands back files; the coordinator puts the picture into the agent's worktree and
// commits it there, so that it goes the way of every other change: the lead looks at it and merges it.

export const PICTURE = /\.(png|jpe?g|webp)$/i;
const MAX_BYTES = 20 * 1024 * 1024;

// What a file really is, whatever it is called.
export function pictureType(data: Buffer): '.png' | '.jpg' | '.webp' | null {
  if (data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return '.png';
  if (data.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return '.jpg';
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return '.webp';
  return null;
}

// ---- pictures of what there is to choose from, on a decision card ----
const MAX_SHOWN = 8 * 1024 * 1024;
// `file`: in the worktree of whoever raises the card. Returns what is wrong with it in words.
export const pictureIn = (root: string, file: string): Buffer | string => fileIn(root, file, MAX_SHOWN, '没有这张图片');
export function fileIn(root: string, file: string, max: number, none = '没有这个文件'): Buffer | string {
  if (!existsSync(file) || !statSync(file).isFile()) return none;
  // a link may lead out of the worktree
  if (!realpathSync(file).startsWith(realpathSync(root) + sep)) return '不在你的工作目录里';
  if (statSync(file).size > max) return `超过 ${max / 1024 / 1024} MB`;
  return readFileSync(file);
}
export const shownType = (data: Buffer): string | null => (/^GIF8/.test(data.toString('latin1', 0, 4)) ? '.gif' : pictureType(data));

// Returns where it went: `saveAs`, with the ending that fits what the picture is.
export async function commitPicture(worktree: string, picture: string, saveAs: string, message: string): Promise<string> {
  if (statSync(picture).size > MAX_BYTES) throw new Error('图片超过 20 MB');
  const data = readFileSync(picture);
  const type = pictureType(data);
  if (!type) throw new Error('生成的文件不是 PNG、JPEG 或 WebP 图片');
  const ext = extname(saveAs);
  const path = ext.toLowerCase().replace('.jpeg', '.jpg') === type ? saveAs : saveAs.slice(0, -ext.length) + type;
  const dir = dirname(join(worktree, path));
  mkdirSync(dir, { recursive: true });
  // a link in the project may lead out of it
  if (!(realpathSync(dir) + sep).startsWith(realpathSync(worktree) + sep)) throw new Error(`${saveAs} 不在工作区里`);
  writeFileSync(join(dir, path.split('/').pop()!), data);
  await git(worktree, 'add', '--', path);
  await git(worktree, 'commit', '--quiet', '--allow-empty', '-m', message, '--', path);
  return path;
}
