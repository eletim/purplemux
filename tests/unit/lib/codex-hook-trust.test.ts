import {describe,it,expect} from 'vitest';
import {ownHookTrustEdits} from '@/lib/providers/codex/hook-trust';
const command='/home/example/.purplemux/codex-hook.sh';
const events=['pre_tool_use','permission_request','post_tool_use','session_start','user_prompt_submit','stop'];
const fixture=()=>({data:[{errors:[],hooks:events.map(event=>({key:`/<session-flags>/config.toml:${event}:0:0`,source:'sessionFlags',handlerType:'command',command,matcher:'.*',async:false,isManaged:false,currentHash:'sha256:'+'a'.repeat(64)}))}]});
describe('trust only injected PurpleMux definitions',()=>{
 it('emits scoped trust flags and leaves user hooks alone',()=>{const value=fixture();value.data[0].hooks.push({...value.data[0].hooks[0],key:'user-hook',command:'other'});const args=ownHookTrustEdits(value,command);expect(args).toHaveLength(6);expect(JSON.stringify(args)).not.toContain('user-hook');expect(JSON.stringify(args)).not.toContain('bypass');});
 it.each(['command','source','handlerType','currentHash','key'])('rejects a changed %s',key=>{const value=fixture();Object.assign(value.data[0].hooks[0],{[key]:'different'});expect(()=>ownHookTrustEdits(value,command)).toThrow();});
 it('rejects missing, duplicated and malformed responses',()=>{expect(()=>ownHookTrustEdits(null,command)).toThrow();const value=fixture();value.data[0].hooks.pop();expect(()=>ownHookTrustEdits(value,command)).toThrow();const duplicate=fixture();duplicate.data[0].hooks.push(duplicate.data[0].hooks[0]);expect(()=>ownHookTrustEdits(duplicate,command)).toThrow();});
});
