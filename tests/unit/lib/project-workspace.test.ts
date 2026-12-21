import {it,expect,vi,beforeEach,afterEach} from 'vitest';
import fs from 'fs/promises';import os from 'os';import path from 'path';import {randomUUID,createHash} from 'crypto';
const mock=vi.hoisted(()=>({tabs:[] as any[],exists:true,creates:0,gone:false,launch:null as Record<string,unknown>|null}));
vi.mock('@/lib/workspace-runtime',()=>({createWorkspaceRuntime:async()=>{mock.creates++;mock.exists=true;mock.tabs=[{id:'tab-shell',sessionName:'shell'}];return {workspace:{id:'ws-project'},initialTab:{tabId:'tab-shell'}};}}));
vi.mock('@/lib/workspace-store',()=>({getWorkspaceById:async()=>mock.exists?{id:'ws-project'}:null,deleteWorkspaceIfEmpty:async()=>{if(mock.tabs.length)return {status:'not-empty'};mock.exists=false;return {status:'deleted'};}}));
vi.mock('@/lib/layout-store',()=>({getLayout:async()=>({root:{type:'pane',id:'pane',tabs:mock.tabs}}),addTabToPane:async(_w:any,_p:any,name:any)=>{const t={id:'tab-'+randomUUID(),name,sessionName:'shell'};mock.tabs.push(t);return t;}}));
vi.mock('@/lib/layout-tree',()=>({collectAllTabs:(r:any)=>r.tabs,getFirstPaneId:()=> 'pane',collectPanes:(r:{tabs:unknown[]})=>[r]}));
vi.mock('@/lib/tab-runtime',()=>({closeTabRuntime:async()=>{throw Error('manual shell protected');}}));
vi.mock('@/lib/tmux',()=>({getSessionPanePid:async()=>mock.gone?null:process.pid}));
vi.mock('@/lib/codex-initial-launch',()=>({readInitialLaunch:async()=>mock.launch||({state:'unknown',processMatches:false}),verifyInitialContract:(c:string,h:string)=>{if(createHash('sha256').update(c).digest('hex')!==h)throw Error('hash');}}));
import {projectCommand,projectRead} from '@/lib/project-workspace';
let home:string;const original=os.homedir;
beforeEach(async()=>{home=await fs.mkdtemp(path.join(os.tmpdir(),'managed-project-test-'));vi.spyOn(os,'homedir').mockReturnValue(home);mock.tabs=[];mock.launch=null;mock.creates=0;mock.gone=false;const read=fs.readFile.bind(fs);vi.spyOn(fs,'readFile').mockImplementation(((...args:any[])=>{if(mock.gone&&String(args[0]).startsWith('/proc/'))return Promise.reject(Object.assign(Error('absent'),{code:'ENOENT'}));return (read as any)(...args);}) as any);});
afterEach(async()=>{vi.restoreAllMocks();await fs.rm(home,{recursive:true,force:true});});
const base=()=>({villageId:randomUUID(),projectId:randomUUID(),operationId:randomUUID(),name:'isolated',cwd:os.tmpdir()});
it('one project workspace, isolated slots and idempotent creation',async()=>{
 const x=base();await projectCommand({...x,action:'create'});await projectCommand({...x,action:'create'});expect(mock.creates).toBe(1);
 const contract='contract',contractHash=createHash('sha256').update(contract).digest('hex');
 for(let i=0;i<2;i++){const slotId=randomUUID();await projectCommand({...x,action:'prepare',slotId,agentId:randomUUID(),generation:randomUUID(),provider:'codex',contract,contractHash});}
 expect(Object.keys((await projectRead(x.villageId,x.projectId))!.slots)).toHaveLength(2);
});
it('fence blocks preparation and manual tabs prevent deletion',async()=>{
 const x=base();await projectCommand({...x,action:'create'});mock.tabs.push({id:'manual',sessionName:'user'});await projectCommand({...x,action:'fence'});
 await expect(projectCommand({...x,action:'prepare'})).rejects.toThrow('fenced');
 await expect(projectCommand({...x,action:'delete'})).rejects.toThrow('manual');expect(mock.exists).toBe(true);
});
it('only observed empty project can finish deletion and repeats do not recreate',async()=>{
 const x=base();await projectCommand({...x,action:'create'});await projectCommand({...x,action:'fence'});mock.tabs=[];mock.gone=true;
 expect((await projectCommand({...x,action:'delete'}) as any).state).toBe('deleted');expect(mock.exists).toBe(false);
 expect((await projectCommand({...x,action:'delete'}) as any).state).toBe('deleted');expect(mock.creates).toBe(1);
});

