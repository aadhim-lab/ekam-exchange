# Ekam Exchange, practice beta

A practice crypto exchange with live reference prices and EKAM wellness points. It holds no real money or crypto. It needs Node 22.13 or later.

## Try it on a computer
`npm test` runs the checks. `npm run sample` opens a test copy with made-up prices at http://localhost:3000.

## Launch on the VPS
Run `ekam-install.sh` as root on a new Ubuntu 24.04 VPS. It asks for the domain and support email, then installs everything in /opt/ekam. If DNS is not ready, run `ekam finish` later. HTTPS renews itself.

CoinGecko asks for attribution, which is in the footer. Check that your CoinGecko plan allows this commercial use. If CoinGecko cannot be reached, `prices-backup.js` gets the 12 built-in coins from CoinLore, and the footer then credits CoinLore.

## Run it
Type `ekam` on the server to see the commands: status, finish, logs, restart, key, backup, stats, emails, pause, resume, reset-password, 2fa-off.

A backup is saved daily inside the data volume and kept for 14 days. Copy backups off the server too.

## Two-step sign-in
Optional for members, in `twofa.js`: any authenticator app, ten backup codes, and at most ten wrong codes an hour for one account. The owner needs it to approve coins.

- A member who lost both the phone and the backup codes writes to support. Check that they write from the address on the account and answer when you write back, then run `ekam 2fa-off EMAIL`. Their password still protects the account. If you are locked out yourself, run it for your own address.
- The app keys are encrypted in the database and its backups. The key that opens them is `twofa.key`, beside the database in the data volume. It is made by itself at the first start, and is not part of a backup.
- **Keep one copy of `twofa.key` in a password manager, never next to the backups.** To restore a backup on a new server, put the file back first. Show it with `cd /opt/ekam && docker compose exec app cat /data/twofa.key`.
- If the file is missing, app codes stop working, backup codes still work, and the log says so. If it is lost for good, run `ekam 2fa-off EMAIL` for each member who used two-step sign-in, then `ekam restart` to make a new one.
- Going back to a version from before this change needs the backup from before the update, because older versions cannot read encrypted app keys.
- Before real money: make it required for sign-in and withdrawals.

## Rewards, plans, profit and member coins
All in `features.js`, with its own tables. Plans place orders only through `engine.js`.

- `ekam owner EMAIL` lets that member approve submitted coins at /review. Create the account on the website first. Only one account can be the owner.
- `ekam hide-name NAME` removes a name from the leaderboard.
- The amounts are at the top of `features.js` (`REWARDS`).

## Account emails (off until a mailbox is added)
`mail.js` sends four kinds of email: confirm your address, reset your password, password changed, and two-step sign-in changed. They go through the domain's own mailbox at Hostinger, so SPF, DKIM and DMARC match.

- `ekam mail-setup` asks for the mailbox and its password (hidden, kept in /opt/ekam/.env) and signs in once before it saves them.
- `ekam mail-test ADDRESS` sends a test. `ekam mail-status` checks the DNS records and shows what was sent. `ekam mail-off` turns emails off.
- `ekam mail-limit 90` sets the most emails a day. Keep it within the Hostinger plan. New domains are limited further for 30 days. A third is kept for password emails.
- Do not send newsletters through this mailbox. Use a newsletter service, and only write to addresses that `ekam emails` marks as confirmed.

## Known limits
- Until `ekam mail-setup` is run, no email is sent, addresses are not verified and password resets go through `reset-password`.
- Runs on one server.
- This is not a base for holding real funds without custody, KYC, an independent security audit and registration.

## Free help assistant
`ekam ai-free` downloads Gemma 4 E2B (2.6 GB, Apache 2.0) once and runs it on this server with llama.cpp. There is no account, key or cost. It needs 6 GB of free memory, uses at most 2 processors and has no internet access. `ekam ai-free-remove` removes it, and `ekam ai-off`, `ai-on`, `ai-status` and `ai-test` work with it.

The model never writes to visitors. It picks one topic, and `help-answers.js` holds the checked answer in English, Hindi and Tamil. When it is unsure, the page offers the two closest topics. **When a feature, fee or reward changes, change its answer there too.** Questions are not saved. The daily summary and wellness ideas need the paid service below.

## AI features (off until a key is added)
Help assistant (/help), daily market summary (written after 8 am India time) and wellness ideas, all in `ai.js`. They use the Claude API through Anthropic's SDK, one of three npm dependencies (Nodemailer and qrcode-generator are the others).

- `ekam ai-key` adds the key (hidden while typing, kept in /opt/ekam/.env). `ekam ai-key-remove` removes it.
- `ekam ai-test` asks ten difficult questions and writes a summary, so you can read the answers. It replaces today's summary.
- `ekam ai-status` shows spending. `ekam ai-limit 10` sets the monthly limit in US dollars. One day can use at most a fifth of it.
- `ekam ai-off` and `ekam ai-on` switch everything without a restart.

AI code has no access to balances, orders or fills. Prices in summaries are filled in by code, and a summary with advice words or its own figures is not published. Chats stay in memory for 30 minutes and are not saved.
