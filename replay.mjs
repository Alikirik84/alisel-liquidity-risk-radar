import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ALERT_RULE, compareSnapshots, isStressAlert, withdrawalEvent} from './app.mjs';

const finiteOrNull = x => x === null || Number.isFinite(x);
const validTime = x => Number.isSafeInteger(x) && x > 0;
function interval(from,to) {
  if (!validTime(from) || !validTime(to) || to <= from || to - from > ALERT_RULE.maxGapMs) {
    throw Error('Invalid or stale observation window');
  }
}
function unique(pools) {
  const ids = new Set();
  for (const p of pools) {
    if (typeof p?.address !== 'string' || !p.address || ids.has(p.address)) throw Error('Missing or duplicate pool address');
    ids.add(p.address);
  }
}
function report(mode, windows) {
  const rows = windows.flatMap(w => w.rows);
  const comparable = rows.filter(r => r.reserveDrop !== null && r.volumeGrowth !== null).length;
  return {mode:'replay', input:mode, rule:ALERT_RULE,
    summary:{observations:rows.length, comparable, missingBaseline:rows.length-comparable,
      alerts:rows.filter(r=>r.alert).length, evidenceMatches:rows.filter(r=>r.evidence.status==='archived-match').length},
    archivedEvidenceWithoutAlert: rows.filter(r=>!r.alert && r.evidence.status==='archived-match').map(r=>({address:r.address,signature:r.evidence.signature})),
    windows};
}
function project(rows, from, to, archived=[] , synthetic=false) {
  return rows.map(p => {
    let match;
    for (const t of archived) {
      const signature = t?.transaction?.signatures?.[0];
      if (typeof signature !== 'string') continue;
      match = withdrawalEvent(t,signature,p.address,from,to);
      if (match) break;
    }
    return {address:p.address, name:p.name, reserveDrop:p.reserveDrop, volumeGrowth:p.volumeGrowth,
      baseline:p.reserveDrop===null || p.volumeGrowth===null ? 'missing':'usable',
      alert:isStressAlert(p.reserveDrop,p.volumeGrowth),
      evidence:match ? {status:'archived-match', ...match,
        explorer:'https://explorer.solana.com/tx/'+match.signature} :
        {status:'unconfirmed', reason:synthetic ? 'synthetic' :
          archived.length ? 'no matching supported event in supplied records' : 'no archive records supplied'}};
  });
}
export function replayPublished(html) {
  const raw = /<script type="application\/json" id="verified-data">([\s\S]*?)<\/script>/.exec(html);
  if (!raw) throw Error('No published snapshot');
  const d = JSON.parse(raw[1]);
  if (d.source !== 'snapshot' || !Array.isArray(d.pools)) throw Error('Unrecognized published observation');
  interval(d.previousAt,d.observedAt);
  unique(d.pools);
  for (const p of d.pools) {
    if (!finiteOrNull(p.reserveDrop) || !finiteOrNull(p.volumeGrowth)) throw Error('Missing or invalid deltas');
  }
  return report('published-deltas-no-raw-baseline',[
    {from:d.previousAt,to:d.observedAt,rows:project(d.pools,d.previousAt,d.observedAt)}
  ]);
}
export function replayArchive(input) {
  const {snapshots, transactions=[]} = input;
  if (!Array.isArray(snapshots) || snapshots.length < 2 || !Array.isArray(transactions)) throw Error('Expected snapshots and optional transaction records');
  const source = snapshots[0]?.source;
  if (!['sample','coingecko'].includes(source) || (source==='sample' && transactions.length)) throw Error('Synthetic data cannot carry chain evidence');
  for (const s of snapshots) {
    if (s?.source!==source || !validTime(s.time) || !Array.isArray(s.pools)) throw Error('Invalid timestamp, source, or pool list');
    unique(s.pools);
    if (s.pools.some(p=>!Number.isFinite(p.reserve) || !Number.isFinite(p.volume) || p.reserve<0 || p.volume<0)) throw Error('Invalid market data');
  }
  const windows = [];
  for (let i=1;i<snapshots.length;i++) {
    const a=snapshots[i-1], b=snapshots[i];
    if (b.time<=a.time) throw Error('Snapshots must be strictly chronological');
    if (b.time-a.time>ALERT_RULE.maxGapMs) {
      windows.push({from:a.time,to:b.time,status:'skipped-stale',rows:[]});
      continue;
    }
    // Label on-chain activity separately, even if the market rule stayed silent.
    windows.push({from:a.time,to:b.time,rows:project(compareSnapshots(b,a),a.time,b.time,transactions,source==='sample')});
  }
  return report(source==='sample' ? 'synthetic' : 'supplied-archive-not-independently-verified',windows);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [, , flag, path] = process.argv;
    if (!path || !['--published','--archive'].includes(flag)) throw Error('Usage: node replay.mjs --published index.html | --archive capture.json');
    const raw = await readFile(path,'utf8');
    console.log(JSON.stringify(flag==='--published' ? replayPublished(raw):replayArchive(JSON.parse(raw)),null,2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
