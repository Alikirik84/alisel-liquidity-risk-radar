import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const WINDOW_MS = 30 * 60 * 1000;


const ORCA = 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc';
const eventId = createHash('sha256').update('event:LiquidityDecreased').digest().subarray(0, 8);
const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const sigPattern = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
function poolBytes(s) {
  if (typeof s !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) return null;
  let n = 0n;
  for (const c of s) n = n * 58n + BigInt(alphabet.indexOf(c));
  const hex = n ? n.toString(16).padStart(Math.ceil(n.toString(16).length / 2) * 2, '0') : '';
  const out = Buffer.concat([Buffer.alloc(s.match(/^1*/)[0].length), Buffer.from(hex, 'hex')]);
  return out.length === 32 ? out : null;
}

export function withdrawalEvent(tx, signature, address, from, to) {
  const pool = poolBytes(address);
  if (!pool || !sigPattern.test(signature) || tx?.meta?.err !== null ||
      tx.transaction?.signatures?.[0] !== signature || !Array.isArray(tx.meta.logMessages) ||
      !Number.isSafeInteger(tx.blockTime) || !Number.isSafeInteger(tx.slot) ||
      tx.blockTime <= Math.floor(from / 1000) || tx.blockTime >= Math.floor(to / 1000)) return null;
  const stack = [];
  let found = false;
  for (const line of tx.meta.logMessages) {
    if (typeof line !== 'string') return null;
    const start = /^Program (\w+) invoke \[(\d+)\]$/.exec(line);
    const finish = /^Program (\w+) (success|failed:.*)$/.exec(line);
    if (start) {
      if (Number(start[2]) !== stack.length + 1) return null;
      stack.push({id:start[1], positive:false});
    } else if (finish) {
      const scope = stack.pop();
      if (scope?.id !== finish[1]) return null;
      if (!stack.length && scope.id === ORCA && scope.positive && finish[2] === 'success') found = true;
    } else if (stack.length === 1 && stack[0].id === ORCA && line.startsWith('Program data: ')) {
      const v = Buffer.from(line.slice(14), 'base64');
      // Anchor discriminator + pool + position + two ticks + u128 liquidity + four u64s.
      if (v.length === 128 && v.subarray(0, 8).equals(eventId) && v.subarray(8, 40).equals(pool) &&
          (v.readBigUInt64LE(80) > 0n || v.readBigUInt64LE(88) > 0n) &&
          (v.readBigUInt64LE(96) > 0n || v.readBigUInt64LE(104) > 0n)) stack[0].positive = true;
    }
  }
  return found && !stack.length ? {signature, slot:tx.slot, blockTime:tx.blockTime} : null;
}

async function solanaRead(method, params, signal) {
  const response = await fetch('https://api.mainnet-beta.solana.com', {
    method:'POST', headers:{'content-type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0', id:1, method, params}), signal
  });
  if (!response.ok) throw new Error('Solana RPC unavailable');
  const reply = await response.json();
  if (reply.error || !Object.hasOwn(reply, 'result')) throw new Error('Invalid Solana RPC response');
  return reply.result;
}

export async function checkWithdrawal(address, from, to, rpc = solanaRead) {
  if (!poolBytes(address) || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
      to <= from || to - from > WINDOW_MS) return {status:'unconfirmed'};
  const signal = AbortSignal.timeout(8000);
  const options = {commitment:'finalized'};
  try {
    const rows = await rpc('getSignaturesForAddress', [address, {...options, limit:6}], signal);
    if (!Array.isArray(rows)) return {status:'unavailable'};
    for (const row of rows.slice(0, 6)) {
      if (row?.err !== null || row.confirmationStatus !== 'finalized' || !sigPattern.test(row.signature) ||
          !Number.isSafeInteger(row.blockTime) || row.blockTime <= Math.floor(from / 1000) ||
          row.blockTime >= Math.floor(to / 1000)) continue;
      const tx = await rpc('getTransaction', [row.signature,
        {...options, encoding:'json', maxSupportedTransactionVersion:0}], signal);
      const proof = withdrawalEvent(tx, row.signature, address, from, to);
      if (proof) return {status:'confirmed', ...proof};
    }
    return {status:'unconfirmed'};
  } catch {
    return {status:'unavailable'};
  }
}

