# Warnings, restoring, and encrypted copies outside this server. Loaded by ekam.sh, which also holds getenv, setenv and https_ok.
# Everything it remembers is in the watch folder.
mkdir -p watch; chmod 700 watch
DAY=86400 LATE=$((26 * 3600)) # a daily copy is late after 26 hours
age_of() { echo $(($(date +%s) - $(stat -c %Y "$1"))); }
india() { TZ=Asia/Kolkata date -d "@$1" '+%-d %B, %-I:%M %p India time'; }

# ---------- warnings ----------
warn_to() { local t; for t in WARN_EMAIL SUPPORT_EMAIL MAIL_USER; do t=$(getenv $t); [ -z "$t" ] || { echo "$t"; return; }; done; }
send_mail() { # send_mail SUBJECT TEXT: sent by this server itself, so it also works when the exchange is down
  local u p h port to s scheme=smtps now; now=$(date +%s)
  u=$(getenv MAIL_USER); p=$(getenv MAIL_PASS_B64 | base64 -d); h=$(getenv MAIL_HOST); port=$(getenv MAIL_PORT); to=$(warn_to); s=$(getenv SITE); h=${h:-smtp.hostinger.com} port=${port:-465}
  [ -n "$u" ] && [ -n "$p" ] || return 1
  # At most 12 in 24 hours, so a site that goes up and down cannot use up the mailbox's daily limit.
  touch watch/sent; awk -v t=$((now - DAY)) '$1>t' watch/sent > watch/sent.new; mv watch/sent.new watch/sent; [ "$(wc -l < watch/sent)" -lt 12 ] || return 1
  [ "$port" = 465 ] || scheme=smtp
  p=${p//\\/\\\\}; p=${p//\"/\\\"}
  printf 'From: Ekam warnings <%s>\nTo: %s\nSubject: %s\nDate: %s\nMessage-ID: <%s.%s@%s>\nAuto-Submitted: auto-generated\nMIME-Version: 1.0\nContent-Type: text/plain; charset=utf-8\n\n%s\n' \
    "$u" "$to" "$1" "$(date -R)" "$now" "$$" "$s" "$2" | sed 's/$/\r/' > watch/mail
  curl -sS -m 60 --ssl-reqd ${EKAM_CA:+--cacert "$EKAM_CA"} -K <(printf 'user = "%s:%s"\n' "$u" "$p") --url "$scheme://$h:$port/$s" --mail-from "$u" --mail-rcpt "$to" --upload-file watch/mail >/dev/null || return 1
  echo "$now" >> watch/sent
}
# One small file for each problem: how often it was seen in a row, since when, when we last wrote about it, and what it is.
bad() { # bad NAME TIMES TEXT: warns once TIMES checks in a row failed, then again every day
  local n=0 since sent=0 now f="watch/$1.bad"; now=$(date +%s); since=$now; [ ! -f "$f" ] || read -r n since sent _ < "$f"; n=$((n + 1))
  echo "$n $since $sent $3" > "$f"
  if [ $n -ge "$2" ] && [ $((now - sent)) -ge $DAY ]; then NEW="$NEW $1"; BODY="$BODY- $3"$'\n'"  Since $(india "$since")."$'\n'; fi
}
good() {
  local n since sent text f="watch/$1.bad"; [ -f "$f" ] || return 0; read -r n since sent text < "$f"
  if [ "$sent" = 0 ]; then rm -f "watch/$1.bad"; else FIXED="$FIXED $1"; BODY="$BODY- Working again. The problem was: $text"$'\n'; fi
}
watch() { # runs every 5 minutes
  exec 9>> watch/lock; flock -n 9 || return 0; touch watch/lock
  local NEW='' FIXED='' BODY='' h use x n since at subject site; site=$(getenv SITE)
  for h in $(grep -oP '^[a-z0-9.-]+(?= \{$)' web/Caddyfile 2>/dev/null || true); do
    if https_ok "$h"; then good "site-$h"; else bad "site-$h" 2 "https://$h does not open. Try: ekam restart"; fi
  done
  h=$(timeout 30 docker compose exec -T app wget -qO- http://127.0.0.1:3000/api/health 2>/dev/null </dev/null || true)
  case $h in
    *'"ok":true'*) good app; case $h in *'"prices":true'*) good prices;; *) bad prices 2 "Live prices stopped more than 20 minutes ago, so practice trading is paused. See why with: ekam status";; esac;;
    *) bad app 2 "The exchange program does not answer. Try: ekam restart";;
  esac
  use=$(df -P . | awk 'NR==2{print int($5)}')
  if [ "$use" -ge 85 ]; then bad disk 1 "The server disk is ${use}% full. At 100% the exchange and the backups stop."; else good disk; fi
  [ -f watch/backup.ok ] || touch watch/backup.ok # a new server gets a day to make its first backup
  if [ "$(age_of watch/backup.ok)" -gt $LATE ]; then bad backup 1 "There has been no good backup for more than a day. Try: ekam backup"; else good backup; fi
  if [ -n "$(getenv OFFSITE_URL)" ] && [ -f watch/offsite.ok ] && [ "$(age_of watch/offsite.ok)" -gt $LATE ]; then bad offsite 1 "No copy of the backup has reached the outside storage for more than a day. Try: ekam backup"; else good offsite; fi
  # Once a day: is the check that runs outside this server still running? GitHub turns it off after 60 days without changes to the code.
  if [ "$site" = ekamcoin.io ] && { [ ! -f watch/outside ] || [ "$(age_of watch/outside)" -ge $DAY ]; }; then
    touch watch/outside; x=$(curl -fsS -m 20 "${EKAM_RUNS_URL:-https://api.github.com/repos/aadhim-lab/ekam-exchange/actions/workflows/outside-check.yml/runs?per_page=1}" 2>/dev/null | grep -oP '"created_at": ?"\K[^"]+' | head -1 || true)
    if [ -n "$x" ] && at=$(date -d "$x" +%s); then
      if [ $(($(date +%s) - at)) -gt $DAY ]; then bad outside 1 "The check that runs outside this server has stopped. Turn it on again at https://github.com/aadhim-lab/ekam-exchange/actions/workflows/outside-check.yml"; else good outside; fi
    fi
  fi
  [ -n "$NEW$FIXED" ] || return 0
  if [ -n "$NEW" ]; then subject="Ekam needs attention"; else subject="Ekam is working again"; fi
  if send_mail "$subject" "$BODY"$'\n'"To see everything, type this on the server: ekam warnings"; then
    for x in $NEW; do read -r n since _ h < "watch/$x.bad"; echo "$n $since $(date +%s) $h" > "watch/$x.bad"; done
    for x in $FIXED; do rm -f "watch/$x.bad"; done
  else echo "The warning could not be sent. It is tried again in 5 minutes."; logger -t ekam "warning not sent:$NEW$FIXED" 2>/dev/null || true; fi
}
warnings() {
  local f n since sent text any=''
  for f in watch/*.bad; do [ -f "$f" ] || continue; read -r n since sent text < "$f"; any=1; echo "- $text (since $(india "$since"))"; done
  if [ ! -f watch/lock ]; then echo "The checks have not run yet."; else [ -n "$any" ] || echo "No problems found."; echo "Last check: $(($(age_of watch/lock) / 60)) minutes ago."; fi
  if [ -n "$(getenv MAIL_PASS_B64)" ]; then echo "Warnings go to $(warn_to). To change that: ekam warn-email ADDRESS"; else echo "No warnings are sent yet, because there is no mailbox. Run: ekam mail-setup"; fi
  if [ -n "$(getenv OFFSITE_URL)" ]; then echo "Encrypted copies go to $(getenv OFFSITE_URL)"; else echo "Backups are only on this server. To keep a copy elsewhere: ekam offsite-setup"; fi
}
warn_email() {
  [[ "$1" =~ ^[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+\.)+[A-Za-z]{2,}$ ]] || { echo "Usage: ekam warn-email you@example.com"; exit 1; }
  setenv WARN_EMAIL "$1"; echo "Warnings now go to $1. Send yourself a test: ekam warn-test"
}
warn_test() {
  [ -n "$(getenv MAIL_PASS_B64)" ] || { echo "There is no mailbox to send from yet. Run: ekam mail-setup"; exit 1; }
  send_mail "Test warning from Ekam" "This is only a test. Real warnings from your server arrive like this." || { echo "It could not be sent. Check the mailbox with: ekam mail-setup"; exit 1; }
  echo "Sent to $(warn_to). Check the inbox, then the spam folder."
}

# ---------- restoring ----------
tool() { docker compose run --rm -T --no-deps app node backup.js "$@"; }
restore() { # restore [NAME or FILE.age]
  local f=$1 k y old r=0
  if [ -z "$f" ]; then echo "Backups on this server, newest first:"; tool list </dev/null; echo "To go back to one of them: ekam restore NAME"; return; fi
  if [[ $f = *.age ]]; then
    [[ $f = /* ]] || f=$OLDPWD/$f; [ -f "$f" ] || { echo "There is no file $f"; exit 1; }
    need_age; IFS= read -rsp "Paste your recovery key, then press Enter (it stays hidden): " k; echo
    (umask 077; age -d -i <(printf '%s\n' "$k") "$f" > watch/restore.db 2>/dev/null) || { rm -f watch/restore.db; echo "That key does not open this copy, or the copy is damaged. Nothing changed."; exit 1; }
    tool stage - < watch/restore.db || r=$?; rm -f watch/restore.db
  else tool stage "$f" </dev/null || r=$?; fi
  case $r in 0|3) ;; *) echo "Nothing changed. To see the backups: ekam restore"; exit 1;; esac
  if [ $r = 3 ]; then
    echo "Some members use an authenticator app, and the key for their app codes (twofa.key) is not on this server. It is never inside a backup."
    while :; do
      IFS= read -rsp "Paste twofa.key from your password manager, or press Enter to go on without it: " k; echo
      [ -n "$k" ] || { echo "Going on without it: those members can only sign in with a backup code, until you run ekam 2fa-off for them."; break; }
      ! printf '%s' "$k" | tool key || break
    done
  fi
  echo "This replaces all members, balances and orders with that copy. Everything after it is set aside, and everyone must sign in again."
  read -rp "Type y and press Enter to go on: " y; [[ $y =~ ^[Yy] ]] || { tool cancel </dev/null; echo "Nothing changed."; exit 1; }
  docker compose stop app
  old=$(tool swap </dev/null) || { docker compose up -d --wait app; echo "It did not work, so the exchange runs with its earlier data."; exit 1; }
  if docker compose up -d --wait app; then echo "Done. The exchange runs with the restored copy."; else echo "The exchange did not start with this copy."; fi
  echo "To undo this within 14 days: ekam restore $old"
}

# ---------- encrypted copies outside this server ----------
# Any storage that speaks the S3 protocol. Only the public half of the key stays here, so this server can make copies but cannot open them.
need_age() { command -v age >/dev/null || { echo "Installing the encryption tool..."; apt-get -o DPkg::Lock::Timeout=600 update -qq; apt-get -o DPkg::Lock::Timeout=600 install -y -qq age >/dev/null; }; }
ask_store() { # sets U (address with bucket), R (region), I and S (key)
  local b
  read -rp "Storage endpoint (for example s3.us-east-005.backblazeb2.com): " U; U=${U// /}; U=${U#https://}; U=${U%%/*}
  read -rp "Bucket name: " b; b=${b// /}
  [[ $U =~ ^[a-z0-9.-]+\.[a-z]{2,}(:[0-9]+)?$ && $b =~ ^[A-Za-z0-9.-]{3,63}$ ]] || { echo "That does not look right. Nothing changed."; exit 1; }
  R=auto; [[ ! $U =~ ^s3[.-]([a-z0-9-]+)\. ]] || R=${BASH_REMATCH[1]}; U=https://$U/$b
  read -rp "Key ID: " I; I=${I// /}; IFS= read -rsp "Application key, then press Enter (it stays hidden): " S; echo; S=${S// /}
  [[ $I =~ ^[A-Za-z0-9]{8,128}$ && $S =~ ^[A-Za-z0-9/+=_-]{16,200}$ ]] || { echo "That does not look like a key. Nothing changed."; exit 1; }
}
s3() { # s3 CURL-OPTIONS...: uses U, R, I and S; the key never appears in the list of running programs
  curl -fsS -m 1800 ${EKAM_CA:+--cacert "$EKAM_CA"} --aws-sigv4 "aws:amz:$R:s3" -K <(printf 'user = "%s:%s"\n' "$I" "$S") "$@"; }
put() { s3 -H "x-amz-content-sha256: $(sha256sum "$1" | cut -d' ' -f1)" --upload-file "$1" "$U/$2" >/dev/null; }
offsite_send() {
  local U R I S n f=watch/copy.age; U=$(getenv OFFSITE_URL) R=$(getenv OFFSITE_REGION) I=$(getenv OFFSITE_KEY_ID) S=$(getenv OFFSITE_SECRET)
  n=$(docker compose exec -T app node backup.js list </dev/null | grep '^backup-20' | head -1 || true); [ -n "$n" ] || { echo "There is no backup to copy."; return 1; }
  docker compose exec -T app cat "/data/$n" </dev/null | age -r "$(getenv OFFSITE_TO)" > $f || { echo "The copy could not be encrypted."; return 1; }
  put $f "ekam-${n#backup-}.age" || { rm -f watch/copy.age; echo "The copy could not be sent to the outside storage."; return 1; }
  rm -f watch/copy.age; touch watch/offsite.ok; echo "An encrypted copy is in the outside storage: ekam-${n#backup-}.age"
}
offsite_setup() {
  local U R I S k back to code
  echo "This sends an encrypted copy of every daily backup to storage outside this server."
  echo "You need a PRIVATE bucket, and a key that may only write to that bucket."; ask_store; need_age
  echo "This file only tests the storage." > watch/test.txt
  put watch/test.txt ekam-test.txt || { echo "The storage did not accept a test file. Nothing changed."; exit 1; }
  code=$(curl -s -m 30 -o /dev/null -w '%{http_code}' ${EKAM_CA:+--cacert "$EKAM_CA"} "$U/ekam-test.txt" || true)
  [[ $code =~ ^40[0134]$ ]] || { echo "Could not confirm that this bucket is private (answer $code). Make it private first. Nothing changed."; exit 1; }
  to=$(getenv OFFSITE_TO)
  if [ -z "$to" ]; then
    k=$(age-keygen 2>/dev/null | grep '^AGE-SECRET-KEY-'); to=$(printf '%s\n' "$k" | age-keygen -y)
    echo; echo "Your recovery key. Without it nobody can open the copies, and it is not kept on this server:"; echo; echo "$k"; echo
    echo "Save it now in a password manager or on paper. Do not send it to anyone, and do not put it in a chat or a screenshot."
    IFS= read -rsp "Paste it here from where you saved it, then press Enter (it stays hidden): " back; echo
    [ "${back// /}" = "$k" ] || { echo "That is not the same key. Nothing changed. Run it again: ekam offsite-setup"; exit 1; }
  fi
  setenv OFFSITE_URL "$U"; setenv OFFSITE_REGION "$R"; setenv OFFSITE_KEY_ID "$I"; setenv OFFSITE_SECRET "$S"; setenv OFFSITE_TO "$to"
  touch watch/offsite.ok; docker compose exec -T app node admin.js backup </dev/null; offsite_send; echo "From now on this happens every day."
  if docker compose exec -T app test -f /data/twofa.key </dev/null; then
    echo "The key for the members' app codes is not in these copies, on purpose. If you have not saved it yet, show it with this command and keep it in your password manager:"
    echo "  cd /opt/ekam && docker compose exec app cat /data/twofa.key"
  fi
}
offsite_off() { local x; for x in URL REGION KEY_ID SECRET TO; do setenv OFFSITE_$x ""; done; rm -f watch/offsite.ok; echo "No more copies are sent. The ones already stored stay there. Keep your recovery key as long as you keep them."; }
offsite_restore() { # also works on a new server
  local U R I S; [[ $1 =~ ^20[0-9]{2}-[0-9]{2}-[0-9]{2}$ ]] || { echo "Usage: ekam offsite-restore 2027-01-31"; exit 1; }
  echo "This needs a key that may read the bucket. Make one for today and delete it afterwards."; ask_store
  s3 "$U/ekam-$1.db.age" -o watch/fetched.age || { rm -f watch/fetched.age; echo "Could not get the copy of $1. Nothing changed."; exit 1; }
  (restore "$PWD/watch/fetched.age") || { rm -f watch/fetched.age; exit 1; }; rm -f watch/fetched.age
}
