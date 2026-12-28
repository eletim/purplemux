import {execFile} from 'child_process';import {createServer} from 'http';import {promisify} from 'util';import path from 'path';import {it,expect} from 'vitest';
it('explicit migration CLI passes plan, receipt and apply unchanged to the local fixture',async()=>{
 const requests:Array<{method:string|undefined,url:string|undefined,body:string}>=[];
 const server=createServer((req,res)=>{let body='';req.on('data',c=>body+=c);req.on('end',()=>{requests.push({method:req.method,url:req.url,body});res.writeHead(200,{'Content-Type':'application/json'});res.end('{"fixture":true}');});});
 await new Promise<void>(r=>server.listen(0,r));const a=server.address();if(!a||typeof a==='string')throw Error('port');
 try{
  const env={...process.env,PMUX_PORT:String(a.port),PMUX_TOKEN:'fixture-token',NO_UPDATE_NOTIFIER:'1'},cli=path.resolve('bin/cli.js');
  for(const args of [['plan'],['get','operation-test'],['apply','{"operationId":"operation-test","planHash":"hash","reason":"fixture"}']])await promisify(execFile)(process.execPath,[cli,'management-migration',...args],{env});
  expect(requests.map(r=>[r.method,r.url])).toEqual([['GET','/api/cli/management-migration'],['GET','/api/cli/management-migration?operationId=operation-test'],['POST','/api/cli/management-migration']]);expect(JSON.parse(requests[2].body).operationId).toBe('operation-test');
 }finally{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});
