import {describe,it,expect} from 'vitest';
import {claudeSessionFromProcessArgs} from '@/lib/providers/claude/session-detection';
const id='11111111-1111-4111-8111-111111111111';
describe('current Claude session argv',()=>{
 it('recognizes explicit new sessions and resume in current process argv',()=>{
  for(const args of [`claude --session-id ${id} --settings /tmp/x`,`/opt/claude --settings /tmp/x --session-id=${id}`,`node /opt/claude.js --resume ${id}`])expect(claudeSessionFromProcessArgs(args)).toBe(id);
 });
 it('rejects unrelated processes, shell command text, missing/malformed/conflicting identity',()=>{
  for(const args of [`sh -c claude --session-id ${id}`,`echo claude --resume ${id}`,`claude --session-id bad`,`claude`,`claude --resume ${id} --session-id ${id}`])expect(claudeSessionFromProcessArgs(args)).toBeNull();
 });
});
