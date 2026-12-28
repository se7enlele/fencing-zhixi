import assert from 'node:assert/strict';
import {mergeHints,parseHints,fetchHints} from './source-hints.mjs';
const now=Date.parse('2026-12-28T10:00:00Z');
const item={id:101,key:'OPEN_M',changed:false,at:now};
const old={version:1,items:[item,{...item,key:'old',at:now-8*86400000}]};
const report={at:new Date(now+1000).toISOString(),available:[{...item,changed:true,Fencer:'PRIVATE',Licence:'REMOVED'}]};
const result=mergeHints(old,report,now+1000);
assert.deepEqual(result.items,[{...item,changed:true,at:now+1000}]);
assert.doesNotMatch(JSON.stringify(result),/PRIVATE|REMOVED|Licence|Fencer/);
for(const unsafe of [{id:0},{key:'../a'},{key:'x/a'},{at:now+3600000},{changed:'true'}])
  assert.throws(()=>parseHints({version:1,items:[{...item,...unsafe}]},now));
assert.deepEqual(await fetchHints(now,async()=>Response.json(old)),[item]);
await assert.rejects(fetchHints(now,async()=>new Response('x'.repeat(131073))));
await assert.rejects(fetchHints(now,async()=>new Response('',{status:404})));
console.log('Public hint filtering, expiry, deduplication and size limits passed');
