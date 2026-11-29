import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const execChild = { kill: vi.fn() };
  const execFile = vi.fn((_file, _args, options, callback) => {
    const text = _args.includes('wait-for') ? `${_args.at(-1)}\n` : 'ok';
    callback(null, options.encoding === 'buffer' ? Buffer.from(text) : text,
      options.encoding === 'buffer' ? Buffer.alloc(0) : '');
    return execChild;
  });
  return {
    execFile,
    execChild,
    ptySpawn: vi.fn(() => ({ kill: vi.fn(), onExit: vi.fn(() => ({ dispose: vi.fn() })) })),
  };
});

vi.mock('child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('child_process')>(),
  execFile: mocks.execFile,
}));
vi.mock('node-pty', () => ({ spawn: mocks.ptySpawn }));

import { attachTmuxPty, spawnTmuxPty, execTmux, execTmuxBuffer,
  externalTmuxTarget, managedTmuxTarget } from '@/lib/tmux-target';

describe('tmux target operations', () => {
  beforeEach(() => vi.clearAllMocks());

  it('selects the managed backend without exposing socket flags to callers', async () => {
    await execTmux(managedTmuxTarget, ['list-sessions']);
    expect(mocks.execFile).toHaveBeenCalledWith('tmux', ['-L', 'purple', 'list-sessions'],
      expect.any(Object), expect.any(Function));
  });

  it('validates an external backend before each command', async () => {
    const validate = vi.fn().mockResolvedValue(undefined);
    const target = externalTmuxTarget('/known/tmux.sock', validate);

    await expect(execTmux(target, ['display-message', '-p'])).resolves.toMatchObject({ stdout: 'ok' });

    expect(validate).toHaveBeenCalledTimes(2);
    expect(mocks.execFile).toHaveBeenCalledWith(
      'tmux',
      ['-N', '-S', '/known/tmux.sock', 'display-message', '-p'],
      expect.objectContaining({ encoding: 'utf8' }),
      expect.any(Function),
    );
  });

  it('preserves raw tmux output bytes when requested', async () => {
    const result = await execTmuxBuffer(managedTmuxTarget, ['display-message', '-p']);

    expect(result.stdout).toEqual(Buffer.from('ok'));
    expect(mocks.execFile).toHaveBeenCalledWith('tmux', ['-L', 'purple', 'display-message', '-p'],
      expect.objectContaining({ encoding: 'buffer' }), expect.any(Function));
  });

  it('does not invoke tmux when external target validation fails', async () => {
    const changed = new Error('socket changed');
    const target = externalTmuxTarget('/known/tmux.sock', vi.fn().mockRejectedValue(changed));

    await expect(execTmux(target, ['list-panes'])).rejects.toBe(changed);
    expect(mocks.execFile).not.toHaveBeenCalled();
  });

  it('kills and rejects a command when identity changes across process creation', async () => {
    const changed = new Error('socket changed');
    const validate = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(changed);
    const target = externalTmuxTarget('/known/tmux.sock', validate);

    await expect(execTmux(target, ['list-panes'])).rejects.toBe(changed);
    expect(mocks.execFile).toHaveBeenCalledOnce();
    expect(mocks.execChild.kill).toHaveBeenCalledOnce();
  });

  it('validates external PTY attachment before spawning and subscribes synchronously', async () => {
    const validate = vi.fn().mockResolvedValue(undefined);
    const target = externalTmuxTarget('/known/tmux.sock', validate);
    const onSpawn = vi.fn();

    await attachTmuxPty(target, '$1:@2', { name: 'xterm', cols: 80, rows: 24, cwd: '/' }, { onSpawn });

    expect(validate).toHaveBeenCalledTimes(2);
    expect(mocks.ptySpawn).toHaveBeenCalledWith('tmux', [
      '-N', '-S', '/known/tmux.sock', '-u', '-C', 'attach-session',
      '-f', 'read-only,ignore-size', '-t', '$1:@2',
    ], expect.objectContaining({ name: 'xterm' }));
    expect(onSpawn).toHaveBeenCalledWith(mocks.ptySpawn.mock.results[0]?.value);
  });

  it('uses a read-only normal terminal client for an external backend when requested', async () => {
    const target = externalTmuxTarget('/known/tmux.sock', vi.fn().mockResolvedValue(undefined));

    await attachTmuxPty(target, '$1:@2', { name: 'xterm', cols: 80, rows: 24, cwd: '/' }, {
      controlMode: false,
      readOnly: true,
    });

    expect(mocks.ptySpawn).toHaveBeenCalledWith('tmux', [
      '-N', '-S', '/known/tmux.sock', '-u', 'attach-session', '-r', '-t', '$1:@2',
    ], expect.objectContaining({ name: 'xterm' }));
  });

  it('uses a writable ignore-size normal terminal client when requested', async () => {
    const target = externalTmuxTarget('/known/tmux.sock', vi.fn().mockResolvedValue(undefined));

    await attachTmuxPty(target, '$1:@2', { name: 'xterm', cols: 100, rows: 40, cwd: '/' }, {
      controlMode: false,
      ignoreSize: true,
    });

    expect(mocks.ptySpawn).toHaveBeenCalledWith('tmux', [
      '-N', '-S', '/known/tmux.sock', '-u', 'attach-session',
      '-f', 'ignore-size', '-t', '$1:@2',
    ], expect.objectContaining({ name: 'xterm', cols: 100, rows: 40 }));
  });

  it('captures history and attaches a writable ignore-size client in one tmux command queue', async () => {
    const target = externalTmuxTarget('/known/tmux.sock', vi.fn().mockResolvedValue(undefined));

    await attachTmuxPty(target, '$1:@2', { name: 'xterm', cols: 80, rows: 24, cwd: '/' }, {
      controlMode: false,
      ignoreSize: true,
      historyCapture: { bufferName: 'purplemux-history-id', historyLines: 5000 },
    });

    expect(mocks.ptySpawn).toHaveBeenCalledWith('tmux', [
      '-N', '-S', '/known/tmux.sock', '-u',
      'capture-pane', '-e', '-S', '-5000', '-E', '-1',
      '-b', 'purplemux-history-id', '-t', '$1:@2',
      ';', 'attach-session', '-f', 'ignore-size', '-t', '$1:@2',
      ';', 'wait-for', '-S', expect.stringMatching(/^purplemux-attach-/),
    ], expect.objectContaining({ name: 'xterm' }));
  });

  it('does not treat an empty successful wait process as command completion', async () => {
    mocks.execFile.mockImplementationOnce((_file, _args, _options, callback) => {
      callback(null, '', '');
      return mocks.execChild;
    });
    const target = externalTmuxTarget('/known/tmux.sock', vi.fn().mockResolvedValue(undefined));
    await expect(spawnTmuxPty(target, ['attach-session'],
      { name: 'xterm', cols: 80, rows: 24, cwd: '/' }, { waitForCommands: true }))
      .rejects.toThrow('completion was not confirmed');
    expect(mocks.ptySpawn.mock.results[0]?.value.kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('does not spawn a PTY when external validation fails', async () => {
    const changed = new Error('socket changed');
    const target = externalTmuxTarget('/known/tmux.sock', vi.fn().mockRejectedValue(changed));

    await expect(attachTmuxPty(target, '$1:@2', { name: 'xterm', cols: 80, rows: 24, cwd: '/' }))
      .rejects.toBe(changed);
    expect(mocks.ptySpawn).not.toHaveBeenCalled();
  });

  it('kills an attached PTY when post-spawn validation fails', async () => {
    const changed = new Error('socket changed');
    const validate = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(changed);
    const target = externalTmuxTarget('/known/tmux.sock', validate);

    await expect(attachTmuxPty(target, '$1:@2', { name: 'xterm', cols: 80, rows: 24, cwd: '/' }))
      .rejects.toBe(changed);
    expect(mocks.ptySpawn.mock.results[0]?.value.kill).toHaveBeenCalledOnce();
  });
});
