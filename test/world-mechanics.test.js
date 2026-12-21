const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const start=html.indexOf('const LEAF_BLOCK_IDS=');
const end=html.indexOf('\nclass World{',start);
assert.ok(start>=0&&end>start,'world mechanic helpers must be present');
const helperGame={reg:{get:id=>({solid:id===1||id===46,liquid:id===10,plant:id===47})},lighting:{daylight:1}};
const {hasSupport,advanceCrop,canPlant,canPlantCactus,cactusTouch,treeForSapling,isLeafBlock,initialCropState,normalizeCropStates,registerGeneratedCrops,isMushroomBlock,skyAccess:hasSkyAccess}=new Function('clamp','game',`${html.slice(start,end)};return{hasSupport:leafHasLogSupport,advanceCrop:advanceWheatCrop,canPlant:canPlacePlant,canPlantCactus:canPlaceCactus,cactusTouch:touchingCactus,treeForSapling,isLeafBlock,initialCropState,normalizeCropStates,registerGeneratedCrops,isMushroomBlock,skyAccess:hasSkyAccess};`)((x,a,b)=>Math.min(b,Math.max(a,x)),helperGame);

const runtime={reg:{get:id=>({lightOpacity:[1,2,3,46].includes(id)?15:0,transparent:id===0})},lighting:{daylight:1}};
const World=new Function('game','clamp','posKey','V',`${html.slice(html.indexOf('const LEAF_BLOCK_IDS='),html.indexOf('function planSlotAdd('))};return World;`)(runtime,(x,a,b)=>Math.min(b,Math.max(a,x)),(x,y,z)=>`${x},${y},${z}`,(x,y,z)=>({x,y,z}));

function makeWorld(logs=[],unloaded=()=>false){
 const keys=new Set(logs.map(([x,y,z])=>`${x},${y},${z}`));
 return{
  loaded:(x,z)=>!unloaded(x,z),
  get:(x,y,z)=>keys.has(`${x},${y},${z}`)?12:0
 };
}

test('generated mushroom crops acquire persisted state without overwriting saved progress',()=>{
 const data=new Uint16Array(16*16*128);data[(2)+(3<<4)+(6<<8)]=37;data[4+(3<<4)+(6<<8)]=229;
 const world={crops:{'36,6,-13':{type:'mushroom',stage:0,nextAt:999}},isCropBlock:id=>id===37||id===229};
 registerGeneratedCrops(world,{data},2,-1,10);
 assert.equal(world.crops['34,6,-13'].type,'mushroom');
 assert.ok(world.crops['34,6,-13'].nextAt>=30&&world.crops['34,6,-13'].nextAt<=45);
 assert.deepEqual(world.crops['36,6,-13'],{type:'mushroom',stage:0,nextAt:999});
});

test('crop state migration preserves legacy wheat timestamps and sanitizes versioned crop records',()=>{
 const migrated=normalizeCropStates({'1,5,2':125,'2,6,3':{type:'carrot',stage:2,nextAt:77},'3,7,3':{stage:1,nextAt:88},'bad':{type:'wheat',nextAt:1},'3,0,1':{type:'wheat',stage:0,nextAt:5},'4,7,1':{type:'unknown',nextAt:2}});
 assert.deepEqual(migrated,{'1,5,2':125,'2,6,3':{type:'carrot',stage:2,nextAt:77},'3,7,3':{type:'legacy',stage:1,nextAt:88}});
 assert.deepEqual(initialCropState(248,10,()=>0),{type:'sapling',stage:0,nextAt:30});
 assert.equal(initialCropState(0,10),null);
 assert.deepEqual(initialCropState(205,10,()=>0),{type:'carrot',stage:1,nextAt:30});
 assert.equal(initialCropState(206,10),null,'ripe generated carrots do not regress');
 assert.equal(initialCropState(209,10),null,'ripe generated cocoa does not regress');
});

test('leaf support recognizes any nearby trunk and rejects distant trunks',()=>{
 assert.equal(hasSupport(makeWorld([[3,8,0]]),0,8,0),true);
 assert.equal(hasSupport(makeWorld([[5,8,0]]),0,8,0),false);
});

test('leaf decay waits at unloaded chunk edges and resumes once terrain is loaded',()=>{
 const edgeWorld=makeWorld([],x=>x>=3&&x<=4);
 assert.equal(hasSupport(edgeWorld,0,8,0),null);
 assert.equal(hasSupport(makeWorld([]),0,8,0),false);
});

test('queued world updates are retained until their target chunk is loaded',()=>{
 const world=Object.create(World.prototype);let reads=0;const deferred=[];
 Object.assign(world,{timer:0,updates:[{x:16,y:8,z:0,level:2,k:'16,8,0'}],pending:new Set(['16,8,0']),loaded:()=>false,get(){reads++;return 15},schedule(...args){deferred.push(args)},crops:{}});
 world.update(.23);
 assert.equal(reads,0,'unloaded chunk must not be read as air');
 assert.deepEqual(deferred,[[16,8,0,2]]);
});

