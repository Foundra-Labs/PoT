export const ATLAS_COLORS=['#77d9ce','#c3a3ff','#ffc876','#7db7ff','#f1a2d0','#a8d17e'];
export const ALL_TOKENS = 'all';

export function atlasData(reports, asset='SOL', through=Infinity) {
 const root = reports[0]?.address;
 if (!root) return {root:null,nodes:[],edges:[],transfers:[],groups:[],times:[]};
 const combined = asset === ALL_TOKENS;
 const labels = Object.assign({}, ...reports.map(r=>r.identities||{}));
 const unique = new Map();
 for (const report of reports) {
   for (const t of Array.isArray(report.transfers) ? report.transfers : []) {
     if (!t || t.synthetic === true || !t.asset || (!combined && t.asset !== asset) ||
         !t.source || !t.destination || t.source === t.destination || !Number.isFinite(t.amount) || t.amount <= 0) continue;
     const id = t.id || [t.signature,t.source,t.destination,t.asset,t.amount].join(':');
     if (!unique.has(id)) unique.set(id,t);
   }
 }
 const all = [...unique.values()];
 const times = [...new Set(all.map(t=>Date.parse(t.time)).filter(Number.isFinite))].sort((a,b)=>a-b);
 // Undated receipts belong to the full sample, never an invented replay frame.
 const transfers = through === Infinity ? all : all.filter(t=>Date.parse(t.time)<=through);
 const nodes = new Map(), links = new Map();
 function node(id) {
   if (!nodes.has(id)) nodes.set(id,{id,incoming:0,outgoing:0,volume:0,signatures:new Set(),label:labels[id]||null,root:id===root});
   return nodes.get(id);
 }
 node(root);
 for (const t of transfers) {
   const a = node(t.source), b = node(t.destination);
   // Counts are comparable across mints. Raw amounts remain attached to their receipts.
   const weight = combined ? 1 : t.amount;
   a.outgoing += weight; b.incoming += weight; a.volume += weight; b.volume += weight;
   if (t.signature) { a.signatures.add(t.signature); b.signatures.add(t.signature); }
   const key = t.source+'>'+t.destination;
   const edge = links.get(key) || {id:key,source:t.source,target:t.destination,amount:0,transfers:[],type:'transfer'};
   edge.amount += weight; edge.transfers.push(t); links.set(key,edge);
 }
 for(const r of reports)for(const a of r.associations||[]){if(a.kind!=='Repeated co-signing'||!a.wallet||Number.isFinite(through))continue;const id=[r.address,a.wallet].sort().join('~');if(!links.has(id)){node(r.address);node(a.wallet);links.set(id,{id,source:r.address,target:a.wallet,amount:0,transfers:[],type:'co-signing',signatures:a.signatures||[],count:a.count});}}
 const edges=[...links.values()],adj=new Map([...nodes.keys()].filter(id=>id!==root).map(id=>[id,new Set()]));for(const e of edges.filter(e=>e.type==='transfer'&&e.source!==root&&e.target!==root)){adj.get(e.source)?.add(e.target);adj.get(e.target)?.add(e.source);}const seen=new Set(),groups=[];for(const start of adj.keys()){if(seen.has(start))continue;const queue=[start],members=[];seen.add(start);while(queue.length){const at=queue.pop();members.push(at);for(const next of adj.get(at)||[])if(!seen.has(next)){seen.add(next);queue.push(next);}}if(members.length>1)groups.push({id:groups.length,members,color:ATLAS_COLORS[groups.length%ATLAS_COLORS.length]});}
 const maxVolume=Math.max(1,...[...nodes.values()].map(n=>n.volume));return{root,nodes:[...nodes.values()].map(n=>({...n,count:n.signatures.size,signatures:[...n.signatures],r:18+42*Math.sqrt(n.volume/maxVolume),group:groups.find(g=>g.members.includes(n.id))?.id??null,fundsWallets:new Set(edges.filter(e=>e.source===n.id&&e.type==='transfer').map(e=>e.target)).size})),edges,transfers,groups,times};
}
export function layoutAtlas(data,width=900,height=600,mode='network'){
 const center={x:width/2,y:height/2};const nodes=[...data.nodes].sort((a,b)=>Number(b.root)-Number(a.root)||b.volume-a.volume||a.id.localeCompare(b.id)).slice(0,70).map((n,i)=>{const angle=(i-1)*2.399963;const ring=Math.min(width,height)*(.23+.07*Math.floor((i-1)/10));return{...n,r:width<550?Math.min(42,n.r*.77):n.r,x:n.root?center.x:center.x+Math.cos(angle)*ring,y:n.root?center.y:center.y+Math.sin(angle)*ring};});const lookup=new Map(nodes.map(n=>[n.id,n]));
 for(let turn=0;turn<160;turn++){const force=new Map(nodes.map(n=>[n.id,{x:0,y:0}]));for(let i=0;i<nodes.length;i++)for(let j=i+1;j<nodes.length;j++){const a=nodes[i],b=nodes[j];let dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy)||1,min=a.r+b.r+25;const push=Math.max(0,min-d)*.19+70/(d*d);const fx=dx/d*push,fy=dy/d*push;force.get(a.id).x-=fx;force.get(a.id).y-=fy;force.get(b.id).x+=fx;force.get(b.id).y+=fy;}
 for(const e of data.edges){const a=lookup.get(e.source),b=lookup.get(e.target);if(!a||!b)continue;const dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy)||1;const ideal=a.r+b.r+(mode==='trail'?95:85),pull=(d-ideal)*.012;force.get(a.id).x+=dx/d*pull;force.get(a.id).y+=dy/d*pull;force.get(b.id).x-=dx/d*pull;force.get(b.id).y-=dy/d*pull;}
 for(const n of nodes){if(n.root){n.x=center.x;n.y=center.y;continue;}const f=force.get(n.id);const preferredX=mode==='trail'?(n.outgoing>n.incoming?width*.23:width*.77):center.x;f.x+=(preferredX-n.x)*.006;f.y+=(center.y-n.y)*.003;n.x=Math.max(n.r+14,Math.min(width-n.r-14,n.x+f.x));n.y=Math.max(n.r+38,Math.min(height-n.r-30,n.y+f.y));}}
 return{...data,nodes,edges:data.edges.filter(e=>lookup.has(e.source)&&lookup.has(e.target))};
}
