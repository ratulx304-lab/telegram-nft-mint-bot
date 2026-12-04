'use strict';
/**
 * mint.js - the scheduler: pre-checks upcoming mints and fires due mints.
 *
 * WalletConnect mode (default): the bot sends the pre-built transaction to
 * the connected wallet the moment the time arrives. The user approves it
 * in their wallet app (one tap). Fast and safe.
 *
 * Hot wallet mode (optional): the bot signs and sends by itself using an
 * encrypted key stored on the server. Fully automatic, but only use a
 * separate small wallet for this. See README.
 */
const fs = require('fs');
const { ethers } = require('ethers');
const { NETWORKS, config } = require('./config');
const { getProvider, checkEligibility, buildMintTx, sleep } = require('./chain');
const { requestTransaction } = require('./walletconnect');
const { decryptPrivateKey } = require('./crypto');

const FIRE_RETRY_SECONDS = 60;
const warnedJobs = new Set();

async function loadHotWallet() {
  if (config.hotWalletMode === 'off') return null;
  if (!fs.existsSync(config.hotWalletFile)) {
    throw new Error('Hot wallet file not found. Run "npm run encrypt-key" first (see README).');
  }
  if (!config.hotWalletPassword) {
    throw new Error('HOT_WALLET_PASSWORD is not set in .env.');
  }
  const enc = JSON.parse(fs.readFileSync(config.hotWalletFile, 'utf8'));
  return decryptPrivateKey(enc, config.hotWalletPassword);
}

/** Pre-check mints that fire soon and warn the user if something is wrong. */
async function prepareJobs(ctx) {
  const { db, bot } = ctx;
  const upcoming = db.listUpcomingSchedules(config.prepareSeconds);
  for (const job of upcoming) {
    if (warnedJobs.has(job.id)) continue;
    warnedJobs.add(job.id);
    try {
      let walletAddress = null;
      if (job.mode === 'hot') {
        const key = await loadHotWallet();
        walletAddress = new ethers.Wallet(key).address;
      } else {
        const session = db.getSession();
        if (!session) {
          await bot.sendMessage(
            job.chat_id,
            `Warning: mint #${job.id} fires in under a minute but no wallet is connected. Use /connect now or the mint will fail.`
          );
          continue;
        }
        walletAddress = session.accounts[0];
      }
      const elig = await checkEligibility({
        chainId: job.chain_id,
        contract: job.contract,
        walletAddress,
        qty: job.qty,
        priceWei: job.price_wei,
        mintFn: job.mint_fn,
      });
      if (!elig.ok) {
        await bot.sendMessage(
          job.chat_id,
          `Warning: mint #${job.id} fires soon, but the pre-check found problems:\n- ${elig.issues.join('\n- ')}\nThe bot will still try when the time arrives.`
        );
      }
    } catch (err) {
      // Pre-checks are best effort; the fire step reports real errors.
      console.error(`prepare job #${job.id} failed:`, err.message);
    }
  }
}

/** Fire one due schedule. Updates the DB and notifies the chat. */
async function fireSchedule(ctx, job) {
  const { db, bot, wc } = ctx;
  const net = NETWORKS[job.chain_id];
  const mark = (status, extra = {}) => db.updateSchedule(job.id, { status, ...extra });

  try {
    let walletAddress;
    let hotKey = null;
    if (job.mode === 'hot') {
      hotKey = await loadHotWallet();
      walletAddress = new ethers.Wallet(hotKey).address;
    } else {
      const session = db.getSession();
      if (!session) throw new Error('No wallet connected. Use /connect first.');
      walletAddress = session.accounts[0];
    }

    // Pre-flight: keep retrying briefly in case the sale opens seconds late.
    const deadline = Date.now() + FIRE_RETRY_SECONDS * 1000;
    let built = null;
    let lastErr = null;
    while (Date.now() < deadline) {
      try {
        const elig = await checkEligibility({
          chainId: job.chain_id,
          contract: job.contract,
          walletAddress,
          qty: job.qty,
          priceWei: job.price_wei,
          mintFn: job.mint_fn,
        });
        if (elig.ok) {
          built = await buildMintTx({
            chainId: job.chain_id,
            contract: job.contract,
            walletAddress,
            qty: job.qty,
            mintFn: job.mint_fn,
            priceWei: elig.priceWei,
            gasBumpPct: job.gas_bump_pct,
            maxFeeGwei: config.maxFeeGwei,
          });
          break;
        }
        lastErr = new Error(elig.issues.join(' '));
      } catch (err) {
        lastErr = err;
      }
      await sleep(2000);
    }
    if (!built) {
      throw new Error(
        `Pre-flight checks did not pass within ${FIRE_RETRY_SECONDS}s. Last problem: ${lastErr ? lastErr.message : 'unknown'}`
      );
    }

    const tx = { ...built.tx, from: walletAddress };
    let hash;
    if (job.mode === 'hot') {
      const provider = await getProvider(job.chain_id);
      const wallet = new ethers.Wallet(hotKey, provider);
      const sent = await wallet.sendTransaction(tx);
      hash = sent.hash;
    } else {
      const session = db.getSession();
      if (!session) throw new Error('Wallet disconnected before the mint fired.');
      hash = await requestTransaction(wc, session.topic, job.chain_id, tx);
    }

    mark('fired', { tx_hash: hash });
    await bot.sendMessage(
      job.chat_id,
      `Mint sent!\n${job.qty}x on ${net.name}\nTx: ${net.explorer}${hash}`
    );

    const provider = await getProvider(job.chain_id);
    const receipt = await provider.waitForTransaction(hash, 1, 180000).catch(() => null);
    if (receipt && receipt.status === 1) {
      mark('done', { tx_hash: hash });
      await bot.sendMessage(
        job.chat_id,
        `Mint confirmed! ${job.qty}x minted on ${net.name}.\nTx: ${net.explorer}${hash}`
      );
    } else if (receipt) {
      mark('failed', { tx_hash: hash, error: 'Transaction reverted on-chain.' });
      await bot.sendMessage(
        job.chat_id,
        `Mint failed: the transaction reverted on-chain.\nTx: ${net.explorer}${hash}`
      );
    } else {
      mark('done', { tx_hash: hash });
      await bot.sendMessage(
        job.chat_id,
        `Mint sent, but confirmation is slow. Check the explorer:\n${net.explorer}${hash}`
      );
    }
  } catch (err) {
    mark('failed', { error: err.message });
    await bot
      .sendMessage(job.chat_id, `Mint #${job.id} failed: ${err.message}`)
      .catch(() => {});
  }
}

/** Find due schedules and fire them (called on every poll tick). */
async function checkDueJobs(ctx) {
  const now = new Date().toISOString();
  const due = ctx.db.listDueSchedules(now);
  for (const job of due) {
    ctx.db.updateSchedule(job.id, { status: 'firing' });
    fireSchedule(ctx, job).catch((err) =>
      console.error(`fire job #${job.id} error:`, err.message)
    );
  }
}

module.exports = { prepareJobs, fireSchedule, checkDueJobs };
