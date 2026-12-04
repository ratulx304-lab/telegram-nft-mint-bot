'use strict';
/**
 * bot.js - Telegram command handlers. All messages are in simple English.
 * Commands: /start /connect /disconnect /wallet /schedule /list /cancel /help
 */
const QRCode = require('qrcode');
const { ethers } = require('ethers');
const { NETWORKS, resolveNetwork, config } = require('./config');
const { isAddress, checkEligibility, probePrice, getProvider } = require('./chain');
const { createPairing, disconnectSession } = require('./walletconnect');

function shortAddress(addr) {
  return addr ? `${addr.slice(0, 6)}...${addr.slice(-4)}` : '';
}

function formatCountdown(fireAtIso) {
  const ms = new Date(fireAtIso).getTime() - Date.now();
  if (ms <= 0) return 'now';
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const parts = [];
  if (d) parts.push(`${d}d`);
  if (h) parts.push(`${h}h`);
  if (m) parts.push(`${m}m`);
  parts.push(`${sec}s`);
  return parts.join(' ');
}

/**
 * Parse a fire time from tokens.
 * Accepts: "in 30m" / "in 2h" / "in 90s" or "YYYY-MM-DD HH:MM" (UTC).
 * Returns a Date or null.
 */
function parseFireTime(tokens) {
  if (!tokens || tokens.length === 0) return null;
  if (tokens[0].toLowerCase() === 'in' && tokens[1]) {
    const m = tokens[1].match(/^(\d+)([smh])$/i);
    if (!m) return null;
    const n = parseInt(m[1], 10);
    const unit = m[2].toLowerCase();
    const ms = unit === 's' ? n * 1000 : unit === 'm' ? n * 60000 : n * 3600000;
    return new Date(Date.now() + ms);
  }
  if (tokens.length >= 2) {
    const dateMatch = tokens[0].match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const timeMatch = tokens[1].match(/^(\d{2}):(\d{2})(?::(\d{2}))?$/);
    if (!dateMatch || !timeMatch) return null;
    const d = new Date(
      Date.UTC(
        parseInt(dateMatch[1], 10),
        parseInt(dateMatch[2], 10) - 1,
        parseInt(dateMatch[3], 10),
        parseInt(timeMatch[1], 10),
        parseInt(timeMatch[2], 10),
        timeMatch[3] ? parseInt(timeMatch[3], 10) : 0
      )
    );
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

/**
 * Parse /schedule arguments.
 * Usage: /schedule <contract> <network> <time...> <qty> [price] [mintFn] [hot]
 * Time can be: in 30m | in 2h | 2026-12-06 14:00 (UTC)
 * Returns { ok, error, data }.
 */
function parseScheduleArgs(text) {
  const parts = text.trim().split(/\s+/).slice(1); // drop "/schedule"
  if (parts.length < 4) {
    return {
      ok: false,
      error:
        'Usage: /schedule <contract> <network> <time> <qty> [price] [mintFn] [hot]\n' +
        'Example: /schedule 0x1234...abcd bsc 2026-12-06 14:00 2 0.05\n' +
        'Or: /schedule 0x1234...abcd eth in 30m 1\n' +
        'Time is UTC. Price is in the native token (ETH, BNB...). mintFn defaults to mint(uint256).',
    };
  }
  const contract = parts[0];
  if (!isAddress(contract)) {
    return { ok: false, error: 'That contract address is not valid. It must start with 0x and be 42 characters.' };
  }
  const chainId = resolveNetwork(parts[1]);
  if (!chainId) {
    return {
      ok: false,
      error: `Unknown network "${parts[1]}". Use one of: eth, bsc, base, arbitrum, optimism, polygon (or a chain id).`,
    };
  }

  // Time: "in 30m" takes 2 tokens, "YYYY-MM-DD HH:MM" takes 2 tokens.
  let fireAt = null;
  let used = 0;
  if (parts[2] && parts[2].toLowerCase() === 'in') {
    fireAt = parseFireTime([parts[2], parts[3]]);
    used = 4;
  } else {
    fireAt = parseFireTime([parts[2], parts[3]]);
    used = 4;
  }
  if (!fireAt) {
    return { ok: false, error: 'Time format is wrong. Use "in 30m" or "2026-12-06 14:00" (UTC).' };
  }
  if (fireAt.getTime() <= Date.now() + 5000) {
    return { ok: false, error: 'The mint time must be in the future (at least a few seconds from now).' };
  }

  const qty = parseInt(parts[used], 10);
  if (!Number.isInteger(qty) || qty < 1 || qty > 100) {
    return { ok: false, error: 'Quantity must be a whole number from 1 to 100.' };
  }

  let priceWei = null;
  let mintFn = 'mint(uint256)';
  let mode = 'wc';
  for (const token of parts.slice(used + 1)) {
    const lower = token.toLowerCase();
    if (lower === 'hot') {
      mode = 'hot';
    } else if (/^[a-zA-Z0-9_]+\(.*\)$/.test(token)) {
      mintFn = token;
    } else if (/^\d+(\.\d+)?$/.test(token)) {
      priceWei = ethers.parseEther(token).toString();
    } else {
      return { ok: false, error: `I do not understand "${token}". Price must be a number, mint function like mint(uint256), or the word hot.` };
    }
  }

  return {
    ok: true,
    data: { contract, chainId, fireAt, qty, priceWei, mintFn, mode },
  };
}

function registerHandlers(ctx) {
  const { bot, db, wc } = ctx;
  const ownerIds = new Set(config.ownerIds.map((id) => Number(id)));

  function isOwner(msg) {
    return ownerIds.has(msg.from.id);
  }

  function guard(msg) {
    if (!isOwner(msg)) {
      bot.sendMessage(msg.chat.id, 'This bot is private. Only its owner can use it.');
      return false;
    }
    return true;
  }

  bot.onText(/^\/start/, async (msg) => {
    if (!guard(msg)) return;
    await bot.sendMessage(
      msg.chat.id,
      'Welcome to the NFT Mint Bot.\n\n' +
        'I mint NFTs for you at the exact time you choose, before others can.\n\n' +
        'How it works:\n' +
        '1. /connect - link your wallet (WalletConnect, no seed phrase needed)\n' +
        '2. /schedule - give me the NFT contract, network, time and quantity\n' +
        '3. I fire the mint the moment the time arrives.\n\n' +
        'Safety: I never ask for your seed phrase or private key. Your keys stay in your wallet.\n\n' +
        'Commands:\n' +
        '/connect - link your wallet\n' +
        '/disconnect - unlink your wallet\n' +
        '/wallet - show your wallet and balances\n' +
        '/schedule - schedule a mint\n' +
        '/list - show your scheduled mints\n' +
        '/cancel - cancel a scheduled mint\n' +
        '/help - show this help'
    );
  });

  bot.onText(/^\/help/, async (msg) => {
    if (!guard(msg)) return;
    await bot.sendMessage(
      msg.chat.id,
      'Commands:\n' +
        '/connect - link your wallet with WalletConnect\n' +
        '/disconnect - unlink your wallet and clear the session\n' +
        '/wallet - show your wallet address and balances\n' +
        '/schedule <contract> <network> <time> <qty> [price] [mintFn] [hot]\n' +
        '  Example: /schedule 0x1234...abcd bsc 2026-12-06 14:00 2 0.05\n' +
        '  Or: /schedule 0x1234...abcd eth in 30m 1\n' +
        '  Time is UTC. Networks: eth, bsc, base, arbitrum, optimism, polygon.\n' +
        '/list - show your scheduled mints\n' +
        '/cancel <id> - cancel a scheduled mint'
    );
  });

  bot.onText(/^\/connect/, async (msg) => {
    if (!guard(msg)) return;
    const chatId = msg.chat.id;
    const existing = db.getSession();
    if (existing) {
      await bot.sendMessage(
        chatId,
        `A wallet is already connected: ${shortAddress(existing.accounts[0])}\nUse /disconnect first if you want to connect a different wallet.`
      );
      return;
    }
    try {
      const { uri, approval } = await createPairing(wc);
      const qr = await QRCode.toBuffer(uri, { type: 'png', width: 320 });
      await bot.sendPhoto(chatId, qr, {
        caption: 'Scan this QR code with your wallet app (MetaMask, Trust Wallet, Binance Wallet, etc.) to connect.',
      });
      await bot.sendMessage(
        chatId,
        'Or copy this link into your wallet app:\n' + uri + '\n\nWaiting for approval in your wallet...'
      );
      approval()
        .then(async (session) => {
          const accounts = session.namespaces.eip155
            ? session.namespaces.eip155.accounts.map((a) => a.split(':')[2])
            : [];
          const chains = session.namespaces.eip155
            ? session.namespaces.eip155.chains || []
            : [];
          db.saveSession({ topic: session.topic, accounts, chains });
          await bot.sendMessage(
            chatId,
            `Wallet connected: ${shortAddress(accounts[0])}\nYou can now use /schedule to set up a mint.`
          );
        })
        .catch(async () => {
          await bot.sendMessage(
            chatId,
            'Connection was rejected or timed out. Try /connect again.'
          );
        });
    } catch (err) {
      await bot.sendMessage(chatId, `Could not start the connection: ${err.message}`);
    }
  });

  bot.onText(/^\/disconnect/, async (msg) => {
    if (!guard(msg)) return;
    const chatId = msg.chat.id;
    const session = db.getSession();
    if (!session) {
      await bot.sendMessage(chatId, 'No wallet is connected.');
      return;
    }
    await disconnectSession(wc, session.topic);
    db.clearSession();
    await bot.sendMessage(
      chatId,
      `Wallet disconnected: ${shortAddress(session.accounts[0])}\nThe session is cleared. Use /connect to link a wallet again.`
    );
  });

  bot.onText(/^\/wallet/, async (msg) => {
    if (!guard(msg)) return;
    const chatId = msg.chat.id;
    const session = db.getSession();
    if (!session) {
      await bot.sendMessage(chatId, 'No wallet connected. Use /connect to link your wallet.');
      return;
    }
    const address = session.accounts[0];
    const lines = [`Wallet: ${address}`, ''];
    const checks = Object.entries(NETWORKS).map(async ([id, net]) => {
      try {
        const provider = await getProvider(Number(id));
        const bal = await provider.getBalance(address);
        return `${net.name}: ${ethers.formatEther(bal)} ${net.symbol}`;
      } catch {
        return `${net.name}: unavailable`;
      }
    });
    const results = await Promise.all(checks);
    lines.push(...results);
    lines.push('');
    lines.push('Use /disconnect to unlink this wallet.');
    await bot.sendMessage(chatId, lines.join('\n'));
  });

  bot.onText(/^\/schedule/, async (msg) => {
    if (!guard(msg)) return;
    const chatId = msg.chat.id;
    const parsed = parseScheduleArgs(msg.text);
    if (!parsed.ok) {
      await bot.sendMessage(chatId, parsed.error);
      return;
    }
    const { contract, chainId, fireAt, qty, priceWei, mintFn, mode } = parsed.data;
    const net = NETWORKS[chainId];

    if (mode === 'hot' && config.hotWalletMode === 'off') {
      await bot.sendMessage(
        chatId,
        'Hot wallet mode is off. Set HOT_WALLET_MODE=optional in .env and set up the hot wallet first (see README).'
      );
      return;
    }
    if (mode === 'hot' && config.hotWalletMode === 'default') {
      // default mode already uses hot wallet; fine.
    }
    if (mode === 'wc') {
      const session = db.getSession();
      if (!session) {
        await bot.sendMessage(chatId, 'No wallet connected. Use /connect first, then schedule your mint.');
        return;
      }
    }

    await bot.sendMessage(chatId, 'Checking the contract on-chain, please wait...');
    let detectedPrice = priceWei;
    try {
      if (detectedPrice === null) {
        const provider = await getProvider(chainId);
        const p = await probePrice(provider, contract);
        if (p !== null) detectedPrice = p.toString();
      }
    } catch {
      // Price probe failure is not fatal; the fire step re-checks.
    }
    if (detectedPrice === null) {
      await bot.sendMessage(
        chatId,
        'I could not detect the mint price on-chain. Please schedule again and include the price, for example:\n' +
          `/schedule ${contract} ${net.name.toLowerCase()} ${fireAt.toISOString().slice(0, 16).replace('T', ' ')} ${qty} 0.05`
      );
      return;
    }

    const job = db.createSchedule({
      chat_id: chatId,
      user_id: msg.from.id,
      contract,
      chain_id: chainId,
      fire_at: fireAt.toISOString(),
      qty,
      price_wei: detectedPrice,
      mint_fn: mintFn,
      gas_bump_pct: config.gasBumpPercent,
      mode,
    });

    // Quick eligibility warning (non-blocking: the sale may open later).
    let warning = '';
    try {
      const walletAddress =
        mode === 'hot'
          ? null
          : db.getSession().accounts[0];
      if (walletAddress) {
        const elig = await checkEligibility({
          chainId,
          contract,
          walletAddress,
          qty,
          priceWei: detectedPrice,
          mintFn,
        });
        if (!elig.ok) {
          warning = `\n\nHeads up, the pre-check found:\n- ${elig.issues.join('\n- ')}\nI will still try at the scheduled time.`;
        }
      }
    } catch {
      // Non-blocking.
    }

    await bot.sendMessage(
      chatId,
      `Mint scheduled! #${job.id}\n` +
        `Contract: ${contract}\n` +
        `Network: ${net.name}\n` +
        `Time (UTC): ${fireAt.toISOString().replace('T', ' ').slice(0, 19)}\n` +
        `In: ${formatCountdown(fireAt.toISOString())}\n` +
        `Quantity: ${qty}\n` +
        `Price each: ${ethers.formatEther(detectedPrice)} ${net.symbol}\n` +
        `Mint function: ${mintFn}\n` +
        `Mode: ${mode === 'hot' ? 'hot wallet (automatic)' : 'WalletConnect (approve in your wallet app)'}` +
        warning +
        `\n\nUse /list to see it, /cancel ${job.id} to cancel it.`
    );
  });

  bot.onText(/^\/list/, async (msg) => {
    if (!guard(msg)) return;
    const chatId = msg.chat.id;
    const pending = db.listSchedules(msg.from.id, 'pending');
    const recent = db.listRecent(msg.from.id, 5);
    const lines = [];
    if (pending.length === 0) {
      lines.push('No scheduled mints.');
    } else {
      lines.push('Scheduled mints:');
      for (const j of pending) {
        const net = NETWORKS[j.chain_id];
        lines.push(
          `#${j.id} | ${shortAddress(j.contract)} | ${net.name} | ${j.qty}x | fires in ${formatCountdown(j.fire_at)} | ${j.mode}`
        );
      }
    }
    if (recent.length > 0) {
      lines.push('');
      lines.push('Recent:');
      for (const j of recent) {
        const net = NETWORKS[j.chain_id];
        const extra = j.tx_hash ? ` | ${net.explorer}${j.tx_hash}` : '';
        lines.push(`#${j.id} | ${net.name} | ${j.status}${extra}`);
      }
    }
    await bot.sendMessage(chatId, lines.join('\n'));
  });

  bot.onText(/^\/cancel(?:\s+(\d+))?/, async (msg, match) => {
    if (!guard(msg)) return;
    const chatId = msg.chat.id;
    const id = match[1] ? parseInt(match[1], 10) : null;
    if (!id) {
      await bot.sendMessage(chatId, 'Usage: /cancel <id>\nSee your ids with /list.');
      return;
    }
    const row = db.cancelSchedule(id, msg.from.id);
    if (!row) {
      await bot.sendMessage(chatId, `Mint #${id} was not found or is no longer pending.`);
      return;
    }
    await bot.sendMessage(chatId, `Mint #${id} cancelled.`);
  });
}

module.exports = { registerHandlers, parseScheduleArgs, parseFireTime, formatCountdown };
