import {it, expect} from 'vitest';
import {parseCodexTrace,codexTraceArgs} from '@/lib/codex-trace';
const now=1700000000000;
const valid={port:4318,expiresAt:new Date(now+3600000).toISOString()};
it('unconfigured launches are unchanged; configured launches export trace only to loopback',()=>{
 expect(codexTraceArgs(undefined,now)).toEqual([]);
 const args=codexTraceArgs(valid,now);
 expect(args).toContain('otel.exporter="none"');
 expect(args).toContain('otel.log_user_prompt=false');
 expect(args).toContain('otel.tool_result.max_bytes=0');
 expect(args).toContain('otel.trace_exporter={otlp-http={endpoint="http://127.0.0.1:4318/v1/traces",protocol="json"}}');
 expect(args.filter(x=>x==='-c')).toHaveLength(7);
});
it('rejects expired, excessive lifetime, extra keys, urls and invalid ports',()=>{
 for(const value of [null,{}, {...valid,port:'4318'}, {...valid,port:80}, {...valid,port:65536}, {...valid,endpoint:'https://outside'}, {...valid,headers:{}}, {...valid,expiresAt:new Date(now).toISOString()}, {...valid,expiresAt:new Date(now+7200001).toISOString()}])
  expect(()=>parseCodexTrace(value,now)).toThrow();
 expect(()=>codexTraceArgs(valid,now+3600001)).toThrow();
});
