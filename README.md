# Telegram NFT Mint Bot

A Telegram bot that schedules NFT mints and fires them at super speed, the
moment the time arrives, on any EVM chain. Built because everyone else mints
with bots first.

**100% free:** only free tiers and open-source tools. No paid APIs, no paid
services, no paid dependencies.

## How it works

1. `/connect` — link your wallet with WalletConnect v2. Scan a QR code in
   Telegram with your wallet app (MetaMask, Trust Wallet, Binance Wallet...).
   The bot **never** asks for a seed phrase or private key.
2. `/schedule` — give the NFT contract address, network, mint time and
   quantity. The bot checks the contract on-chain first: mint price, max per
   wallet, whether the sale is active, and whether your wallet holds enough
   native token for price + gas.
3. At the exact time, the bot sends the pre-built mint transaction to your
   wallet. You approve it with one tap in your wallet app. Done.

## Supported networks

Ethereum, BSC, Base, Arbitrum, Optimism, Polygon. Public RPCs are built in
(free, no key). Add more networks in `src/config.js` (add the chain to
`NETWORKS` and an alias to `NETWORK_ALIASES`).

## Commands (all in English)

| Command | What it does |
| --- | --- |
| `/start` | Welcome message and how it works |
| `/connect` | Link your wallet (QR code + link) |
| `/disconnect` | Unlink your wallet and clear the session |
| `/wallet` | Show your wallet address and balances on all networks |
| `/schedule` | Schedule a mint |
| `/list` | Show your scheduled and recent mints |
| `/cancel <id>` | Cancel a scheduled mint |
| `/help` | Show the commands |

### /schedule examples

```
/schedule 0x1234...abcd bsc 2026-12-06 14:00 2 0.05
/schedule 0x1234...abcd eth in 30m 1
/schedule 0x1234...abcd base 2026-12-06 14:00 1 0.02 publicMint(uint256)
```

Full form: `/schedule <contract> <network> <time> <qty> [price] [mintFn] [hot]`

- **contract**: the NFT contract address (0x...).
- **network**: eth, bsc, base, arbitrum, optimism, polygon (or a chain id).
- **time**: `in 30m`, `in 2h`, or `YYYY-MM-DD HH:MM` in **UTC**.
- **qty**: how many to mint (1-100).
- **price** (optional): mint price each, in the native token. If you skip it,
  the bot reads the price from the contract. If it cannot detect it, it asks
  you to include it.
- **mintFn** (optional): the mint function, default `mint(uint256)`.
  Also supports `mint(address,uint256)` and `publicMint(uint256)`.
- **hot** (optional): use the hot wallet instead of WalletConnect. Only works
  if hot wallet mode is enabled (see below).

## Setup (Ubuntu VPS)

### 1. Get a Telegram bot token (free)

- Open Telegram, talk to **@BotFather**, send `/newbot`, follow the steps.
- Copy the token it gives you.

### 2. Get a WalletConnect Project ID (free)

- Go to https://cloud.walletconnect.com (Reown Cloud), create a free account
  and a free project. Copy the **Project ID**.
- No card needed. The free tier is enough for this bot.

### 3. Get your Telegram user id

- Talk to **@userinfobot** on Telegram. It replies with your id.
- Only this id can use the bot. This stops strangers from spending your money.

### 4. Install the bot on the VPS

```bash
sudo apt update && sudo apt install -y git nodejs npm
# Node 22 or newer is required (the bot uses the built-in node:sqlite).
# On Ubuntu 24.04 the default nodejs is new enough; otherwise install from
# https://nodejs.org (LTS) or via NodeSource.
node --version   # should print v22 or higher
git clone https://github.com/ratulx304-lab/telegram-nft-mint-bot.git
cd telegram-nft-mint-bot
npm install
cp .env.example .env
nano .env
```

Fill in `TELEGRAM_BOT_TOKEN`, `WC_PROJECT_ID` and `OWNER_TELEGRAM_ID`.

### 5. Run it

```bash
npm test     # self-tests (offline, safe)
npm start    # start the bot
```

### 6. Keep it running with systemd

