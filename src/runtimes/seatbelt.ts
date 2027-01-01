import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

// A macOS sandbox (Seatbelt) around a whole agent CLI, for one that cannot itself keep a file from being
// read. Everything is forbidden but what is listed here, and the CLI and the commands it runs are told
// apart: only the CLI reaches the vendor, its own sign-in and the coordinator's tools. macOS does not
// nest sandboxes, so the CLI's own has to be off.

export type Fence = {
  bin: string | null; // the CLI's program itself, not a script that starts it (program.ts); null: a command of the project and no CLI
  pack: string | null; // the directory it was installed in, if it has one to itself: its other programs are the CLI, too
  cwd: string;
  write: boolean; // whether it may change cwd
  git: { common: string; dir: string; branch: string | null } | null; // where cwd keeps its history
  scratch: string; // the run's own temporary directory
  own: { read: string[]; write: string[] }; // the CLI's directories: no command it runs gets at them. Of these, the ones it may change
  readable: string[]; // further directories the run may read
  online?: boolean; // whether its commands may use the network, servers on this machine included
  cache?: string; // where they put what they fetch
  denied: string[]; // globs nobody reads or changes; those not beginning with **/ count from cwd
  port: number | null; // the one port of this machine the CLI may speak to, for the coordinator's tools: no command it runs gets there
};

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

// Seatbelt goes by the real path: /tmp is /private/tmp.
export const real = (path: string): string => {
  try {
    return realpathSync.native(path);
  } catch {
    const up = dirname(path);
    return up === path ? path : join(real(up), path.slice(up.length));
  }
};

