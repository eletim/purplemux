import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ persist: vi.fn(async () => undefined) }));
vi.mock('@/lib/process-utils', async (original) => ({ ...await original<typeof import('@/lib/process-utils')>(), getChildPids: async () => [222] }));
vi.mock('@/lib/tmux', async (original) => ({ ...await original<typeof import('@/lib/tmux')>(), getAllPanesInfo: async () => new Map([['isolated-test', { pid: 111 }]]) }));
vi.mock('@/lib/layout-store', async (original) => ({ ...await original<typeof import('@/lib/layout-store')>(), updateTabCliStatus: mocks.persist }));
vi.mock('@/lib/providers/registry', async (original) => {
  const { readCodexRuntimeSnapshot } = await import('@/lib/providers/codex/runtime-snapshot');
  const provider = { id: 'codex', isAgentRunning: async () => true, readRuntimeSnapshot: readCodexRuntimeSnapshot };
  return { ...await original<typeof import('@/lib/providers/registry')>(), getProvider: () => provider, getProviderByPanelType: () => provider };
});
import { getStatusManager } from '@/lib/status-manager';
const manager = getStatusManager();
const internal = manager as unknown as { resolveUnknown(id: string): Promise<void>; onJsonlFileChange(id: string, file: string): Promise<void> };
const roots: string[] = [];
const event = (type: string) => JSON.stringify({ type: 'event_msg', timestamp: new Date().toISOString(), payload: { type } }) + '\n';
async function setup(types: string[]) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pmux-unknown-unit-')); roots.push(root);
  const file = path.join(root, 'session.jsonl'); await fs.writeFile(file, types.map(event).join(''));
  manager.registerTab('test-restart', { cliState: 'unknown', workspaceId: 'test-only', tabName: 'test', tmuxSession: 'isolated-test', panelType: 'codex-cli', agentProviderId: 'codex', jsonlPath: file });
  return file;
}
afterEach(async () => { manager.removeTab('test-restart'); await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true }))); vi.clearAllMocks(); });
it('restores a live completed Codex tab with no assistant snippet', async () => {
  await setup(['user_message', 'task_complete']); await internal.resolveUnknown('test-restart');
  expect(manager.getForClient('test-restart')?.cliState).toBe('ready-for-review');
  expect(mocks.persist).toHaveBeenCalled();
});
it('keeps newer work unknown until its own native completion arrives', async () => {
  const file = await setup(['task_complete', 'user_message', 'task_started']);
  await internal.resolveUnknown('test-restart'); expect(manager.getForClient('test-restart')?.cliState).toBe('unknown');
  const before = await fs.stat(file);
  await fs.appendFile(file, event('task_complete'));
  await fs.utimes(file, before.atime, before.mtime); // Same timestamp, different file size.
  await internal.onJsonlFileChange('test-restart', file);
  expect(manager.getForClient('test-restart')?.cliState).toBe('ready-for-review');
});
it('does not recover an empty runtime file', async () => {
  await setup([]); await internal.resolveUnknown('test-restart');
  expect(manager.getForClient('test-restart')?.cliState).toBe('unknown');
});
