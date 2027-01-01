import { accessSync, closeSync, constants, copyFileSync, existsSync, mkdirSync, openSync, readSync, realpathSync, statSync, symlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, extname, isAbsolute, join, sep } from 'node:path';
import { ENDINGS, onWindows } from './start.ts';

// Which program a command really starts. The sandbox (seatbelt.ts) tells a CLI from the commands it runs by the
// program, so it has to be one that nothing else uses: a script that runs on Node gets a copy of Node to itself.

export type Program = {
  bin: string; // the program to start
  args: string[]; // what goes before the arguments: the script, if it is one
  pack: string | null; // the directory it was installed in, if that holds nothing else
  readable: string[];
};
export class NoProgram extends Error {
  installed: boolean;
  constructor(message: string, installed: boolean) {
    super(message);
    this.installed = installed;
  }
}

const runs = (p: string): boolean => {
  try {
    accessSync(p, constants.X_OK);
    return statSync(p).isFile();
  } catch {
    return false;
  }
};
export const which = (bin: string, path = process.env.PATH ?? ''): string | null =>
  (isAbsolute(bin) ? [bin] : path.split(delimiter).filter(Boolean).map((d) => join(d.replace(/^"|"$/g, ''), bin)))
    .flatMap((f) => (onWindows && !extname(f) ? ENDINGS.map((e) => f + e) : [f])).find(runs) ?? null;

// What the first line of a script says it runs on.
function interpreterOf(file: string): string[] | null {
  const buf = Buffer.alloc(256);
  const fd = openSync(file, 'r');
  const n = readSync(fd, buf, 0, 256, 0);
  closeSync(fd);
  const [, line] = /^#!\s*(.+)/.exec(buf.toString('latin1', 0, n)) ?? [];
  if (!line) return null;
  const words = line.trim().split(/\s+/);
  return basename(words[0]) === 'env' ? words.slice(1).filter((w) => w !== '-S') : words;
}

// Too much to be let in on: the user's home directory, or one it lies in.
const tooWide = (dir: string): boolean => (realpathSync(homedir()) + sep).startsWith(dir.endsWith(sep) ? dir : dir + sep);

// The directory of the package a file belongs to.
function packOf(file: string): string | null {
  for (let dir = dirname(file), i = 0; i < 6 && !tooWide(dir); dir = dirname(dir), i++) if (existsSync(join(dir, 'package.json'))) return dir;
  return null;
}

// `own`: an empty directory outside of everything the run may write to; the copy goes there.
export function programOf(command: string, own: string): Program {
  const found = which(command);
  if (!found) throw new NoProgram(`${command} is not installed`, false);
  const file = realpathSync(found);
  const pack = packOf(file);
  const there = pack ?? dirname(file);
  if (tooWide(there)) throw new NoProgram(`${command} lies in your home directory itself: put it into a directory of its own`, true);
  const interpreter = interpreterOf(file);
  if (!interpreter) return { bin: file, args: [], pack, readable: pack ? [pack] : [] };
  const program = interpreter[0] && which(interpreter[0]);
  if (!program) throw new NoProgram(`${command} runs on ${interpreter[0]}, which is not installed`, true);
  if (/^(ba|z|da|k)?sh$/.test(basename(program))) throw new NoProgram(`${command} is a shell script that starts something else: add it by the program it starts`, true);
  const original = realpathSync(program);
  const bin = join(own, 'bin', basename(original));
  mkdirSync(dirname(bin), { recursive: true });
  copyFileSync(original, bin, constants.COPYFILE_FICLONE); // takes no space where the disk can share it
  const lib = join(dirname(original), '..', 'lib'); // where a program looks for the libraries that came with it
  if (existsSync(lib)) symlinkSync(realpathSync(lib), join(own, 'lib'));
  return { bin, args: [...interpreter.slice(1), file], pack, readable: [own, there, ...(existsSync(lib) ? [realpathSync(lib)] : [])] };
}
