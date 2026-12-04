'use strict';
/**
 * config.js - networks, chain ids and environment settings.
 * All RPCs below are free public endpoints (no API key needed).
 * Add more networks by adding an entry to NETWORKS and an alias.
 */
require('dotenv').config();

const NETWORKS = {
  1: {
    name: 'Ethereum',
    symbol: 'ETH',
    rpcs: [
      'https://eth.llamarpc.com',
      'https://ethereum.publicnode.com',
      'https://rpc.ankr.com/eth',
    ],
    explorer: 'https://etherscan.io/tx/',
  },
  56: {
    name: 'BSC',
    symbol: 'BNB',
    rpcs: [
      'https://bsc-dataseed.binance.org',
      'https://bsc.publicnode.com',
      'https://bsc-dataseed1.defibit.io',
    ],
    explorer: 'https://bscscan.com/tx/',
  },
  8453: {
    name: 'Base',
    symbol: 'ETH',
    rpcs: [
      'https://mainnet.base.org',
      'https://base.publicnode.com',
      'https://base.llamarpc.com',
    ],
    explorer: 'https://basescan.org/tx/',
  },
  42161: {
    name: 'Arbitrum',
    symbol: 'ETH',
    rpcs: [
      'https://arb1.arbitrum.io/rpc',
      'https://arbitrum.publicnode.com',
      'https://arbitrum.llamarpc.com',
    ],
    explorer: 'https://arbiscan.io/tx/',
  },
  10: {
    name: 'Optimism',
    symbol: 'ETH',
    rpcs: [
      'https://mainnet.optimism.io',
      'https://optimism.publicnode.com',
      'https://optimism.llamarpc.com',
    ],
    explorer: 'https://optimistic.etherscan.io/tx/',
  },
  137: {
    name: 'Polygon',
    symbol: 'MATIC',
    rpcs: [
      'https://polygon-rpc.com',
      'https://polygon.publicnode.com',
      'https://polygon.llamarpc.com',
    ],
    explorer: 'https://polygonscan.com/tx/',
  },
};

const NETWORK_ALIASES = {
  eth: 1,
  ethereum: 1,
  bsc: 56,
  bnb: 56,
  base: 8453,
  arb: 42161,
  arbitrum: 42161,
  op: 10,
  optimism: 10,
  polygon: 137,
  matic: 137,
};

/** Resolve a network name, alias or chain id to a chain id, or null. */
function resolveNetwork(input) {
  if (input === undefined || input === null) return null;
  const s = String(input).trim().toLowerCase();
  if (NETWORK_ALIASES[s] !== undefined) return NETWORK_ALIASES[s];
  const n = Number(s);
  if (Number.isInteger(n) && NETWORKS[n]) return n;
  return null;
}

function envInt(name, def) {
  const v = parseInt(process.env[name], 10);
  return Number.isFinite(v) ? v : def;
}

function envStr(name, def) {
  const v = process.env[name];
  return v === undefined || v === '' ? def : v;
}

const config = {
  telegramBotToken: envStr('TELEGRAM_BOT_TOKEN', ''),
  wcProjectId: envStr('WC_PROJECT_ID', ''),
  ownerIds: envStr('OWNER_TELEGRAM_ID', '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  dbPath: envStr('DB_PATH', './data/mintbot.db'),
  gasBumpPercent: envInt('GAS_BUMP_PERCENT', 20),
  maxFeeGwei: envInt('MAX_FEE_GWEI', 500),
  gasLimitBufferPercent: envInt('GAS_LIMIT_BUFFER_PERCENT', 20),
  pollIntervalMs: envInt('POLL_INTERVAL_MS', 500),
  prepareSeconds: envInt('PREPARE_SECONDS', 60),
  hotWalletMode: envStr('HOT_WALLET_MODE', 'off').toLowerCase(),
  hotWalletFile: envStr('HOT_WALLET_FILE', './data/hotwallet.enc.json'),
  hotWalletPassword: envStr('HOT_WALLET_PASSWORD', ''),
  rpcTimeoutMs: envInt('RPC_TIMEOUT_MS', 8000),
};

/** Returns a list of missing required settings (empty when all good). */
function validateConfig() {
  const missing = [];
  if (!config.telegramBotToken) missing.push('TELEGRAM_BOT_TOKEN');
  if (!config.wcProjectId) missing.push('WC_PROJECT_ID');
  if (config.ownerIds.length === 0) missing.push('OWNER_TELEGRAM_ID');
  return missing;
}

module.exports = { NETWORKS, NETWORK_ALIASES, resolveNetwork, config, validateConfig };
