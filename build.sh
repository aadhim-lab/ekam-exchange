#!/bin/bash
set -e; cd "$(dirname "$0")"
tar --sort=name --owner=0 --group=0 --mtime=2026-12-31 -C ekam --exclude=./test --exclude=./node_modules --exclude=./.gitignore -cf - . | xz -9e > p.txz
S=$(sha256sum p.txz | cut -d' ' -f1)
{ cat installer.head; echo "SUM=$S"; echo "payload() { cat <<'EKAM_DATA'"; base64 -w 120 p.txz; echo EKAM_DATA; echo "}"; echo 'main "$@"'; } > ekam-install.sh
bash -n ekam-install.sh; bash -n ekam/ekam.sh
{ echo "cat > /root/ekam-install.sh <<'EKAM_END_OF_FILE'"; cat ekam-install.sh; echo EKAM_END_OF_FILE; } > ekam-paste.txt
wc -c ekam-install.sh ekam-paste.txt; wc -l ekam-paste.txt
