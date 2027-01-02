#!/bin/bash
# Ekam server command. Installed as /usr/local/bin/ekam.
set -euo pipefail
cd "${EKAM_DIR:-/opt/ekam}"
[ "$(id -u)" = 0 ] || { echo "Run this as root."; exit 1; }
export COMPOSE_PROGRESS=quiet
DOH=${EKAM_DOH:-https://dns.google/resolve}
getenv() { sed -n "s/^$1=//p" .env; }
setenv() { local t; t=$(mktemp .env.XXXX); { grep -v "^$1=" .env || true; echo "$1=$2"; } > "$t"; chmod 600 "$t"; mv "$t" .env; }
myip() { ip -4 route get 1.1.1.1 2>/dev/null | grep -oP 'src \K[0-9.]+' | head -1 || true; }
# lookup NAME TYPE NUMBER: prints addresses, one per line. Fails if the lookup itself failed.
lookup() { local r; r=$(curl -fsS -m 10 "$DOH?name=$1&type=$2" 2>/dev/null) || return 1
  grep -oP "\"type\": ?$3,[^}]*\"data\": ?\"\K[^\"]+" <<<"$r" || true; }
points_here() { # 0 = yes; otherwise explains in $WHY
  local a six; a=$(lookup "$1" A 1) || { WHY="could not check DNS for $1"; return 1; }
  [ -n "$a" ] || { WHY="$1 has no A record yet"; return 1; }
  [ "$a" = "$IP" ] || { WHY="$1 points to $(echo $a), not to $IP"; return 1; }
  six=$(lookup "$1" AAAA 28) || { WHY="could not check DNS for $1"; return 1; }
  [ -z "$six" ] || { WHY="$1 also has an AAAA record ($(echo $six)). Delete that AAAA record"; return 1; } # IPv6 visitors would all share one address here
}
health() { docker compose exec -T app wget -qO- http://127.0.0.1:3000/api/health 2>/dev/null || true; }
prices() {
  local i
  for i in $(seq 1 "${1:-12}"); do case "$(health)" in *'"prices":true'*) echo "Live prices: working."; return 0;; esac; sleep 5; done
  echo "Live prices: NOT working yet, so practice trading stays paused. The reason:"
  docker compose logs --no-log-prefix --tail 20 app 2>/dev/null | grep -i 'price' | tail -1 || true
  echo "If this continues, get a free CoinGecko demo key and run: ekam key"
}
hosts() { local s; s=$(getenv SITE); echo "$s www.$s exchange.$s explorer.$s"; }
static() { printf '%s {\n\troot * /srv/sites/%s\n\tencode gzip\n\theader {\n\t\tStrict-Transport-Security "max-age=31536000"\n\t\tX-Content-Type-Options nosniff\n\t\tX-Frame-Options DENY\n\t\tReferrer-Policy strict-origin-when-cross-origin\n\t\tCache-Control "public, max-age=300"\n\t}\n\t@hidden path */.*\n\trespond @hidden 404\n\ttry_files {path} {path}.html {path}/index.html\n\t@app path /app/ekam.apk /app/version.json\n\troot @app /srv/sites\n\theader @app >Cache-Control no-cache\n\t@apk path /app/ekam.apk\n\theader @apk >Content-Type application/vnd.android.package-archive\n\tfile_server\n\thandle_errors {\n\t\t@page file /404.html\n\t\trewrite @page /404.html\n\t\tfile_server\n\t}\n}\n' "$1" "$2"; }
caddyfile() { # writes the web server settings for the names in $READY
  local s h; s=$(getenv SITE); mkdir -p web
  { [ -z "${EKAM_ACME:-}" ] || printf '{\n\tacme_ca %s\n\tacme_ca_root /etc/caddy/acme-root.pem\n}\n' "$EKAM_ACME"
    for h in $READY; do case $h in
      "$s") static "$h" main;;
      "explorer.$s") static "$h" explorer;;
      "www.$s") printf '%s {\n\tredir https://%s{uri} permanent\n}\n' "$h" "$s";;
      "exchange.$s") printf '%s {\n\treverse_proxy app:3000\n}\n' "$h";;
    esac; done; } > web/Caddyfile.new
  mv web/Caddyfile.new web/Caddyfile
}
https_ok() { curl -sS -o /dev/null -m 10 -f --resolve "$1:443:127.0.0.1" ${EKAM_CA:+--cacert "$EKAM_CA"} "https://$1/" 2>/dev/null; }
finish() {
  local s i h old='' why bad; s=$(getenv SITE); IP=${EKAM_IP:-$(myip)}
  echo; echo "Checking that these names point to this server ($IP): $(hosts)"
  for i in $(seq 1 "${EKAM_TRIES:-60}"); do
    READY=''; why=''
    for h in $(hosts); do if points_here "$h"; then READY="$READY $h"; else why="$why   $WHY"$'\n'; fi; done
    if [ "$READY" != "$old" ]; then
      echo "Ready:$READY"; caddyfile; old=$READY
      docker compose --profile web up -d caddy
      docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1 || docker compose restart caddy
    fi
    [ -n "$why" ] || break
    if [ "$i" = 1 ]; then
      echo "Not ready yet:"; printf '%s' "$why"
      echo "In the DNS settings for $s, set these four records:"
      for h in @ www exchange explorer; do printf '   Type A   Name %-9s Value %s\n' "$h" "$IP"; done
      echo "Remove any other A, AAAA, ALIAS or CNAME records for those names. Leave MX and TXT records alone."
      echo "I will keep checking for 30 minutes. Each address goes live as soon as it is ready."
      echo "You can press Ctrl+C and run 'ekam finish' later."
    fi
    sleep "${EKAM_WAIT:-30}"
  done
  [ -n "$READY" ] || { echo; echo "None of the names point here yet:"; printf '%s' "$why"; echo "When the DNS is right, run: ekam finish"; exit 2; }
  echo "Getting the HTTPS certificates..."
  for i in $(seq 1 36); do bad=''; for h in $READY; do https_ok "$h" || bad="$bad $h"; done; [ -n "$bad" ] || break; sleep 5; done
  echo; for h in $READY; do case "$bad " in *" $h "*) ;; *) echo "Live: https://$h";; esac; done
  if [ -n "$bad" ]; then
    echo "HTTPS is not ready for:$bad. The latest messages:"; docker compose logs --no-log-prefix --tail 40 caddy | grep -iE '"level":"(error|warn)' | tail -4 | cut -c1-400 || true
    echo "Most often a firewall is blocking ports 80 and 443. In Hostinger, open the VPS, then Security, then Firewall."
    echo "Then run: ekam finish"; exit 3
  fi
  prices
  if [ -n "$why" ]; then echo "Still waiting for:"; printf '%s' "$why"; echo "When the DNS is right, run: ekam finish"; exit 2; fi
  echo; app || true
  echo; echo "Everything is live."
}
fill() { # puts the domain and support email into a static site
  local m p='' f; m=$(getenv SUPPORT_EMAIL)
  [ -z "$m" ] || p="<p>Questions, or a suspicious offer? Email <a href=\"mailto:$m\">$m</a>.</p><!--END-->"
  find "$1" -name '*.html' -exec sed -i -E "s#<!--SUPPORT-->(<p>[^!]*<!--END-->)?#<!--SUPPORT-->$p#g" {} +
  find "$1" \( -name '*.html' -o -name '*.xml' -o -name '*.txt' -o -name '*.js' \) -exec sed -i "s/ekamcoin\.io/$(getenv SITE)/g" {} +
}
starter() { # puts in the sites that came with the installer, unless a newer one was published
  local x to
  for x in landing:main explorer:explorer; do
    to=sites/${x#*:}
    if [ ! -d "$to" ] || [ -f "$to/.starter" ]; then
      rm -rf "$to"; mkdir -p "$to"; cp -r "${x%:*}/." "$to/"; cp -r public/fonts "$to/"; [ -f "$to/icon.svg" ] || cp public/icon.svg "$to/"; touch "$to/.starter"
    fi
    fill "$to"
  done
}
email() {
  [[ "${1:-}" =~ ^[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+\.)+[A-Za-z]{2,}$ ]] || { echo "Usage: ekam email support@example.com"; exit 1; }
  setenv SUPPORT_EMAIL "$1"; fill sites/main; docker compose up -d --wait app; echo "The support email is now $1"
}
mail_dns() { # explains what is missing in the domain's email records
  local s r ok=1; s=$(getenv SITE)
  r=$(lookup "$s" TXT 16) || { echo "Could not check the email records of $s. Continuing."; return 0; }
  grep -q '^v=spf1.*_spf\.mail\.hostinger\.com' <<<"$r" || { ok=''; echo "SPF is missing or does not include Hostinger."; }
  [ "$(grep -c '^v=spf1' <<<"$r")" -le 1 ] || { ok=''; echo "There is more than one SPF record. Keep only one."; }
  r=$(lookup "hostingermail-a._domainkey.$s" TXT 16) || r=''; grep -q 'p=[A-Za-z0-9+/]' <<<"$r" || { ok=''; echo "DKIM is missing."; }
  r=$(lookup "_dmarc.$s" TXT 16) || r=''; grep -q '^v=DMARC1' <<<"$r" || { ok=''; echo "DMARC is missing."; }
  if [ -n "$ok" ]; then echo "SPF, DKIM and DMARC records: in place."; else echo "Fix these in Hostinger under Emails, or messages may go to spam."; fi
}
mail_setup() {
  local s u p b; s=$(getenv SITE); u=$(getenv SUPPORT_EMAIL)
  echo "This turns on the emails that confirm an address and reset a password."
  echo "First create the mailbox in Hostinger under Emails, if it does not exist yet."; mail_dns
  read -rp "Mailbox to send from (press Enter for ${u:=support@$s}): " p; u=${p:-$u}; u=${u// /}; u=${u,,}
  [[ $u =~ ^[a-z0-9._%+-]+@([a-z0-9-]+\.)+[a-z]{2,}$ ]] && [ "${u#*@}" = "$s" ] || { echo "Use a mailbox that ends in @$s. Nothing changed."; exit 1; }
  IFS= read -rsp "Password of that mailbox, then press Enter (it stays hidden): " p; echo; [ -n "$p" ] || { echo "No password. Nothing changed."; exit 1; }
  b=$(printf %s "$p" | base64 -w0)
  printf '%s\n%s\n%s\n%s\n' "$u" "$b" "$(getenv MAIL_HOST)" "$(getenv MAIL_PORT)" | docker compose exec -T app node admin.js mail-check || { echo "Nothing changed. Check the mailbox and its password in Hostinger, then run: ekam mail-setup"; exit 1; }
  setenv MAIL_USER "$u"; setenv MAIL_PASS_B64 "$b"; docker compose up -d --wait app
  echo "Account emails are on. Now send yourself a test: ekam mail-test your-address@gmail.com"
}
publish() { # publish main|explorer FILE SHA256: replaces one static site
  case "$1" in main|explorer) ;; *) echo "Choose main or explorer."; exit 1;; esac
  echo "$3  $2" | sha256sum -c --quiet - 2>/dev/null || { echo "The file was not copied completely. Nothing changed. Please copy and paste it again."; exit 1; }
  local n=sites/$1.new; rm -rf "$n"; mkdir -p "$n"; tar -xJf "$2" -C "$n" --no-same-owner --no-same-permissions
  [ -f "$n/index.html" ] || { rm -rf "$n"; echo "There is no index.html in it. Nothing changed."; exit 1; }
  chmod -R u=rwX,go=rX "$n"; fill "$n"
  rm -rf "sites/$1.old"; [ ! -d "sites/$1" ] || mv "sites/$1" "sites/$1.old"; mv "$n" "sites/$1"
  echo "The $1 site is updated. To go back to the previous one, run: ekam undo $1"
}
app() { # app [FOLDER]: puts the Android app on the main site, from the public code repository or from a folder on this server
  local n=sites/app.new u=${EKAM_APP_URL:-https://raw.githubusercontent.com/aadhim-lab/ekam-exchange/main/app} f sum
  rm -rf "$n"; mkdir -p "$n"
  for f in version.json ekam.apk; do
    if [ -n "${1:-}" ]; then cp "$1/$f" "$n/$f"; else curl -fsL -m 120 --retry 3 "$u/$f" -o "$n/$f"; fi || { rm -rf "$n"; echo "Could not get $f. The Android download did not change."; return 1; }
  done
  sum=$(grep -oP '"sha256"\s*:\s*"\K[0-9a-fA-F]{64}' "$n/version.json" | head -1 || true)
  echo "${sum,,}  $n/ekam.apk" | sha256sum -c --quiet - >/dev/null 2>&1 || { rm -rf "$n"; echo "The app file does not match its checksum. The Android download did not change."; return 1; }
  chmod 755 "$n"; chmod 644 "$n"/*; mkdir -p sites/app; chmod 755 sites/app
  mv "$n/ekam.apk" sites/app/ekam.apk; mv "$n/version.json" sites/app/version.json; rm -rf "$n"
  echo "Android app $(grep -oP '"name"\s*:\s*"\K[0-9.]+' sites/app/version.json || true) is on https://$(getenv SITE)/app/"
}
ai_free() { # the free help assistant: downloads the open model once, checks it and starts it
  local sum=e531007218dfab990486a5de7676a6932d6ea8dea233d1f698d7c21cf8a16889 f=ai-model/gemma-4-e2b-qat.gguf t
  [ -z "$(getenv ANTHROPIC_API_KEY)" ] || { echo "A Claude key is set, and it is used first. To use the free model, run: ekam ai-key-remove"; exit 1; }
  if ! echo "$sum  $f" | sha256sum -c --quiet - >/dev/null 2>&1; then
    [ "$(awk '/MemAvailable/{print int($2/1048576)}' /proc/meminfo)" -ge 6 ] || { echo "This needs 6 GB of free memory. Nothing changed."; exit 1; }
    [ "$(df -Pk . | awk 'NR==2{print int($4/1048576)}')" -ge 8 ] || { echo "This needs 8 GB of free disk space. Nothing changed."; exit 1; }
    echo "Downloading the open model (2.6 GB, a few minutes)..."; mkdir -p ai-model; chmod 755 ai-model
    t=$(curl -4 -fsS -m 20 "https://auth.docker.io/token?service=registry.docker.io&scope=repository:ai/gemma4:pull" | grep -oP '"token"\s*:\s*"\K[^"]+') || { echo "Could not reach the download service. Nothing changed."; exit 1; }
    curl -4 -fL --progress-bar --retry 5 --retry-all-errors --speed-limit 50000 --speed-time 30 -C - -H "Authorization: Bearer $t" "https://registry-1.docker.io/v2/ai/gemma4/blobs/sha256:$sum" -o "$f.new" || { echo "The download stopped. Run it again and it goes on from there: ekam ai-free"; exit 1; }
    echo "$sum  $f.new" | sha256sum -c --quiet - >/dev/null 2>&1 || { rm -f "$f.new"; echo "The download was not complete. Nothing changed. Run it again: ekam ai-free"; exit 1; }
    chmod 644 "$f.new"; mv "$f.new" "$f"
  fi
  echo "Starting it (1 to 3 minutes the first time)..."
  local i; for i in 1 2 3; do timeout 900 docker compose --profile ai pull -q ai && break; [ "$i" -lt 3 ] || { echo "Could not download the program that runs the model. Run it again: ekam ai-free"; exit 1; }; done
  docker compose --profile ai up -d --wait ai
  setenv AI_LOCAL_URL http://ai:8080; docker compose up -d --wait app
  docker compose exec -T app node admin.js ai-on
}
undo() {
  case "${1:-}" in main|explorer) ;; *) echo "Choose main or explorer."; exit 1;; esac
  [ -d "sites/$1.old" ] || { echo "There is no previous version."; exit 1; }
  mv "sites/$1" "sites/$1.tmp"; mv "sites/$1.old" "sites/$1"; mv "sites/$1.tmp" "sites/$1.old"; echo "The previous $1 site is back."
}
case "${1:-help}" in
  finish) finish;;
  starter) starter;;
  email) email "${2:-}";;
  publish) [ $# = 4 ] || { echo "Usage: ekam publish main|explorer FILE SHA256"; exit 1; }; publish "$2" "$3" "$4";;
  undo) undo "${2:-}";;
  app) app "${2:-}";;
  status) docker compose --profile web ps; echo "Health: $(health)"; prices 1;;
  logs) docker compose --profile web logs --tail 100;;
  restart) docker compose --profile web restart;;
  key) read -rsp "Paste your CoinGecko key, then press Enter (it stays hidden): " k; echo
    [[ $k =~ ^[A-Za-z0-9_-]{10,100}$ ]] || { echo "That does not look like a key. Nothing changed."; exit 1; }
    setenv COINGECKO_API_KEY "$k"; docker compose up -d app; prices;;
  ai-key) echo "Get a key at https://platform.claude.com/settings/keys"
    read -rsp "Paste your Claude API key, then press Enter (it stays hidden): " k; echo
    [[ $k =~ ^sk-ant-[A-Za-z0-9_-]{20,300}$ ]] || { echo "That does not look like a Claude API key. Nothing changed."; exit 1; }
    setenv ANTHROPIC_API_KEY "$k"; docker compose up -d --wait app; docker compose exec -T app node admin.js ai-on; docker compose exec -T app node admin.js ai-status;;
  ai-key-remove) setenv ANTHROPIC_API_KEY ""; docker compose up -d --wait app; docker compose exec -T app node admin.js ai-status;;
  ai-free) ai_free;;
  ai-free-remove) setenv AI_LOCAL_URL ""; docker compose up -d --wait app; docker compose --profile ai rm -sf ai; rm -rf ai-model; echo "The free model is removed.";;
  ai-limit) [[ ${2:-} =~ ^[1-9][0-9]{0,3}$ ]] || { echo "Usage: ekam ai-limit 10   (US dollars a month, 1 to 9999)"; exit 1; }
    setenv AI_MONTHLY_USD "$2"; docker compose up -d --wait app; docker compose exec -T app node admin.js ai-status;;
  mail-setup) mail_setup;;
  mail-off) setenv MAIL_PASS_B64 ""; docker compose up -d --wait app; echo "Account emails are off. Members can still sign in.";;
  mail-limit) [[ ${2:-} =~ ^[1-9][0-9]{0,4}$ ]] || { echo "Usage: ekam mail-limit 90   (emails a day, within your Hostinger plan)"; exit 1; }
    setenv MAIL_PER_DAY "$2"; docker compose up -d --wait app; docker compose exec -T app node admin.js mail-status;;
  mail-test) [[ ${2:-} =~ ^[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+\.)+[A-Za-z]{2,}$ ]] || { echo "Usage: ekam mail-test you@gmail.com"; exit 1; }
    docker compose exec -T app node admin.js mail-test "$2";;
  mail-status) mail_dns; docker compose exec -T app node admin.js mail-status;;
  backup) docker compose exec -T app node admin.js backup
    docker compose exec -T app find /data \( -name 'backup-*' -o -name 'before-restore-*' \) -mtime +13 -delete
    . ./guard.sh; touch watch/backup.ok; [ -z "$(getenv OFFSITE_URL)" ] || offsite_send;;
  restore|watch|warnings|warn-email|warn-test|offsite-setup|offsite-off|offsite-restore) . ./guard.sh; "${1//-/_}" "${2:-}";;
  2fa-off) [ -n "${2:-}" ] || { echo "Usage: ekam 2fa-off member@example.com"; exit 1; }
    echo "This turns off two-step sign-in for $2, so only the password protects the account."
    echo "First make sure it is really them: they must write from this address, and answer when you write back to it."
    read -rp "Type y and press Enter to go on: " y; [[ $y =~ ^[Yy] ]] || { echo "Nothing changed."; exit 1; }
    docker compose exec -T app node admin.js 2fa-off "$2" </dev/null;;
  stats|emails|pause|resume|reset-password|owner|hide-name|ai-status|ai-on|ai-off|ai-test) docker compose exec -T app node admin.js "$@";;
  *) echo "Usage: ekam status | finish | email ADDRESS | app | undo main | logs | restart | key | backup | stats | emails | pause | resume | reset-password EMAIL | 2fa-off EMAIL | owner EMAIL | hide-name NAME"
     echo "Safe:  ekam warnings | warn-email ADDRESS | warn-test | restore [BACKUP] | offsite-setup | offsite-restore DATE | offsite-off"
     echo "AI:    ekam ai-free | ai-free-remove | ai-key | ai-test | ai-status | ai-limit DOLLARS | ai-off | ai-on | ai-key-remove"
     echo "Email: ekam mail-setup | mail-test ADDRESS | mail-status | mail-limit NUMBER | mail-off";;
esac
