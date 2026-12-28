import {it,expect,vi,beforeEach,afterEach} from 'vitest';
import fs from 'fs/promises';import os from 'os';import path from 'path';
const m=vi.hoisted(()=>({stops:[] as string[],fail:false,workspaces:[{id:'ws-old',name:'old',directories:['/retained']}]}));
vi.mock('@/lib/workspace-store',()=>({getWorkspaces:async()=>({workspaces:m.workspaces}),withWorkspaceMaintenance:async(f:()=>unknown)=>f()}));
vi.mock('@/lib/layout-store',()=>({withLayoutMaintenance:async(f:()=>unknown)=>f(),readExistingLayout:async()=>({root:{type:'pane',id:'pane',tabs:[{id:'tab-old',sessionName:'session-old'}]}})}));
vi.mock('@/lib/tmux',()=>({getSessionPanePid:async()=>process.pid,killSession:async(s:string)=>{m.stops.push(s);if(m.fail)throw Error('remote disconnected');}}));
import {migrationPlan,migrationApply,migrationGet} from '@/lib/management-migration';
import {activeWorkspaceIds,assertWorkspaceActive,retiredSession} from '@/lib/management-retirement';
import {writeManaged} from '@/lib/project-workspace-store';
let home:string;
beforeEach(async()=>{home=await fs.mkdtemp(path.join(os.tmpdir(),'pmux-fresh-'));vi.spyOn(os,'homedir').mockReturnValue(home);m.stops=[];m.fail=false;m.workspaces=[{id:'ws-old',name:'old',directories:['/retained']}];});
afterEach(async()=>{vi.restoreAllMocks();await fs.rm(home,{recursive:true,force:true});});
it('failed stop still retires IDs, retains snapshot, refuses old hooks and is idempotent',async()=>{
 m.fail=true;const p=await migrationPlan();const x={operationId:'fresh-operation-01',planHash:p.planHash,reason:'explicit'};
 const r=await migrationApply(x);expect(r.state).toBe('retired');expect(r.attempts[0].status).toBe('unconfirmed');expect(r.inventory[0].workspace.directories).toEqual(['/retained']);
 expect(await migrationApply(x)).toEqual(r);expect(m.stops).toHaveLength(1);expect(await retiredSession('session-old')).toBe(true);
 await expect(assertWorkspaceActive('ws-old')).rejects.toThrow('retired');expect([...(await activeWorkspaceIds(['ws-old','ws-new']))]).toEqual(['ws-new']);
 await expect(migrationApply({...x,reason:'changed'})).rejects.toThrow('reused');expect(await migrationGet(x.operationId)).toEqual(r);
});
it('group stop success does not claim detached process absence',async()=>{
 const p=await migrationPlan();const r=await migrationApply({operationId:'fresh-operation-02',planHash:p.planHash,reason:'explicit'});
 expect(r.attempts[0].status).toBe('group-stop-confirmed');expect(r.attempts[0].residualCandidate).toBe(true);
});
it('changed inventory refuses before stopping',async()=>{
 const p=await migrationPlan();m.workspaces[0].name='changed';await expect(migrationApply({operationId:'fresh-operation-03',planHash:p.planHash,reason:'explicit'})).rejects.toThrow('changed');expect(m.stops).toHaveLength(0);
});
it('ambiguous persisted attempt is not repeated after restart',async()=>{
 const p=await migrationPlan(),x={operationId:'fresh-operation-04',planHash:p.planHash,reason:'explicit'};
 const r=await migrationApply(x);r.state='fenced';r.attempts[0].status='attempting';await writeManaged(path.join(home,'.purplemux','management-migrations',x.operationId+'.json'),r);
 const after=await migrationApply(x);expect(m.stops).toHaveLength(1);expect(after.attempts[0].status).toBe('unconfirmed');expect(after.state).toBe('retired');
});
