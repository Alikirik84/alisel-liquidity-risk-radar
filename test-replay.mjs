import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {replayArchive,replayPublished} from './replay.mjs';

const s=(time,row, source='sample') => ({time, source, pools:[{address:'pool',name:'Fixture', ...row}]});
const a=s(1000,{reserve:100,volume:100});
const b=s(301000,{reserve:80,volume:130});

test('published preview 20 address rows, 17 comparable, no stress alarms', async ()=>{
  const actual=replayPublished(await readFile(new URL('./index.html',import.meta.url),'utf8'));
  assert.deepEqual(actual.summary,{observations:20,comparable:17,missingBaseline:3,alerts:0,evidenceMatches:0});
  assert.equal(actual.input,'published-deltas-no-raw-baseline');
});
test('shares exact threshold behavior, and does not turn synthetic into evidence', ()=>{
  const r=replayArchive({snapshots:[a,b]});
  assert.equal(r.summary.alerts,1);
  assert.deepEqual(r.windows[0].rows[0].evidence,{status:'unconfirmed',reason:'synthetic'});
  assert.throws(()=>replayArchive({snapshots:[a,b],transactions:[{}]}),/Synthetic/);
});
test('never compares mismatched sources, duplicate pools, or reverse time', ()=>{
  assert.throws(()=>replayArchive({snapshots:[b,a]}),/chronological/);
  assert.throws(()=>replayArchive({snapshots:[a,{...b,source:'coingecko'}]}),/source/);
  assert.throws(()=>replayArchive({snapshots:[a,{...b,pools:[...b.pools,...b.pools]}]}),/duplicate/);
});
test('marks stale gaps and zero baselines without making them clean negatives', ()=>{
  const r=replayArchive({snapshots:[s(1000,{reserve:100,volume:0}), b,s(7000000,{reserve:70,volume:160})]});
  assert.equal(r.summary.missingBaseline,1);
  assert.equal(r.windows[0].rows[0].evidence.status,'unconfirmed');
  assert.equal(r.windows[1].status,'skipped-stale');
  assert.equal(r.summary.alerts,0);
});