test('vertical solid cover blocks sky light while air columns stay open',()=>{
 assert.equal(hasSkyAccess({get:(x,y,z)=>y===12?1:0},0,5,0),false);
 assert.equal(hasSkyAccess({get:()=>0},0,5,0),true);
});

test('mushrooms require soil and shade and are tracked for daytime removal',()=>{
 const world={get:(x,y,z)=>y===4?2:0};helperGame.lighting.daylight=.2;
 assert.equal(canPlant(world,37,0,5,0),true);
 helperGame.lighting.daylight=.8;
 assert.equal(canPlant(world,229,0,5,0),false);
 assert.equal(isMushroomBlock(37),true);
 assert.equal(isMushroomBlock(35),false);
 runtime.elapsed=100;runtime.creative=false;runtime.lighting={daylight:.8};const drops=[];runtime.items={drop:item=>drops.push(item)};
 const blocks=new Map([['0,4,0',2],['0,5,0',37]]);const tracked=Object.create(World.prototype);
 Object.assign(tracked,{wheatStages:[],timer:0,updates:[],pending:new Set(),crops:{'0,5,0':{type:'mushroom',nextAt:1}},loaded:()=>true,get:(x,y,z)=>blocks.get(`${x},${y},${z}`)||0,set(x,y,z,id){blocks.set(`${x},${y},${z}`,id);return true}});
 tracked.update(.23);assert.equal(tracked.get(0,5,0),0);assert.deepEqual(drops,[{id:37,n:1}]);
});

test('unsupported decorative plants are removed and return their registered drop',()=>{
 const dropped=[];runtime.reg={get:id=>id===35?{plant:true,drops:[{id:35,count:1,chance:1}]}:{plant:false,solid:false}};runtime.items={drop:item=>dropped.push(item)};
 const world=Object.create(World.prototype);let block=35;
 Object.assign(world,{wheatStages:[],timer:0,updates:[{x:0,y:5,z:0,level:0,k:'0,5,0'}],pending:new Set(['0,5,0']),crops:{},loaded:()=>true,get:(x,y,z)=>y===5?block:0,set(x,y,z,id){block=id;return true},schedule(){}});
 world.update(.23);
 assert.equal(block,0);
 assert.deepEqual(dropped,[{id:35,n:1}]);
});

test('cactus requires sand with clear sides and inflicts contact damage',()=>{
 const cactusSite={get:(x,y,z)=>y===4?5:0};
 assert.equal(canPlantCactus(cactusSite,0,5,0),true);
 assert.equal(canPlantCactus({...cactusSite,get:(x,y,z)=>x===1&&y===5?1:y===4?5:0},0,5,0),false);
 assert.equal(cactusTouch({get:(x,y,z)=>x===0&&y===1&&z===0?34:0},{x:.5,y:0,z:.5},1.8),true);
 assert.equal(cactusTouch({get:()=>0},{x:.5,y:0,z:.5},1.8),false);
});

test('plant placement requires valid support and wheat specifically requires farmland',()=>{
 const world={get:(x,y,z)=>y===4?46:0};
 assert.equal(canPlant(world,47,0,5,0),true);
 assert.equal(canPlant({...world,get:()=>1},47,0,5,0),false);
 assert.equal(canPlant({...world,get:()=>1},201,0,5,0),true);
 assert.equal(canPlant({...world,get:()=>10},201,0,5,0),false);
 assert.equal(canPlant({...world,get:()=>2},257,0,5,0),true);
 assert.equal(canPlant({...world,get:()=>3},257,0,5,0),false,'saplings require grass or dirt');
 const caneWorld={get:(x,y,z)=>x===1&&y===4&&z===0?10:y===4?2:0};
 assert.equal(canPlant(caneWorld,245,0,5,0),true,'cane requires adjacent water at soil level');
 assert.equal(canPlant({...caneWorld,get:()=>2},245,0,5,0),false);
 const tallCane={get:(x,y,z)=>y>=3&&y<=5?245:y===2?2:x===1&&y===2?10:0};
 assert.equal(canPlant(tallCane,245,0,6,0),false,'manual placement also respects the three-block cap');
});

test('wheat advances through every registered texture stage and then becomes harvestable',()=>{
 const stages=[201,202,203,204,205,206,207,208];let state={stage:0,nextAt:10},block=47;
 assert.equal(advanceCrop(block,state,stages,9,true),null,'must wait for its growth deadline');
 for(let i=0;i<stages.length;i++){
  const next=advanceCrop(block,state,stages,10+i*30,true,()=>30);
  assert.equal(next.blockId,stages[i]);
  assert.equal(next.state.stage,i+1);
  block=next.blockId;state=next.state;
  state.nextAt=10+(i+1)*30;
 }
 const ripe=advanceCrop(block,state,stages,300,true,()=>30);
 assert.deepEqual(ripe,{blockId:48,state:null});
});

