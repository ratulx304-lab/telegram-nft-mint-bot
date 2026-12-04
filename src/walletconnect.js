'use strict';
/**
 * walletconnect.js - WalletConnect v2 (Sign Client) helpers.
 * The user scans a QR code or taps a link in Telegram; their wallet app
 * approves the connection. The bot NEVER sees a seed phrase or private key.
 */
const SignClient = require('@walletconnect/sign-client').default;
const { getSdkError } = require('@walletconnect/utils');

const METADATA = {
  name: 'Telegram NFT Mint Bot',
  description: 'Schedule and fire NFT mints from Telegram at super speed.',
  url: 'https://github.com/ratulx304-lab/telegram-nft-mint-bot',
  icons: ['https://avatars.githubusercontent.com/u/1?v=4'],
};

const CHAINS = [1, 56, 8453, 42161, 10, 137];

async function initSignClient(projectId) {
  const client = await SignClient.init({ projectId, metadata: METADATA });
  return client;
}

function requiredNamespaces() {
  return {
    eip155: {
      chains: CHAINS.map((id) => `eip155:${id}`),
      methods: [
        'eth_sendTransaction',
        'eth_signTransaction',
        'personal_sign',
        'eth_signTypedData_v4',
      ],
      events: ['chainChanged', 'accountsChanged'],
    },
  };
}

/** Start a pairing. Returns { uri, approval } where approval() resolves on accept. */
async function createPairing(client) {
  const { uri, approval } = await client.connect({
    requiredNamespaces: requiredNamespaces(),
  });
  return { uri, approval };
}

/** Convert an ethers-style tx (BigInts) into JSON-RPC hex fields. */
function txToRpc(tx) {
  const hex = (v) => '0x' + BigInt(v).toString(16);
  const out = {
    from: tx.from,
    to: tx.to,
    data: tx.data,
    value: hex(tx.value || 0n),
  };
  if (tx.gasLimit) out.gas = hex(tx.gasLimit);
  if (tx.maxFeePerGas) out.maxFeePerGas = hex(tx.maxFeePerGas);
  if (tx.maxPriorityFeePerGas) out.maxPriorityFeePerGas = hex(tx.maxPriorityFeePerGas);
  if (tx.gasPrice) out.gasPrice = hex(tx.gasPrice);
  return out;
}

/**
 * Ask the connected wallet to send a transaction.
 * The user approves it in their wallet app. Returns the tx hash.
 */
async function requestTransaction(client, sessionTopic, chainId, tx) {
  const result = await client.request({
    topic: sessionTopic,
    chainId: `eip155:${chainId}`,
    request: {
      method: 'eth_sendTransaction',
      params: [txToRpc(tx)],
    },
  });
  return result;
}

/** Disconnect a session cleanly. Safe to call even if already gone. */
async function disconnectSession(client, topic) {
  try {
    await client.disconnect({ topic, reason: getSdkError('USER_DISCONNECTED') });
  } catch {
    // Session already gone on the wallet side. Nothing to do.
  }
}

module.exports = {
  CHAINS,
  initSignClient,
  createPairing,
  requestTransaction,
  disconnectSession,
  txToRpc,
};
