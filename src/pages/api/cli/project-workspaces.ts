import type {NextApiRequest,NextApiResponse} from 'next';
import {verifyCliToken} from '@/lib/cli-token';
import {projectIdentity} from '@/lib/project-workspace-store';
import {projectCommand,projectRead} from '@/lib/project-workspace';
export default async function handler(req:NextApiRequest,res:NextApiResponse){
 if(!verifyCliToken(req))return res.status(403).json({error:'Forbidden'});
 try{
  if(req.method==='GET')return res.status(200).json(req.query.projectId ? await projectRead(String(req.query.villageId),String(req.query.projectId)) : await projectIdentity());
  if(req.method==='POST')return res.status(200).json(await projectCommand(req.body));
  return res.status(405).json({error:'GET or POST required'});
 }catch(e){return res.status(409).json({error:String(e)});}
}
