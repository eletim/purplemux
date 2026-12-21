import { spawn } from 'child_process';

const events = ['pre_tool_use', 'permission_request', 'post_tool_use', 'session_start', 'user_prompt_submit', 'stop'];

// Ask the installed Codex to describe its own definitions. Do not duplicate its
// fingerprint algorithm or trust other sources. Native config writes use CAS.
export function ownHookTrustEdits(value: unknown, command: string): Array<{keyPath:string;value:string;mergeStrategy:"replace"}> {
  const data = (value as { data?: Array<{ hooks?: Array<Record<string, unknown>>; errors?: unknown[] }> })?.data;
  if (!Array.isArray(data) || data.length !== 1 || data[0].errors?.length || !Array.isArray(data[0].hooks))
    throw Error('Codex hook trust inspection returned an invalid response');
  return events.flatMap(event => {
    const key = `/<session-flags>/config.toml:${event}:0:0`;
    const matches = data[0].hooks!.filter(h => h.key === key);
    const h = matches[0];
    if (matches.length !== 1 || h.source !== 'sessionFlags' || h.handlerType !== 'command' || h.command !== command
      || h.isManaged !== false || h.async !== false || ![null, '.*'].includes(h.matcher as string | null)
      || typeof h.currentHash !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(h.currentHash))
      throw Error('Codex hook trust inspection did not match the PurpleMux hook');
    return h.trustStatus === 'trusted' ? [] : [{keyPath: `hooks.state.${JSON.stringify(key)}.trusted_hash`, value: h.currentHash, mergeStrategy: 'replace' as const}];
  });
}

export function ensureOwnHookTrust(args: string[], command: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('codex', ['app-server', '--stdio', ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    let buffer = '', size = 0, settled = false;
    let edits: ReturnType<typeof ownHookTrustEdits> = [];
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      const kill = setTimeout(() => child.kill('SIGKILL'), 1000);
      kill.unref();
      child.once('close', () => clearTimeout(kill));
      if (error) reject(error); else resolve();
    };
    const timer = setTimeout(() => finish(Error('Codex hook trust inspection timed out')), 15000);
    const send = (id: number, method: string, params: unknown) => child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    child.on('error', () => finish(Error('Codex hook trust inspection could not start')));
    child.on('close', () => finish(Error('Codex hook trust inspection exited before a response')));
    child.stdin.on('error', () => finish(Error('Codex hook trust inspection input closed')));
    child.stderr.resume();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (settled) return;
      size += chunk.length;
      if (size > 2 * 1024 * 1024) return finish(Error('Codex hook trust inspection response too large'));
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
        try {
          const reply = JSON.parse(line);
          if (![1,2,3,4,5].includes(reply.id)) continue;
          if (reply.error) throw Error('Codex hook trust inspection was rejected');
          if (reply.id === 1) send(2, 'hooks/list', { cwds: [process.cwd()] });
          else if (reply.id === 2) {
            edits = ownHookTrustEdits(reply.result, command);
            if (!edits.length) finish();
            else send(3, 'config/read', {includeLayers:true});
          } else if (reply.id === 3) {
            const layer = reply.result?.layers?.find((l: {name?:{type?:string;profile?:string}}) => l.name?.type === 'user' && !l.name.profile);
            if (!layer?.version || !layer.name.file) throw Error('Codex user config version unavailable');
            send(4, 'config/batchWrite', {edits,filePath:layer.name.file,expectedVersion:layer.version});
          } else if (reply.id === 4) send(5, 'hooks/list', {cwds:[process.cwd()]});
          else {
            if (ownHookTrustEdits(reply.result, command).length) throw Error('Codex hook trust write was not confirmed');
            finish();
          }
        } catch (error) { finish(error instanceof Error ? error : Error('Invalid Codex hook response')); }
      }
    });
    send(1, 'initialize', { clientInfo: { name: 'purplemux-hook-trust', version: '1' }, capabilities: { experimentalApi: true } });
  });
}
