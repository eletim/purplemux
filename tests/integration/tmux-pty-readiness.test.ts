import { execFileSync } from 'child_process';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import type { IPty } from 'node-pty';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const gate = vi.hoisted(() => ({ channel: '' }));
vi.mock('node-pty', async (importOriginal) => {
  const real = await importOriginal<typeof import('node-pty')>();
  return { ...real, spawn: (file: string, args: string[], options: import('node-pty').IPtyForkOptions) => {
    const command = args.findIndex((arg) => arg === 'new-session' || arg === 'capture-pane');
    const delayed = [...args];
    delayed.splice(command, 0, 'wait-for', gate.channel, ';');
    return real.spawn(file, delayed, options);
  } };
});
import { attachTmuxPty, externalTmuxTarget, spawnTmuxPty } from '@/lib/tmux-target';

let root: string;
let socket: string;
let client: IPty | undefined;
const tmux = (...args: string[]) => execFileSync('tmux', ['-f', '/dev/null', '-S', socket, ...args], {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
}).trim();
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'pmux-pty-ready-'));
  socket = path.join(root, 'socket');
  gate.channel = 'fixture-release';
  tmux('new-session', '-d', '-s', 'source', '-x', '90', '-y', '30');
});
afterEach(async () => {
  try { tmux('wait-for', '-S', gate.channel); } catch { /* already stopped */ }
  client?.kill();
  client = undefined;
  try { tmux('kill-server'); } catch { /* already stopped */ }
  await fs.rm(root, { recursive: true, force: true });
});

it.each(['control', 'history'] as const)('waits for the %s command queue, not merely PTY creation', async (kind) => {
  const events: string[] = [];
  const backend = externalTmuxTarget(socket, async () => {});
  const options = { name: 'xterm', cols: 90, rows: 30, cwd: root, env: { PATH: process.env.PATH! } };
  const onSpawn = (spawned: IPty) => {
    client = spawned;
    events.push('spawn/subscribed');
    spawned.onData(() => events.push('output'));
  };
  let completed = false;
  const pending = (kind === 'control'
    ? spawnTmuxPty(backend, ['-u', '-C', 'new-session', '-d', '-s', 'shadow',
      ';', 'attach-session', '-t', 'shadow'], options, { onSpawn, waitForCommands: true })
    : attachTmuxPty(backend, '$0:@0', options, { onSpawn, controlMode: false,
      historyCapture: { bufferName: 'fixture-history', historyLines: 100 }, ignoreSize: true }))
    .then((result) => { completed = true; events.push('ready'); return result; });
  await vi.waitFor(() => expect(client).toBeDefined());
  // Observer commands can run while this client's queue is blocked.
  expect(tmux('list-clients', '-F', '#{client_pid}')).not.toContain(String(client!.pid));
  expect(tmux('list-buffers', '-F', '#{buffer_name}')).not.toContain('fixture-history');
  expect(completed).toBe(false);
  events.push('release');
  tmux('wait-for', '-S', gate.channel);
  await pending;
  expect(tmux('list-clients', '-F', '#{client_pid}')).toContain(String(client!.pid));
  if (kind === 'history') expect(tmux('list-buffers', '-F', '#{buffer_name}')).toContain('fixture-history');
  expect(events.indexOf('ready')).toBeGreaterThan(events.indexOf('release'));
  console.log(JSON.stringify({ kind, events, clients: tmux('list-clients', '-F', '#{client_pid}:#{session_id}:#{client_width}:#{client_height}') }));
});

it.each(['abort', 'exit', 'timeout'] as const)('rejects a blocked queue on %s and closes only its client', async (kind) => {
  const backend = externalTmuxTarget(socket, async () => {});
  const abort = new AbortController();
  let exited = false;
  const pending = spawnTmuxPty(backend, ['-u', '-C', 'new-session', '-d', '-s', 'shadow',
    ';', 'attach-session', '-t', 'shadow'],
  { name: 'xterm', cols: 90, rows: 30, cwd: root, env: { PATH: process.env.PATH! } },
  { waitForCommands: true, signal: abort.signal, onSpawn: (spawned) => {
    client = spawned;
    spawned.onExit(() => { exited = true; });
  } });
  const rejected = expect(pending).rejects.toThrow();
  await vi.waitFor(() => expect(client).toBeDefined());
  if (kind === 'abort') abort.abort();
  if (kind === 'exit') client!.kill('SIGKILL');
  await rejected;
  await vi.waitFor(() => expect(exited).toBe(true));
  expect(tmux('list-sessions', '-F', '#{session_name}')).toBe('source');
}, 8000);
