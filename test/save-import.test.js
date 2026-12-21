const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const start=html.indexOf('function isValidSavedBlockId(');
const end=html.indexOf('\nclass SaveManager',start);
assert.ok(start>=0&&end>start,'saved block validator must exist');
const isValidSavedBlockId=new Function(`${html.slice(start,end)};return isValidSavedBlockId;`)();

const blocks=[];
for(const id of [0,1,49,105,153,336])blocks[id]={id,name:`block ${id}`};
blocks[50]={id:50,item:true,name:'seed'};

test('save import accepts registered legacy and texture-pack blocks',()=>{
 for(const id of [0,1,49,105,153,336])assert.equal(isValidSavedBlockId(id,blocks),true,`block ${id}`);
});

test('save import rejects item IDs, missing IDs, and malformed values',()=>{
 for(const id of [50,51,104,337,-1,1.5,NaN])assert.equal(isValidSavedBlockId(id,blocks),false,String(id));
 blocks[4]={id:5};
 assert.equal(isValidSavedBlockId(4,blocks),false,'registry entry must match its stable ID');
});

test('world snapshots persist crop records alongside block changes',()=>{
 const snapshot=html.slice(html.indexOf(' snapshot(){',html.indexOf('class Game')),html.indexOf('\n explode(',html.indexOf(' snapshot(){',html.indexOf('class Game'))));
 assert.match(snapshot,/crops:this\.world\.crops/);
 assert.match(html,/data\.crops/,'world loading consumes saved crop states');
});
