import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const base=join(import.meta.dirname,'..');
const output=join(base,'fresh-originals');
const ids=['office-main','office-socials'];
const maps=[];
const refs=new Map();
for(const id of ids){
 const map=JSON.parse(await readFile(join(base,'fresh-export',id,'map.json'),'utf8'));
 const entries=[];
 const add=(object,field,location)=>{
  const href=object?.[field];
  if(typeof href!=='string'||!href)return;
  const url=new URL(href);
  if(url.protocol!=='https:'||url.hostname!=='cdn.gather.town'||url.port||url.username||url.password)
   throw Error('Unexpected media host in exported map.');
  if(!refs.has(href)) refs.set(href,{url,usages:[]});
  refs.get(href).usages.push({map:id,location});
  entries.push({href,object,field});
 };
 add(map,'backgroundImagePath','background');
 add(map,'foregroundImagePath','foreground');
 for(const [key,o] of Object.entries(map.objects??{})){
  add(o,'normal','objects.'+key+'.normal');
  add(o,'highlighted','objects.'+key+'.highlighted');
  add(o.spritesheet,'spritesheetUrl','objects.'+key+'.spritesheet');
  add(o.sound,'src','objects.'+key+'.sound');
 }
 maps.push({id,map,entries});
}
const media=join(output,'media');
await mkdir(media,{recursive:true,mode:0o700});
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
function extension(bytes){
 const head=bytes.subarray(0,16);
 if(head.subarray(0,8).toString('hex')==='89504e470d0a1a0a')return 'png';
 if(head.subarray(0,3).toString('hex')==='ffd8ff')return 'jpg';
 if(/^GIF8[79]a/.test(head.toString('ascii')))return 'gif';
 if(head.toString('ascii',0,4)==='RIFF'&&head.toString('ascii',8,12)==='WEBP')return 'webp';
 if(head.toString('ascii',0,4)==='RIFF'&&head.toString('ascii',8,12)==='WAVE')return 'wav';
 if(head.toString('ascii',0,4)==='OggS')return 'ogg';
 if(head.toString('ascii',0,3)==='ID3'||(head[0]===255&&(head[1]&224)===224))return 'mp3';
 if(head.toString('ascii',4,8)==='ftyp'&&['avif','avis'].includes(head.toString('ascii',8,12)))return 'avif';
 return null;
}
async function download([href,entry]){
 const summary={source:entry.url.origin+entry.url.pathname,usages:entry.usages};
 for(let attempt=0;attempt<2;attempt++){
  try{
   const r=await fetch(href,{signal:AbortSignal.timeout(15000),redirect:'error'});
   if(!r.ok){
    if(attempt===0&&(r.status===429||r.status>=500))continue;
    return {...summary,error:'HTTP '+r.status};
   }
   const declared=r.headers.get('content-length');
   if(declared&&Number(declared)>12000000)return {...summary,error:'Response exceeds 12 MB'};
   const bytes=Buffer.from(await r.arrayBuffer());
   const ext=extension(bytes);
   if(!ext||bytes.length>12000000)return {...summary,error:'Unsupported media signature or oversized response'};
   const sha256=digest(bytes);
   const file=sha256+'.'+ext;
   await writeFile(join(media,file),bytes,{mode:0o600});
   return {...summary,file:'media/'+file,sha256,bytes:bytes.length};
  }catch{
   if(attempt===1)return {...summary,error:'Media request failed'};
  }
 }
}
const queue=[...refs], results=new Map();
let next=0;
await Promise.all(Array.from({length:6},async()=>{
 while(next<queue.length){
  const pair=queue[next++];
  results.set(pair[0],await download(pair));
 }
}));
const manifest=queue.map(([href])=>results.get(href));
for(const {map,id,entries} of maps){
 for(const {href,object,field} of entries)object[field]=results.get(href).file??null;
 for(const o of Object.values(map.objects??{}))delete o.objectPlacerId;
 await writeFile(join(output,id+'.json'),JSON.stringify(map,null,2)+'\n',{mode:0o600});
}
await writeFile(join(output,'media-manifest.json'),JSON.stringify(manifest,null,2)+'\n',{mode:0o600});
console.log(JSON.stringify({references:manifest.length,downloaded:manifest.filter(x=>x.file).length,files:new Set(manifest.map(x=>x.file).filter(Boolean)).size,failed:manifest.filter(x=>x.error).reduce((all,x)=>({...all,[x.error]:(all[x.error]??0)+1}),{})}));
