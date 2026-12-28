// Persistent tombstones: old IDs are never reused or resumed. Files remain evidence.
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
export type Retirement = {operationId:string;workspaceIds:string[];sessions:string[]};
export const retirementFile=()=>path.join(os.homedir(),'.purplemux','management-retirements.json');
export async function retirements():Promise<Retirement[]>{
 try{return JSON.parse(await fs.readFile(retirementFile(),'utf8'));}
 catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return [];throw e;}
}
export async function assertWorkspaceActive(id:string){if((await retirements()).some(r=>r.workspaceIds.includes(id)))throw Error('Workspace management retired; create a new workspace');}
export async function activeWorkspaceIds(ids:string[]){const retired=new Set((await retirements()).flatMap(r=>r.workspaceIds));return new Set(ids.filter(id=>!retired.has(id)));}
export async function retiredSession(session:string){return (await retirements()).some(r=>r.sessions.includes(session));}
