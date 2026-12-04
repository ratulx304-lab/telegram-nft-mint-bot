# Test checklist

Run the automated self-tests first, then the manual checks.

## 1. Automated tests (safe, offline, no money)

```bash
cd telegram-nft-mint-bot
npm install
npm test
```

Expected: all tests pass. The last test is skipped unless `LIVE_TEST=1`.

Optional live read-only check (free, spends nothing):

```bash
LIVE_TEST=1 npm test
```

This calls the BSC public RPC for the current block number only.

## 2. Config check

```bash
cp .env.example .env
# Fill in TELEGRAM_BOT_TOKEN, WC_PROJECT_ID, OWNER_TELEGRAM_ID, then:
npm start
```

Expected: the bot prints "Mint bot is running." and no "Missing required
settings" error. Press Ctrl+C to stop.

## 3. Telegram commands (with a test bot)

1. Send `/start` from your own Telegram account. You should get the welcome
   message. Send `/start` from a different account. It should be refused
   ("This bot is private.").
2. Send `/connect`. A QR code and a link should arrive. Scan it with your
   wallet app and approve. The bot should reply "Wallet connected: 0x...".
3. Send `/wallet`. It should show your address and balances on all networks.
4. Send `/disconnect`. It should confirm the disconnect. Send `/wallet`
   again. It should say no wallet is connected.
5. Send `/connect` again to reconnect.

## 4. Schedule a test mint (testnet recommended first)

Use a small, cheap mint on BSC or a testnet contract you control:

1. `/schedule <contract> bsc in 5m 1` — the bot should reply with the
   scheduled mint, price and countdown. If it cannot detect the price, add
   it: `/schedule <contract> bsc in 5m 1 0.01`.
2. `/list` — the mint should appear as pending.
3. `/cancel <id>` — it should disappear from the pending list.
4. Schedule again and let it fire. Approve in your wallet app when asked.
   The bot should report the tx hash and then "Mint confirmed!".

## 5. Hot wallet mode (optional)

1. Create a separate small wallet. Fund it with a tiny amount only.
2. `npm run encrypt-key` — paste the key and a password (both hidden).
3. Set `HOT_WALLET_MODE=optional` and `HOT_WALLET_PASSWORD` in `.env`.
4. Restart the bot. Schedule with `hot` at the end of the command.
5. The mint should fire with no tap needed.

## 6. systemd (VPS)

```bash
sudo cp mint-bot.service /etc/systemd/system/mint-bot.service
sudo systemctl daemon-reload
sudo systemctl enable --now mint-bot
sudo systemctl status mint-bot
```

Expected: `active (running)`. Kill the process once (`sudo pkill -f mint-bot`)
and confirm systemd restarts it.

## 7. Safety checks

- [ ] `.env` is not in git (`git status` shows nothing secret).
- [ ] No seed phrase or private key appears in any log or file.
- [ ] Only the owner id can run commands.
- [ ] `/disconnect` clears the session (check with `/wallet` after).
- [ ] The hot wallet is a separate small wallet, never the main wallet.
