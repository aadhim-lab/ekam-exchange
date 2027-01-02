# Ekam Exchange, practice beta

A practice crypto exchange with live reference prices and EKAM wellness points. It holds no real money or crypto. It needs Node 22.13 or later.

## Try it on a computer
`npm test` runs the checks. `npm run sample` opens a test copy with made-up prices at http://localhost:3000.

## Launch on the VPS
Run `ekam-install.sh` as root on a new Ubuntu 24.04 VPS. It asks for the domain and support email, then installs everything in /opt/ekam. If DNS is not ready, run `ekam finish` later. HTTPS renews itself.

CoinGecko asks for attribution, which is in the footer. Check that your CoinGecko plan allows this commercial use. If CoinGecko cannot be reached, `prices-backup.js` gets the 12 built-in coins from CoinLore, and the footer then credits CoinLore.

## Run it
Type `ekam` on the server to see the commands: status, finish, logs, restart, key, backup, stats, emails, pause, resume, reset-password, 2fa-off.

## Warnings
The server checks itself every 5 minutes (`ekam watch`, in `guard.sh`): every address opens, the exchange answers, prices are fresh, the daily backup worked, and the disk is below 85%. It emails once when something breaks, again each day while it stays broken, and once when it works again. At most 12 warnings are sent in 24 hours.

- Warnings need the mailbox from `ekam mail-setup`. They go to the support address. `ekam warn-email ADDRESS` changes that, `ekam warn-test` sends a test, and `ekam warnings` shows what is wrong now.
- A server that is down cannot send email. So `.github/workflows/outside-check.yml` also opens the sites from GitHub about every 10 minutes. It opens an issue assigned to the owner, which GitHub emails, and closes it when everything works. Issues here are public. GitHub stops the schedule after 60 days without changes to the code, and the server warns when that happens.

## Backups
A backup is saved daily inside the data volume, opened and checked, and kept for 14 days.

- `ekam restore` lists the backups and `ekam restore NAME` goes back to one. It checks the copy first, sets the present data aside for 14 days, and signs everyone out. It prints the command that undoes it.
- `ekam offsite-setup` also sends each backup to a private bucket outside this server (Backblaze B2 or any other S3 storage). The copies are encrypted here with a public key. The recovery key is shown once and is not kept on the server. Use an application key that may only write, and set the bucket to delete files after 30 days or so.
- To restore on a new server, run the installer, then `ekam offsite-restore 2027-01-31`. It asks for a key that may read the bucket, then the recovery key.
- If the members' app codes are encrypted with a `twofa.key` file, that file is never in a backup. Keep it in a password manager, apart from the copies. Restoring asks for it when the server does not have the right one.
- Backups hold members' data. Never put one in this repository.

## Two-step sign-in
Optional for members, in `twofa.js`: any authenticator app, ten backup codes, and at most ten wrong codes an hour for one account. The owner needs it to approve coins.

- A member who lost both the phone and the backup codes writes to support. Check that they write from the address on the account and answer when you write back, then run `ekam 2fa-off EMAIL`. Their password still protects the account. If you are locked out yourself, run it for your own address.
- Before real money: make it required for sign-in and withdrawals, and encrypt the stored app keys, which backups also contain.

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