```bash
sudo cp mint-bot.service /etc/systemd/system/mint-bot.service
# Edit the User and paths in the service file to match your VPS.
sudo systemctl daemon-reload
sudo systemctl enable --now mint-bot
sudo systemctl status mint-bot
sudo journalctl -u mint-bot -f   # live logs
```

## Modes: WalletConnect vs hot wallet

### WalletConnect (default, safest)

The bot never holds your key. At mint time it sends the transaction to your
wallet app and you approve it with one tap. This is the default and the
recommended mode. The only delay is your tap.

### Hot wallet (optional, fully automatic)

If you want the bot to fire with **zero taps**, it needs a key on the server.
This is riskier, so it is off by default and works like this:

1. **Create a separate small wallet** just for minting. Fund it with only
   what you need for the next mints. Never use your main wallet.
2. Run `npm run encrypt-key` and paste the private key (hidden input) and an
   encryption password. The key is stored AES-256-GCM encrypted in
   `data/hotwallet.enc.json`. It is never logged and never stored in plain text.
3. Set in `.env`:
   ```
   HOT_WALLET_MODE=optional
   HOT_WALLET_PASSWORD=your-encryption-password
   ```
4. Schedule with `hot` at the end:
   `/schedule 0x... bsc 2026-12-06 14:00 2 0.05 mint(uint256) hot`

`HOT_WALLET_MODE=default` makes every mint use the hot wallet. Keep it on
`optional` unless you really want that.

## Speed: how the bot wins mints

- The transaction is pre-built before the fire time (price, gas, calldata).
- The scheduler checks every 500 ms and fires the moment the time arrives.
- Gas is bumped by `GAS_BUMP_PERCENT` (default 20%) over the network fee,
  capped by `MAX_FEE_GWEI` (default 500), so the mint lands fast.
- If the sale opens a few seconds late, the bot retries the pre-flight check
  for 60 seconds after the fire time.
- Gas estimation is buffered by 20% so the mint does not run out of gas.

Nothing can guarantee a win when a drop sells out in the same block, but this
is as fast as a free bot can be.

## Safety rules (read this)

- **Never share your seed phrase or private key with anyone, including this
  bot.** The bot never asks for them. If something asks, it is a scam.
- **Only the owner id in `.env` can use the bot.** Keep `.env` private.
- **Hot wallet = separate small wallet only.** If the server is ever
  compromised, only that small wallet is at risk.
- **The bot only mints what you schedule.** It never lists, sells, transfers
  or approves anything else.
- Mint price and gas come from your wallet. Keep enough native token
  (ETH/BNB/...) in the wallet on the right network before the mint time.

## Costs

- Telegram bot: free. WalletConnect project: free tier. Public RPCs: free.
- The only money spent is the mint price + gas of your own mints.

## Files

```
src/index.js            entry point, starts bot + scheduler
src/bot.js              Telegram commands
src/config.js           networks, RPCs, settings
src/db.js               SQLite storage (sessions + schedules, built-in node:sqlite, Node 22+)
src/chain.js            on-chain checks and mint tx building
src/walletconnect.js    WalletConnect v2 pairing and signing
src/mint.js             scheduler: pre-checks and firing
src/crypto.js           AES-256-GCM encryption for the hot wallet key
scripts/encrypt-key.js  one-time hot wallet setup
test/selftest.js         offline self-tests (npm test)
mint-bot.service        systemd unit for the VPS
```

## Troubleshooting

- **Bot does not reply:** check `TELEGRAM_BOT_TOKEN` and that the bot is
  running (`sudo systemctl status mint-bot`).
- **"Missing required settings":** copy `.env.example` to `.env` and fill it in.
- **WalletConnect QR does nothing:** make sure `WC_PROJECT_ID` is correct and
  your wallet app supports WalletConnect v2.
- **"Could not detect the mint price":** add the price to the command, e.g.
  `... 2 0.05`.
- **"Gas estimation failed":** the sale is probably not open yet, the mint
  function is different (try `publicMint(uint256)`), or the network is wrong.
- **Mint failed at fire time:** read the error in Telegram. Common causes:
  wallet disconnected (`/connect` again), not enough balance, sale not open,
  or already minted the max per wallet.
- **"All public RPCs failed":** the free RPCs are down or blocked. Wait a bit
  or add your own RPC URL in `src/config.js`.

## License

MIT. Free to use and modify.
