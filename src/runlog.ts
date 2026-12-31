import { existsSync, readFileSync } from 'node:fs';

// A run log without the raw JSON noise: what the model said and which tools it called.
// Understands Claude Code's stream-json, Codex's --json events and the updates of the Agent Client Protocol.
export function condenseLog(file: string | null | undefined): string[] {
  if (!file || !existsSync(file)) return [];
  const lines: string[] = [];
  for (const raw of readFileSync(file, 'utf8').split('\n')) {
    let ev: any;
    try {
      ev = JSON.parse(raw);
    } catch {
      continue; // partial line at the end of a running log
    }
    if (ev.type === 'acp') {
      if (ev.sessionUpdate === 'agent_message') lines.push(ev.text);
      else if (ev.sessionUpdate === 'tool_call') lines.push(`→ ${ev.kind} ${String(ev.title ?? '')}${ev.rawInput ? ` ${JSON.stringify(ev.rawInput)}` : ''}`.slice(0, 320));
      else if (ev.sessionUpdate === 'permission' && ev.answer?.outcome?.outcome === 'cancelled') lines.push(`[没有允许] ${ev.kind} ${ev.title ?? ''}`);
    } else if (ev.type === 'assistant') {
      for (const c of ev.message?.content ?? []) {
        if (c.type === 'text') lines.push(c.text);
        if (c.type === 'tool_use') lines.push(`→ ${c.name} ${JSON.stringify(c.input).slice(0, 300)}`);
      }
    } else if (ev.type === 'result') {
      lines.push(`[结束] ${ev.subtype}，${ev.num_turns ?? '?'} 轮`);
    } else if (ev.type === 'item.completed' && ev.item) {
      const it = ev.item;
      if (it.type === 'agent_message') lines.push(it.text);
      else if (it.type === 'command_execution') lines.push(`→ shell ${String(it.command).slice(0, 300)}`);
      else if (it.type === 'file_change') lines.push(`→ edit ${JSON.stringify(it.changes ?? it).slice(0, 300)}`);
    } else if (ev.type === 'turn.failed' || ev.type === 'error') {
      lines.push(`[错误] ${ev.error?.message ?? ev.message ?? ''}`);
    } else if (ev.type === 'stderr') {
      lines.push(`[stderr] ${ev.text}`);
    }
  }
  return lines;
}
