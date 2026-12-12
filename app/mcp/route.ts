import {readJsonBody} from '@/lib/proof/request-security.mjs';
import {getStore,authorizeUpdate} from '@/lib/proof/runtime';
import {tick} from '@/lib/proof/tick';
export const mintTool = {
  name:'investigate_mint',
  description:'Investigate an exact Solana token mint using sampled finalized blocks, exact-mint X search and Grok when available. If wallet access is missing, returns a one-time setup link. Requires an active Pro pass or dev wallet and uses provider quota on a live lookup. Read-only on-chain.',
  inputSchema:{type:'object',properties:{
    mint:{type:'string',description:'Full case-sensitive Solana token mint address.'},
    include_ticker:{type:'boolean',description:'Optionally search the ticker and list possible collisions if the symbol is available.'},
  },required:['mint'],additionalProperties:false},
};

export const dynamic='force-dynamic';
export async function POST(request:Request){let message:any;try{message=await readJsonBody(request,8192);}catch{return Response.json({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}});}
 const id=message.id??null;let result:any;
 if(message.method==='server/discover')result={supportedVersions:['2026-07-28'],capabilities:{tools:{}}};
 else if(message.method==='tools/list')result={tools:[mintTool,{name:'operations_status',description:'Read indexing coverage, latest automation run, evidence tip, and operating configuration.',inputSchema:{type:'object',properties:{},additionalProperties:false}},{name:'index_tick',description:'Run one bounded, idempotent discovery and evidence-indexing cycle. Requires a signed-in session for the configured admin wallet and a same-origin request. An updater token or service identity does not grant access. Does not sign or broadcast financial transactions.',inputSchema:{type:'object',properties:{},additionalProperties:false}}]};
 else if(message.method==='tools/call'){try{if(message.params?.name==='investigate_mint'){const {chatMint}=await import('@/lib/proof/chat-mint');result={content:[{type:'text',text:JSON.stringify(await chatMint(request,message.params?.arguments))}]};}else if(message.params?.name==='operations_status')result={content:[{type:'text',text:JSON.stringify(await getStore().status())}]};else if(message.params?.name==='index_tick'){if(!await authorizeUpdate(request))throw new Error('Sign in with the configured admin wallet to run maintenance.');result={content:[{type:'text',text:JSON.stringify(await tick())}]};}else throw new Error('Unknown tool');}catch(e){result={isError:true,content:[{type:'text',text:e instanceof Error?e.message:'Tool failure'}]};}}
 else return Response.json({jsonrpc:'2.0',id,error:{code:-32601,message:'Method not found'}});
 return Response.json({jsonrpc:'2.0',id,result},{headers:{'Cache-Control':'private, no-store'}});
}
