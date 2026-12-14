import {it,expect} from 'vitest';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
it('installed entry dispatches read-only Project workspace capability to CLI API',async()=>{
 const home=await fs.mkdtemp(path.join(os.tmpdir(),'pmux-cli-entry-'));
 const server=http.createServer((req,res)=>{expect(req.url).toBe('/api/cli/project-workspaces');res.setHeader('Content-Type','application/json');res.end(JSON.stringify({version:1,endpointId:'fixture',providers:['codex']}));});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 try{await fs.mkdir(path.join(home,'.purplemux'));await fs.writeFile(path.join(home,'.purplemux','port'),String((server.address() as {port:number}).port));await fs.writeFile(path.join(home,'.purplemux','cli-token'),'fixture');
 const r=await promisify(execFile)(process.execPath,['bin/purplemux.js','project-workspace','identity'],{env:{...process.env,HOME:home,NO_UPDATE_NOTIFIER:'1'}});expect(JSON.parse(r.stdout).endpointId).toBe('fixture');
 }finally{await new Promise<void>(r=>server.close(()=>r()));await fs.rm(home,{recursive:true,force:true});}
});
