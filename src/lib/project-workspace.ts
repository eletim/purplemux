import {assertWorkspaceActive} from '@/lib/management-retirement';
import {parseLaunchProfile} from '@/lib/launch-profile';
import path from 'path';
import fs from 'fs/promises';
import {createWorkspaceRuntime} from '@/lib/workspace-runtime';
import {getWorkspaceById,deleteWorkspaceIfEmpty,renameWorkspace} from '@/lib/workspace-store';
import {getLayout,addTabToPane,renameTabInPane,removeTabFromPane} from '@/lib/layout-store';
import {collectAllTabs,getFirstPaneId,collectPanes} from '@/lib/layout-tree';
import {closeTabRuntime} from '@/lib/tab-runtime';
import {getSessionPanePid} from '@/lib/tmux';
import {readInitialLaunch,verifyInitialContract} from '@/lib/codex-initial-launch';
import {managedLock,bindingFile,readManaged,writeManaged, type Binding,type Slot} from '@/lib/project-workspace-store';
const id=(v:unknown):string=>{if(typeof v!=='string'||! /^[\w-]{8,100}$/.test(v))throw Error('Invalid managed identity');return v;};
const text=(v:unknown):string=>{if(typeof v!=='string'||!v.trim()||v.length>120)throw Error('Invalid name');return v;};
export async function projectRead(villageId:string,projectId:string){const key=id(villageId)+':'+id(projectId);return readManaged<Binding>(bindingFile(key));}
// Known shells are closed only while still an idle shell with no child processes.
async function closeUnusedShell(ws:string,s:{tabId:string;sessionName:string;pid?:number;startTicks?:string}){
 const tabs=collectAllTabs((await getLayout(ws)).root),tab=tabs.find(t=>t.id===s.tabId);if(!tab){if(await getSessionPanePid(s.sessionName)||await processPresent(s.pid,s.startTicks))throw Error('Orphaned shell process remains');return;}
 if(tab.sessionName!==s.sessionName||tab.agentState?.sessionId||tab.panelType&&tab.panelType!=='terminal')throw Error('Shell ownership changed');
 const pid=await getSessionPanePid(s.sessionName);if(!pid)throw Error('Shell process unavailable');
 const identity=await shellIdentity(s.sessionName);if(identity.pid!==s.pid||identity.startTicks!==s.startTicks)throw Error('Shell process generation changed');
 const comm=(await fs.readFile(`/proc/${pid}/comm`,'utf8')).trim();
 if(!['bash','sh','zsh','fish','dash'].includes(comm))throw Error('Shell was repurposed');
 const children=(await fs.readFile(`/proc/${pid}/task/${pid}/children`,'utf8')).trim();if(children)throw Error('Shell has manual child processes');
 await closeTabRuntime({workspaceId:ws,tabId:s.tabId});
 if(await getSessionPanePid(s.sessionName)||await processPresent(s.pid,s.startTicks))throw Error('Shell still present');
}
export async function projectCommand(x:Record<string,unknown>){
 const key=id(x.villageId)+':'+id(x.projectId);
 return managedLock(key,async()=>{
 const file=bindingFile(key);let b=await readManaged<Binding>(file);
 if(x.action==='create'){
  const operationId=id(x.operationId),name=text(x.name),cwd=String(x.cwd);
  if(!path.isAbsolute(cwd)||!(await fs.stat(cwd)).isDirectory())throw Error('Invalid project cwd');
  if(b){if(b.operationId!==operationId||b.cwd!==cwd)throw Error('Project binding already exists');return b;}
  b={key,villageId:String(x.villageId),projectId:String(x.projectId),operationId,name,cwd,state:'creating',slots:{}};await writeManaged(file,b);
  try{const r=await createWorkspaceRuntime({name,directory:cwd});b.workspaceId=r.workspace.id;b.bootstrap={tabId:r.initialTab.tabId,sessionName:collectAllTabs((await getLayout(r.workspace.id)).root).find(t=>t.id===r.initialTab.tabId)!.sessionName};Object.assign(b.bootstrap,await shellIdentity(b.bootstrap.sessionName));b.state='ready';await writeManaged(file,b);}
  catch(e){b.state='unknown';b.error=String(e);await writeManaged(file,b);}return b;
 }
 if(!b?.workspaceId)throw Error('Project binding unavailable; reconcile creation');
 await assertWorkspaceActive(b.workspaceId);
 if(x.action==='prepare'){
  if(b.state!=='ready')throw Error('Project fenced');
  const slotId=id(x.slotId),agentId=id(x.agentId),generation=id(x.generation),name=text(x.name),cwd=String(x.cwd),contract=String(x.contract),contractHash=String(x.contractHash);
  if(!path.isAbsolute(cwd)||!(await fs.stat(cwd)).isDirectory())throw Error('Invalid slot cwd');verifyInitialContract(contract,contractHash);
  if(x.provider!=='codex'&&x.provider!=='claude')throw Error('Managed provider unsupported');
  const provider=x.provider; const launchProfile=x.launchProfile===undefined?undefined:parseLaunchProfile(x.launchProfile);
  if(launchProfile&&provider!=='claude')throw Error('Profile provider mismatch');
  const old=b.slots[slotId];if(old){if(old.agentId!==agentId||old.generation!==generation||old.contract!==contract||old.cwd!==cwd||(old.provider??'codex')!==provider||JSON.stringify(old.launchProfile)!==JSON.stringify(launchProfile))throw Error('Slot identity reused');return old;}
  for(const s of Object.values(b.slots).filter(s=>s.agentId===agentId)){
   if(s.launchId){const r=await readInitialLaunch(s.launchId);if(r.state==='unknown'||r.processMatches||!r.processAbsent)throw Error('Previous generation unresolved or alive');}
   if(collectAllTabs((await getLayout(b.workspaceId)).root).some(t=>t.id===s.shell?.tabId||t.id==='tab-relay-'+s.launchId))throw Error('Previous generation resources remain');
  }
  const s:Slot={provider,...(launchProfile?{launchProfile}:{}),id:slotId,agentId,generation,name,cwd,contract,contractHash,state:'preparing'};b.slots[slotId]=s;await writeManaged(file,b);
  try{const layout=await getLayout(b.workspaceId);const tab=await addTabToPane(b.workspaceId,getFirstPaneId(layout.root),name+' · 起動用端末',cwd,'terminal');if(!tab)throw Error('Shell not created');s.shell={tabId:tab.id,sessionName:tab.sessionName,...await shellIdentity(tab.sessionName)};s.state='ready';await writeManaged(file,b);}catch(e){s.state='unknown';b.error=String(e);await writeManaged(file,b);}return s;
 }
 if(x.action==='rename'){if(b.state!=='ready')throw Error('Project fenced');const name=text(x.name);await renameWorkspace(b.workspaceId,name);b.name=name;await writeManaged(file,b);return b;}
 if(x.action==='rename-slot'){
  if(b.state!=='ready')throw Error('Project fenced');const slot=b.slots[id(x.slotId)];if(!slot||slot.state!=='ready')throw Error('Unknown slot');
  const name=text(x.name),layout=await getLayout(b.workspaceId);
  for(const pane of collectPanes(layout.root))for(const tab of pane.tabs){
   if(tab.id===slot.shell?.tabId)await renameTabInPane(b.workspaceId,pane.id,tab.id,name+' · 起動用端末');
   if(slot.launchId&&tab.id==='tab-relay-'+slot.launchId)await renameTabInPane(b.workspaceId,pane.id,tab.id,name);
  }slot.name=name;await writeManaged(file,b);return slot;
 }
 if(x.action==='fence'){if(b.state==='deleted')return b;if(!await readManaged(file+'.deletion.json'))await writeManaged(file+'.deletion.json',{at:new Date().toISOString(),binding:b});b.state='deleting';await writeManaged(file,b);return b;}
 if(x.action==='prune-runtime'){
  const slot=b.slots[id(x.slotId)];if(!slot?.launchId)throw Error('Unknown runtime');await verifySlotAbsent(slot);
  const r=await readInitialLaunch(slot.launchId);if(!r.receipt)throw Error('Runtime receipt missing');
  const layout=await getLayout(b.workspaceId);const pane=collectPanes(layout.root).find(p=>p.tabs.some(t=>t.id===r.receipt.tabId));
  if(pane)await removeTabFromPane(b.workspaceId,pane.id,r.receipt.tabId,null,{sessionName:r.receipt.sessionName});
  return {pruned:true};
 }
 if(x.action==='record-processes'){
  const s=b.slots[id(x.slotId)];if(!s?.launchId)throw Error('No native launch');
  const r=await readInitialLaunch(s.launchId);const list=x.processes as Array<{pid:number;start:string}>;
  if(!Array.isArray(list)||!list.length||list.length>10000||list.some(p=>!Number.isSafeInteger(p.pid)||p.pid<=0||!/^\d+$/.test(p.start)))throw Error('Invalid process identities');
  if(s.ownedProcesses){if(JSON.stringify(s.ownedProcesses)!==JSON.stringify(list))throw Error('Stop process identities changed');return {recorded:true};}
  if(!r.receipt||!r.processMatches||!list.some(p=>p.pid===r.receipt.pid&&p.start===r.receipt.startTicks))throw Error('Native root ownership changed');
  s.ownedProcesses=list;await writeManaged(file,b);return {recorded:true};
 }
 if(x.action==='release-shell'){
  const s=b.slots[id(x.slotId)];if(!s?.shell)throw Error('Unknown slot');
  if(s.launchId){const r=await readInitialLaunch(s.launchId);if(r.state==='unknown'||r.processMatches||!r.processAbsent)throw Error('Runtime still alive or unknown');}
  await verifySlotAbsent(s);await closeUnusedShell(b.workspaceId,s.shell);return {released:true};
 }
 if(x.action==='delete'){
  if(b.state!=='deleting'&&b.state!=='deleted')throw Error('Deletion fence required');
  if(!await getWorkspaceById(b.workspaceId)){if(!b.deleteIntent&&b.state!=='deleted')throw Error('Workspace disappeared without deletion intent');await verifyNoProcesses(b);b.state='deleted';await writeManaged(file,b);return b;}
  for(const s of Object.values(b.slots)){
   if(s.state!=='ready')throw Error('Unconfirmed slot');
   if(s.launchId){const r=await readInitialLaunch(s.launchId);if(r.state==='unknown'||r.processMatches||!r.processAbsent)throw Error('Unconfirmed or running native process');}
  }
  const allowed=new Set([b.bootstrap?.tabId,...Object.values(b.slots).map(s=>s.shell?.tabId)]);
  if(collectAllTabs((await getLayout(b.workspaceId)).root).some(t=>!allowed.has(t.id)))throw Error('Runtime/manual tabs remain; no workspace deletion');
  for(const s of Object.values(b.slots))if(s.shell)await closeUnusedShell(b.workspaceId,s.shell);
  if(b.bootstrap)await closeUnusedShell(b.workspaceId,b.bootstrap);
  await verifyNoProcesses(b);b.deleteIntent=true;await writeManaged(file,b);const r=await deleteWorkspaceIfEmpty(b.workspaceId,b.key);if(r.status==='not-empty')throw Error('Workspace contains sessions');
  if(await getWorkspaceById(b.workspaceId))throw Error('Workspace deletion unconfirmed');b.state='deleted';await writeManaged(file,b);return b;
 }
 throw Error('Unsupported project operation');
 });
}

