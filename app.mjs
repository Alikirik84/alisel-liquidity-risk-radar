import { createServer } from 'node:http';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const WINDOW_MS = 30 * 60 * 1000;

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

function compareSnapshots(current, previous) {
  const elapsed = previous ? current.time - previous.time : 0;
  const usable = previous && elapsed > 0 && elapsed <= WINDOW_MS && current.source === previous.source;
  const history = new Map(usable ? previous.pools.map(pool => [pool.address, pool]) : []);
  return current.pools.map(pool => {
    const before = history.get(pool.address);
    const reserveDrop = before?.reserve > 0 ? (before.reserve - pool.reserve) / before.reserve : null;
    const volumeGrowth = before?.volume > 0 ? (pool.volume - before.volume) / before.volume : null;
    const alert = reserveDrop !== null && volumeGrowth !== null &&
      reserveDrop >= 0.20 && volumeGrowth >= 0.30;
    return { ...pool, reserveDrop, volumeGrowth, alert };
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
  "index.html": "<!doctype html>\n<html lang=\"en\">\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>ALISEL Liquidity Risk Radar</title>\n<link rel=\"stylesheet\" href=\"/style.css\">\n<main>\n  <header><p class=\"brand\">ALISEL</p><h1>Liquidity Risk Radar</h1><p>Compare Solana pool liquidity and trading activity.</p></header>\n  <p id=\"source\" role=\"status\">Loading observations…</p>\n  <section>\n    <div class=\"section-head\"><h2>Solana pools</h2><label><input type=\"checkbox\" id=\"alerts\"> Alerts only</label></div>\n    <div class=\"table-wrap\"><table>\n      <thead><tr><th scope=\"col\">Pool</th><th scope=\"col\">Liquidity</th><th scope=\"col\">Liquidity change</th><th scope=\"col\">5 min volume change</th><th scope=\"col\">Signal</th></tr></thead>\n      <tbody id=\"pools\"></tbody>\n    </table></div>\n    <p class=\"method\">An alert marks a fall of at least 20% in USD-valued pool reserves alongside a rise of at least 30% in five-minute trading volume versus the prior valid observation. Reserve values can change with prices. An alert does not establish a withdrawal or manipulation.</p>\n  </section>\n  <footer>Market data by <a href=\"https://www.coingecko.com/en/api\">CoinGecko API</a> · Solana onchain pools</footer>\n</main>\n<script type=\"module\" src=\"/ui.js\"></script>\n</html>\n",
  "style.css": ":root{color-scheme:dark;background:#10151a;color:#eaf0f5;font:16px system-ui,sans-serif}\nbody{margin:0}main{width:min(1040px,calc(100% - 32px));margin:3.5rem auto}\nheader,.brand{margin-bottom:1rem}.brand{color:#80e0bd;font-weight:750;letter-spacing:.16em}\nh1{margin:0;font-size:clamp(2rem,6vw,3.8rem);line-height:1.06}h2{font-size:1.1rem}\nheader p:last-child,footer,.method{color:#a9b7c4}#source{color:#fbd797;border-left:3px solid;padding-left:.7rem}\n.section-head{display:flex;align-items:center;justify-content:space-between;gap:1rem}\n.table-wrap{overflow:auto;border:1px solid #33414b;border-radius:.5rem}table{width:100%;border-collapse:collapse}\nth,td{text-align:left;padding:.85rem;border-bottom:1px solid #26323d;white-space:nowrap}\nth{background:#1c252e;color:#c3d0dc;font-size:.85rem}td{font-variant-numeric:tabular-nums}\ntr:last-child td{border:0}.alert{color:#ffbd74;font-weight:700}.method,footer{font-size:.9rem;line-height:1.55}a{color:#80e0bd}\n",
  "ui.js": "const rows = document.querySelector('#pools');\nconst status = document.querySelector('#source');\nconst filter = document.querySelector('#alerts');\nconst usd = new Intl.NumberFormat('en', {style:'currency',currency:'USD',maximumFractionDigits:0});\nconst percent = new Intl.NumberFormat('en', {style:'percent',signDisplay:'exceptZero',maximumFractionDigits:1});\nlet pools = [];\n\nfunction render() {\n  rows.replaceChildren();\n  const selection = filter.checked ? pools.filter(pool => pool.alert) : pools;\n  if (!selection.length) {\n    const cell = rows.insertRow().insertCell();\n    cell.colSpan = 5;\n    cell.textContent = 'No matching observations.';\n    return;\n  }\n  for (const pool of selection) {\n    const row = rows.insertRow();\n    const reserveChange = pool.reserveDrop === null ? '—' : percent.format(-pool.reserveDrop);\n    const volumeChange = pool.volumeGrowth === null ? '—' : percent.format(pool.volumeGrowth);\n    const label = pool.alert ? 'Liquidity stress' : pool.reserveDrop === null || pool.volumeGrowth === null ? 'Insufficient baseline' : 'Below alert threshold';\n    [pool.name, usd.format(pool.reserve), reserveChange, volumeChange, label].forEach((value, index) => {\n      const cell = row.insertCell();\n      cell.textContent = value;\n      if (index === 4 && pool.alert) cell.className = 'alert';\n    });\n  }\n}\n\nasync function load() {\n  try {\n    const response = await fetch('/api/radar');\n    if (!response.ok) throw new Error('Response error');\n    const data = await response.json();\n    const when = new Date(data.observedAt ?? 0).toISOString();\n    status.textContent = data.source === 'sample' ? 'Sample mode · Synthetic data' :\n      data.source === 'coingecko' ? (data.stale ? 'Stale data' : 'Live data') + ' · CoinGecko · ' + when :\n        data.message;\n    pools = data.pools;\n  } catch {\n    status.textContent = 'Observations are unavailable.';\n    pools = [];\n  }\n  render();\n}\nfilter.addEventListener('change', render);\nload();\nsetInterval(load, 60_000);\n"
};

const files = new Map([
  ['/', ['index.html','text/html; charset=utf-8']],
  ['/style.css', ['style.css','text/css; charset=utf-8']],
  ['/ui.js', ['ui.js','text/javascript; charset=utf-8']]
]);

let history = [];
if (!sample) {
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

if (!sample && key) {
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
  return {source:'coingecko', observedAt:current.time, previousAt:previous?.time ?? null,
    stale:upstreamError || Date.now() - current.time > refreshMs * 2,
    pools:compareSnapshots(current, previous)};
}

createServer(async (req, res) => {
  const path = req.url?.split('?')[0];
  res.setHeader('X-Content-Type-Options', 'nosniff');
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
