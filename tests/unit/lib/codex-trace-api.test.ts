import {it,expect,vi} from 'vitest';
const m=vi.hoisted(()=>({allowed:true,update:vi.fn(async()=>true)}));
vi.mock('@/lib/cli-token',()=>({verifyCliToken:()=>m.allowed}));
vi.mock('@/lib/workspace-store',()=>({getWorkspaceById:vi.fn(),deleteWorkspaceIfEmpty:vi.fn(),updateWorkspaceCodexTrace:m.update}));
import handler from '@/pages/api/cli/workspaces/[workspaceId]';
it('authenticated, narrow updates and cleanup; no arbitrary workspace edits',async()=>{
 const res={status:vi.fn().mockReturnThis(),json:vi.fn(),setHeader:vi.fn()};
 const request=(body:unknown)=>({method:'PATCH',query:{workspaceId:'ws-test'},body});
 m.allowed=false;await handler(request({codexTrace:null}) as never,res as never);expect(res.status).toHaveBeenLastCalledWith(403);expect(m.update).not.toHaveBeenCalled();
 m.allowed=true;await handler(request({directories:['/'],codexTrace:null}) as never,res as never);expect(res.status).toHaveBeenLastCalledWith(400);expect(m.update).not.toHaveBeenCalled();
 await handler(request({codexTrace:{port:4318,expiresAt:new Date(Date.now()+60000).toISOString()}}) as never,res as never);expect(res.status).toHaveBeenLastCalledWith(200);expect(m.update).toHaveBeenCalledTimes(1);
 await handler(request({codexTrace:null}) as never,res as never);expect(m.update).toHaveBeenLastCalledWith('ws-test',null);
});
