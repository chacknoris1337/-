const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const start=html.indexOf('function leafHasLogSupport(');
const end=html.indexOf('\nclass World{',start);
assert.ok(start>=0&&end>start,'leaf support logic must be present');
const hasSupport=new Function(`${html.slice(start,end)};return leafHasLogSupport;`)();

function makeWorld(logs=[],unloaded=()=>false){
 const keys=new Set(logs.map(([x,y,z])=>`${x},${y},${z}`));
 return{
  loaded:(x,z)=>!unloaded(x,z),
  get:(x,y,z)=>keys.has(`${x},${y},${z}`)?12:0
 };
}

test('leaf support recognizes any nearby trunk and rejects distant trunks',()=>{
 assert.equal(hasSupport(makeWorld([[3,8,0]]),0,8,0),true);
 assert.equal(hasSupport(makeWorld([[5,8,0]]),0,8,0),false);
});

test('leaf decay waits at unloaded chunk edges and resumes once terrain is loaded',()=>{
 const edgeWorld=makeWorld([],x=>x>=3&&x<=4);
 assert.equal(hasSupport(edgeWorld,0,8,0),null);
 assert.equal(hasSupport(makeWorld([]),0,8,0),false);
});
