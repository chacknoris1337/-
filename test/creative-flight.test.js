const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const start=html.indexOf('function isFlightDoubleTap(');
const end=html.indexOf('\n',start);
assert.ok(start>=0&&end>start,'creative double-tap helper must exist');
const isFlightDoubleTap=new Function(`${html.slice(start,end)};return isFlightDoubleTap;`)();

test('creative flight double tap accepts a quick second press and rejects slow, reversed, or first taps',()=>{
 assert.equal(isFlightDoubleTap(100,350),true);
 assert.equal(isFlightDoubleTap(100,420),true);
 assert.equal(isFlightDoubleTap(100,421),false);
 assert.equal(isFlightDoubleTap(0,200),false);
 assert.equal(isFlightDoubleTap(300,200),false);
});

test('keyboard and touchscreen jump handlers both toggle creative flight on a double tap',()=>{
 assert.match(html,/if\(actionKey\('jump',e\.code\)\)player\.jumpTap\(\)/);
 assert.match(html,/this\.touchButton\("jumpBtn",\(\)=>\{\s*game\.player\.jumpTap\(\)/);
 assert.match(html,/if\(!game\.creative\)\{\s*this\.lastJumpTap=0/);
 assert.match(html,/this\.fly\?10/);
 assert.match(html,/\(keyDown\(keys,'jump'\)\?1:0\)-\s*\(crouch\?1:0\)/);
});
