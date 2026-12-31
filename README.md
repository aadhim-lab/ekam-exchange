# Ekam Exchange

The code of the Ekam practice exchange, the main site and the EKAM explorer. All balances are practice money. It holds no real money or crypto, and EKAM is not for sale.

- `ekam/` is the app. Its [README](ekam/README.md) explains how to test, install and run it.
- `ekam/landing/` is the main site and `ekam/explorer/` is the explorer.
- `app/` holds the released Android app. `ekam app` on the server puts it on the main site.
- `installer.head` and `build.sh` make the one-file installer: run `bash build.sh`. The current one is in `install/`.

Passwords, API keys, member data and wallet or signing keys are never kept here. The server stores its own settings in `/opt/ekam/.env`.

Copyright Ekam Innolabs. The Anek font is under the [SIL Open Font License](ekam/public/fonts/OFL.txt).
