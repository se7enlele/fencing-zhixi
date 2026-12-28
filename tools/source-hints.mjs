import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const DAY=86400000;
export const hintsURL='https://raw.githubusercontent.com/se7enlele/fencing-zhixi/source-hints/hints.json';
const endpoint='https://api.github.com/repos/se7enlele/fencing-zhixi/contents/hints.json';

function checked(raw,now) {
  if(!Number.isSafeInteger(raw.id)||raw.id<1||typeof raw.key!=='string'||
    !/^[A-Za-z0-9_-]{1,96}$/.test(raw.key)||typeof raw.changed!=='boolean'||
    !Number.isSafeInteger(raw.at)||raw.at<1||raw.at>now+300000) throw Error('Malformed source hint');
  return {id:raw.id,key:raw.key,changed:raw.changed,at:raw.at};
}

export function parseHints(payload,now=Date.now()) {
  if(payload?.version!==1||!Array.isArray(payload.items)||payload.items.length>672)
    throw Error('Invalid hints envelope');
  const unique=new Map();
  for(const row of payload.items) {
    const item=checked(row,now);
    if(item.at<now-7*DAY) continue;
    const k=item.id+'/'+item.key;
    if(!unique.has(k)||unique.get(k).at<item.at) unique.set(k,item);
  }
  return [...unique.values()].sort((a,b)=>b.at-a.at);
}

export function mergeHints(previous,report,now=Date.now()) {
  const at=Date.parse(report.at);
  if(!Array.isArray(report.available)||report.available.length>24||!Number.isFinite(at)||
     at<now-7*DAY||at>now+300000) throw Error('Invalid report');
  const items=report.available.map(row=>checked({...row,at},now));
  return {version:1,items:parseHints({version:1,items:[...items,...parseHints(previous,now)].slice(0,672)},now)};
}

export async function fetchHints(now=Date.now(),get=fetch) {
  const response=await get(hintsURL,{redirect:'error',signal:AbortSignal.timeout(12000)});
  if(!response.ok) throw Error('Hints unavailable');
  const chunks=[];
  let size=0;
  for await(const part of response.body) {
    size+=part.byteLength;
    if(size>131072) throw Error('Hints over size limit');
    chunks.push(part);
  }
  return parseHints(JSON.parse(Buffer.concat(chunks).toString('utf8')),now);
}

async function publish() {
  if(process.env.GITHUB_REPOSITORY!=='se7enlele/fencing-zhixi'||process.env.GITHUB_REF!=='refs/heads/master'||
    !process.env.GITHUB_TOKEN) throw Error('Expected default branch workflow');
  const headers={Authorization:'Bearer '+process.env.GITHUB_TOKEN,Accept:'application/vnd.github+json'};
  const response=await fetch(endpoint+'?ref=source-hints',{headers,redirect:'error',signal:AbortSignal.timeout(20000)});
  if(!response.ok) throw Error('Cannot read hints branch: '+response.status);
  const file=await response.json();
  const old=JSON.parse(Buffer.from(file.content,'base64').toString('utf8'));
  const next=mergeHints(old,JSON.parse(readFileSync('scan/report.json','utf8')));
  if(JSON.stringify(next)===JSON.stringify(old)) {console.log('Hints unchanged');return;}
  const saved=await fetch(endpoint,{method:'PUT',headers:{...headers,'Content-Type':'application/json'},
    signal:AbortSignal.timeout(20000),redirect:'error',body:JSON.stringify({
      branch:'source-hints',sha:file.sha,message:'Refresh public event and project hints',
      content:Buffer.from(JSON.stringify(next)).toString('base64')})});
  if(!saved.ok) throw Error('Could not save hints: '+saved.status);
  console.log('Active public hints',next.items.length);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) await publish();
