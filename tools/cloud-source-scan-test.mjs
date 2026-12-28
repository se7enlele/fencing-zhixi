import assert from 'node:assert/strict';
import {scan} from './cloud-source-scan.mjs';
const now=Date.parse('2026-12-28T04:00:00Z');
const event={sportId:7,sportCode:'TEST',sportName:'Example',startDate:'2026-11-02',endDate:'2026-11-03'};
const item={...event,eventCode:'TEST1',openDate:event.startDate,closeDate:event.endDate};
const payload=data=>({code:0,data});
const result={General:[{Scode:'TEST',Ecode:'TEST1',OpenDate:'2026.11.03'}],
  Classment:[{EventRank:1,Fencer:'PRIVATE_PERSON',Licence:'PRIVATE_ID'}]};
let checks=0;
const run=(previous,options={})=>scan({previous,now,delay:0,get:async url=>{
  if(url.endsWith('frontsporteventlist')) return payload([event]);
  if(url.includes('projectlist?')) return payload([item]);
  checks++;
  return structuredClone(result);
},...options});
const first=await run();
assert.equal(first.report.available.length,1);
assert.doesNotMatch(JSON.stringify(first),/PRIVATE|Fencer|Licence|Classment|Example/);
const again=await run(first.state);
assert.equal(again.report.checked,0);
assert.equal(checks,1);
assert.deepEqual(again.report.added,[]);
const bad=await run(first.state,{get:async url=>payload(url.includes('projectlist')?[{...item,sportId:8}]:[event])});
assert.equal(bad.report.errors,1);
assert.deepEqual(bad.state.events[0].items,first.state.events[0].items);
await assert.rejects(run(first.state,{get:async()=>payload([])}));
await assert.rejects(run(first.state,{get:async()=>payload([event,event])}));
await assert.rejects(run(first.state,{get:async()=>payload([{...event,sportCode:'OTHER'}])}));
await assert.rejects(run(first.state,{get:async url=>{
  if(url.includes('projectlist'))throw Object.assign(Error(),{status:429});
  return payload([event]);
}}));
result.General[0].OpenDate=null;
assert.equal((await run()).report.review,1);
result.General[0].OpenDate='2026.11.03';
const multiple=await run(undefined,{get:async url=>{
  if(url.endsWith('frontsporteventlist')) return payload([event,...[1,2,3,4].map(id=>({...event,sportId:id,sportCode:'B'+id}))]);
  if(url.includes('projectlist')) return payload([item]);
  return result;
}});
assert.equal(multiple.report.projectReview.length,4);
assert.equal(multiple.report.checked,1);
assert.equal(multiple.report.issues['Project mismatch'],4);
const outage=await run(undefined,{get:async url=>{
  if(url.endsWith('frontsporteventlist')) return payload([event]);
  if(url.includes('projectlist')) return payload([item]);
  assert.equal(new URL(url).pathname,'/Resource/score/TEST1.js');
  throw Object.assign(Error(),{status:504});
}});
assert.equal(outage.report.issues['HTTP 504'],1);
assert.equal(outage.report.due,1);
assert.equal(outage.report.checked,0);
console.log('Source validation, isolation, refusal handling and incremental checks passed');
