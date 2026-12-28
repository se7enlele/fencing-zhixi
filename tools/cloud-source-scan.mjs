import {readFileSync,writeFileSync,existsSync,mkdirSync,renameSync,appendFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {createHash} from 'node:crypto';

const proxy='https://fencing-proxy.aixindiandian.workers.dev/fencingapi/competition/';
// Use the application's public feed for discovery only. Local imports still
// require a separate origin download and identity checks.
const scores=new URL('/Resource/score/',proxy).href;
const code=x=>typeof x==='string' && /^[A-Za-z0-9_-]{1,96}$/.test(x);
const date=x=>typeof x==='string' && /^\d{4}-\d\d-\d\d$/.test(x) &&
  Number.isFinite(Date.parse(x)) && new Date(x).toISOString().startsWith(x);
const hash=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
const stamp=x=>Number.isSafeInteger(x) && x>=0 ? x : 0;
const day=86400000;

async function request(url) {
  for(let attempt=0;attempt<2;attempt++) {
    const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(url===proxy+'frontsporteventlist'?50000:16000),
      headers:{'User-Agent':'FencingAI-DataSync/1.0'}});
    if(!response.ok) {
      await response.body?.cancel();
      if(response.status===504 && !attempt){await sleep(2500);continue;}
      if(response.status===404 && url.startsWith(scores)) return null;
      throw Object.assign(Error('HTTP '+response.status),{status:response.status});
    }
    let size=0;
    const parts=[];
    for await(const chunk of response.body) {
      size+=chunk.byteLength;
      if(size>12*1024*1024) throw Error('Oversized response');
      parts.push(chunk);
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8').replace(/^\uFEFF/,''));
  }
}

function rows(payload) {
  if(payload?.code!==0 || !Array.isArray(payload.data) || payload.error || payload.success===false)
    throw Error('Invalid response');
  return payload.data;
}
function validateCatalogue(payload) {
  const ids=new Set(),codes=new Set();
  const result=rows(payload).map(e=>{
    const id=e.sportId,key=e.sportCode,start=e.startDate?.slice(0,10),end=e.endDate?.slice(0,10);
    if(!Number.isSafeInteger(id)||id<1||!code(key)||!date(start)||!date(end)||start>end||
       ids.has(id)||codes.has(key)||typeof e.sportName!=='string'||!e.sportName.trim()) throw Error('Bad catalogue');
    ids.add(id);codes.add(key);
    return {id,key,start,end,identity:hash([key,e.sportName,start,end])};
  });
  if(!result.length) throw Error('Empty catalogue');
  return result;
}

