'use strict';
/**
 * scripts/encrypt-key.js - one-time setup for the OPTIONAL hot wallet mode.
 *
 * Usage: npm run encrypt-key
 * It asks for the private key and an encryption password (both hidden),
 * then saves the encrypted key to data/hotwallet.enc.json (0600).
 *
 * WARNING: only use a separate small wallet for this. Never use your main
 * wallet. The key lives on the server, encrypted, but anyone with the
 * password and the file can spend from that wallet.
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { encryptPrivateKey } = require('../src/crypto');

function askHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const stdin = process.stdin;
    process.stdout.write(question);
    stdin.setRawMode(true);
    let input = '';
    const onData = (chunk) => {
      const ch = chunk.toString('utf8');
      if (ch === '\n' || ch === '\r' || ch === '\u0004') {
        stdin.setRawMode(false);
        stdin.removeListener('data', onData);
        rl.close();
        process.stdout.write('\n');
        resolve(input);
      } else if (ch === '\u0003') {
        process.exit(1);
      } else if (ch === '\u007f') {
        input = input.slice(0, -1);
      } else {
        input += ch;
        process.stdout.write('*');
      }
    };
    stdin.on('data', onData);
  });
}

async function main() {
  const outFile = process.argv[2] || path.join(__dirname, '..', 'data', 'hotwallet.enc.json');
  console.log('Hot wallet setup (optional). Only use a separate small wallet.');
  const key = await askHidden('Paste the hot wallet private key (hidden, 0x...): ');
  const password = await askHidden('Set an encryption password (min 8 characters): ');
  const password2 = await askHidden('Repeat the encryption password: ');
  if (password !== password2) {
    console.error('Passwords do not match.');
    process.exit(1);
  }
  const enc = encryptPrivateKey(key.trim(), password);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(enc, null, 2), { mode: 0o600 });
  const { ethers } = require('ethers');
  console.log('Saved encrypted key to', outFile);
  console.log('Wallet address:', new ethers.Wallet(key.trim()).address);
  console.log('Now set HOT_WALLET_MODE=optional and HOT_WALLET_PASSWORD in your .env to use it.');
}

main().catch((err) => {
  console.error('Error:', err.message);
  process.exit(1);
});
