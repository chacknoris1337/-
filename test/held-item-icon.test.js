const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const start=html.indexOf('function itemGeometry(');
const end=html.indexOf('\nclass ItemManager{',start);
assert.ok(start>=0&&end>start,'itemGeometry must be present');

class Geometry{
 constructor(vertices){
  const coords=vertices===4?[[0,0],[1,0],[1,1],[0,1]]:Array.from({length:vertices},(_,i)=>[(i%4===1||i%4===2)?1:0,(i%4>=2)?1:0]);
  this.attributes={uv:{getX:i=>coords[i][0],getY:i=>coords[i][1],setXY(i,x,y){coords[i]=[x,y]}}};
  this.userData={};
  this.vertices=vertices;
 }
}
class PlaneGeometry extends Geometry{constructor(){super(4)}}
class BoxGeometry extends Geometry{constructor(){super(24)}}
const THREE={PlaneGeometry,BoxGeometry};
const FACE_TILE=[0,1,2,3,4,5];
const rects=[];
const game={reg:{get:id=>({item:id===51,plant:false,flat:false})},tex:{uv:(id,face)=>{rects.push([id,face]);return[face*.1,face*.1+.01,face*.1+.05,face*.1+.06]}}};
const itemGeometry=new Function('game','THREE','FACE_TILE',`${html.slice(start,end)};return itemGeometry;`)(game,THREE,FACE_TILE);

test('held block uses the same single face-0 icon projection as the inventory',()=>{
 rects.length=0;
 const geometry=itemGeometry(12,.25,true);
 assert.ok(geometry instanceof PlaneGeometry);
 assert.equal(geometry.userData.flatItem,true);
 assert.deepEqual(rects,[[12,0]],'hand icon must sample the same face tile used by the inventory thumbnail');
 const uv=geometry.attributes.uv;
 assert.equal(uv.getX(0),0);
 assert.equal(uv.getY(0),.01);
 assert.equal(uv.getX(1),.05);
 assert.equal(uv.getY(2),.06);
});

test('item drops keep their existing flat/block geometry by default',()=>{
 rects.length=0;
 const block=itemGeometry(12,.25);
 assert.ok(block instanceof BoxGeometry);
 const item=itemGeometry(51,.25);
 assert.ok(item instanceof PlaneGeometry,'inventory items continue to use flat planes outside the forced block hand projection');
});
