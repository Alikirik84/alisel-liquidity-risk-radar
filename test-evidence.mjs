import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
process.env.RADAR_SAMPLE = '1';
const {withdrawalEvent, checkWithdrawal} = await import('./app.mjs');
const program = 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc';
const pool = '11111111111111111111111111111111'; // synthetic fixture, not a trading pool
const sig = '1'.repeat(88);
const from = 100_000, to = 120_000;
function tx({owner = program, blockTime = 110, out = 50n, wrongPool = false, err = null} = {}) {
  const data = Buffer.alloc(128);
  createHash('sha256').update('event:LiquidityDecreased').digest().copy(data, 0, 0, 8);
  if (wrongPool) data[8] = 42;
  data.writeBigUInt64LE(200n, 80);
  data.writeBigUInt64LE(out, 96);
  return {slot:123,blockTime,transaction:{signatures:[sig]},meta:{err,logMessages:[
    'Program '+owner+' invoke [1]', 'Program data: '+data.toString('base64'), 'Program '+owner+' success'
  ]}};
}
test('confirms positive matching finalized transaction evidence', async () => {
  const methods = [];
  const verdict = await checkWithdrawal(pool,from,to, async (method, params) => {
    methods.push(method);
    assert.equal(params[1].commitment,'finalized');
    return method === 'getTransaction' ? tx() : [{signature:sig,err:null,blockTime:110,confirmationStatus:'finalized'}];
  });
  assert.deepEqual(methods,['getSignaturesForAddress','getTransaction']);
  assert.deepEqual(verdict,{status:'confirmed',signature:sig,slot:123,blockTime:110});
});
test('rejects a different pool, emitting program, signature or failed transaction', () => {
  for (const opts of [{wrongPool:true},{owner:pool},{err:{InstructionError:[]}},{out:0n}]) {
    assert.equal(withdrawalEvent(tx(opts),sig,pool,from,to),null);
  }
  assert.equal(withdrawalEvent(tx(),'2'.repeat(88),pool,from,to),null);
});
test('rejects events at or beyond the window edges', () => {
  for (const blockTime of [99,100,120,121,null]) {
    assert.equal(withdrawalEvent(tx({blockTime}),sig,pool,from,to),null);
  }
});
test('rejects a CPI-only, truncated, or rolled-back event', () => {
  const item = tx();
  const [invoke, data, success] = item.meta.logMessages;
  item.meta.logMessages = ['Program '+pool+' invoke [1]',invoke.replace('[1]','[2]'),data,success,'Program '+pool+' success'];
  assert.equal(withdrawalEvent(item,sig,pool,from,to),null);
  item.meta.logMessages = [invoke,data];
  assert.equal(withdrawalEvent(item,sig,pool,from,to),null);
  item.meta.logMessages = [invoke,data,'Program '+program+' failed: incomplete'];
  assert.equal(withdrawalEvent(item,sig,pool,from,to),null);
});
test('RPC failures and no evidence never confirm a withdrawal', async () => {
  assert.deepEqual(await checkWithdrawal(pool,from,to,()=>{throw Error()}),{status:'unavailable'});
  assert.deepEqual(await checkWithdrawal(pool,from,to,()=>[]),{status:'unconfirmed'});
  assert.deepEqual(await checkWithdrawal(pool,from,to,()=>[{signature:sig, blockTime:110, err:null, confirmationStatus:'confirmed'}]),{status:'unconfirmed'});
});
test('does not exceed six transaction lookups and skips malformed pool input', async () => {
  let count = 0;
  const row = {signature:sig,blockTime:110,err:null,confirmationStatus:'finalized'};
  const rpc = method => { count++; return method === 'getTransaction' ? null : Array(12).fill(row); };
  assert.deepEqual(await checkWithdrawal(pool,from,to,rpc),{status:'unconfirmed'});
  assert.equal(count,7);
  await checkWithdrawal('bad',from,to,rpc);
  assert.equal(count,7);
});