import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ISessionInfo } from '@/types/timeline';
import type { IAgentProvider } from '@/lib/providers/types';
const mocks=vi.hoisted(()=>({providers:[] as IAgentProvider[],panePid:vi.fn(async()=>123)}));
vi.mock('@/lib/providers/registry',()=>({listProviders:()=>mocks.providers,getProviderByPanelType:(type:string)=>type==='claude-code'?mocks.providers.find(p=>p.id==='claude')??null:null,getProvider:(id:string)=>mocks.providers.find(p=>p.id===id)??null}));
vi.mock('@/lib/tmux',async(original)=>({...await original<typeof import('@/lib/tmux')>(),getSessionPanePid:mocks.panePid}));
import {detectTerminalAgentSession} from '@/lib/providers/session-scan';
import {getStatusManager} from '@/lib/status-manager';
const provider=(sessionId:string|null,status='running')=>({id:'codex',detectActiveSession:vi.fn(async()=>({status,sessionId,jsonlPath:sessionId?'/current/'+sessionId:null,pid:123,startedAt:1,cwd:'/work'}))} as unknown as IAgentProvider);
afterEach(()=>{mocks.providers=[];getStatusManager().removeTab('terminal-test');});
describe('terminal live identity',()=>{
 it('reads current execution and never chooses saved session or cwd fallback',async()=>{
  mocks.providers=[provider('current')];const x=await detectTerminalAgentSession(123);
  expect(x.info.sessionId).toBe('current');expect(mocks.providers[0].detectActiveSession).toHaveBeenCalledWith(123);
 });
 it('does not invent identity for stopped, ambiguous or session-unknown processes',async()=>{
  mocks.providers=[provider('old','not-running')];expect((await detectTerminalAgentSession(123)).provider).toBeNull();
  mocks.providers=[provider('one'),{...provider('two'),id:'claude'}];expect((await detectTerminalAgentSession(123)).provider).toBeNull();
  mocks.providers=[provider(null)];expect((await detectTerminalAgentSession(123)).info.sessionId).toBeNull();
 });
 it('requires current process/session verification before a terminal hook can apply',async()=>{
  const m=getStatusManager();m.registerTab('terminal-test',{workspaceId:'w',tabName:'terminal',tmuxSession:'tmux-test',panelType:'terminal',cliState:'idle',agentSessionId:null});
  expect(m.applyAgentHookMeta('codex','tmux-test',{sessionId:'old'})).toBeNull();
  mocks.providers=[provider('current')];expect(await m.acceptsTerminalHook('tmux-test','codex','old')).toBe(false);
  expect(await m.acceptsTerminalHook('tmux-test','codex','current')).toBe(true);
  expect(m.applyAgentHookMeta('codex','tmux-test',{sessionId:'current'})).not.toBeNull();
  mocks.providers=[provider(null)];expect(await m.acceptsTerminalHook('tmux-test','codex','current')).toBe(false);
 });
});

it('scan/poll metadata ignores an old saved terminal session and follows current identity',async()=>{
 const readRuntimeSnapshot=vi.fn(async()=>({lastAssistantSnippet:'current',currentAction:null,idle:true,stale:false,reset:false,lastEntryTs:1,staleMs:0,interrupted:false}));
 mocks.providers=[{...provider('current'),readRuntimeSnapshot}];
 const m=getStatusManager() as unknown as {readObservedTab:(pane:unknown,tab:unknown)=>Promise<{sessionId:string|null;jsonlPath:string|null}>};
 const tab={id:'t',sessionName:'tmux',panelType:'terminal',agentState:{providerId:'codex',sessionId:'old',jsonlPath:'/old'}};
 expect(await m.readObservedTab({pid:123},tab)).toMatchObject({sessionId:'current',jsonlPath:'/current/current'});
 expect(readRuntimeSnapshot).toHaveBeenCalledWith('/current/current');
 mocks.providers=[provider(null)];
 expect(await m.readObservedTab({pid:123},tab)).toMatchObject({sessionId:null,jsonlPath:null});
 mocks.providers=[provider('old','not-running')];
 expect(await m.readObservedTab({pid:123},tab)).toMatchObject({sessionId:null,jsonlPath:null});
 expect(readRuntimeSnapshot).toHaveBeenCalledTimes(1);
});

