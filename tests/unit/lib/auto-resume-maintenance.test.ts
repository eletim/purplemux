import {it,expect,vi} from 'vitest';
const called=vi.hoisted(()=>vi.fn(()=>{throw Error('must not inspect or start sessions');}));
vi.mock('@/lib/workspace-store',()=>({getWorkspaces:called}));
import {autoResumeOnStartup} from '@/lib/auto-resume';
it('code-only maintenance never resumes or probes old provider sessions',async()=>{
 vi.stubEnv('PURPLEMUX_AUTO_RESUME','false');
 try{await autoResumeOnStartup();expect(called).not.toHaveBeenCalled();}finally{vi.unstubAllEnvs();}
});
