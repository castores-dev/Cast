import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Ask, ProbeResult, RunOutcome, RunRequest, Runtime } from './types.ts';

export type FakeTools = {
  call: (name: string, args?: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>;
};
// A step may return outcome fields to simulate how the run ended (e.g. hitting the turn limit).
export type FakeStep = (tools: FakeTools, req: RunRequest) => Promise<void | Partial<RunOutcome>>;

// Test double for a runtime: each run pops the next scripted step for that agent (or falls back
// to its standing handler) and drives the real MCP endpoint with the agent's own token, like the CLI would.
export class FakeRuntime implements Runtime {
  readonly scripts = new Map<string, FakeStep[]>();
  readonly handlers = new Map<string, FakeStep>();
  readonly runs: { agent: string; prompt: string; sessionId: string | null }[] = [];
  readonly probeResults: ProbeResult[] = []; // answers for the next probes; then ok
  probes = 0;
  ask?: Ask; // answers plain questions, when a test needs them
  account?: () => Promise<any>;
  skills?: () => Promise<any>;
  models?: () => Promise<any>;
  private readonly mcpUrl: string;

  constructor(mcpUrl: string) {
    this.mcpUrl = mcpUrl;
  }

  script(agent: string, ...steps: FakeStep[]): void {
    this.scripts.set(agent, [...(this.scripts.get(agent) ?? []), ...steps]);
  }

  async run(req: RunRequest): Promise<RunOutcome> {
    this.runs.push({ agent: req.name, prompt: req.prompt, sessionId: req.sessionId });
    const step = this.scripts.get(req.name)?.shift() ?? this.handlers.get(req.name);
    // agents talk to the coordinator over MCP; workers have no token and no tools
    const client = req.token ? new Client({ name: 'fake', version: '0' }) : null;
    await client?.connect(
      new StreamableHTTPClientTransport(new URL(this.mcpUrl), {
        requestInit: { headers: { Authorization: `Bearer ${req.token}` } },
      }),
    );
    try {
      let extra: void | Partial<RunOutcome> = undefined;
      if (step) {
        extra = await step(
          {
            call: async (name, args = {}) => {
              if (!client) throw new Error('this run has no coordinator tools');
              const r: any = await client.callTool({ name, arguments: args });
              return { text: (r.content ?? []).map((c: any) => c.text).join('\n'), isError: Boolean(r.isError) };
            },
          },
          req,
        );
      }
      return { sessionId: `fake-${req.name}`, resultText: 'done', isError: false, ...extra };
    } catch (e: any) {
      return { sessionId: req.sessionId, resultText: null, isError: true, error: String(e?.message ?? e) };
    } finally {
      await client?.close();
    }
  }

  async probe(): Promise<ProbeResult> {
    this.probes++;
    return this.probeResults.shift() ?? { ok: true };
  }
}
