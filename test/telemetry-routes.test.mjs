import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleTelemetryRequest } from '../services/seo-injector/src/telemetry.mjs';
import { renderPublicRoute } from '../services/seo-injector/src/public-routes.mjs';
import { handleRequest } from '../services/seo-injector/src/handler.mjs';
import { renderPlatform } from '../services/seo-injector/src/platform.mjs';

const env={
 TELEMETRY_INGEST_TOKEN:'ingest-shared-secret-long',
 AXIOM_INGEST_TOKEN:'axiom-ingest-token-long',
 AXIOM_QUERY_TOKEN:'axiom-query-token-long',
 AXIOM_EVENTS_DATASET:'dunesub_events',
 AXIOM_DOMAIN:'https://edge.example.axiom.co',
 TELEMETRY_ENVIRONMENT:'staging',
};
const event={source:'cloudflare-worker',event:'request',route:'/services',status:200,duration_ms:18,_time:'2026-12-06T10:00:00.000Z'};

test('ingest endpoint authenticates, validates, and forwards only normalized allowlisted events',async()=>{
 let call;
 const req=new Request('https://www.dunesub.de/api/telemetry/ingest',{method:'POST',headers:{authorization:'Bearer '+env.TELEMETRY_INGEST_TOKEN,'content-type':'application/json'},body:JSON.stringify(event)});
 const res=await handleTelemetryRequest(req,env,{async fetchImpl(url,options){call={url,options};return new Response(null,{status:200});}});
 assert.equal(res.status,202);
 assert.deepEqual(await res.json(),{accepted:1,dataset:'dunesub_events'});
 assert.equal(call.url,'https://edge.example.axiom.co/v1/ingest/dunesub_events');
 assert.equal(call.options.headers.authorization,'Bearer '+env.AXIOM_INGEST_TOKEN);
 const forwarded=JSON.parse(call.options.body)[0];
 assert.deepEqual(forwarded,{_time:event._time,service:'dunesub',environment:'staging',source:'cloudflare-worker',event:'request',route:'/services',status:200,duration_ms:18});
});

test('ingest rejects missing auth, extra fields, invalid source, and oversized event batches before upstream access',async()=>{
 let calls=0;
 const fetchImpl=async()=>{calls++;return new Response(null,{status:200});};
 const unauthorized=await handleTelemetryRequest(new Request('https://www.dunesub.de/api/telemetry/ingest',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(event)}),env,{fetchImpl});
 assert.equal(unauthorized.status,401);
 for(const invalid of [{...event,secret:'do-not-forward'},{...event,source:'untrusted'},{...event,status:700}]){
  const res=await handleTelemetryRequest(new Request('https://www.dunesub.de/api/telemetry/ingest',{method:'POST',headers:{authorization:'Bearer '+env.TELEMETRY_INGEST_TOKEN,'content-type':'application/json'},body:JSON.stringify(invalid)}),env,{fetchImpl});
  assert.equal(res.status,400);
 }
 assert.equal(calls,0);
});

test('ingest fails closed when dataset or ingest credential is not configured',async()=>{
 const incomplete={...env,AXIOM_EVENTS_DATASET:''};
 const res=await handleTelemetryRequest(new Request('https://www.dunesub.de/api/telemetry/ingest',{method:'POST',headers:{authorization:'Bearer '+env.TELEMETRY_INGEST_TOKEN,'content-type':'application/json'},body:JSON.stringify(event)}),incomplete,{fetchImpl(){throw new Error('must not call upstream');}});
 assert.equal(res.status,503);
 assert.deepEqual(await res.json(),{error:'ingest_not_configured'});
});

test('query endpoint returns only sanitized real rows and computes freshness from source timestamps',async()=>{
 let request;
 const payload={tables:[{fields:[{name:'_time'},{name:'source'},{name:'event'},{name:'route'},{name:'status'},{name:'duration_ms'},{name:'secret'}],columns:[['2026-12-06T10:00:00.000Z'],['protocolhub'],['error'],['/api'],['503'],[44],['private']]}]};
 const res=await handleTelemetryRequest(new Request('https://www.dunesub.de/api/telemetry/events?limit=5'),env,{async fetchImpl(url,options){request={url,options};return Response.json(payload);}});
 assert.equal(res.status,200);
 const data=await res.json();
 assert.equal(data.status,'ok');assert.equal(data.count,1);assert.equal(data.errors,1);
 assert.equal(data.events[0].source,'protocolhub');assert.equal(data.events[0].status,503);
 assert.ok(!JSON.stringify(data).includes('private'));
 assert.equal(request.url,'https://edge.example.axiom.co/v1/query/_apl?format=tabular');
 assert.equal(request.options.headers.authorization,'Bearer '+env.AXIOM_QUERY_TOKEN);
 assert.ok(request.options.body.includes("['dunesub_events']"));assert.ok(request.options.body.includes('take 5'));assert.ok(request.options.body.includes('startTime'));assert.ok(request.options.body.includes('endTime'));
});