test('previous untyped staged-crop saves are inferred from the existing carrot block ID',()=>{
 runtime.elapsed=50;runtime.lighting={daylight:1};
 const blocks=new Map([['0,4,0',46],['1,4,0',10],['0,5,0',204]]);
 const world=Object.create(World.prototype);Object.assign(world,{wheatStages:[],timer:0,updates:[],pending:new Set(),crops:{'0,5,0':{type:'legacy',stage:1,nextAt:4}},loaded:()=>true,get:(x,y,z)=>blocks.get(`${x},${y},${z}`)||0,set(x,y,z,id){blocks.set(`${x},${y},${z}`,id);return true}});
 world.update(.23);
 assert.equal(world.get(0,5,0),205);
 assert.equal(world.crops['0,5,0'].type,'carrot');
});

test('saplings grow into species-mapped trunk and leaf structures when soil, light, and room are valid',()=>{
 runtime.elapsed=80;runtime.lighting={daylight:1};
 const blocks=new Map([['0,4,0',2],['0,5,0',257]]);
 const world=Object.create(World.prototype);Object.assign(world,{wheatStages:[],timer:0,updates:[],pending:new Set(),crops:{'0,5,0':{type:'sapling',nextAt:3}},loaded:()=>true,get:(x,y,z)=>blocks.get(`${x},${y},${z}`)||0,set(x,y,z,id){const key=`${x},${y},${z}`;if(id)blocks.set(key,id);else blocks.delete(key);return true}});
 world.update(.23);
 assert.equal(world.get(0,5,0),12,'oak sapling maps to the existing oak trunk ID');
 assert.equal(world.get(1,8,0),15,'generated canopy uses the decay-aware oak leaves');
 assert.equal(treeForSapling(248).log,154,'jungle sapling preserves its texture-pack log ID');
});

test('sapling growth waits safely in shade instead of consuming the sapling',()=>{
 runtime.elapsed=80;runtime.lighting={daylight:.1};
 const blocks=new Map([['0,4,0',2],['0,5,0',257]]),state={type:'sapling',nextAt:3};
 const world=Object.create(World.prototype);Object.assign(world,{wheatStages:[],timer:0,updates:[],pending:new Set(),crops:{'0,5,0':state},loaded:()=>true,get:(x,y,z)=>blocks.get(`${x},${y},${z}`)||0,set(){throw new Error('shade must not trigger tree placement')}});
 world.update(.23);
 assert.equal(world.get(0,5,0),257);
 assert.equal(world.crops['0,5,0'].nextAt,92);
});

test('sugar cane advances vertically up to three blocks beside water',()=>{
 runtime.elapsed=50;runtime.creative=false;runtime.items={drop(){}};
 const blocks=new Map([['0,4,0',2],['1,4,0',10],['0,5,0',245]]);
 const world=Object.create(World.prototype);Object.assign(world,{wheatStages:[],timer:0,updates:[],pending:new Set(),crops:{'0,5,0':{type:'cane',stage:0,nextAt:5}},loaded:()=>true,get:(x,y,z)=>blocks.get(`${x},${y},${z}`)||0,set(x,y,z,id){blocks.set(`${x},${y},${z}`,id);if(id===245)this.crops[`${x},${y},${z}`]={type:'cane',stage:0,nextAt:runtime.elapsed+20};return true}});
 world.update(.23);
 assert.equal(world.get(0,6,0),245);
});

test('cocoa placement attaches only to a trunk face and grows through both registered art stages',()=>{
 const supports={get:(x,y,z)=>x===0&&y===8&&z===0?12:0};
 assert.equal(canPlant(supports,208,1,8,0,[1,0,0]),true);
 assert.equal(canPlant(supports,208,1,8,0,[0,1,0]),false);
 const next=advanceCrop(208,{type:'cocoa',stage:1,nextAt:4},[208,209],4,true,()=>15,209);
 assert.deepEqual(next,{blockId:209,state:{type:'cocoa',stage:2,nextAt:19}});
});

test('carrot crop uses its three registered stages and remains harvestable at the final stage',()=>{
 const stages=[204,205,206];let current=204,state={type:'carrot',stage:1,nextAt:5};
 const next=advanceCrop(current,state,stages,5,true,()=>20,206);
 assert.deepEqual(next,{blockId:205,state:{type:'carrot',stage:2,nextAt:25}});
 const ripe=advanceCrop(206,{type:'carrot',stage:3,nextAt:30},stages,30,true,()=>20,206);
 assert.deepEqual(ripe,{blockId:206,state:null});
});

test('dry or dark farmland postpones growth without advancing or losing the crop',()=>{
 const state={stage:3,nextAt:5};
 const next=advanceCrop(204,state,[201,202,203,204,205,206,207,208],5,false,()=>25);
 assert.equal(next.blockId,204);
 assert.deepEqual(next.state,{stage:3,nextAt:17});
});
