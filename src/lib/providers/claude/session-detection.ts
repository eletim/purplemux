import fs from 'fs/promises';
import { watch, type FSWatcher } from 'fs';
import path from 'path';
import os from 'os';
import { execFile as execFileCb } from 'child_process';
import { promisify } from 'util';
import type { ISessionInfo } from '@/types/timeline';
import type { ISessionWatcher } from '@/lib/providers/types';
import { getShellPath } from '@/lib/preflight';
import {
  getChildPids,
  getProcessArgs,
  getProcessCwd,
  getProcessStartTimeMs,
  getProcessGeneration,
  isProcessRunning,
} from '@/lib/process-utils';

const execFile = promisify(execFileCb);

const CLAUDE_DIR = path.join(os.homedir(), '.claude');
const SESSIONS_DIR = path.join(CLAUDE_DIR, 'sessions');
const PROJECTS_DIR = path.join(CLAUDE_DIR, 'projects');
const CLAUDE_KNOWN_PATHS = [path.join(os.homedir(), '.local', 'bin', 'claude')];
const PID_POLL_INTERVAL = 10_000;
const SESSION_DIR_DEBOUNCE = 200;
const INSTALL_CHECK_INTERVAL = 60_000;

const MAX_SANITIZED_LENGTH = 200;

const simpleHash = (str: string): string => {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
  }
  return Math.abs(hash).toString(36);
};

export const toClaudeProjectName = (dirPath: string): string => {
  const sanitized = dirPath.replace(/[^a-zA-Z0-9]/g, '-');
  if (sanitized.length <= MAX_SANITIZED_LENGTH) {
    return sanitized;
  }
  const hash = simpleHash(dirPath);
  return `${sanitized.slice(0, MAX_SANITIZED_LENGTH)}-${hash}`;
};

const isClaudeExecutable = (args: string): boolean => /^(?:\S*\/)?claude(?:\s|$)/.test(args) || /^\S*\/@anthropic-ai\/claude-code\/bin\/claude\.exe(?:\s|$)/.test(args) || /^(?:\S*\/)?node\s+\S*\/(?:claude|claude\.js)(?:\s|$)/.test(args);
export const claudeSessionFromProcessArgs = (args: string): string | null => {
  if (!isClaudeExecutable(args)) return null;
  const flags = [...args.matchAll(/(?:^|\s)--(?:session-id|resume)(?==|\s|$)/g)];
  const matches = [...args.matchAll(/(?:^|\s)--(?:session-id|resume)(?:=|\s+)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=\s|$)/gi)];
  return flags.length === 1 && matches.length === 1 ? matches[0][1] : null;
};

// Only current argv identifies the session. PID files are historical hints, not
// evidence that a reused PID still owns that session. Never delete them on read.
const currentClaude = async (pids: number[]) => {
  let found: {pid: number; sessionId: string; cwd: string; startedAt: number | null; generation: string; args: string} | null = null;
  for (const pid of [...new Set(pids)]) {
    const generation = await getProcessGeneration(pid);
    const startedAt = await getProcessStartTimeMs(pid);
    const args = await getProcessArgs(pid);
    if (!args || !isClaudeExecutable(args)) continue;
    const sessionId = claudeSessionFromProcessArgs(args), cwd = await getProcessCwd(pid);
    if (found || generation === null || !sessionId || !cwd) return null;
    if (await getProcessGeneration(pid) !== generation || await getProcessArgs(pid) !== args) return null;
    found = {pid, sessionId, cwd, startedAt, generation, args};
  }
  return found;
};

const findJsonlPath = async (projectDir: string, sessionId: string): Promise<string | null> => {
  const jsonlPath = path.join(projectDir, `${sessionId}.jsonl`);
  try {
    await fs.access(jsonlPath);
    return jsonlPath;
  } catch {
    return null;
  }
};

const isClaudeInstalled = async (): Promise<boolean> => {
  try {
    await execFile('claude', ['--version'], { timeout: 5000, env: { ...process.env, PATH: await getShellPath() } });
    return true;
  } catch {
    for (const p of CLAUDE_KNOWN_PATHS) {
      try {
        await fs.access(p);
        return true;
      } catch {
        // not found
      }
    }
    return false;
  }
};