async function shellIdentity(session:string){const pid=await getSessionPanePid(session);if(!pid)throw Error('Shell not observed');const stat=await fs.readFile(`/proc/${pid}/stat`,'utf8');return {pid,startTicks:stat.slice(stat.lastIndexOf(')')+2).split(' ')[19]};}

async function processPresent(pid?:number,start?:string){
 if(!pid||!start)throw Error('Process identity missing');
 try{const stat=await fs.readFile(`/proc/${pid}/stat`,'utf8');return stat.slice(stat.lastIndexOf(')')+2).split(' ')[19]===start;}
 catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw e;}
}
async function verifyNoProcesses(b:Binding){
 for(const shell of [b.bootstrap,...Object.values(b.slots).map(s=>s.shell)])if(shell&&(await getSessionPanePid(shell.sessionName)||await processPresent(shell.pid,shell.startTicks)))throw Error('Recorded shell remains');
 for(const slot of Object.values(b.slots))await verifySlotAbsent(slot);
}

async function verifySlotAbsent(slot:Slot){
 if(!slot.launchId)return;
 const r=await readInitialLaunch(slot.launchId);if(!r.processAbsent)throw Error('Native process absence unconfirmed');
 if(r.state==='failed-before-launch')return;
 // An absent launcher cannot later create a child. The runner durably writes
 // spawn-intent before spawning; this only reconciles a never-started model.
 if(r.receipt&&r.processMatches===false&&r.stages?.['runtime-intent']&&!r.stages['spawn-intent']&&!r.stages['spawned'])return;
 // A supervised successful exit is distinct from a vanished/killed launcher.
 // Native close records prove the child exited; still recheck both generations.
 const exit=r.stages?.exit as {stage?:string;exitCode?:number;signal?:string|null}|undefined;
 const spawned=r.stages?.spawned as {pid?:number;startTicks?:string}|undefined;
 if(!slot.ownedProcesses?.length&&r.state==='started'&&r.projectSlot===slot.id&&r.receipt&&r.processMatches===false&&
  exit?.stage==='exited'&&exit.exitCode===0&&exit.signal===null&&spawned?.pid&&spawned.startTicks&&
  !await processPresent(r.receipt.pid,r.receipt.startTicks)&&!await processPresent(spawned.pid,spawned.startTicks))return;
 if(!slot.ownedProcesses?.length)throw Error('Native process tree was not recorded before stop');
 for(const p of slot.ownedProcesses)if(await processPresent(p.pid,p.start))throw Error('Recorded native descendant remains');
}
