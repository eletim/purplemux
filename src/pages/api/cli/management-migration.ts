import type {NextApiRequest,NextApiResponse} from 'next';
import {verifyCliToken} from '@/lib/cli-token';
import {migrationPlan,migrationGet,migrationApply} from '@/lib/management-migration';
export default async function handler(req:NextApiRequest,res:NextApiResponse){
 if(!verifyCliToken(req))return res.status(403).json({error:'Forbidden'});
 try{
  if(req.method==='GET')return res.status(200).json(req.query.operationId?await migrationGet(String(req.query.operationId)):await migrationPlan());
  if(req.method==='POST')return res.status(200).json(await migrationApply(req.body));
  return res.status(405).json({error:'GET or POST required'});
 }catch(e){return res.status(409).json({error:String(e)});}
}