it('Claude startup uses current identity without a transcript and drops stale saved identity',async()=>{
 const current={...provider('fresh'),id:'claude',detectActiveSession:vi.fn(async():Promise<ISessionInfo>=>({status:'running',sessionId:'fresh',jsonlPath:null,pid:123,startedAt:1,cwd:'/work'})),readRuntimeSnapshot:vi.fn()};
 mocks.providers=[current];
 const m=getStatusManager() as unknown as {readObservedTab:(pane:unknown,tab:unknown)=>Promise<unknown>};
 const tab={id:'c',sessionName:'tmux',panelType:'claude-code',claudeSessionId:'old',claudeJsonlPath:'/old'};
 expect(await m.readObservedTab({pid:123},tab)).toMatchObject({sessionId:'fresh',jsonlPath:null,observedIdentity:true});expect(current.readRuntimeSnapshot).not.toHaveBeenCalled();
 current.detectActiveSession.mockResolvedValue({status:'not-running',sessionId:'old',jsonlPath:'/old',pid:123,startedAt:1,cwd:'/work'});
 expect(await m.readObservedTab({pid:123},tab)).toMatchObject({sessionId:null,jsonlPath:null});
});

it('Claude identity read follows the current process across stale hook, null observation and reconnect',async()=>{
 const current={...provider('current'),id:'claude',detectActiveSession:vi.fn(async():Promise<ISessionInfo>=>({status:'running',sessionId:'current',jsonlPath:null,pid:123,startedAt:1,cwd:'/work'})),readRuntimeSnapshot:vi.fn()};
 mocks.providers=[current];
 const manager=getStatusManager();
 manager.registerTab('terminal-test',{workspaceId:'w',tabName:'claude',tmuxSession:'tmux-test',panelType:'claude-code',cliState:'idle',agentSessionId:'current'});
 const reader=manager as unknown as {readObservedTab:(pane:unknown,tab:unknown)=>Promise<unknown>};
 const tab={id:'terminal-test',sessionName:'tmux-test',panelType:'claude-code',claudeSessionId:'stale',claudeJsonlPath:'/stale'};
 // Existing hook metadata is not current-process evidence for the read path.
 manager.applyAgentHookMeta('claude','tmux-test',{sessionId:'stale',jsonlPath:'/stale'});
 expect(await reader.readObservedTab({pid:123},tab)).toMatchObject({sessionId:'current',jsonlPath:null});
 current.detectActiveSession.mockResolvedValue({status:'running',sessionId:null,jsonlPath:null,pid:123,startedAt:1,cwd:'/work'});
 expect(await reader.readObservedTab({pid:123},tab)).toMatchObject({sessionId:null,jsonlPath:null});
 // A new process generation must supply its own identity; the old hook is not a fallback.
 current.detectActiveSession.mockResolvedValue({status:'running',sessionId:'replacement',jsonlPath:null,pid:456,startedAt:2,cwd:'/work'});
 expect(await reader.readObservedTab({pid:456},tab)).toMatchObject({sessionId:'replacement',jsonlPath:null});
 expect(current.detectActiveSession).toHaveBeenLastCalledWith(456);
 expect(current.readRuntimeSnapshot).not.toHaveBeenCalled();
});

it('HTTP reads refresh a hook-created Claude entry without waiting for a background poll',async()=>{
 mocks.providers=[{...provider('fresh'),id:'claude',detectActiveSession:vi.fn(async()=>({status:'running',sessionId:'fresh',jsonlPath:null,pid:123,startedAt:1,cwd:'/work'}))} as unknown as IAgentProvider];
 const m=getStatusManager();m.registerTab('terminal-test',{workspaceId:'w',tabName:'claude',tmuxSession:'tmux-test',panelType:'claude-code',cliState:'idle',agentSessionId:null,lastEvent:{name:'session-start',at:1,seq:1}});
 const tab={id:'terminal-test',sessionName:'tmux-test',panelType:'claude-code'} as import('@/types/terminal').ITab;
 expect(await m.getObservedForClient('w',tab)).toMatchObject({agentSessionId:'fresh',lastEvent:{name:'session-start'}});
 mocks.providers=[{...provider('replacement'),id:'claude',detectActiveSession:vi.fn(async()=>({status:'running',sessionId:'replacement',jsonlPath:null,pid:456,startedAt:2,cwd:'/work'}))} as unknown as IAgentProvider];
 expect(await m.getObservedForClient('w',tab)).toMatchObject({agentSessionId:'replacement',cliState:'unknown',lastEvent:null});
 expect(await m.getObservedForClient('other',tab)).toBeNull();
});
