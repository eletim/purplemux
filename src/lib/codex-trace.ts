// Only a loopback port and a finite expiry are accepted. No arbitrary CLI flags,
// headers, endpoint URLs, prompts, or auth configuration cross this boundary.
export interface CodexTrace { port: number; expiresAt: string }
export function parseCodexTrace(value: unknown, now = Date.now()): CodexTrace {
  if (!value || typeof value !== 'object') throw Error('Invalid diagnostic configuration');
  const v = value as Record<string, unknown>;
  const expiry = typeof v.expiresAt === 'string' ? Date.parse(v.expiresAt) : NaN;
  if (Object.keys(v).sort().join(',') !== 'expiresAt,port' ||
      !Number.isInteger(v.port) || Number(v.port) < 1024 || Number(v.port) > 65535 ||
      !Number.isFinite(expiry) || expiry <= now || expiry > now + 2 * 60 * 60 * 1000)
    throw Error('Expected loopback port and expiry within two hours');
  return { port: Number(v.port), expiresAt: new Date(expiry).toISOString() };
}
export function codexTraceArgs(value: unknown, now = Date.now()): string[] {
  if (value === undefined) return [];
  // An expired diagnostic never silently starts an unmeasured test.
  const v = parseCodexTrace(value, now);
  const settings = [
    'otel.exporter="none"', 'otel.metrics_exporter="none"',
    'otel.log_user_prompt=false', 'otel.log_agent_responses=false',
    'otel.log_guardian_assessments=false', 'otel.tool_result.max_bytes=0',
    `otel.trace_exporter={otlp-http={endpoint="http://127.0.0.1:${v.port}/v1/traces",protocol="json"}}`,
  ];
  return settings.flatMap(setting => ['-c', setting]);
}
