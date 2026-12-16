import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const script = new URL('../scripts/seo-p99-metrics.mjs', import.meta.url);

function run(events, minimum='1000') {
  const dir = mkdtempSync(join(tmpdir(), 'seo-p99-'));
  const input = join(dir, 'input.json');
  writeFileSync(input, JSON.stringify({result:{run:{timeframe:{from:1000,to:2000}},events:{events}}}));
  const result = spawnSync(process.execPath, [script.pathname, input], {
    encoding:'utf8',
    env:{...process.env, MIN_P99_SAMPLES:minimum}
  });
  rmSync(dir,{recursive:true,force:true});
  return result;
}

test('emits ordered per-service p99, Pearson coefficient and excludes raw request data', () => {
  const events = [];
  for (let i=0;i<1000;i++) {
    for (const service of ['z-worker','a-worker']) {
      events.push({
        timestamp:1000+i,
        $metadata:{service,requestId:'must-not-leak'},
        $workers:{
          wallTimeMs:i+1,cpuTimeMs:i+1,outcome:'ok',
          scriptVersion:{id:'version-1'},
          event:{response:{status:200},request:{headers:{cookie:'secret'},url:'https://private.invalid/?token=x'}}
        }
      });
    }
  }
  const result=run(events);
  assert.equal(result.status,0,result.stderr);
  const records=result.stdout.trim().split('\n').map(JSON.parse);
  assert.deepEqual(records.map(x=>x.service),['a-worker','z-worker']);
  assert.deepEqual(records.map(x=>x.sequence),[1,2]);
  assert.equal(records[0].metrics.wallTimeMs.p99,990);
  assert.equal(records[0].metrics.cpuTimeMs.p99,990);
  assert.equal(records[0].metrics.cpuWallPearsonR,1);
  assert.equal(records[0].validity.p99Valid,true);
  assert.equal(records[0].provenance.rawRequestDataExcluded,true);
  assert.equal(result.stdout.includes('private.invalid'),false);
  assert.equal(result.stdout.includes('secret'),false);
});

test('marks p99 invalid and exits 3 below the minimum paired sample threshold', () => {
  const events=Array.from({length:20},(_,i)=>({
    timestamp:1000+i,$metadata:{service:'small-worker'},
    $workers:{wallTimeMs:i+1,cpuTimeMs:i+1,event:{response:{status:200}}}
  }));
  const result=run(events,'100');
  assert.equal(result.status,3);
  const [record]=result.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(record.validity.p99Valid,false);
  assert.equal(record.validity.minimumSamples,100);
  assert.equal(record.metrics.wallTimeMs.p99,20);
});

test('fails closed when the response has no events array', () => {
  const result=run([]);
  assert.equal(result.status,1);
  assert.match(result.stderr,/No service records found/);
});