function positiveNumber(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function parsePools(document) {
  if (!Array.isArray(document?.data)) throw new Error('CoinGecko returned no pool list.');
  return document.data.flatMap(({ attributes: item }) => {
    if (!item || typeof item.address !== 'string' || typeof item.name !== 'string') return [];
    const reserve = positiveNumber(item.reserve_in_usd);
    const volume = positiveNumber(item.volume_usd?.m5);
    return reserve === null || volume === null ? [] : [{
      address: item.address, name: item.name, reserve, volume
    }];
  });
}

export const ALERT_RULE = Object.freeze({reserveDrop:0.20, volumeGrowth:0.30, maxGapMs:WINDOW_MS});
export function isStressAlert(reserveDrop, volumeGrowth) {
  return Number.isFinite(reserveDrop) && Number.isFinite(volumeGrowth) &&
    reserveDrop >= ALERT_RULE.reserveDrop && volumeGrowth >= ALERT_RULE.volumeGrowth;
}

export function compareSnapshots(current, previous) {
  const elapsed = previous ? current.time - previous.time : 0;
  const usable = previous && elapsed > 0 && elapsed <= WINDOW_MS && current.source === previous.source;
  const history = new Map(usable ? previous.pools.map(pool => [pool.address, pool]) : []);
  return current.pools.map(pool => {
    const before = history.get(pool.address);
    const reserveDrop = before?.reserve > 0 ? (before.reserve - pool.reserve) / before.reserve : null;
    const volumeGrowth = before?.volume > 0 ? (pool.volume - before.volume) / before.volume : null;
    const alert = isStressAlert(reserveDrop, volumeGrowth);
    return { ...pool, previousReserve:before?.reserve ?? null, reserveDrop, volumeGrowth, alert };
  }).sort((a, b) => Number(b.alert) - Number(a.alert) || (b.reserveDrop ?? -Infinity) - (a.reserveDrop ?? -Infinity));
}

function sampleSnapshots(time) {
  const old = { time: time - 300_000, source: 'sample', pools: [
    {address:'sample-a', name:'Example A / SOL', reserve:125_000, volume:2_000},
    {address:'sample-b', name:'Example B / USDC', reserve:200_000, volume:8_000},
    {address:'sample-c', name:'Example C / SOL', reserve:88_000, volume:600}
  ] };
  const current = { time, source: 'sample', pools: [
    {address:'sample-a', name:'Example A / SOL', reserve:87_500, volume:3_200},
    {address:'sample-b', name:'Example B / USDC', reserve:194_000, volume:6_900},
    {address:'sample-c', name:'Example C / SOL', reserve:90_000, volume:860}
  ] };
  return { old, current };
}


const directory = dirname(fileURLToPath(import.meta.url));
const stateFile = resolve(process.env.RADAR_STATE_FILE || resolve(directory, '.local/snapshots.json'));
const sample = process.env.RADAR_SAMPLE === '1';
const key = process.env.COINGECKO_API_KEY;
const pro = process.env.COINGECKO_API_PLAN !== 'demo';
const origin = pro ? 'https://pro-api.coingecko.com' : 'https://api.coingecko.com';
const keyHeader = pro ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key';
const refreshMs = 300_000;
const assets = {
  "index.html": "<!doctype html>\n<html lang=\"en\">\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>ALISEL Liquidity Risk Radar</title>\n<link rel=\"stylesheet\" href=\"/style.css\">\n<main>\n  <header><p class=\"brand\">ALISEL</p><h1>Liquidity Risk Radar</h1><p>Compare Solana pool liquidity and trading activity.</p></header>\n  <p id=\"source\" role=\"status\">Loading observations…</p>\n  <section>\n    <div class=\"section-head\"><h2>Solana pools</h2><label><input type=\"checkbox\" id=\"alerts\"> Alerts only</label></div>\n    <div class=\"table-wrap\"><table>\n      <thead><tr><th scope=\"col\">Pool</th><th scope=\"col\">Liquidity</th><th scope=\"col\">Liquidity change</th><th scope=\"col\">5 min volume change</th><th scope=\"col\">Signal</th><th scope=\"col\">Evidence</th></tr></thead>\n      <tbody id=\"pools\"></tbody>\n    </table></div>\n    <p class=\"method\">An alert marks a fall of at least 20% in USD-valued pool reserves alongside a rise of at least 30% in five-minute trading volume versus the prior valid observation. Reserve values can change with prices. An alert does not establish a withdrawal or manipulation.</p>\n  </section>\n  <footer>Market data by <a href=\"https://www.coingecko.com/en/api\">CoinGecko API</a> · Solana onchain pools</footer>\n</main>\n<script type=\"module\" src=\"/ui.js\"></script>\n</html>\n",
  "style.css": ":root{color-scheme:dark;background:#10151a;color:#eaf0f5;font:16px system-ui,sans-serif}\nbody{margin:0}main{width:min(1040px,calc(100% - 32px));margin:3.5rem auto}\nheader,.brand{margin-bottom:1rem}.brand{color:#80e0bd;font-weight:750;letter-spacing:.16em}\nh1{margin:0;font-size:clamp(2rem,6vw,3.8rem);line-height:1.06}h2{font-size:1.1rem}\nheader p:last-child,footer,.method{color:#a9b7c4}#source{color:#fbd797;border-left:3px solid;padding-left:.7rem}\n.section-head{display:flex;align-items:center;justify-content:space-between;gap:1rem}\n.table-wrap{overflow:auto;border:1px solid #33414b;border-radius:.5rem}table{width:100%;border-collapse:collapse}\nth,td{text-align:left;padding:.85rem;border-bottom:1px solid #26323d;white-space:nowrap}\nth{background:#1c252e;color:#c3d0dc;font-size:.85rem}td{font-variant-numeric:tabular-nums}\ntr:last-child td{border:0}.alert{color:#ffbd74;font-weight:700}.method,footer{font-size:.9rem;line-height:1.55}a{color:#80e0bd}\n",
  "ui.js": "const rows = document.querySelector('#pools');\nconst status = document.querySelector('#source');\nconst filter = document.querySelector('#alerts');\nconst usd = new Intl.NumberFormat('en', {style:'currency',currency:'USD',maximumFractionDigits:0});\nconst percent = new Intl.NumberFormat('en', {style:'percent',signDisplay:'exceptZero',maximumFractionDigits:1});\nlet pools = [];\n\nconst utc = value => new Date(value).toISOString();\nlet view;\nfunction showEvidence(cell, pool) {\n  const detail = document.createElement('details');\n  const summary = document.createElement('summary');\n  summary.textContent = 'Evidence';\n  detail.append(summary);\n  const note = document.createElement('p');\n  note.textContent = (view.source === 'sample' ? 'Synthetic · ' : 'CoinGecko · ') + utc(view.previousAt) + ' → ' + utc(view.observedAt) +\n    ' · USD reserves ' + usd.format(pool.previousReserve) + ' → ' + usd.format(pool.reserve) +\n    ' · Alert: reserves down ≥20%, 5-minute volume up ≥30%.';\n  const result = document.createElement('p');\n  result.setAttribute('role', 'status');\n  result.textContent = view.source === 'sample' ? 'Synthetic example. No on-chain evidence.' :\n    'Withdrawal unconfirmed. A USD reserve drop can reflect price movement.';\n  detail.append(note, result);\n  if (view.evidenceEnabled && !view.stale) {\n    const button = document.createElement('button');\n    const query = new URLSearchParams({pool:pool.address, from:view.previousAt, to:view.observedAt});\n    button.type = 'button';\n    button.textContent = 'Check Solana (Orca)';\n    button.addEventListener('click', async () => {\n      button.disabled = true;\n      result.textContent = 'Checking public Solana records…';\n      try {\n        const response = await fetch('/api/evidence?' + query);\n        if (!response.ok) throw new Error();\n        const proof = await response.json();\n        if (proof.status === 'confirmed' && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(proof.signature)) {\n          const link = document.createElement('a');\n          link.href = 'https://explorer.solana.com/tx/' + proof.signature;\n          link.target = '_blank';\n          link.rel = 'noopener noreferrer';\n          link.textContent = 'Open Solana transaction';\n          result.textContent = 'Orca withdrawal recorded at ' + utc(proof.blockTime * 1000) +\n            '. This does not establish the cause or size of the USD reserve change. ';\n          result.append(link);\n        } else {\n          result.textContent = proof.status === 'busy' ? 'Withdrawal unconfirmed; retry in 30 seconds.' :\n            proof.status === 'stale' ? 'Withdrawal unconfirmed; refresh to check the current observation.' :\n            'Withdrawal unconfirmed. The limited Orca check cannot rule one out.';\n          button.disabled = proof.status === 'unconfirmed';\n          return;\n        }\n      } catch {\n        result.textContent = 'Withdrawal unconfirmed; Solana records unavailable.';\n        button.disabled = false;\n      }\n    });\n    detail.append(button);\n  }\n  cell.append(detail);\n}\n\n\nfunction render() {\n  rows.replaceChildren();\n  const selection = filter.checked ? pools.filter(pool => pool.alert) : pools;\n  if (!selection.length) {\n    const cell = rows.insertRow().insertCell();\n    cell.colSpan = 6;\n    cell.textContent = 'No matching observations.';\n    return;\n  }\n  for (const pool of selection) {\n    const row = rows.insertRow();\n    const reserveChange = pool.reserveDrop === null ? '—' : percent.format(-pool.reserveDrop);\n    const volumeChange = pool.volumeGrowth === null ? '—' : percent.format(pool.volumeGrowth);\n    const label = pool.alert ? 'Liquidity stress' : pool.reserveDrop === null || pool.volumeGrowth === null ? 'Insufficient baseline' : 'Below alert threshold';\n    [pool.name, usd.format(pool.reserve), reserveChange, volumeChange, label].forEach((value, index) => {\n      const cell = row.insertCell();\n      cell.textContent = value;\n      if (index === 4 && pool.alert) cell.className = 'alert';\n    });\n    const evidence = row.insertCell();\n    if (pool.alert) showEvidence(evidence, pool);\n    else evidence.textContent = '—';\n  }\n}\n\nasync function load() {\n  try {\n    const response = await fetch('/api/radar');\n    if (!response.ok) throw new Error('Response error');\n    const data = await response.json();\n    const when = new Date(data.observedAt ?? 0).toISOString();\n    status.textContent = data.source === 'sample' ? 'Sample mode · Synthetic data' :\n      data.source === 'coingecko' ? (data.stale ? 'Stale data' : 'Live data') + ' · CoinGecko · ' + when :\n        data.message;\n    if (view && data.source === view.source && data.observedAt === view.observedAt &&\n        data.previousAt === view.previousAt && data.stale === view.stale && data.source !== 'unavailable') return;\n    view = data;\n    pools = data.pools;\n  } catch {\n    status.textContent = 'Observations are unavailable.';\n    pools = [];\n    view = null;\n  }\n  render();\n}\nfilter.addEventListener('change', render);\nload();\nsetInterval(load, 60_000);\n"
};

const files = new Map([
  ['/', ['index.html','text/html; charset=utf-8']],
  ['/style.css', ['style.css','text/css; charset=utf-8']],
  ['/ui.js', ['ui.js','text/javascript; charset=utf-8']]
]);

const direct = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
let history = [];
if (direct && !sample) {
  try {
    history = JSON.parse(await readFile(stateFile, 'utf8'));
    if (!Array.isArray(history)) throw new Error('Invalid snapshot file');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

let pending;
let lastAttempt = 0;
let upstreamError = false;

async function refresh() {
  const response = await fetch(origin + '/api/v3/onchain/networks/solana/pools', {
    headers: { [keyHeader]: key, accept: 'application/json' },
    signal: AbortSignal.timeout(12_000)
  });
  if (!response.ok) throw new Error('CoinGecko request failed.');
  const pools = parsePools(await response.json());
  if (!pools.length) throw new Error('CoinGecko returned no comparable pools.');
  const snapshots = [...history.slice(-1), {source:'coingecko', time:Date.now(), pools}];
  await mkdir(dirname(stateFile), {recursive:true});
  await writeFile(stateFile + '.tmp', JSON.stringify(snapshots), {mode:0o600});
  await rename(stateFile + '.tmp', stateFile);
  history = snapshots;
}

function collect() {
  if (sample || !key) return;
  if (pending) return pending;
  if (Date.now() - lastAttempt < refreshMs) return;
  lastAttempt = Date.now();
  pending = refresh().then(() => { upstreamError = false; }).catch(() => {
    upstreamError = true;
  }).finally(() => { pending = undefined; });
  return pending;
}

if (direct && !sample && key) {
  collect();
  setInterval(collect, refreshMs).unref();
}

async function radar() {
  if (sample) {
    const {old, current} = sampleSnapshots(Date.now());
    return {source:'sample', observedAt:current.time, previousAt:old.time,
      pools:compareSnapshots(current, old)};
  }
  await collect();
  const [current, previous] = [...history].reverse();
  if (!current) return {source:'unavailable', pools:[],
    message:key ? 'Live data is temporarily unavailable.' : 'A CoinGecko API key is not configured.'};
  return {source:'coingecko', evidenceEnabled:process.env.RADAR_SOLANA_EVIDENCE === '1', observedAt:current.time, previousAt:previous?.time ?? null,
    stale:upstreamError || Date.now() - current.time > refreshMs * 2,
    pools:compareSnapshots(current, previous)};
}


let nextEvidenceCheck = 0;
let evidencePending = false;
const evidenceCache = new Map();

async function evidenceFor(url) {
  if (sample || process.env.RADAR_SOLANA_EVIDENCE !== '1') return {status:'disabled'};
  const address = url.searchParams.get('pool');
  const from = Number(url.searchParams.get('from'));
  const to = Number(url.searchParams.get('to'));
  const [previous, current] = history.slice(-2);
  if (!current || previous?.time !== from || current.time !== to ||
      Date.now() - to > refreshMs * 2 || upstreamError ||
      !compareSnapshots(current, previous).some(p => p.alert && p.address === address)) {
    return {status:'stale'};
  }
  const cacheKey = [address, from, to].join(':');
  if (evidenceCache.has(cacheKey)) return evidenceCache.get(cacheKey);
  if (evidencePending || Date.now() < nextEvidenceCheck) return {status:'busy'};
  nextEvidenceCheck = Date.now() + 30_000;
  evidencePending = true;
  try {
    const result = await checkWithdrawal(address, from, to);
    if (result.status === 'confirmed' || result.status === 'unconfirmed') {
      if (evidenceCache.size >= 32) evidenceCache.delete(evidenceCache.keys().next().value);
      evidenceCache.set(cacheKey, result);
    }
    return result;
  } finally { evidencePending = false; }
}

if (direct) createServer(async (req, res) => {
  const path = req.url?.split('?')[0];
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (path === '/api/evidence' && req.method === 'GET') {
    try {
      const result = await evidenceFor(new URL('http://localhost' + req.url));
      res.writeHead(200, {'Content-Type':'application/json', 'Cache-Control':'no-store'});
      res.end(JSON.stringify(result));
    } catch { res.writeHead(400).end(); }
    return;
  }
  if (path === '/api/radar' && req.method === 'GET') {
    try {
      res.writeHead(200, {'Content-Type':'application/json', 'Cache-Control':'no-store'});
      res.end(JSON.stringify(await radar()));
    } catch {
      res.end(JSON.stringify({source:'unavailable', pools:[], message:'Snapshot unavailable.'}));
    }
    return;
  }
  const asset = files.get(path);
  if (!asset || req.method !== 'GET') {
    res.writeHead(404).end();
    return;
  }
  try {
    const bytes = assets[asset[0]];
    res.writeHead(200, {'Content-Type':asset[1]});
    res.end(bytes);
  } catch {
    res.writeHead(500).end();
  }
}).listen(Number(process.env.PORT || 8080), process.env.HOST || '127.0.0.1');
