import assert from 'node:assert/strict';
import {copyFile, mkdir, readFile, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';

const root=join(import.meta.dirname,'..');
const input=join(root,'map-export');
const output=join(root,'rebuilt-local-assets');
const original=join(root,'..','apps','web','public','assets','pixel');
const directions=['north','east','south','west'];
const ids=['office-main','office-socials'];
const localObjects={
 'Art deco armchair':'u-shaped-armchair-black-up.png',
 'Bonsai tree':'sprout.png',
 'Bookshelf [tall] (1x2)':'bookcase-tall-black-down.png',
 'Bookshelf [tall] (2x2)':'bookcase-tall-white-down.png',
 'Boulder (2x2)':'beach-rocks-grey.png',
 'Boulder (3x3)':'beach-rocks-grey.png',
 'Bouquet of lillies':'flower-bed-pink.png',
 'Calling bird':'rubber-ducky-yellow-left.png',
 'Chippendale table (2x2)':'round-table-grey-down.png',
 'Clock (wall)':'wall-clock-minimal-face-black-down.png',
 'Coffee pot':'single-coffee-machine.png',
 'Coffee table (oval)':'simple-coffee-table-black-down.png',
 'Computer monitor':'digital-artist-computer.png',
 'Couch':'mid-century-leather-couch-brown-down.png',
 'Desk with Drawers':'office-desk-white-down.png',
 'Document':'document-single-white-down.png',
 'Fountain (large)':'fountain-stone.png',
 'Garden (raised bed, 3x3)':'flower-bed-pink.png',
 'Garden bench':'park-bench-wood.png',
 'Hosta (large leaf)':'small-potted-hosta-white.png',
 'Hosta (small leaf)':'small-potted-hosta-orange.png',
 'Jugendstil bench':'park-bench-wood.png',
 'Kitchen sink':'kitchen-cabinet-large-grey-down.png',
 'Laptop':'laptop-computer-white-down.png',
 'Large boulder (3x3)':'beach-rocks-grey.png',
 'Lavender':'flower-bed-pink.png',
 'Mod chair':'barcelona-chair-teal-down.png',
 'Mug':'mug-wide-coffee-down.png',
 'Office Chair':'aeron-chair-black-up.png',
 'Park bench (small)':'park-bench-wood.png',
 'Poster':'poster-easel-down.png',
 'Potted Plant (Plumeria)':'fiddle-leaf-fig.png',
 'Potted plant (banana leaf)':'bird-of-paradise-green.png',
 'Potted plant (philodendron)':'philodendron.png',
 'Potted plant (purple heart)':'ceramic-planter-brown.png',
 'Potted plant (small banana leaf)':'bird-of-paradise-green.png',
 'Refrigerator (retro)':'mini-fridge-white-down.png',
 'Rock (1x1)':'beach-rocks-grey.png',
 'Round desk':'oval-desk-white-down.png',
 'Small Table (Square)':'mid-century-side-table-lightcoffee-down.png',
 'Small table (round)':'round-coffee-table-coffee-down.png',
 'Stool':'simple-chair-coffee-down.png',
 'Succulent (aloe vera)':'aloe-vera.png',
 'Succulent (hawthoria)':'sprout.png',
 'Table (2x3)':'simple-table-2x3-white-down.png',
 'Table (3x3)':'simple-table-2x3-white-down.png',
 'Terrarium (floor)':'small-fishtank.png',
 'Water cooler':'water-cooler.png',
 'Whiteboard':'whiteboard.png',
 'Window planter box':'flower-bed-pink.png',
};

async function copy(src,relative){
 const target=join(output,relative);
 await mkdir(dirname(target),{recursive:true,mode:0o700});
 await copyFile(src,target);
}
async function json(relative,data){
 const target=join(output,relative);
 await mkdir(dirname(target),{recursive:true,mode:0o700});
 await writeFile(target,JSON.stringify(data,null,2)+'\n',{mode:0o600});
}
const variants=['cliente-avatar','cliente-avatar-mujer'];
const characters=[];
for(const variant of variants){
 const folder='assets/characters/'+variant;
 const idle={}, seated={}, walk={};
 for(const dir of directions){
  idle[dir]=folder+'/'+dir+'.png';
  seated[dir]=folder+'/sit-'+dir+'.png';
  walk[dir]=Array.from({length:6},(_,i)=>folder+'/walk-'+dir+'-'+i+'.png');
  for(const path of [idle[dir],seated[dir],...walk[dir]]){
   const file=await readFile(join(original,variant,path.split('/').at(-1)));
   assert.equal(file.readUInt32BE(16),92);
   assert.equal(file.readUInt32BE(20),92);
   await copy(join(original,variant,path.split('/').at(-1)),path);
  }
 }
 await copy(join(original,variant,'README.md'),folder+'/SOURCE.md');
 characters.push({id:variant,canvas:[92,92],footAnchor:[46,69],idle,seated,walk});
}
await copy(join(original,'objects','README.md'),'assets/objects/SOURCE.md');
const files=new Set();
const maps=[];
const runtime={};
for(const id of ids){
 const map=JSON.parse(await readFile(join(input,id,'map.json'),'utf8'));
 const inventory=JSON.parse(await readFile(join(input,id,'asset-inventory.json'),'utf8'));
 const props=Object.entries(map.objects).map(([key,o])=>{
  const file=Object.hasOwn(localObjects,o._name)?localObjects[o._name]:null;
  if(file) files.add(file);
  return {key,name:o._name??null,x:o.x,y:o.y,width:o.width,height:o.height,
   offsetX:o.offsetX??0,offsetY:o.offsetY??0,zIndex:o.zIndex??0,orientation:o.orientation??null,
   renderAsset:file?'assets/objects/'+file:null};
 });
 const matched=props.filter(x=>x.renderAsset).length;
 maps.push({id,sourceMap:'source/'+id+'/map.json',referenceInventory:'source/'+id+'/asset-inventory.json',runtimeMap:'maps/'+id+'.json',objects:props.length,matched,unmatched:props.length-matched});
 const {dimensions,collisions,spawns,portals}=map;
 runtime[id]={id,name:map.name,tileSize:32,dimensions,collisions,spawns,portals,objects:props};
 await json('maps/'+id+'.json',runtime[id]);
 await copy(join(input,id,'map.json'),'source/'+id+'/map.json');
 await json('source/'+id+'/asset-inventory.json',inventory);
}
for(const file of [...files].sort()) await copy(join(original,'objects',file),'assets/objects/'+file);
await copy(join(input,'verification.json'),'verification.json');
await json('manifest.json',{space:'helloworld',maps,characters,objectSpriteCount:files.size,characterFrameCount:characters.length*directions.length*8,
 originalGatherMediaIncluded:false,
 provenance:'Original PixelLab artwork from the Open Office project. Object assignments are approximate visual substitutes.'});

const basePreview=await readFile(join(input,'preview.html'),'utf8');
const previewData=Object.fromEntries(Object.values(runtime).map(m=>[m.id,m.objects]));
const preview=basePreview
 .replace('Use the arrow keys or WASD to walk. Blue tiles are portals. Green outlines mark spawn tiles.',
   'Use the arrow keys or WASD to walk. Blue tiles are portals. Yellow outlines mark objects without a local sprite.')
 .replace('<canvas id="view"', '<label>Character <select id="character"><option value="0">Cliente Avatar</option><option value="1">Cliente Avatar (female)</option></select></label><canvas id="view"')
 .replace('let id,x,y;', `let id,x,y;
const placements=${JSON.stringify(previewData)};
const characters=${JSON.stringify(characters)};
const images=new Map();
let avatar=0,direction='south',frame=-1,settle;
function sprite(path){
 if(!images.has(path)){
  const image=new Image();
  images.set(path,image);
  image.addEventListener('load',draw,{once:true});
  image.src=path;
 }
 const image=images.get(path);
 return image.complete&&image.naturalWidth?image:null;
}`)
 .replace(" ctx.fillStyle='#ffd66b';\n ctx.beginPath();ctx.arc(x*cell+5,y*cell+5,4,0,Math.PI*2);ctx.fill();", ` ctx.imageSmoothingEnabled=false;
 const scale=cell/32;
 const position=(o)=>[o.x*cell+o.offsetX*scale,o.y*cell+o.offsetY*scale];
 for(const o of [...placements[id]].sort((a,b)=>a.zIndex-b.zIndex)){
  if(!Number.isFinite(o.x)||!Number.isFinite(o.y))continue;
  const [ox,oy]=position(o), w=(o.width||1)*cell,h=(o.height||1)*cell;
  if(!o.renderAsset){
   ctx.strokeStyle='#e6c977';
   ctx.strokeRect(ox+1,oy+1,Math.max(2,w-2),Math.max(2,h-2));
   continue;
  }
  const image=sprite(o.renderAsset);
  if(!image)continue;
  const factor=Math.min(w/image.naturalWidth,h/image.naturalHeight);
  const dw=image.naturalWidth*factor,dh=image.naturalHeight*factor;
  ctx.drawImage(image,ox+(w-dw)/2,oy+h-dh,dw,dh);
 }
 const character=characters[avatar];
 const player=sprite(frame===-1?character.idle[direction]:character.walk[direction][frame]);
 if(player){
  const [ax,ay]=character.footAnchor;
  ctx.drawImage(player,x*cell+cell/2-ax*scale,y*cell+cell-ay*scale,92*scale,92*scale);
 }`)
 .replace(' x=nx;y=ny;draw();', ` x=nx;y=ny;
 direction=step[0]===1?'east':step[0]===-1?'west':step[1]===1?'south':'north';
 frame=(frame+1)%6;
 clearTimeout(settle);
 settle=setTimeout(()=>{frame=-1;draw();},160);
 draw();`)
 .replace("openMap('office-main');", "document.querySelector('#character').addEventListener('change',event=>{avatar=Number(event.target.value);draw();});\nopenMap('office-main');");
assert.ok(preview.includes('ctx.drawImage(player')&&preview.includes('const placements='));
await writeFile(join(output,'preview.html'),preview,{mode:0o600});
await writeFile(join(output,'README.md'),`# helloworld local map and assets

Open preview.html from the extracted folder. It renders local object substitutes and
both local characters. Use the keyboard to move and the blue portals to change maps.
The background displays the exported collision grid. Yellow outlines mark placements
without a local object sprite. Interactive Gather objects retain their placement in
the source export.

manifest.json indexes the portable map JSON, PNG sprite paths, directional character
frames and feet anchors. PNGs are from the Open Office project's original PixelLab
exports. Their source notes are included. The original Gather references in source/
are provided for review of the source export. The runtime files and preview use
local paths. Original Gather backgrounds, objects and character art were excluded
because reuse permission was unverified.

The collision grid uses row-major bytes, base64-encoded in the map JSON.
Zero is walkable and one is blocked. Coordinates and sizes are in Gather tiles
and offsets are in source pixels. Object replacements are approximate.
`,{mode:0o600});
