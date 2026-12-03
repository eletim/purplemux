import {it,expect,vi,afterEach} from 'vitest';
import fs from 'fs/promises';
vi.mock('@/lib/platform',()=>({isLinux:true}));
import {getProcessGeneration} from '@/lib/process-utils';
afterEach(()=>vi.restoreAllMocks());
it('reads opaque Linux start ticks even when command contains parentheses; does not round to seconds',async()=>{
 const read=vi.spyOn(fs,'readFile');
 const stat=(ticks:string)=>'77 (claude (worker)) '+['S',...Array(18).fill('0'),ticks,'0'].join(' ');
 read.mockResolvedValue(stat('12345'));expect(await getProcessGeneration(77)).toBe('linux:12345');
 read.mockResolvedValue(stat('12346'));expect(await getProcessGeneration(77)).toBe('linux:12346');
 read.mockResolvedValue('invalid');expect(await getProcessGeneration(77)).toBeNull();
 read.mockRejectedValue(Error('exited'));expect(await getProcessGeneration(77)).toBeNull();
});
