import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import {createHash} from 'crypto';
import {getWorkspaces,withWorkspaceMaintenance} from '@/lib/workspace-store';
import {withLayoutMaintenance,readExistingLayout} from '@/lib/layout-store';
import {collectAllTabs} from '@/lib/layout-tree';
import {getSessionPanePid,killSession} from '@/lib/tmux';
import {managedLock,writeManaged,readManaged} from '@/lib/project-workspace-store';
import {retirements,retirementFile} from '@/lib/management-retirement';
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const valid=(s:unknown):s is string=>typeof s==='string'&&/^[\w-]{8,100}$/.test(s);
const root=()=>path.join(os.homedir(),'.purplemux','management-migrations');
type Attempt={session:string;pid:number|null;start:string|null;status:'pending'|'attempting'|'group-stop-confirmed'|'unconfirmed';error?:string;residualCandidate:boolean};
type Receipt={operationId:string;planHash:string;reason:string;state:'backed-up'|'fenced'|'retired';inventory:Awaited<ReturnType<typeof inventory>>;attempts:Attempt[]};
async function inventory(){const {workspaces}=await getWorkspaces();return Promise.all(workspaces.map(async workspace=>({workspace,layout:await readExistingLayout(workspace.id)})));}
async function start(pid:number|null){if(!pid)return null;try{const s=await fs.readFile(`/proc/${pid}/stat`,'utf8');return s.slice(s.lastIndexOf(')')+2).split(' ')[19];}catch{return null;}}
export async function migrationPlan(){return withWorkspaceMaintenance(()=>withLayoutMaintenance(async()=>{const entries=await inventory();return {planHash:hash(entries),inventory:entries};}));}
export async function migrationGet(operationId:string){if(!valid(operationId))throw Error('Invalid operationId');return readManaged<Receipt>(path.join(root(),operationId+'.json'));}
export async function migrationApply(x:{operationId:string;planHash:string;reason:string}){
 if(!valid(x.operationId)||typeof x.planHash!=='string'||!x.reason?.trim()||Object.keys(x).some(k=>!['operationId','planHash','reason'].includes(k)))throw Error('operationId/planHash/reason required');
 return managedLock('management-migration',async()=>{
  const file=path.join(root(),x.operationId+'.json');let r=await migrationGet(x.operationId);
  if(r&&(r.planHash!==x.planHash||r.reason!==x.reason))throw Error('Operation reused');
  if(r?.state==='retired')return r;
  if(!r){r=await withWorkspaceMaintenance(()=>withLayoutMaintenance(async()=>{
   const entries=await inventory();if(hash(entries)!==x.planHash)throw Error('Inventory changed; inspect a fresh plan');
   const attempts:Attempt[]=[];
   for(const e of entries)for(const tab of e.layout?collectAllTabs(e.layout.root):[]){
    if(!tab.sessionName||attempts.some(a=>a.session===tab.sessionName))continue;
    const pid=await getSessionPanePid(tab.sessionName);attempts.push({session:tab.sessionName,pid,start:await start(pid),status:'pending',residualCandidate:true});
   }
   const receipt:Receipt={...x,state:'backed-up',inventory:entries,attempts};
   // The full management snapshot is durable BEFORE any tombstone or stop attempt.
   await writeManaged(file,receipt);
   const prior=await retirements();await writeManaged(retirementFile(),[...prior,{operationId:receipt.operationId,workspaceIds:entries.map(e=>e.workspace.id),sessions:attempts.map(a=>a.session)}]);
   return receipt;
  }));}
  const receipt=r;
  await withWorkspaceMaintenance(()=>withLayoutMaintenance(async()=>{
   const prior=await retirements();if(!prior.some(v=>v.operationId===receipt.operationId)){if(hash(await inventory())!==receipt.planHash)throw Error('Inventory changed after backup; inspect before fencing');await writeManaged(retirementFile(),[...prior,{operationId:receipt.operationId,workspaceIds:receipt.inventory.map(e=>e.workspace.id),sessions:receipt.attempts.map(a=>a.session)}]);}
  }));
  receipt.state='fenced';await writeManaged(file,receipt);
  for(const a of receipt.attempts){
   if(a.status==='attempting'){a.status='unconfirmed';a.error='Restart during stop; no automatic repeat';await writeManaged(file,receipt);continue;}
   if(a.status!=='pending')continue;
   a.status='attempting';await writeManaged(file,receipt);
   try{
    if(!a.pid||!a.start||await getSessionPanePid(a.session)!==a.pid||await start(a.pid)!==a.start)throw Error('Session owner absent, changed or unverified; no signal sent');
    await killSession(a.session);a.status='group-stop-confirmed';
    // tmux group absence is NOT proof that all detached descendants have exited.
    a.residualCandidate=true;
   }catch(e){a.status='unconfirmed';a.error=String(e);}
   await writeManaged(file,receipt);
  }
  receipt.state='retired';await writeManaged(file,receipt);return receipt;
 });
}