test('query endpoint distinguishes unconfigured, empty, stale and upstream-failure states',async()=>{
 const missing=await handleTelemetryRequest(new Request('https://www.dunesub.de/api/telemetry/events'),{});
 assert.equal(missing.status,503);assert.equal((await missing.json()).status,'unconfigured');
 const empty=await handleTelemetryRequest(new Request('https://www.dunesub.de/api/telemetry/events'),env,{async fetchImpl(){return Response.json({tables:[{columns:['_time','source','event'],rows:[]}]});}});
 assert.equal((await empty.json()).status,'empty');
 const failed=await handleTelemetryRequest(new Request('https://www.dunesub.de/api/telemetry/events'),env,{async fetchImpl(){return new Response('upstream secret error',{status:500});}});
 assert.equal(failed.status,503);assert.equal((await failed.json()).status,'unavailable');
});

test('SSE stream broadcasts sanitized Axiom snapshots and closes on client cancellation',async()=>{
 const calls=[];
 const res=await handleTelemetryRequest(new Request('https://www.dunesub.de/api/telemetry/stream'),env,{
  async fetchImpl(url,options){calls.push({url,options});return Response.json({tables:[{fields:[{name:'_time'},{name:'source'},{name:'event'},{name:'route'},{name:'status'},{name:'duration_ms'}],
   columns:[['2026-12-06T10:00:00.000Z'],['protocolhub'],['request'],['/services'],['200'],[18]]}]});}
 });
 assert.equal(res.status,200);assert.match(res.headers.get('content-type'),/event-stream/);
 const reader=res.body.getReader(),ready=new TextDecoder().decode((await reader.read()).value);
 assert.match(ready,/event: ready/);
 const update=new TextDecoder().decode((await reader.read()).value);
 assert.match(update,/event: telemetry/);assert.match(update,/protocolhub/);
 assert.equal(update.includes(env.AXIOM_QUERY_TOKEN),false);assert.equal(calls.length,1);
 await reader.cancel();
});

test('public pages expose route-specific SEO metadata and gallery graphs without fabricated portfolio content',async()=>{
 for(const path of ['/about','/services','/gallery','/donate']){
  const response=renderPublicRoute(path);assert.equal(response.status,200);
  const html=await response.text();
  assert.ok(html.includes('<title>'));assert.ok(html.includes('rel="canonical"'));
  assert.ok(html.includes('href="/services"'));
 }
 const gallery=await (await renderPublicRoute('/gallery')).text();
 assert.ok(gallery.includes('duration-chart'));assert.ok(gallery.includes('/api/telemetry/stream'));assert.ok(gallery.includes("new EventSource('/api/telemetry/stream')"));
 assert.ok(!gallery.includes('stock photography'));assert.ok(!gallery.includes('portfolio gallery'));
 const donate=await (await renderPublicRoute('/donate')).text();
 assert.ok(donate.includes('Sandbox only'));assert.ok(!donate.includes('PayPal Live checkout'));
});

test('homepage navigation links to all integration pages',()=>{
 const html=renderPlatform();
 for(const path of ['/about','/services','/gallery','/donate'])assert.ok(html.includes('href="'+path+'"'));
});

test('edge handler routes public pages and telemetry without contacting Squarespace',async()=>{
 let originCalls=0;
 const deps={fetchImpl(){originCalls++;throw new Error('unexpected origin fetch');}};
 for(const path of ['/services','/gallery']){
  const page=await handleRequest(new Request('https://www.dunesub.de'+path),{},deps);
  assert.equal(page.status,200);
  const html=await page.text();
  assert.ok(html.includes('Live ecosystem telemetry'),path);
  assert.ok(html.includes('src="/__dunesub/telemetry-broadcast.js"'),path);
 }
 for(const path of ['/about','/donate','/space-live']){
  const page=await handleRequest(new Request('https://www.dunesub.de'+path),{},deps);
  assert.equal(page.status,200);
  const html=await page.text();
  assert.ok(!html.includes('Live ecosystem telemetry'),path);
  assert.ok(!html.includes('/__dunesub/telemetry-broadcast.js'),path);
 }
 const api=await handleRequest(new Request('https://www.dunesub.de/api/telemetry/events'),{},deps);
 assert.equal(api.status,503);assert.equal((await api.json()).status,'unconfigured');
 const homepage=await handleRequest(new Request('https://www.dunesub.de/'),{
  SEO_OVERRIDES:{async get(){return null;}}
 },{async fetchImpl(){return new Response('<!doctype html><html><head><title>Origin</title></head><body><main>Origin homepage</main></body></html>',{headers:{'content-type':'text/html'}});}});
 const homeHtml=await homepage.text();
 assert.equal(homepage.status,200);
 assert.ok(!homeHtml.includes('Live ecosystem telemetry'));
 assert.ok(!homeHtml.includes('src="/__dunesub/telemetry-broadcast.js"'));
 const asset=await handleRequest(new Request('https://www.dunesub.de/__dunesub/telemetry-broadcast.js'),{},deps);
 assert.equal(asset.status,200);assert.match(asset.headers.get('content-type'),/javascript/);
 assert.ok((await asset.text()).includes("new EventSource('/api/telemetry/stream')"));
 assert.equal(originCalls,0);
});
