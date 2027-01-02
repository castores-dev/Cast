import { config } from '../config.ts';
import { accountEnv, homeOf, vendorOf } from '../subscriptions.ts';
import { AcpRuntime } from './acp.ts';
import { specOf } from './catalog.ts';
import { ClaudeCodeRuntime } from './claude.ts';
import { CodexRuntime } from './codex.ts';
import type { Runtime } from './types.ts';

// The tools with an adapter of their own, which tells more and holds a run tighter than the protocol does.
const ADAPTERS: Record<string, (signIn: Record<string, string>) => Runtime> = {
  claude: (signIn) => new ClaudeCodeRuntime(config.claudeBin, signIn),
  codex: (signIn) => new CodexRuntime(config.codexBin, signIn),
};

// What drives this subscription.
export function runtimeFor(id: string): Runtime {
  const vendor = vendorOf(id);
  const { acp, env } = specOf(vendor);
  return acp ? new AcpRuntime(acp, homeOf(id)!, env) : ADAPTERS[vendor](accountEnv(id));
}
