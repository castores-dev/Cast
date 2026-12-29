import { EventEmitter } from 'node:events';

export type Change = { projectId: string; type: string; agentId?: number | null };

// In-process change feed: the dashboard's SSE stream and the scheduler both listen here.
// All writes go through this process, so no cross-process notification is needed.
export const bus = new EventEmitter();
bus.setMaxListeners(100);

export function emitChange(change: Change): void {
  bus.emit('change', change);
}
