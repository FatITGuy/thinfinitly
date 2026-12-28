# Thinfinitly

Thinfinitly is a browser app by DiceCo Technologies, LLC that encrypts a file on your own device and saves the result as a `.thin` file. It runs on the Internet Computer and uses Internet Identity for sign-in and vetKeys for each user's key.

Live: https://thinfinitly.icp.diceco.io/ (also https://5nq5n-ayaaa-aaaam-qjtta-cai.icp0.io/)

Status: not independently audited. See [THREAT-MODEL.md](THREAT-MODEL.md) and the trust manifest served at https://thinfinitly.icp.diceco.io/.well-known/trust.json (source: `site/.well-known/trust.json`).

## How it works

1. You sign in with Internet Identity. No wallet and no password.
2. The backend canister asks the ICP vetKeys (vetKD) system API for your personal key. The key is derived for your principal and returned encrypted to a one-time transport key made in your browser. The browser verifies it and checks the backend's vetKD public key against the mainnet key_1 value.
3. Your browser encrypts the file with AES-256-GCM (Web Crypto). Each file gets a fresh random 256-bit key, wrapped with a key derived through HKDF-SHA256. Data is encrypted in 1 MiB chunks, and the original file name, type and size are stored encrypted inside the file.
4. You save the `.thin` file anywhere. To open it, sign in with the same Internet Identity and drop it on the page. Tampering, truncation, reordering, trailing data and a different user's key are detected.

The app has no upload step, and the backend has no method that accepts file contents. If you lose access to your Internet Identity, your `.thin` files cannot be opened.

## Canisters (mainnet)

| canister | id | role |
|---|---|---|
| frontend | `5nq5n-ayaaa-aaaam-qjtta-cai` | static site (asset canister) |
| backend | `5kr3z-naaaa-aaaam-qjttq-cai` | per-user vetKD key, anonymous callers rejected, rate limited |

Internet Identity principals are tied to the frontend canister's own address, `https://5nq5n-ayaaa-aaaam-qjtta-cai.icp0.io`. Do not change this, the backend canister ID, the vetKD context `thinfinitly-v1` or the key name `key_1`: existing `.thin` files would become impossible to open. See DEPLOY.md.

## Layout

```
icp.yaml                  icp-cli project: frontend (static site recipe) + backend (Rust); environments local / production
backend/                  Rust canister (ic-cdk 0.20)
site/                     index.html, styles.css, images, media, llms.txt, THREAT-MODEL.md, .well-known/security.txt, .well-known/trust.json
site-config/              _redirects, 404.html, ic-domains
src/                      browser code, bundled by esbuild into dist/app.js
  main.js                 UI, Internet Identity sign-in, lock animation, drop zone
  vetkey-client.js        transport key, derive_my_key, verify vetKey, root key
  thin-format.js          .thin v1 format (shared by browser and Node tests)
  backend-idl.js          Candid IDL for the backend
scripts/
  build-frontend.mjs      site/ + bundle -> dist/
  presync-frontend.mjs    writes dist/config.js, dist/_headers (CSP and security headers), .well-known/ii-alternative-origins
  build-backend.sh        cargo -> wasm, ic-wasm shrink + candid metadata
tests/                    format, local end-to-end, UI and read-only mainnet checks
```

## Build the frontend locally

```bash
npm ci
node scripts/build-frontend.mjs
ICP_CLI_NETWORK=ic ICP_CLI_CID_BACKEND=5kr3z-naaaa-aaaam-qjttq-cai ICP_CLI_CID_FRONTEND=5nq5n-ayaaa-aaaam-qjtta-cai node scripts/presync-frontend.mjs
```

Then compare `sha256sum dist/app.js` and the other files in `dist/` with `served_files_sha256` in `site/.well-known/trust.json`. `dist/.well-known/trust.json` is not listed there, because a file cannot contain its own hash.

## Local development

```bash
icp network start -d             # local network with Internet Identity
icp deploy -e local
node tests/format.test.mjs && node tests/e2e.test.mjs && node tests/ui.e2e.mjs
icp network stop
```

Mainnet deployment is described in DEPLOY.md.

## Security contact

See https://thinfinitly.icp.diceco.io/.well-known/security.txt
