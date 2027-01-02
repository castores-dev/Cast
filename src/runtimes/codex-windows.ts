import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ROOT } from '../config.ts';

// What keeps Codex to a project on Windows (tried 2027-01-01 with 0.180.0). Two of its sandboxes can:
//
// mxc       Windows 11 24H2 brings it along, and it keeps to the rules as they are.
// elevated  For every other Windows. Commands run as a user of their own, CodexSandboxOffline, who cannot look into the
//           home directory. But it insists on rules that open the whole disk, and before each command it lets that user
//           into all that lies in the folder USERPROFILE names, for good. So that is an empty folder here: the home
//           directory stays shut, and nothing is changed for the Codex that the user starts. What everybody on the
//           computer may read, like most of a second drive, it can read. An administrator has to set it up once.
export type Fence = 'mxc' | 'elevated';

const GROUP = 'CodexSandboxUsers';
const MARKER = 5; // of the setup that 0.180.0 wants; for another one it would ask for an administrator in the middle of a run

type Setup = { version: number; proxy_ports?: number[]; allow_local_binding?: boolean };
export function setupIn(codexHome: string): Setup | null {
  try {
    const setup = JSON.parse(readFileSync(join(codexHome, '.sandbox', 'setup_marker.json'), 'utf8'));
    return setup.version >= MARKER && existsSync(join(codexHome, '.sandbox-secrets', 'sandbox_users.json')) ? setup : null;
  } catch {
    return null;
  }
}

// Sign-ins, in case the user's own Codex has let its sandbox into the home directory. Only what is there: for a path
// that is not, Codex would make a folder.
export const signIns = (codexHome: string): string[] =>
  [join(codexHome, 'auth.json'), join(homedir(), '.claude.json'), ...['.credentials.json', 'settings.json'].map((f) => join(homedir(), '.claude', f)), join(ROOT, '.env')].filter((f) => existsSync(f));

// The proxies of the user are for Codex itself. Its commands have no network, and a proxy that the setup does not know
// of would make it ask for an administrator again. Codex takes each name once, whatever its case.
export const PROXIES = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'WS_PROXY', 'WSS_PROXY'];

const temp = (...path: string[]): string => join(realpathSync.native(tmpdir()), ...path); // may be in its short form, RUNNER~1
// For what the commands of one run put into a temporary file, as tests do: they cannot get at the one of the user.
export const ownTemp = (): string => mkdtempSync(temp('castores-run-'));

export function elevatedEnv(codexHome: string, own?: string): Record<string, string> {
  const empty = temp('castores-empty');
  mkdirSync(empty, { recursive: true });
  const setup = setupIn(codexHome);
  return {
    CODEX_HOME: codexHome, // would be looked for in USERPROFILE
    USERPROFILE: empty,
    ...(own && { TEMP: own, TMP: own, TMPDIR: own.replaceAll('\\', '/') }),
    CODEX_WINDOWS_SANDBOX_PROXY_PORTS: (setup?.proxy_ports ?? []).join(','),
    CODEX_NETWORK_ALLOW_LOCAL_BINDING: setup?.allow_local_binding ? '1' : '0',
  };
}

// The folders above a project, for that user to see that they are there, not what is in them: Node, for one, asks about
// each of them before it starts a script. Written to the folder alone: the usual way would go through all that is in it.
const SEEN = `$sid = (New-Object Security.Principal.NTAccount('${GROUP}')).Translate([Security.Principal.SecurityIdentifier])
Add-Type -Namespace Cast -Name Acl -MemberDefinition '[DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool SetFileSecurity(string path, int what, byte[] sd);'
foreach ($dir in ($env:CAST_DIRS -split '\\|')) {
  $acl = [IO.Directory]::GetAccessControl($dir, 'Access')
  if ($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | Where-Object { $_.IdentityReference -eq $sid -and $_.AccessControlType -eq 'Allow' -and ($_.FileSystemRights -band 128) }) { continue }
  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid, 'ReadAttributes', 'None', 'None', 'Allow')))
  $sd = $acl.GetSecurityDescriptorBinaryForm()
  if ($sd[3] -band 4) { $sd[3] = $sd[3] -bor 1 } # it goes on taking over what is set further up
  if (-not [Cast.Acl]::SetFileSecurity($dir, 4, $sd)) { exit 1 }
}`;
const shown = new Set<string>();
export function showParents(dir: string): void {
  const above: string[] = [];
  for (let d = dirname(dir); d !== dirname(d); d = dirname(d)) above.push(d);
  const inHome = above.filter((d) => d.toLowerCase().startsWith(homedir().toLowerCase()) && !shown.has(d));
  if (!inHome.length) return;
  const { status } = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SEEN], { env: { ...process.env, CAST_DIRS: inHome.join('|') }, stdio: 'ignore', windowsHide: true, timeout: 60_000 });
  if (status === 0) for (const d of inHome) shown.add(d);
}
