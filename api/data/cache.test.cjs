const test=require('node:test'),assert=require('node:assert/strict');
const {createDataCache}=require('./cache');
test('byte budget evicts least recently used data and oversized values are not retained',async()=>{
  const cache=createDataCache({maxItems:3,maxBytes:10});
  const put=(k,size)=>cache.load(k,async()=>({value:k,bytes:size}));
  await put('a',4);await put('b',4);assert.equal((await put('a',4)).cache,'HIT');
  await put('c',4);assert.equal(cache.stats().bytes,8);
  assert.equal((await put('a',4)).cache,'HIT');assert.equal((await put('b',4)).cache,'MISS');
  await put('too-large',11);assert.equal((await put('too-large',11)).cache,'MISS');
  assert.ok(cache.stats().bytes<=10);
});
test('failed concurrent loads are not cached and a retry can succeed',async()=>{
  const cache=createDataCache();let calls=0;
  const fail=()=>{calls++;throw new Error('storage unavailable');};
  const results=await Promise.allSettled([cache.load('same',fail),cache.load('same',fail)]);
  assert.ok(results.every(r=>r.status==='rejected'));assert.equal(calls,1);
  assert.deepEqual(cache.stats(),{items:0,bytes:0,pending:0});
  assert.equal((await cache.load('same',async()=>({value:'complete',bytes:8}))).value,'complete');
});
