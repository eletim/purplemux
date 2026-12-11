import {test,expect,vi} from 'vitest';
import fs from 'fs/promises';import os from 'os';import path from 'path';
vi.mock('@/lib/config-store',()=>({getDangerouslySkipPermissions:async()=>false}));
vi.mock('@/lib/launch-profile',()=>({checkLaunchProfileSupport:async()=>{},prepareLaunchProfile:async(profile:unknown,identity:unknown)=>({settingsPath:'/isolated/settings.json',receipt:{profile,sessionId:'profile-session',...identity as object}})}));
import {prepareManagedClaudeLaunch} from '@/lib/codex-initial-launch';
import type {Slot} from '@/lib/project-workspace-store';
test('two Claude generations bind independent contract files, cwd metadata and explicit profiles',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'claude-slot-'));
 try{
 const profile={version:1 as const,provider:'claude' as const,model:'claude-sonnet-4-6',effort:'high' as const};
 const plans=[];
 for(const id of ['a','b']){
  const dir=path.join(root,id);await fs.mkdir(dir);
  const slot:Slot={id,agentId:id,generation:id,provider:'claude',name:id,cwd:'/tmp/'+id,contract:'contract '+id,contractHash:'hash',state:'ready',...(id==='b'?{launchProfile:profile}:{})};
  const plan=await prepareManagedClaudeLaunch(slot,{workspaceId:'ws-test',tabId:'tab-'+id,sessionName:'session-'+id},dir,'operation-'+id);plans.push(plan);
  expect(await fs.readFile(plan.args[plan.args.indexOf('--append-system-prompt-file')+1],'utf8')).toBe(slot.contract);
  expect(plan.args).not.toContain('--dangerously-skip-permissions');
  await expect(prepareManagedClaudeLaunch(slot,{workspaceId:'ws-test',tabId:'tab-'+id,sessionName:'session-'+id},dir,'operation-'+id)).rejects.toThrow();
 }
 expect(plans[0].args).toContain('operation-a');expect(plans[0].args).not.toContain('--model');
 expect(plans[1].args).toContain('profile-session');expect(plans[1].args.slice(-4)).toEqual(['--model',profile.model,'--effort','high']);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
