import fs from 'fs/promises';
import {it,expect,vi,afterEach} from 'vitest';
const mocks=vi.hoisted(()=>({args:vi.fn(),cwd:vi.fn(async()=>'/work'),children:vi.fn(async()=>[])}));
vi.mock('@/lib/process-utils',async original=>({...await original<typeof import('@/lib/process-utils')>(),getProcessArgs:mocks.args,getProcessCwd:mocks.cwd,getChildPids:mocks.children}));
import {detectActiveSession} from '@/lib/providers/claude/session-detection';
afterEach(()=>vi.restoreAllMocks());
it('takes the live explicit session before a stale PID file, without inventing native history',async()=>{
 const id='11111111-1111-4111-8111-111111111111';
 mocks.args.mockResolvedValue(`claude --session-id ${id}`);
 vi.spyOn(fs,'access').mockImplementation(async file=>{if(String(file).endsWith('.jsonl'))throw Error('not recorded');});
 const files=vi.spyOn(fs,'readdir');
 const result=await detectActiveSession(10,[77]);expect(result).toMatchObject({status:'running',sessionId:id,pid:77,jsonlPath:null,cwd:'/work'});expect(files).not.toHaveBeenCalled();
});
it('a terminated or unrelated child cannot provide a current session',async()=>{
 mocks.args.mockResolvedValue(null);vi.spyOn(fs,'access').mockResolvedValue();vi.spyOn(fs,'readdir').mockResolvedValue([]);
 expect(await detectActiveSession(10,[77])).toMatchObject({status:'not-running',sessionId:null});
 mocks.args.mockResolvedValue('sh -c claude --session-id 11111111-1111-4111-8111-111111111111');
 expect(await detectActiveSession(10,[77])).toMatchObject({status:'not-running',sessionId:null});
});

it('does not select one of multiple live explicit sessions',async()=>{
 mocks.args.mockImplementation(async(pid:number)=>`claude --session-id ${pid===77?'11111111-1111-4111-8111-111111111111':'22222222-2222-4222-8222-222222222222'}`);
 vi.spyOn(fs,'access').mockResolvedValue();const files=vi.spyOn(fs,'readdir');
 expect(await detectActiveSession(10,[77,88])).toMatchObject({sessionId:null});expect(files).not.toHaveBeenCalled();
});
