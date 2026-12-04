'use strict';
/**
 * index.js - entry point. Starts the Telegram bot and the mint scheduler.
 */
const TelegramBot = require('node-telegram-bot-api');
const { config, validateConfig } = require('./config');
const { openDb } = require('./db');
const { initSignClient } = require('./walletconnect');
const { registerHandlers } = require('./bot');
const { checkDueJobs, prepareJobs } = require('./mint');

async function main() {
  const missing = validateConfig();
  if (missing.length > 0) {
    console.error('Missing required settings:', missing.join(', '));
    console.error('Copy .env.example to .env and fill in the values. See README.md.');
    process.exit(1);
  }

  const db = openDb(config.dbPath);
  const bot = new TelegramBot(config.telegramBotToken, { polling: true });
  const wc = await initSignClient(config.wcProjectId);

  const savedSessions = wc.session.getAll();
  console.log(`WalletConnect ready. ${savedSessions.length} saved session(s).`);

  // If the user disconnects from their wallet app, clear our stored session.
  wc.on('session_delete', (event) => {
    const session = db.getSession();
    if (session && session.topic === event.topic) {
      db.clearSession();
      console.log('Wallet session deleted from the wallet side. Session cleared.');
    }
  });

  const ctx = { bot, db, wc };
  registerHandlers(ctx);

  setInterval(() => {
    prepareJobs(ctx).catch((err) => console.error('prepare error:', err.message));
    checkDueJobs(ctx).catch((err) => console.error('scheduler error:', err.message));
  }, config.pollIntervalMs);

  console.log('Mint bot is running. Press Ctrl+C to stop.');

  const shutdown = () => {
    console.log('Shutting down...');
    try {
      bot.stopPolling();
    } catch {
      // Ignore.
    }
    try {
      db.close();
    } catch {
      // Ignore.
    }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
