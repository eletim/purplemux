import {test,expect,vi,afterEach} from 'vitest';
import fs from 'fs/promises';import os from 'os';import path from 'path';import {randomUUID} from 'crypto';
vi.mock('@/lib/workspace-store',()=>({getWorkspaceById:async()=>({id:'ws-project',directories:['/tmp']})}));
vi.mock('@/lib/layout-store',()=>({getLayout:async()=>({root:{tabs:[{id:'shell-a',sessionName:'session-a'},{id:'shell-b',sessionName:'session-b'}]}})}));
vi.mock('@/lib/layout-tree',()=>({collectAllTabs:(x:{tabs:unknown[]})=>x.tabs}));
vi.mock('@/lib/runtime-tab-registration',()=>({registerExistingRuntimeTab:async()=>{}}));
vi.mock('@/lib/tmux',()=>({getSessionPanePid:async()=>null}));
import {launchInitialCodex,readInitialLaunch,type InitialLaunch} from '@/lib/codex-initial-launch';
import {bindingFile,writeManaged,managedLock,type Binding,hash} from '@/lib/project-workspace-store';
let home:string;afterEach(async()=>{vi.restoreAllMocks();if(home)await fs.rm(home,{recursive:true,force:true});});
async function fixture(){
 home=await fs.mkdtemp(path.join(os.tmpdir(),'project-launch-test-'));vi.spyOn(os,'homedir').mockReturnValue(home);
 const b:Binding={key:'village-test:project-test',villageId:'village-test',projectId:'project-test',operationId:randomUUID(),name:'project',cwd:'/tmp',workspaceId:'ws-project',state:'ready',slots:{}};
 for(const id of ['a','b'])b.slots[id]={id,agentId:'agent-'+id,generation:'generation-'+id,name:id,cwd:'/tmp/'+id,contract:'contract-'+id,contractHash:hash('contract-'+id),state:'ready',shell:{tabId:'shell-'+id,sessionName:'session-'+id}};
 await writeManaged(bindingFile(b.key),b);
 const request=(id:string)=>{const op=randomUUID();return {operationId:op,runId:op,workspaceId:'ws-project',tabId:'tab-relay-'+op,body:'input-'+id,contractHash:b.slots[id].contractHash,projectSlot:id,owner:{shellTabId:'shell-'+id,shellSessionName:'session-'+id}};};
 return {b,request,root:path.join(home,'.purplemux','initial-codex-launch')};
}
test('concurrent different slots launch once each; a second operation for the same generation cannot launch',async()=>{
 const f=await fixture(),a=f.request('a'),b=f.request('b'),started:string[]=[];
 const start=async(x:InitialLaunch)=>{started.push(x.projectSlot!);await new Promise(r=>setTimeout(r,10));return {workspaceId:x.workspaceId,tabId:x.tabId,sessionName:'native-'+x.projectSlot,pid:99999999,startTicks:'1'};};
 await Promise.all([launchInitialCodex(a,{root:f.root,start}),launchInitialCodex(b,{root:f.root,start})]);expect([...started].sort()).toEqual(['a','b']);
 await launchInitialCodex(a,{root:f.root,start});expect(started).toHaveLength(2);
 await expect(launchInitialCodex(f.request('a'),{root:f.root,start})).rejects.toThrow('without retry');expect(started).toHaveLength(2);
 expect((await readInitialLaunch(a.operationId,f.root)).projectSlot).toBe('a');
});
test('fence and wrong shell/contract refuse before the injected native start',async()=>{
 const f=await fixture(),start=vi.fn();const wrong={...f.request('a'),contractHash:hash('other')};
 await expect(launchInitialCodex(wrong,{root:f.root,start})).rejects.toThrow('without retry');
 await managedLock(f.b.key,async()=>{f.b.state='deleting';await writeManaged(bindingFile(f.b.key),f.b);});
 await expect(launchInitialCodex(f.request('b'),{root:f.root,start})).rejects.toThrow('without retry');expect(start).not.toHaveBeenCalled();
});
