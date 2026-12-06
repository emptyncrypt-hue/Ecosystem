const PREFIX='/api/telemetry/';
const DATASET=/^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,78}[A-Za-z0-9])?$/;
const SOURCE=/^(cloudflare-worker|seo-agent|protocolhub|dune-sub-core)$/;
const EVENT=/^(request|latency|error|health|deployment|security)$/;
const FIELDS=new Set(['_time','environment','source','event','route','status','duration_ms']);
const MAX_BYTES=65536;
function json(body,status=200){return new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'}});}
function config(env,tokenKey,datasetKey){
 let u;try{u=new URL(env.AXIOM_DOMAIN||'');}catch{return null;}
 const dataset=env[datasetKey],token=env[tokenKey];
 if(u.protocol!=='https:'||u.username||u.password||u.pathname!=='/'||u.search||u.hash||u.port||
    typeof dataset!=='string'||!DATASET.test(dataset)||typeof token!=='string'||token.length<16)return null;
 return {domain:u.origin,dataset,token};
}
function equal(a,b){const x=new TextEncoder().encode(a),y=new TextEncoder().encode(b);let d=x.length^y.length;for(let i=0;i<Math.max(x.length,y.length);i++)d|=(x[i]||0)^(y[i]||0);return d===0;}
function authorized(req,token){const h=req.headers.get('authorization')||'';return h.startsWith('Bearer ')&&equal(h.slice(7),token);}
async function readBody(req){
 const n=Number(req.headers.get('content-length'));if(Number.isFinite(n)&&n>MAX_BYTES)return null;
 const r=req.body&&req.body.getReader();if(!r)return null;const chunks=[];let size=0;
 try{while(true){const x=await r.read();if(x.done)break;size+=x.value.byteLength;if(size>MAX_BYTES){await r.cancel();return null;}chunks.push(x.value);}}
 finally{r.releaseLock();}
 const bytes=new Uint8Array(size);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.length;}
 try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{return null;}
}
function eventOf(x,env){
 if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).some(k=>!FIELDS.has(k)))return null;
 if(typeof x.source!=='string'||!SOURCE.test(x.source)||typeof x.event!=='string'||!EVENT.test(x.event))return null;
 const t=x._time===undefined?new Date().toISOString():x._time;
 if(typeof t!=='string'||!/^\d{4}-\d\d-\d\dT/.test(t)||!Number.isFinite(Date.parse(t)))return null;
 const out={_time:new Date(t).toISOString(),service:'dunesub',environment:typeof x.environment==='string'&&/^(development|staging|sandbox|production)$/.test(x.environment)?x.environment:(env.TELEMETRY_ENVIRONMENT||'sandbox'),source:x.source,event:x.event};
 if(x.route!==undefined){if(typeof x.route!=='string'||x.route.length>256||!x.route.startsWith('/')||/[\r\n?#]/.test(x.route))return null;out.route=x.route;}
 if(x.status!==undefined){if(!Number.isInteger(x.status)||x.status<100||x.status>599)return null;out.status=x.status;}
 if(x.duration_ms!==undefined){if(typeof x.duration_ms!=='number'||!Number.isFinite(x.duration_ms)||x.duration_ms<0||x.duration_ms>600000)return null;out.duration_ms=x.duration_ms;}
 return out;
}
function rowsOf(data){
 if(Array.isArray(data&&data.matches))return data.matches;
 if(Array.isArray(data&&data.data))return data.data;
 const t=data&&Array.isArray(data.tables)?data.tables[0]:null;if(!t)return [];
 if(Array.isArray(t.rows)&&Array.isArray(t.columns)){
  const names=t.columns.map(c=>typeof c==='string'?c:c.name);
  return t.rows.map(row=>Object.fromEntries(names.map((name,i)=>[name,row[i]])));
 }
 const names=Array.isArray(t.fields)?t.fields.map(f=>typeof f==='string'?f:f.name):[];
 if(!names.length||!Array.isArray(t.columns))return [];
 const count=t.columns.reduce((n,column)=>Math.max(n,Array.isArray(column)?column.length:0),0);
 return Array.from({length:count},(_,row)=>Object.fromEntries(names.map((name,index)=>[name,Array.isArray(t.columns[index])?t.columns[index][row]:undefined])));
}
async function query(c,limit,fetcher){
 const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),8000);
 try{
  const apl="['"+c.dataset+"'] | where isnotempty(_time) | project _time, source, event, route, status, duration_ms | sort by _time desc | take "+limit;
  const now=new Date(),startTime=new Date(now.getTime()-24*60*60*1000).toISOString();
  const r=await fetcher(c.domain+'/v1/query/_apl?format=tabular',{method:'POST',signal:ctl.signal,headers:{authorization:'Bearer '+c.token,'content-type':'application/json',accept:'application/json'},body:JSON.stringify({apl:apl,startTime:startTime,endTime:now.toISOString()})});
  if(!r.ok)return null;const data=await r.json();
  return rowsOf(data).map(x=>({_time:typeof x._time==='string'?x._time:null,source:typeof x.source==='string'?x.source:null,event:typeof x.event==='string'?x.event:null,route:typeof x.route==='string'?x.route:null,status:Number.isInteger(x.status)?x.status:(typeof x.status==='string'&&/^\d{3}$/.test(x.status)?Number(x.status):null),duration_ms:typeof x.duration_ms==='number'&&Number.isFinite(x.duration_ms)?x.duration_ms:null})).filter(x=>x._time&&Number.isFinite(Date.parse(x._time)));
 }catch{return null;}finally{clearTimeout(timer);}
}
export async function handleTelemetryRequest(req,env,{fetchImpl=fetch}={}){
 const u=new URL(req.url);if(!u.pathname.startsWith(PREFIX))return null;
 if(u.pathname===PREFIX+'ingest'){
  if(req.method!=='POST')return json({error:'method_not_allowed'},405);
  const secret=env.TELEMETRY_INGEST_TOKEN;if(typeof secret!=='string'||secret.length<16||!authorized(req,secret))return json({error:'unauthorized'},401);
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers.get('content-type')||''))return json({error:'unsupported_media_type'},415);
  const payload=await readBody(req),input=Array.isArray(payload)?payload:[payload];
  if(!input.length||input.length>100||input.some(x=>!x))return json({error:'invalid_event_batch'},400);
  const events=input.map(x=>eventOf(x,env));if(events.some(x=>!x))return json({error:'invalid_event_schema'},400);
  const c=config(env,'AXIOM_INGEST_TOKEN','AXIOM_EVENTS_DATASET');if(!c)return json({error:'ingest_not_configured'},503);
  const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),8000);
  try{const r=await fetchImpl(c.domain+'/v1/ingest/'+encodeURIComponent(c.dataset),{method:'POST',signal:ctl.signal,headers:{authorization:'Bearer '+c.token,'content-type':'application/json'},body:JSON.stringify(events)});
   return r.ok?json({accepted:events.length,dataset:c.dataset},202):json({error:'upstream_ingest_failed'},502);
  }catch{return json({error:'upstream_ingest_unavailable'},502);}finally{clearTimeout(timer);}
 }
 if(u.pathname===PREFIX+'stream'){
  if(req.method!=='GET')return json({error:'method_not_allowed'},405);
  const c=config(env,'AXIOM_QUERY_TOKEN','AXIOM_EVENTS_DATASET');
  if(!c)return json({status:'unconfigured',events:[],stale:true},503);
  const raw=u.searchParams.get('limit')||'100';if(!/^\d{1,3}$/.test(raw))return json({error:'invalid_limit'},400);
  const limit=Math.min(100,Math.max(1,Number(raw)));
  let cancelled=false,cancelStream=()=>{cancelled=true;};
  const stream=new ReadableStream({
   start(controller){
    const encoder=new TextEncoder();let timer=null,wake=null;
    const stop=()=>{if(cancelled)return;cancelled=true;if(timer!==null)clearTimeout(timer);if(wake){const done=wake;wake=null;done();}try{controller.close();}catch{}};
    cancelStream=stop;
    const send=(name,value)=>{if(!cancelled)controller.enqueue(encoder.encode('event: '+name+'\ndata: '+JSON.stringify(value)+'\n\n'));};
    const pause=ms=>new Promise(resolve=>{wake=resolve;timer=setTimeout(()=>{timer=null;wake=null;resolve();},ms);});
    req.signal.addEventListener('abort',stop,{once:true});
    const run=async()=>{
     send('ready',{status:'connected',retryMs:3000});
     const deadline=Date.now()+50000;
     while(!cancelled&&Date.now()<deadline){
      const events=await query(c,limit,fetchImpl);
      if(cancelled)break;
      if(!events)send('telemetry',{status:'unavailable',events:[],stale:true});
      else{
       const latest=events.reduce((v,x)=>Math.max(v,Date.parse(x._time)),0),age=latest?Math.max(0,Date.now()-latest):null;
       const durations=events.map(x=>x.duration_ms).filter(x=>x!==null);
       send('telemetry',{status:events.length?'ok':'empty',dataset:c.dataset,queriedAt:new Date().toISOString(),
        latestEventAt:latest?new Date(latest).toISOString():null,ageMs:age,stale:age===null||age>900000,
        count:events.length,errors:events.filter(x=>x.event==='error'||(x.status!==null&&x.status>=500)).length,
        averageDurationMs:durations.length?durations.reduce((x,y)=>x+y,0)/durations.length:null,events});
      }
      const remaining=deadline-Date.now();if(remaining>0)await pause(Math.min(15000,remaining));
     }
     if(!cancelled)stop();
    };
    void run().catch(()=>{send('telemetry',{status:'unavailable',events:[],stale:true});stop();});
   },
   cancel(){cancelStream();}
  });
  return new Response(stream,{headers:{'content-type':'text/event-stream; charset=utf-8','cache-control':'no-cache, no-transform',
   'x-accel-buffering':'no','x-content-type-options':'nosniff','referrer-policy':'no-referrer'}});
 }
 if(u.pathname===PREFIX+'events'){
  if(req.method!=='GET')return json({error:'method_not_allowed'},405);
  const c=config(env,'AXIOM_QUERY_TOKEN','AXIOM_EVENTS_DATASET');if(!c)return json({status:'unconfigured',events:[],stale:true},503);
  const raw=u.searchParams.get('limit')||'100';if(!/^\d{1,3}$/.test(raw))return json({error:'invalid_limit'},400);
  const limit=Math.min(100,Math.max(1,Number(raw)));
  const events=await query(c,limit,fetchImpl);
  if(!events)return json({status:'unavailable',events:[],stale:true},503);
  const latest=events.reduce((v,x)=>Math.max(v,Date.parse(x._time)),0),age=latest?Math.max(0,Date.now()-latest):null;
  const ds=events.map(x=>x.duration_ms).filter(x=>x!==null);
  return json({status:events.length?'ok':'empty',dataset:c.dataset,queriedAt:new Date().toISOString(),latestEventAt:latest?new Date(latest).toISOString():null,ageMs:age,stale:age===null||age>900000,count:events.length,errors:events.filter(x=>x.event==='error'||(x.status!==null&&x.status>=500)).length,averageDurationMs:ds.length?ds.reduce((a,b)=>a+b,0)/ds.length:null,events:events});
 }
 return json({error:'not_found'},404);
}
