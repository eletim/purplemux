import fs from 'fs/promises';
import {it,expect,vi,afterEach,beforeEach} from 'vitest';
const mocks=vi.hoisted(()=>({args:vi.fn(),cwd:vi.fn(),children:vi.fn(),start:vi.fn(),generation:vi.fn()}));
vi.mock('@/lib/process-utils',async original=>({...await original<typeof import('@/lib/process-utils')>(),getProcessArgs:mocks.args,getProcessCwd:mocks.cwd,getChildPids:mocks.children,getProcessStartTimeMs:mocks.start,getProcessGeneration:mocks.generation}));
import {detectActiveSession} from '@/lib/providers/claude/session-detection';
const id='11111111-1111-4111-8111-111111111111';
beforeEach(()=>{mocks.args.mockReset().mockResolvedValue(`claude --session-id ${id}`);mocks.cwd.mockReset().mockResolvedValue('/work');mocks.children.mockReset().mockImplementation(async pid=>pid===10?[77]:[]);mocks.start.mockReset().mockResolvedValue(1000);mocks.generation.mockReset().mockResolvedValue('linux:100');vi.spyOn(fs,'access').mockResolvedValue();});
afterEach(()=>vi.restoreAllMocks());
it('takes current explicit identity without PID files or fabricated native history',async()=>{
 vi.mocked(fs.access).mockImplementation(async file=>{if(String(file).endsWith('.jsonl'))throw Error('not recorded');});
 const files=vi.spyOn(fs,'readdir');
 expect(await detectActiveSession(10,[77])).toMatchObject({status:'running',sessionId:id,pid:77,jsonlPath:null,cwd:'/work'});expect(files).not.toHaveBeenCalled();
});
it('keeps normal resume with a recorded native path',async()=>{mocks.args.mockResolvedValue(`claude --resume ${id}`);expect(await detectActiveSession(10)).toMatchObject({status:'running',sessionId:id,jsonlPath:expect.stringContaining(id)});});
for(const args of [null,'sh -c claude','echo claude',`claude --session-id bad`,`claude --session-id ${id} --resume bad`,'claude'])it('rejects missing or invalid current identity despite old PID materials: '+args,async()=>{
 mocks.args.mockResolvedValue(args);const files=vi.spyOn(fs,'readdir').mockResolvedValue(['old.json'] as never);const read=vi.spyOn(fs,'readFile').mockResolvedValue(JSON.stringify({pid:77,sessionId:id,cwd:'/work',startedAt:1}));
 expect(await detectActiveSession(10,[77])).toMatchObject({sessionId:null});expect(files).not.toHaveBeenCalled();expect(read).not.toHaveBeenCalled();
});
it('rejects multiple CLI candidates including one without an explicit ID',async()=>{
 mocks.children.mockImplementation(async pid=>pid===10?[77,88]:[]);
 for(const second of [`claude --session-id ${id}`,'claude']){mocks.args.mockImplementation(async pid=>pid===77?`claude --session-id ${id}`:second);expect(await detectActiveSession(10)).toMatchObject({sessionId:null});}
});
it('rejects PID reuse during either identity or native discovery',async()=>{
 mocks.generation.mockResolvedValueOnce('linux:old').mockResolvedValue('linux:new');expect(await detectActiveSession(10)).toMatchObject({sessionId:null});
 mocks.generation.mockReset().mockResolvedValueOnce('linux:old').mockResolvedValueOnce('linux:old').mockResolvedValue('linux:new');expect(await detectActiveSession(10)).toMatchObject({sessionId:null});
});
it('rejects unknown process generation and lost pane ownership',async()=>{
 mocks.generation.mockResolvedValue(null);expect(await detectActiveSession(10)).toMatchObject({sessionId:null});
 mocks.generation.mockResolvedValue('linux:100');mocks.children.mockResolvedValue([]);expect(await detectActiveSession(10,[77])).toMatchObject({sessionId:null});
});
it('rejects a second CLI appearing during native discovery',async()=>{
 mocks.children.mockImplementation(async pid=>pid===10?[77,88]:[]);expect(await detectActiveSession(10,[77])).toMatchObject({sessionId:null});
});
