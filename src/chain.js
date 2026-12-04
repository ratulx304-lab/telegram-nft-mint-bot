'use strict';
/**
 * chain.js - on-chain helpers: providers, eligibility checks, mint tx building.
 * All reads use free public RPCs. Nothing here ever asks for a seed phrase.
 */
const { ethers } = require('ethers');
const { NETWORKS, config } = require('./config');

const providerCache = new Map();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms: ${label}`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Get a working provider for a chain, trying each public RPC in order. */
async function getProvider(chainId) {
  if (providerCache.has(chainId)) return providerCache.get(chainId);
  const net = NETWORKS[chainId];
  if (!net) throw new Error(`Unsupported chain id ${chainId}`);
  let lastErr = null;
  for (const url of net.rpcs) {
    try {
      const provider = new ethers.JsonRpcProvider(url, chainId, { staticNetwork: true });
      await withTimeout(provider.getBlockNumber(), config.rpcTimeoutMs, `RPC ${url}`);
      providerCache.set(chainId, provider);
      return provider;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(
    `All public RPCs failed for ${net.name}. Last error: ${lastErr ? lastErr.message : 'unknown'}`
  );
}

function isAddress(value) {
  return typeof value === 'string' && ethers.isAddress(value);
}

// Common mint-price view functions found on NFT contracts.
const PRICE_FNS = [
  'mintPrice',
  'price',
  'cost',
  'publicPrice',
  'salePrice',
  'getPrice',
  'mintCost',
  'publicSalePrice',
];

// Common sale-active view functions.
const SALE_ACTIVE_FNS = [
  'saleIsActive',
  'publicSaleActive',
  'mintingActive',
  'isActive',
  'saleStarted',
  'isSaleActive',
  'publicMintActive',
];

const MAX_PER_WALLET_FNS = [
  'maxPerWallet',
  'maxMintPerWallet',
  'maxPerTx',
  'mintLimit',
  'walletLimit',
  'maxMintAmount',
  'maxMintPerAddress',
];

const MINTED_FNS = ['mintedBy', 'numberMinted', 'mintedCount', 'mintCount', 'minted'];

async function probeFirstUint(provider, contract, fnNames) {
  for (const fn of fnNames) {
    try {
      const c = new ethers.Contract(
        contract,
        [`function ${fn}() view returns (uint256)`],
        provider
      );
      const v = await withTimeout(c[fn].staticCall(), 5000, fn);
      return BigInt(v);
    } catch {
      // Try the next function name.
    }
  }
  return null;
}

async function probeFirstBool(provider, contract, fnNames) {
  for (const fn of fnNames) {
    try {
      const c = new ethers.Contract(
        contract,
        [`function ${fn}() view returns (bool)`],
        provider
      );
      const v = await withTimeout(c[fn].staticCall(), 5000, fn);
      return Boolean(v);
    } catch {
      // Try the next function name.
    }
  }
  return null;
}

async function probeMinted(provider, contract, walletAddress) {
  for (const fn of MINTED_FNS) {
    try {
      const c = new ethers.Contract(
        contract,
        [`function ${fn}(address) view returns (uint256)`],
        provider
      );
      const v = await withTimeout(c[fn].staticCall(walletAddress), 5000, fn);
      return BigInt(v);
    } catch {
      // Try the next function name.
    }
  }
  // Fallback: how many tokens the wallet already holds.
  try {
    const c = new ethers.Contract(
      contract,
      ['function balanceOf(address) view returns (uint256)'],
      provider
    );
    const v = await withTimeout(c.balanceOf.staticCall(walletAddress), 5000, 'balanceOf');
    return BigInt(v);
  } catch {
    return null;
  }
}

async function probePrice(provider, contract) {
  return probeFirstUint(provider, contract, PRICE_FNS);
}

async function probeSaleActive(provider, contract) {
  const active = await probeFirstBool(provider, contract, SALE_ACTIVE_FNS);
  if (active !== null) return active;
  // paused() == true means the sale is stopped.
  try {
    const c = new ethers.Contract(
      contract,
      ['function paused() view returns (bool)'],
      provider
    );
    const paused = await withTimeout(c.paused.staticCall(), 5000, 'paused');
    return !paused;
  } catch {
    return null; // Unknown.
  }
}

/**
 * Turn a mint function signature into call data.
 * Supported: mint(uint256), publicMint(uint256), mint(address,uint256),
 * and any (address,uint256) / (uint256) shaped function.
 */
function resolveMintCall(mintFn, walletAddress, qty) {
  const sig = String(mintFn).trim();
  const match = sig.match(/^([a-zA-Z0-9_]+)\((.*)\)$/);
  if (!match) throw new Error(`Invalid mint function signature: ${sig}`);
  const fnName = match[1];
  const types = match[2]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const args = types.map((t) => {
    if (t === 'address') return walletAddress;
    if (t === 'uint256' || t === 'uint' || /^uint\d+$/.test(t)) return BigInt(qty);
    throw new Error(`Unsupported mint parameter type: ${t}. Use mint(uint256) or mint(address,uint256).`);
  });
  const iface = new ethers.Interface([`function ${sig}`]);
  return { data: iface.encodeFunctionData(fnName, args), fnName };
}

/**
 * Build a ready-to-send mint transaction with bumped gas.
 * Returns { tx, gasLimit, gasCostWei }.
 */
async function buildMintTx({ chainId, contract, walletAddress, qty, mintFn, priceWei, gasBumpPct, maxFeeGwei }) {
  const provider = await getProvider(chainId);
  const { data } = resolveMintCall(mintFn, walletAddress, qty);
  const value = BigInt(priceWei || 0n) * BigInt(qty);
  const feeData = await provider.getFeeData();
  const bump = BigInt(100 + gasBumpPct);
  const cap = ethers.parseUnits(String(maxFeeGwei), 'gwei');

  let maxFeePerGas = feeData.maxFeePerGas ? (feeData.maxFeePerGas * bump) / 100n : null;
  let maxPriorityFeePerGas = feeData.maxPriorityFeePerGas
    ? (feeData.maxPriorityFeePerGas * bump) / 100n
    : null;
  if (maxFeePerGas && maxFeePerGas > cap) maxFeePerGas = cap;
  if (maxPriorityFeePerGas && maxPriorityFeePerGas > cap) maxPriorityFeePerGas = cap;

  let gasPrice = null;
  if (!maxFeePerGas) {
    gasPrice = feeData.gasPrice ? (feeData.gasPrice * bump) / 100n : null;
    if (gasPrice && gasPrice > cap) gasPrice = cap;
  }

  const estimate = await withTimeout(
    provider.estimateGas({ from: walletAddress, to: contract, data, value }),
    config.rpcTimeoutMs,
    'estimateGas'
  );
  const gasLimit = (estimate * BigInt(100 + config.gasLimitBufferPercent)) / 100n;
  const tx = { to: contract, data, value, gasLimit, chainId };
  if (maxFeePerGas) {
    tx.type = 2;
    tx.maxFeePerGas = maxFeePerGas;
    tx.maxPriorityFeePerGas = maxPriorityFeePerGas || 0n;
  } else if (gasPrice) {
    tx.gasPrice = gasPrice;
  }
  const gasCostWei = maxFeePerGas
    ? maxFeePerGas * gasLimit
    : gasPrice
      ? gasPrice * gasLimit
      : 0n;
  return { tx, gasLimit, gasCostWei };
}

/**
 * Full pre-mint eligibility check. Never throws for a failed check;
 * it returns { ok, issues, ... } so the caller can warn or retry.
 */
async function checkEligibility({ chainId, contract, walletAddress, qty, priceWei, mintFn = 'mint(uint256)' }) {
  const provider = await getProvider(chainId);
  const net = NETWORKS[chainId];
  const issues = [];
  const result = {
    ok: true,
    issues,
    chainId,
    chainName: net.name,
    symbol: net.symbol,
    contract,
    walletAddress,
    qty,
    priceWei: null,
    saleActive: null,
    maxPerWallet: null,
    minted: null,
    totalSupply: null,
    maxSupply: null,
    balanceWei: null,
    gasCostWei: null,
    totalCostWei: null,
  };

  if (!isAddress(contract)) {
    issues.push('That is not a valid contract address.');
    result.ok = false;
    return result;
  }

  const code = await provider.getCode(contract);
  if (code === '0x') {
    issues.push(`No contract code at this address on ${net.name}. Check the address and network.`);
    result.ok = false;
    return result;
  }

  let price = priceWei !== null && priceWei !== undefined ? BigInt(priceWei) : null;
  if (price === null) {
    price = await probePrice(provider, contract);
    if (price === null) {
      issues.push('Could not detect the mint price on-chain. Please include the price in the /schedule command.');
    }
  }
  result.priceWei = price === null ? null : price.toString();

  const saleActive = await probeSaleActive(provider, contract);
  result.saleActive = saleActive;
  if (saleActive === false) {
    issues.push('The sale looks inactive on-chain right now. It may open later.');
  }

  const maxPerWallet = await probeFirstUint(provider, contract, MAX_PER_WALLET_FNS);
  result.maxPerWallet = maxPerWallet === null ? null : maxPerWallet.toString();
  if (maxPerWallet !== null) {
    const minted = await probeMinted(provider, contract, walletAddress);
    result.minted = minted === null ? null : minted.toString();
    if (minted !== null && BigInt(minted) + BigInt(qty) > BigInt(maxPerWallet)) {
      issues.push(
        `You already minted ${minted}. Max per wallet is ${maxPerWallet}, so ${qty} more would exceed the limit.`
      );
    }
  }

  const total = await probeFirstUint(provider, contract, ['totalSupply']);
  const max = await probeFirstUint(provider, contract, ['maxSupply']);
  result.totalSupply = total === null ? null : total.toString();
  result.maxSupply = max === null ? null : max.toString();
  if (total !== null && max !== null && total >= max) {
    issues.push(`Sold out: total supply ${total} reached max supply ${max}.`);
  }

  const balance = await provider.getBalance(walletAddress);
  result.balanceWei = balance.toString();

  if (price !== null) {
    try {
      const built = await buildMintTx({
        chainId,
        contract,
        walletAddress,
        qty,
        mintFn,
        priceWei: price.toString(),
        gasBumpPct: config.gasBumpPercent,
        maxFeeGwei: config.maxFeeGwei,
      });
      result.gasCostWei = built.gasCostWei.toString();
      const totalCost = price * BigInt(qty) + built.gasCostWei;
      result.totalCostWei = totalCost.toString();
      if (balance < totalCost) {
        issues.push(
          `Not enough ${net.symbol}: need ${ethers.formatEther(totalCost)} (price + gas), wallet has ${ethers.formatEther(balance)}.`
        );
      }
    } catch (err) {
      issues.push(
        `Gas estimation failed: ${err.message}. The mint call may revert right now (sale not started, wrong function, or wrong network).`
      );
    }
  }

  result.ok = issues.length === 0;
  return result;
}

module.exports = {
  sleep,
  withTimeout,
  getProvider,
  isAddress,
  probePrice,
  probeSaleActive,
  resolveMintCall,
  buildMintTx,
  checkEligibility,
};