export async function scan({previous={},get=request,now=Date.now(),delay=800,projectLimit=8,scoreLimit=24}={}) {
  const events=validateCatalogue(await get(proxy+'frontsporteventlist'));
  const old=new Map((previous.events||[]).map(e=>[e.id,e]));
  const byKey=new Map((previous.events||[]).map(e=>[e.key,e.id]));
  if(events.length<old.size*0.95) throw Error('Catalogue shrank unexpectedly');
  const report={at:new Date(now).toISOString(),events:events.length,added:[],changed:[],removed:[],
    lists:0,empty:0,checked:0,missing:0,available:[],review:0,errors:0,projectReview:[],issues:{}};
  const today=new Date(now+8*3600000).toISOString().slice(0,10);
  const candidates=[];
  for(const e of events) {
    const prior=old.get(e.id);
    if((prior && prior.key!==e.key)||(byKey.has(e.key)&&byKey.get(e.key)!==e.id)) throw Error('Reassigned identifier');
    if(!prior) report.added.push(e.id);
    if(prior && prior.identity!==e.identity) report.changed.push(e.id);
    e.checked=prior?.identity===e.identity?stamp(prior.checked):0;
    if(e.end<today && now-Date.parse(e.end)<=1095*day) candidates.push(e);
  }
  report.removed=[...old.keys()].filter(id=>Number.isSafeInteger(id)&&!events.some(e=>e.id===id));
  const failed=err=>{
    if([401,403,429].includes(err.status)) throw Error('Source declined requests');
    const kind=err.status?'HTTP '+err.status:
      err.name==='TimeoutError'?'timeout':err.name==='SyntaxError'?'invalid JSON':
      ['Project mismatch','Project removed','Invalid response'].includes(err.message)?err.message:'transport';
    report.issues[kind]=(report.issues[kind]||0)+1;
    report.errors++;
  };
  const queue=[];
  const recent=candidates.filter(e=>now-Date.parse(e.end)<=90*day);
  const older=candidates.filter(e=>now-Date.parse(e.end)>90*day);
  const sort=(a,b)=>a.checked-b.checked||b.end.localeCompare(a.end)||a.id-b.id;
  recent.sort(sort);older.sort(sort);
  const half=Math.ceil(projectLimit/2);
  const selected=[...recent.slice(0,half),...older,...recent.slice(half)].slice(0,projectLimit);
  const selectedIds=new Set(selected.map(e=>e.id));
  for(const e of candidates) {
    const prior=old.get(e.id);
    const known=new Map((prior?.identity===e.identity ? prior.items||[]:[]).filter(x=>code(x.key))
      .map(x=>[x.key,{key:x.key,checked:stamp(x.checked),digest:/^[a-f0-9]{64}$/.test(x.digest)?x.digest:null}]));
    e.items=[...known.values()];
    if(!selectedIds.has(e.id)) continue;
    await sleep(delay);
    try {
      const list=rows(await get(proxy+'projectlist?sportId='+e.id));
      e.checked=now;
      if(!list.length){report.empty++;continue;}
      const keys=new Set();
      for(const x of list) {
        const a=x.openDate?.slice(0,10),b=x.closeDate?.slice(0,10);
        if(x.sportId!==e.id||x.sportCode!==e.key||!code(x.eventCode)||keys.has(x.eventCode)||
           !date(a)||!date(b)||a<e.start||b>e.end||a>b) throw Error('Project mismatch');
        keys.add(x.eventCode);
      }
      if([...known.keys()].some(k=>!keys.has(k))) throw Error('Project removed');
      e.items=[...keys].map(key=>known.get(key)||{key,checked:0,digest:null});
      report.lists++;
      const due=e.items.filter(x=>!x.checked||now-x.checked>=(x.digest?30:1)*day)
        .sort((a,b)=>a.checked-b.checked||a.key.localeCompare(b.key));
      due.forEach((item,round)=>queue.push({e,item,round}));
    } catch(err) {
      failed(err);
      e.checked=now;
      report.projectReview.push(e.id);
    }
  }
  const listErrors=report.errors;
  for(const {e,item} of queue.sort((a,b)=>a.round-b.round).slice(0,scoreLimit)) {
    if(report.errors-listErrors>=4) break;
    await sleep(delay);
    try {
      const result=await get(scores+item.key+'.js');
      report.checked++;
      item.checked=now;
      if(result===null){report.missing++;continue;}
      const g=result?.General?.[0],d=g?.OpenDate?.slice(0,10).replaceAll('.','-');
      if(g?.Ecode!==item.key||g.Scode!==e.key||!date(d)||d<e.start||d>e.end||
        !Array.isArray(result.Classment)||!result.Classment.some(r=>Number(r.EventRank)>0)) {
        report.review++;continue;
      }
      const digest=hash(result);
      if(digest!==item.digest) report.available.push({id:e.id,key:item.key,changed:!!item.digest});
      item.digest=digest;
    } catch(err) {failed(err);}
  }
  report.due=queue.length;
  return {state:{events},report};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const dir=resolve(process.argv[2]||'.analysis/cloud-source');
  mkdirSync(dir,{recursive:true});
  const file=join(dir,'state.json');
  try {
    const previous=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{};
    const {state,report}=await scan({previous});
    writeFileSync(join(dir,'report.json'),JSON.stringify(report,null,2));
    writeFileSync(file+'.tmp',JSON.stringify(state));
    renameSync(file+'.tmp',file);
    console.log('Events',report.events,'project lists',report.lists,'result checks',report.checked,
      'new or changed',report.available.length,'errors',report.errors);
    console.log('Empty lists',report.empty,'needs review',report.review,'issues',JSON.stringify(report.issues));
    if(process.env.GITHUB_STEP_SUMMARY) {
      const lines=['## Public source checks',report.events+' events · '+report.lists+' valid project lists · '+report.checked+' score files checked',
        report.available.length+' new or changed files · '+report.missing+' missing files · '+report.review+' scores awaiting review',
        report.empty+' empty lists · '+report.errors+' errors',JSON.stringify(report.issues),
        'Discovery only. No scores published. See the public-source-changes artifact for individual project codes.'];
      appendFileSync(process.env.GITHUB_STEP_SUMMARY,lines.join('\n\n')+'\n');
    }
    if(!report.lists || (report.due && !report.checked) || report.removed.length || report.changed.length)
      process.exitCode=2;
    else if(report.errors) console.warn('::warning::Some checks were incomplete. Review the source report.');
  } catch(error) {
    const kind=error.status?'HTTP '+error.status:error.name==='TimeoutError'?'timeout':'validation or transport';
    console.error('Source scan failed ('+kind+'). Previous snapshot retained.');
    process.exitCode=1;
  }
}