it('a missing tab cannot hide a recorded live shell process',async()=>{
 const x=base();await projectCommand({...x,action:'create'});await projectCommand({...x,action:'fence'});mock.tabs=[];
 await expect(projectCommand({...x,action:'delete'})).rejects.toThrow('Orphaned');expect(mock.exists).toBe(true);
});
it('missing workspace without a deletion intent stays unresolved',async()=>{
 const x=base();await projectCommand({...x,action:'create'});await projectCommand({...x,action:'fence'});mock.exists=false;
 await expect(projectCommand({...x,action:'delete'})).rejects.toThrow('without deletion intent');
});

it('independent requests queue on the same project without a duplicate create',async()=>{
 const x=base();const values=await Promise.all([projectCommand({...x,action:'create'}),projectCommand({...x,action:'create'})]);
 expect(values[0]).toEqual(values[1]);expect(mock.creates).toBe(1);
});

it('Claude profiles are generation-bound and cannot be changed by replay',async()=>{
 const x=base();await projectCommand({...x,action:'create'});
 const contract='claude contract',contractHash=createHash('sha256').update(contract).digest('hex');
 const request={...x,action:'prepare',slotId:randomUUID(),agentId:randomUUID(),generation:randomUUID(),provider:'claude',contract,contractHash,launchProfile:{version:1,provider:'claude',model:'claude-sonnet-4-6',effort:'high'}};
 const result:any=await projectCommand(request);expect(result.provider).toBe('claude');expect(result.launchProfile).toEqual(request.launchProfile);
 expect(await projectCommand(request)).toEqual(result);
 await expect(projectCommand({...request,launchProfile:{...request.launchProfile,effort:'low'}})).rejects.toThrow('identity reused');
 await expect(projectCommand({...request,provider:'codex'})).rejects.toThrow('mismatch');
});

it('absent launcher without spawn intent can be pruned, but child uncertainty stays blocked',async()=>{
 const {bindingFile,writeManaged}=await import('@/lib/project-workspace-store');
 const x=base();await projectCommand({...x,action:'create'});const b=(await projectRead(x.villageId,x.projectId))!;
 const slotId='slot-reconcile';b.slots[slotId]={id:slotId,agentId:'agent-test',generation:'generation-test',name:'test',cwd:'/tmp',contract:'test',contractHash:'test',state:'ready',launchId:'launch-test'};await writeManaged(bindingFile(b.key),b);
 mock.launch={state:'started',processAbsent:true,processMatches:false,receipt:{tabId:'absent-native'},stages:{'runtime-intent':{}}};
 expect(await projectCommand({...x,action:'prune-runtime',slotId})).toEqual({pruned:true});
 mock.launch.stages={'runtime-intent':{},'spawn-intent':{}};
 await expect(projectCommand({...x,action:'prune-runtime',slotId})).rejects.toThrow('tree was not recorded');
 mock.launch.processAbsent=false;
 await expect(projectCommand({...x,action:'prune-runtime',slotId})).rejects.toThrow('absence unconfirmed');
});

it('successful supervised native exit permits reconciliation; killed, foreign and missing exits do not',async()=>{
 const {bindingFile,writeManaged}=await import('@/lib/project-workspace-store');
 const x=base();await projectCommand({...x,action:'create'});const b=(await projectRead(x.villageId,x.projectId))!;
 const slotId='slot-natural-exit';b.slots[slotId]={id:slotId,agentId:'agent-test',generation:'generation-test',name:'test',cwd:'/tmp',contract:'test',contractHash:'test',state:'ready',launchId:'launch-test'};await writeManaged(bindingFile(b.key),b);
 const good={state:'started',projectSlot:slotId,processAbsent:true,processMatches:false,receipt:{tabId:'absent-native',pid:101,startTicks:'11'},stages:{'runtime-intent':{},'spawn-intent':{},spawned:{pid:102,startTicks:'12'},exit:{stage:'exited',exitCode:0,signal:null}}};
 mock.gone=true;mock.launch=structuredClone(good);expect(await projectCommand({...x,action:'prune-runtime',slotId})).toEqual({pruned:true});
 for(const alter of [(v:any)=>delete v.stages.exit,(v:any)=>v.stages.exit.signal='SIGTERM',(v:any)=>v.stages.exit.exitCode=1,(v:any)=>v.projectSlot='other',(v:any)=>delete v.stages.spawned,(v:any)=>v.processAbsent=false]){mock.launch=structuredClone(good);alter(mock.launch);await expect(projectCommand({...x,action:'prune-runtime',slotId})).rejects.toThrow();}
 mock.gone=false;mock.launch={...structuredClone(good),receipt:{...good.receipt,pid:process.pid,startTicks:(await fs.readFile(`/proc/${process.pid}/stat`,'utf8')).split(') ').at(-1)!.split(' ')[19]}};
 await expect(projectCommand({...x,action:'prune-runtime',slotId})).rejects.toThrow();
});
