'use strict';
/**
 * test/selftest.js - offline self-tests. Run with: npm test
 * No network, no Telegram token and no real wallet needed.
 * Set LIVE_TEST=1 to also try a read-only RPC call (free, no spending).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { NETWORKS, resolveNetwork, validateConfig } = require('../src/config');
const { openDb } = require('../src/db');
const { encryptPrivateKey, decryptPrivateKey } = require('../src/crypto');
const { resolveMintCall } = require('../src/chain');
const { txToRpc } = require('../src/walletconnect');
const { parseScheduleArgs, parseFireTime } = require('../src/bot');

test('config: 6 networks are present with RPCs and explorers', () => {
  for (const id of [1, 56, 8453, 42161, 10, 137]) {
    assert.ok(NETWORKS[id], `network ${id} missing`);
    assert.ok(NETWORKS[id].rpcs.length >= 2, `network ${id} needs fallback RPCs`);
    assert.ok(NETWORKS[id].explorer.startsWith('https://'));
  }
});

test('config: network aliases resolve', () => {
  assert.equal(resolveNetwork('eth'), 1);
  assert.equal(resolveNetwork('bsc'), 56);
  assert.equal(resolveNetwork('base'), 8453);
  assert.equal(resolveNetwork('arbitrum'), 42161);
  assert.equal(resolveNetwork('optimism'), 10);
  assert.equal(resolveNetwork('polygon'), 137);
  assert.equal(resolveNetwork('137'), 137);
  assert.equal(resolveNetwork('nope'), null);
});

test('config: missing env is reported', () => {
  const missing = validateConfig();
  assert.ok(Array.isArray(missing));
  // In this test env there is no .env, so all three are missing.
  assert.ok(missing.includes('TELEGRAM_BOT_TOKEN'));
  assert.ok(missing.includes('WC_PROJECT_ID'));
  assert.ok(missing.includes('OWNER_TELEGRAM_ID'));
});

test('db: schedule create/list/cancel roundtrip', () => {
  const db = openDb(':memory:');
  const job = db.createSchedule({
    chat_id: 123,
    user_id: 456,
    contract: '0x1111111111111111111111111111111111111111',
    chain_id: 56,
    fire_at: new Date(Date.now() + 60000).toISOString(),
    qty: 2,
    price_wei: '50000000000000000',
    mint_fn: 'mint(uint256)',
    gas_bump_pct: 20,
    mode: 'wc',
  });
  assert.ok(job.id);
  assert.equal(job.status, 'pending');
  const pending = db.listSchedules(456, 'pending');
  assert.equal(pending.length, 1);
  const cancelled = db.cancelSchedule(job.id, 456);
  assert.ok(cancelled);
  assert.equal(db.listSchedules(456, 'pending').length, 0);
  db.close();
});

test('db: session save/get/clear roundtrip', () => {
  const db = openDb(':memory:');
  assert.equal(db.getSession(), null);
  db.saveSession({ topic: 'abc', accounts: ['0x1111111111111111111111111111111111111111'], chains: ['eip155:56'] });
  const s = db.getSession();
  assert.equal(s.topic, 'abc');
  assert.equal(s.accounts[0], '0x1111111111111111111111111111111111111111');
  db.clearSession();
  assert.equal(db.getSession(), null);
  db.close();
});

test('crypto: encrypt/decrypt roundtrip and wrong password fails', () => {
  const key = '0x' + 'ab'.repeat(32);
  const enc = encryptPrivateKey(key, 'correct horse battery staple');
  assert.equal(enc.version, 1);
  assert.equal(decryptPrivateKey(enc, 'correct horse battery staple'), key);
  assert.throws(() => decryptPrivateKey(enc, 'wrong password'));
  assert.throws(() => encryptPrivateKey('not-a-key', 'correct horse battery staple'));
  assert.throws(() => encryptPrivateKey(key, 'short'));
});

test('chain: resolveMintCall builds correct calldata', () => {
  const wallet = '0x1111111111111111111111111111111111111111';
  const { ethers } = require('ethers');
  const a = resolveMintCall('mint(uint256)', wallet, 2);
  const iface = new ethers.Interface(['function mint(uint256)']);
  assert.equal(a.data, iface.encodeFunctionData('mint', [2n]));
  const b = resolveMintCall('mint(address,uint256)', wallet, 3);
  const iface2 = new ethers.Interface(['function mint(address,uint256)']);
  assert.equal(b.data, iface2.encodeFunctionData('mint', [wallet, 3n]));
  const c = resolveMintCall('publicMint(uint256)', wallet, 1);
  assert.ok(c.data.startsWith('0x'));
  assert.throws(() => resolveMintCall('mint(string)', wallet, 1));
  assert.throws(() => resolveMintCall('not-a-function', wallet, 1));
});

test('walletconnect: txToRpc converts BigInts to hex', () => {
  const tx = {
    from: '0x1111111111111111111111111111111111111111',
    to: '0x2222222222222222222222222222222222222222',
    data: '0x1234',
    value: 50000000000000000n,
    gasLimit: 200000n,
    maxFeePerGas: 5000000000n,
    maxPriorityFeePerGas: 1000000000n,
  };
  const rpc = txToRpc(tx);
  assert.equal(rpc.value, '0xb1a2bc2ec50000');
  assert.equal(rpc.gas, '0x30d40');
  assert.equal(rpc.maxFeePerGas, '0x12a05f200');
  assert.equal(rpc.from, tx.from);
});

test('bot: parseFireTime handles relative and absolute times', () => {
  const rel = parseFireTime(['in', '30m']);
  assert.ok(rel instanceof Date);
  assert.ok(rel.getTime() > Date.now() + 29 * 60000);
  const abs = parseFireTime(['2026-12-06', '14:00']);
  assert.equal(abs.toISOString(), '2026-12-06T14:00:00.000Z');
  assert.equal(parseFireTime(['tomorrow']), null);
  assert.equal(parseFireTime(['in', '5x']), null);
});

test('bot: parseScheduleArgs accepts a full command', () => {
  const r = parseScheduleArgs(
    '/schedule 0x1111111111111111111111111111111111111111 bsc 2026-12-06 14:00 2 0.05'
  );
  assert.equal(r.ok, true);
  assert.equal(r.data.chainId, 56);
  assert.equal(r.data.qty, 2);
  assert.equal(r.data.mode, 'wc');
  assert.equal(r.data.mintFn, 'mint(uint256)');
  assert.ok(r.data.priceWei);
});

test('bot: parseScheduleArgs accepts relative time and hot mode', () => {
  const r = parseScheduleArgs(
    '/schedule 0x1111111111111111111111111111111111111111 eth in 30m 1 0.1 publicMint(uint256) hot'
  );
  assert.equal(r.ok, true);
  assert.equal(r.data.chainId, 1);
  assert.equal(r.data.mode, 'hot');
  assert.equal(r.data.mintFn, 'publicMint(uint256)');
});

test('bot: parseScheduleArgs rejects bad input', () => {
  assert.equal(parseScheduleArgs('/schedule').ok, false);
  assert.equal(
    parseScheduleArgs('/schedule not-an-address bsc 2026-12-06 14:00 1').ok,
    false
  );
  assert.equal(
    parseScheduleArgs('/schedule 0x1111111111111111111111111111111111111111 nowhere 2026-12-06 14:00 1').ok,
    false
  );
  assert.equal(
    parseScheduleArgs('/schedule 0x1111111111111111111111111111111111111111 bsc 2020-01-01 00:00 1').ok,
    false
  );
  assert.equal(
    parseScheduleArgs('/schedule 0x1111111111111111111111111111111111111111 bsc 2026-12-06 14:00 0').ok,
    false
  );
});

// Optional live check: read-only, free, no spending.
test('live (optional): BSC public RPC answers', { skip: process.env.LIVE_TEST !== '1' }, async () => {
  const { getProvider } = require('../src/chain');
  const provider = await getProvider(56);
  const block = await provider.getBlockNumber();
  assert.ok(block > 0, 'block number should be positive');
});