const quoted = (s: string) => `"${s.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
const literal = (p: string) => `(literal ${quoted(p)})`;
const subpath = (p: string) => `(subpath ${quoted(p)})`;
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const regex = (source: string) => `(regex ${quoted(source)})`;

// `*` and `?` stay inside a name, `**` crosses directories. Letters match in either case, as on the disk.
const nameOf = (glob: string) =>
  [...glob].map((c) => (c === '*' ? '[^/]*' : c === '?' ? '[^/]' : /[a-z]/i.test(c) ? `[${c.toLowerCase()}${c.toUpperCase()}]` : escaped(c))).join('');

// What a glob covers, and the directories above it: moving one of those away would uncover it.
export function globRules(glob: string, cwd: string): { covers: string; above: string[] } {
  const anywhere = glob.startsWith('**/') || glob.startsWith('/');
  const parts = glob.replace(/^\.?\/+/, '').split('/').filter(Boolean);
  const base = glob.startsWith('/') ? '^' : anywhere ? '' : `^${escaped(cwd)}`;
  const steps = parts.map((p) => (p === '**' ? '(/.*)?' : `/${nameOf(p)}`));
  const above = base ? steps.slice(0, -1).map((_, i) => `${base}${steps.slice(0, i + 1).join('')}$`) : [];
  return { covers: `${base}${steps.join('')}(/.*)?$`, above };
}

const SYSTEM = ['/System', '/usr', '/bin', '/sbin', '/Library', '/opt', '/Applications/Xcode.app', '/private/etc', '/private/var/db', '/private/var/select', '/dev'];
// What ordinary programs ask the system for. Nothing here starts another program: `open` and
// `launchctl` would run one outside the fence.
const SERVICES = ['com.apple.system.opendirectoryd.libinfo', 'com.apple.system.opendirectoryd.membership', 'com.apple.system.notification_center', 'com.apple.system.logger', 'com.apple.logd', 'com.apple.diagnosticd', 'com.apple.bsd.dirhelper'];
// What going online takes on top: certificates, the network's settings. And what the CLI does: its sign-in in the keychain.
const NET_SERVICES = ['com.apple.trustd', 'com.apple.trustd.agent', 'com.apple.ocspd', 'com.apple.SystemConfiguration.configd', 'com.apple.SystemConfiguration.DNSConfiguration'];
// Development servers watch the files of the project and end where they cannot.
const WATCHING = ['com.apple.FSEvents'];
const OWN_SERVICES = [...NET_SERVICES, 'com.apple.SecurityServer', 'com.apple.securityd.xpc', 'com.apple.cfprefsd.agent', 'com.apple.cfprefsd.daemon'];

export function seatbelt(f: Fence): string {
  const [cwd, scratch, bin] = [real(f.cwd), real(f.scratch), f.bin && real(f.bin)];
  const git = f.git && { ...f.git, common: real(f.git.common), dir: real(f.git.dir) };
  const pack = f.pack && real(f.pack);
  const self = !bin ? null : pack ? `(require-any (process-path ${quoted(bin)}) (process-path-prefix ${quoted(`${pack}/`)}))` : `(process-path ${quoted(bin)})`;
  const names = (list: string[]) => list.map((n) => `(global-name ${quoted(n)})`).join(' ');
  const rules = [
    '(version 1)',
    '(deny default)',
    '(allow process-fork)',
    '(allow process-exec*)',
    // a command must not start the CLI anew and speak through it
    ...(bin ? [`(deny process-exec* (require-all (require-any ${literal(bin)} ${pack ? subpath(pack) : ''}) (require-not ${self}) (require-not (process-path ${quoted(SANDBOX_EXEC)}))))`] : []),
    '(allow process-info* (target same-sandbox))',
    '(allow signal (target same-sandbox))',
    '(allow sysctl-read)',
    '(allow system-socket (socket-domain AF_UNIX))',
    '(allow ipc-posix-sem)',
    '(allow pseudo-tty)',
    '(allow file-ioctl (subpath "/dev"))',
    `(allow mach-lookup ${names(SERVICES)})`,
    // that a file is there may be seen anywhere, what is in it only where it says so
    '(allow file-read-metadata)',
    `(allow file-read* (literal "/") ${[...SYSTEM, cwd, scratch, ...(git ? [git.common, git.dir] : []), ...(f.cache ? [real(f.cache)] : []), ...f.readable.map(real)].map(subpath).join(' ')})`,
    `(allow file-write* ${[scratch, ...(f.cache ? [real(f.cache)] : [])].map(subpath).join(' ')} (regex "^/dev/(null|zero|tty|ptmx|dtracehelper|ttys[0-9]+|fd/[0-9]+)$"))`,
    // sockets between a run's own commands
    `(allow network* (local unix-socket (subpath ${quoted(scratch)})) (remote unix-socket (subpath ${quoted(scratch)})))`,
  ];
  if (f.write) {
    rules.push(`(allow file-write* ${subpath(cwd)})`);
    // enough to commit to its own branch; the settings and hooks of the clone, which our own git obeys, stay as they are
    if (git) {
      const refs = git.branch ? [join(git.common, git.branch), join(git.common, 'logs', git.branch)] : [];
      const dirs = [...new Set(refs.flatMap((r) => above(dirname(r), git.common)))];
      rules.push(`(allow file-write* ${[join(git.common, 'objects'), git.dir].map(subpath).join(' ')} ${refs.flatMap((r) => [literal(r), literal(`${r}.lock`)]).join(' ')})`);
      if (dirs.length) rules.push(`(allow file-write-create ${dirs.map(literal).join(' ')})`);
      rules.push(`(deny file-write* ${[join(cwd, '.git'), ...['commondir', 'gitdir', 'config.worktree'].map((n) => join(git.dir, n))].map(literal).join(' ')})`);
      if (git.dir === git.common) rules.push(`(deny file-write* ${[join(git.common, 'config'), join(git.common, 'config.lock')].map(literal).join(' ')} ${[join(git.common, 'hooks'), join(git.common, 'info')].map(subpath).join(' ')})`);
    }
  }
  const own = f.own.read.map(real).map(subpath).join(' ');
  if (own && self) rules.push(`(deny file-read* file-write* ${own})`, `(allow file-read* (require-all (require-any ${own}) ${self}))`);
  if (self) for (const p of f.own.write) rules.push(`(allow file-write* (require-all ${subpath(real(p))} ${self}))`);
  rules.push(
    `(allow file-map-executable)`,
    ...(bin
      ? [
          `(allow file-read* (require-all ${literal(bin)} ${self}))`,
          `(allow mach-lookup (require-all (require-any ${names(OWN_SERVICES)}) ${self}))`,
          `(allow system-socket ${self})`,
          `(allow network-outbound (require-all (require-any (remote ip) (literal "/private/var/run/mDNSResponder")) ${self}))`,
        ]
      : []),
    ...(f.online
      ? [`(allow mach-lookup ${names([...NET_SERVICES, ...WATCHING])})`, '(allow system-socket)', '(allow network-outbound (remote ip) (literal "/private/var/run/mDNSResponder"))', '(allow network-bind network-inbound (local ip "localhost:*"))', ...(f.port ? [`(deny network-outbound (remote tcp "localhost:${f.port}"))`] : [])]
      : ['(deny network-outbound (remote ip "localhost:*"))']), // the coordinator, its database and whatever else runs here
  );
  if (f.port && self) rules.push(`(allow network-outbound (require-all (remote tcp "localhost:${f.port}") ${self}))`);
  for (const glob of f.denied) {
    const { covers, above: parents } = globRules(glob, cwd);
    rules.push(`(deny file-read* file-write* ${regex(covers)})`, ...parents.map((p) => `(deny file-write-unlink ${regex(p)})`));
  }
  return rules.join('\n') + '\n';
}

// The directories from `dir` up to, but without, `top`.
function above(dir: string, top: string): string[] {
  return dir === top || !dir.startsWith(`${top}/`) ? [] : [dir, ...above(dirname(dir), top)];
}

// Where macOS keeps this user's keychain, for a CLI that has its sign-in there.
export const KEYCHAINS = [join(homedir(), 'Library', 'Keychains'), join(homedir(), 'Library', 'Preferences', 'com.apple.security.plist')];