export const isClaudeRunning = async (panePid: number, preloadedChildPids?: number[]): Promise<boolean> => {
  const childPids = preloadedChildPids ?? await getChildPids(panePid);
  for (const pid of childPids) {
    const args = await getProcessArgs(pid);
    if (args?.includes('claude')) return true;
  }
  return false;
};

export const detectActiveSession = async (panePid: number, preloadedChildPids?: number[]): Promise<ISessionInfo> => {
  try {
    await fs.access(CLAUDE_DIR);
  } catch {
    const installed = await isClaudeInstalled();
    const status = installed ? 'not-initialized' : 'not-installed';
    return { status, sessionId: null, jsonlPath: null, pid: null, startedAt: null, cwd: null };
  }

  const directChildPids = preloadedChildPids ?? await getChildPids(panePid);

  if (directChildPids.length === 0) {
    return { status: 'not-running', sessionId: null, jsonlPath: null, pid: null, startedAt: null, cwd: null };
  }

  // Claude CLI may spawn a child process (e.g. for --resume), so the session
  // PID file can belong to a grandchild of the pane. Include one extra level.
  const grandchildPids = (await Promise.all(directChildPids.map(getChildPids))).flat();
  const allPids = [...directChildPids, ...grandchildPids];
  const unknown: ISessionInfo = { status: 'not-running', sessionId: null, jsonlPath: null, pid: null, startedAt: null, cwd: null };
  const current = await currentClaude(allPids);
  if (!current) return unknown;
  const jsonlPath = await findJsonlPath(path.join(PROJECTS_DIR, toClaudeProjectName(current.cwd)), current.sessionId);
  // Recheck ownership and generation after file discovery; a pane PID alone is
  // not the CLI generation. Do not publish a session observed during replacement.
  const children = await getChildPids(panePid);
  const descendants = [...children, ...(await Promise.all(children.map(getChildPids))).flat()];
  const confirmed = await currentClaude(descendants);
  if (!confirmed || confirmed.pid !== current.pid || confirmed.generation !== current.generation || confirmed.args !== current.args || confirmed.cwd !== current.cwd) return unknown;
  return {status:'running', sessionId:current.sessionId, jsonlPath, pid:current.pid, startedAt:current.startedAt, cwd:current.cwd};
};

export const watchSessionsDir = (
  panePid: number,
  onChange: (info: ISessionInfo) => void,
  options?: { skipInitial?: boolean },
): ISessionWatcher => {
  let watcher: FSWatcher | null = null;
  let pidPollTimer: ReturnType<typeof setInterval> | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let installCheckTimer: ReturnType<typeof setInterval> | null = null;
  let currentPid: number | null = null;
  let stopped = false;

  const pollPid = async () => {
    if (stopped || !currentPid) return;
    const running = await isProcessRunning(currentPid);
    if (!running && !stopped) {
      currentPid = null;
      const info = await detectActiveSession(panePid);
      onChange(info);
    }
  };

  const handleSessionDirChange = () => {
    if (stopped) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(async () => {
      if (stopped) return;
      const info = await detectActiveSession(panePid);
      if (info.pid) currentPid = info.pid;
      onChange(info);
    }, SESSION_DIR_DEBOUNCE);
  };

  const tryWatch = () => {
    if (stopped) return;
    try {
      watcher = watch(SESSIONS_DIR, handleSessionDirChange);
      watcher.on('error', () => {});
      if (installCheckTimer) {
        clearInterval(installCheckTimer);
        installCheckTimer = null;
      }
    } catch {
      if (!installCheckTimer) {
        installCheckTimer = setInterval(async () => {
          if (stopped) return;
          try {
            await fs.access(SESSIONS_DIR);
            tryWatch();
            const info = await detectActiveSession(panePid);
            if (info.pid) currentPid = info.pid;
            onChange(info);
          } catch {}
        }, INSTALL_CHECK_INTERVAL);
      }
    }
  };

  tryWatch();
  pidPollTimer = setInterval(pollPid, PID_POLL_INTERVAL);

  if (!options?.skipInitial) {
    detectActiveSession(panePid).then((info) => {
      if (stopped) return;
      if (info.pid) currentPid = info.pid;
      onChange(info);
    });
  }

  return {
    stop: () => {
      stopped = true;
      if (watcher) watcher.close();
      if (pidPollTimer) clearInterval(pidPollTimer);
      if (debounceTimer) clearTimeout(debounceTimer);
      if (installCheckTimer) clearInterval(installCheckTimer);
    },
  };
};
