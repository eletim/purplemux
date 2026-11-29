import {
  execFile as execFileCallback,
  spawn,
  type ChildProcess,
  type ExecFileOptionsWithBufferEncoding,
  type ExecFileOptionsWithStringEncoding,
  type SpawnOptions,
} from 'child_process';
import * as pty from 'node-pty';
import { randomUUID } from 'crypto';

const MANAGED_SOCKET = 'purple';

export interface IManagedTmuxTarget {
  kind: 'managed';
}

export interface IExternalTmuxTarget {
  kind: 'external';
  socketPath: string;
  validate: (signal?: AbortSignal) => Promise<void>;
}

export type TmuxTarget = IManagedTmuxTarget | IExternalTmuxTarget;

export const managedTmuxTarget: IManagedTmuxTarget = Object.freeze({ kind: 'managed' });

export const externalTmuxTarget = (
  socketPath: string,
  validate: (signal?: AbortSignal) => Promise<void>,
): IExternalTmuxTarget => ({ kind: 'external', socketPath, validate });

/** Keep backend selection here so terminal callers operate on a target, not a socket flag. */
const tmuxTargetArgs = (target: TmuxTarget, args: string[]): string[] => [
  ...(target.kind === 'managed'
    ? ['-L', MANAGED_SOCKET]
    : ['-N', '-S', target.socketPath]),
  ...args,
];

export const validateTmuxTarget = async (target: TmuxTarget, signal?: AbortSignal): Promise<void> => {
  signal?.throwIfAborted();
  if (target.kind === 'external') await target.validate(signal);
  signal?.throwIfAborted();
};

type TmuxExecOptions = Omit<ExecFileOptionsWithStringEncoding, 'encoding'>;
type TmuxBufferExecOptions = Omit<ExecFileOptionsWithBufferEncoding, 'encoding'>;

/** Execute against a managed or validated external target without exposing selector flags. */
export const execTmux = async (
  target: TmuxTarget,
  args: string[],
  options: TmuxExecOptions = {},
): Promise<{ stdout: string; stderr: string }> => {
  await validateTmuxTarget(target, options.signal);
  let child!: ChildProcess;
  const result = new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    child = execFileCallback('tmux', tmuxTargetArgs(target, args),
      { ...options, encoding: 'utf8' }, (error, stdout, stderr) => {
        if (error) reject(error);
        else resolve({ stdout, stderr });
      });
  });
  // The child can fail while an asynchronous identity check is still pending.
  void result.catch(() => {});
  try {
    // Detect a path replacement in the gap between validation and process creation.
    await validateTmuxTarget(target, options.signal);
  } catch (error) {
    child.kill();
    await result.catch(() => {});
    throw error;
  }
  return result;
};

/** Execute against a target while preserving arbitrary bytes in tmux output. */
export const execTmuxBuffer = async (
  target: TmuxTarget,
  args: string[],
  options: TmuxBufferExecOptions = {},
): Promise<{ stdout: Buffer; stderr: Buffer }> => {
  await validateTmuxTarget(target, options.signal);
  let child!: ChildProcess;
  const result = new Promise<{ stdout: Buffer; stderr: Buffer }>((resolve, reject) => {
    child = execFileCallback('tmux', tmuxTargetArgs(target, args),
      { ...options, encoding: 'buffer' }, (error, stdout, stderr) => {
        if (error) reject(error);
        else resolve({ stdout, stderr });
      });
  });
  void result.catch(() => {});
  try {
    await validateTmuxTarget(target, options.signal);
  } catch (error) {
    child.kill();
    await result.catch(() => {});
    throw error;
  }
  return result;
};

export const spawnTmux = async (
  target: TmuxTarget,
  args: string[],
  options: SpawnOptions = {},
): Promise<ChildProcess> => {
  await validateTmuxTarget(target, options.signal);
  const child = spawn('tmux', tmuxTargetArgs(target, args), options);
  try {
    await validateTmuxTarget(target, options.signal);
    return child;
  } catch (error) {
    child.kill();
    throw error;
  }
};

/** Spawn a tmux client in a PTY while preserving target identity validation. */
export const spawnTmuxPty = async (
  target: TmuxTarget,
  args: string[],
  options: pty.IPtyForkOptions,
  settings: {
    signal?: AbortSignal;
    onSpawn?: (client: pty.IPty) => void;
    waitForCommands?: boolean;
  } = {},
): Promise<pty.IPty> => {
  await validateTmuxTarget(target, settings.signal);
  const readyChannel = settings.waitForCommands ? `purplemux-attach-${randomUUID()}` : null;
  const clientArgs = readyChannel ? [...args, ';', 'wait-for', '-S', readyChannel] : args;
  const client = pty.spawn('tmux', tmuxTargetArgs(target, clientArgs), options);
  const exited = new AbortController();
  const exitListener = readyChannel ? client.onExit(() => exited.abort()) : undefined;
  try {
    // Subscribe before yielding so early protocol events and exit are retained.
    settings.onSpawn?.(client);
    await validateTmuxTarget(target, settings.signal);
    if (readyChannel) {
      // PTY creation is not tmux command completion. Consume the signal from
      // this client's queue before observing registration or captured history.
      // tmux retains an early signal, so neither ordering loses the wakeup.
      const signal = AbortSignal.any([
        AbortSignal.timeout(5000), exited.signal, ...(settings.signal ? [settings.signal] : []),
      ]);
      const { stdout } = await execTmux(target, [
        'wait-for', readyChannel, ';', 'display-message', '-p', readyChannel,
      ], { signal });
      signal.throwIfAborted();
      if (stdout.trim() !== readyChannel) throw new Error('Tmux attachment completion was not confirmed');
    }
    return client;
  } catch (error) {
    // A client blocked in wait-for can defer SIGHUP. This is only our newly
    // spawned PTY client, never the server or a pre-existing client/session.
    try { client.kill('SIGKILL'); } catch { /* Already exited. */ }
    throw error;
  } finally {
    exitListener?.dispose();
  }
};

export const attachTmuxPty = async (
  target: TmuxTarget,
  sessionName: string,
  options: pty.IPtyForkOptions,
  settings: {
    controlMode?: boolean;
    noOutput?: boolean;
    readOnly?: boolean;
    ignoreSize?: boolean;
    historyCapture?: { bufferName: string; historyLines: number };
    signal?: AbortSignal;
    onSpawn?: (client: pty.IPty) => void;
  } = {},
): Promise<pty.IPty> => {
  const externalFlags = settings.noOutput ? 'read-only,ignore-size,no-output' : 'read-only,ignore-size';
  const controlMode = settings.controlMode ?? target.kind === 'external';
  if (settings.historyCapture && controlMode) {
    throw new Error('History capture requires a normal tmux client');
  }
  const attachArgs = ['attach-session', ...(settings.readOnly ? ['-r'] : []),
    ...(settings.ignoreSize ? ['-f', 'ignore-size'] : []), '-t', sessionName];
  const clientArgs = settings.historyCapture
    ? ['-u', 'capture-pane', '-e', '-S', `-${settings.historyCapture.historyLines}`,
      '-E', '-1', '-b', settings.historyCapture.bufferName, '-t', sessionName, ';', ...attachArgs]
    : controlMode
      ? ['-u', '-C', 'attach-session', '-f', externalFlags, '-t', sessionName]
      : ['-u', ...attachArgs];
  return spawnTmuxPty(target, clientArgs, options, {
    ...settings, waitForCommands: !!settings.historyCapture,
  });
};
