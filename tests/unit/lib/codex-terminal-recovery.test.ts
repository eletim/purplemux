import { describe, expect, it } from 'vitest';
import { __testing } from '@/lib/providers/codex/runtime-snapshot';
const event = (type: string) => JSON.stringify({ type: 'event_msg', timestamp: new Date().toISOString(), payload: { type } });
describe('Codex native terminal evidence after restart', () => {
  it.each(['task_complete', 'TurnComplete', 'turn_aborted'])('recovers %s without assistant text', (type) => {
    expect(__testing.scanCodexLines([event('user_message'), event(type)], 0)).toMatchObject({ terminalIdle: true, idle: true, stale: false, lastAssistantSnippet: null });
  });
  it.each(['user_message', 'task_started', 'agent_message', 'exec_command_begin'])('does not reuse a completion before %s', (type) => {
    expect(__testing.scanCodexLines([event('task_complete'), event(type)], 100000)).toMatchObject({ terminalIdle: false });
  });
  it('does not infer terminal evidence from missing data or elapsed time', () => {
    for (const lines of [[], [event('user_message')], ['{broken'], [event('task_complete'), '{partial']]) {
      expect(__testing.scanCodexLines(lines, 100000).terminalIdle).toBe(false);
    }
  });
});
