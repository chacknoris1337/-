const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const start=html.indexOf('const LEAF_BLOCK_IDS=');
const end=html.indexOf('\nclass World{',start);
const {registerGeneratedCrops}=new Function('clamp','game',`${html.slice(start,end)};return{registerGeneratedCrops};`)((x,a,b)=>Math.min(b,Math.max(a,x)),{reg:{get:()=>({})}});

test('generated carrot stage is preserved and mature crops are not scheduled to regress',()=>{
 const data=new Uint16Array(16*16*128);
 const at=(x,y,z)=>x+(z<<4)+(y<<8);
 data[at(1,5,2)]=205;
 data[at(3,5,2)]=206;
 data[at(5,5,2)]=209;
 const world={crops:{},isCropBlock:id=>[205,206,209].includes(id)};
 registerGeneratedCrops(world,{data},0,0,10);
 assert.equal(world.crops['1,5,2'].type,'carrot');
 assert.equal(world.crops['1,5,2'].stage,1);
 assert.ok(world.crops['1,5,2'].nextAt>=30&&world.crops['1,5,2'].nextAt<=45);
 assert.equal(Object.hasOwn(world.crops,'3,5,2'),false);
 assert.equal(Object.hasOwn(world.crops,'5,5,2'),false);
});
