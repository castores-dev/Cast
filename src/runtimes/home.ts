import { mkdirSync } from 'node:fs';
import { win32 } from 'node:path';

// A home directory for one account of a tool that is spoken to over ACP: every tool goes by HOME, whatever else it goes
// by. On Windows that is three places, and HOME for the tools that come from elsewhere.
export function homeEnv(home: string, platform: NodeJS.Platform = process.platform): Record<string, string> {
  if (platform !== 'win32') return { HOME: home };
  return { HOME: home, USERPROFILE: home, APPDATA: win32.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: win32.join(home, 'AppData', 'Local') };
}
export function makeHome(home: string): void {
  for (const dir of Object.values(homeEnv(home))) mkdirSync(dir, { recursive: true, mode: 0o700 });
}
