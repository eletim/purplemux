// Durable ownership, outside layout and native history. No stale-lock takeover.
import type { ILaunchProfile } from '@/lib/launch-profile';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import {createHash, randomUUID} from 'crypto';
export const managedRoot = () => path.join(os.homedir(), '.purplemux', 'managed-projects');
export const hash = (s:string) => createHash('sha256').update(s).digest('hex');
export type Slot = {provider?:'codex'|'claude'; launchProfile?:ILaunchProfile; id:string; agentId:string; generation:string; name:string; cwd:string; contract:string; contractHash:string; launchId?:string; ownedProcesses?:Array<{pid:number;start:string}>; shell?:{tabId:string;sessionName:string;pid?:number;startTicks?:string}; state:'preparing'|'ready'|'unknown'};
export type Binding = {key:string; villageId:string; projectId:string; operationId:string; name:string; cwd:string; state:'creating'|'ready'|'deleting'|'deleted'|'unknown'; workspaceId?:string; bootstrap?:{tabId:string;sessionName:string;pid?:number;startTicks?:string}; slots:Record<string,Slot>; deleteIntent?:boolean; error?:string};
export async function writeManaged(file:string,value:unknown){
 await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
 const temp=file+'.'+randomUUID();const h=await fs.open(temp,'wx',0o600);
 try{await h.writeFile(JSON.stringify(value));await h.sync();}finally{await h.close();}
 await fs.rename(temp,file);const d=await fs.open(path.dirname(file),'r');try{await d.sync();}finally{await d.close();}
}
export async function readManaged<T>(file:string):Promise<T|null>{try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return null;throw e;}}
const queues=(globalThis as typeof globalThis & {__managedProjectQueues?:Map<string,Promise<void>>});
export async function managedLock<T>(key:string,fn:()=>Promise<T>):Promise<T>{
 const q=queues.__managedProjectQueues ||= new Map();const previous=q.get(key)||Promise.resolve();let release!:()=>void;
 const gate=new Promise<void>(r=>release=r);const tail=previous.then(()=>gate);q.set(key,tail);await previous;
 try{
  await fs.mkdir(managedRoot(),{recursive:true,mode:0o700});const file=path.join(managedRoot(),hash(key)+'.lock');
  const h=await fs.open(file,'wx',0o600);try{return await fn();}finally{await h.close();await fs.unlink(file);}
 }finally{release();if(q.get(key)===tail)q.delete(key);}
}
export const bindingFile=(key:string)=>path.join(managedRoot(),hash(key)+'.json');
export async function bindingForWorkspace(ws:string):Promise<Binding|null>{
 for(const file of await fs.readdir(managedRoot()).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return [];throw e;})){
  if(!/^[a-f0-9]{64}\.json$/.test(file))continue;
  const b=await readManaged<Binding>(path.join(managedRoot(),file));if(b?.workspaceId===ws)return b;
 }return null;
}
export async function assertProjectWritable(ws:string){const b=await bindingForWorkspace(ws);if(b&&b.state!=='ready')throw Error('Project workspace is fenced: '+b.state);}
export async function projectIdentity(){
 return managedLock('identity',async()=>{const f=path.join(managedRoot(),'identity.json');let d=await readManaged<{id:string}>(f);if(!d){d={id:randomUUID()};await writeManaged(f,d);}return {version:1,managementMigration:1,endpointId:d.id,providers:['codex','claude'],launchProfiles:['claude']};});
}
