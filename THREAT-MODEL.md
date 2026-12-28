# Thinfinitly threat model (2026-12-28)

Status: Thinfinitly has not been independently audited. Source code: https://github.com/FatITGuy/thinfinitly

## What it is

Thinfinitly (https://5nq5n-ayaaa-aaaam-qjtta-cai.icp0.io/) encrypts a file in the user's browser and saves the result as a ".thin" file. Two ICP canisters are involved:

- Frontend 5nq5n-ayaaa-aaaam-qjtta-cai: a static asset canister that serves index.html, app.js, config.js, styles.css, images and video.
- Backend 5kr3z-naaaa-aaaam-qjttq-cai: a Rust canister that returns the signed-in caller's vetKey.

Both had the same three controllers on 2026-12-28, all held by DiceCo.

## What the browser does

1. Sign-in: Internet Identity (https://id.ai) opens in a popup. The delegation lasts up to 8 hours. Principals are derived for the frontend canister's own address https://5nq5n-ayaaa-aaaam-qjtta-cai.icp0.io, and other hosts use it as the derivation origin.
2. Key retrieval: the browser makes a one-time transport key and calls backend derive_my_key. The returned vetKey is encrypted to that transport key. The browser decrypts and verifies it, and checks the backend's vetKD public key against the mainnet key_1 value for this canister and context "thinfinitly-v1". It then derives a non-extractable root key kept in memory for the tab. Sign-out drops it from the page.
3. Encryption: Web Crypto. A random salt per file, HKDF-SHA256 to a key-encryption key, a fresh random 256-bit file key wrapped with AES-256-GCM, and AES-256-GCM on the metadata (original name, type, size) and on 1 MiB chunks. Authenticated data binds the header, chunk index and last-chunk flag, so tampering, reordering, truncation and trailing data are detected. Limit: 2 GiB per file, with browser memory the practical limit.
4. The page loads all of its own scripts, styles, images and video from the same origin, and a strict Content-Security-Policy is served.

## What the canister sees and stores

- The backend receives the caller's principal, a transport public key, and the time of the request. It never receives file contents, and its interface has no method that accepts files.
- It stores configuration, daily rate-limit counters per principal, and a total derivation count. stats() returns aggregate counts only.
- It rejects anonymous callers. Limits on 2026-12-28: 10 key requests per user per day and 100 per day overall.
- The frontend canister stores and serves the site files. It does not receive files either.

## Trust assumptions

- The served JavaScript is the published code at the time of use.
- Internet Identity correctly authenticates the user and issues the right principal.
- The ICP vetKeys (vetKD) implementation and the subnet threshold key behave as specified.
- The browser's Web Crypto implementation is sound, and the user's device is not compromised.

## What an attacker could do

- A canister controller could replace app.js with code that sends files or keys elsewhere, or change the backend to derive keys for other principals. This is the main risk, and it is why published source, file hashes and an upgrade log matter.
- A malicious or compromised .thin file cannot run code by itself, but a decrypted file is whatever the sender put in it. The app does not scan decrypted files.
- Someone holding a .thin file learns its approximate size and can try to open it only with the matching Internet Identity.

## If DiceCo disappears

- If the canisters stay funded, the site and key service keep running, and files can still be opened.
- If a canister runs out of cycles, it freezes and stops serving or handing out keys until topped up. Anyone can top up a canister's cycles.
- If the backend canister is deleted, or the frontend moves to a new canister, or the vetKD context or key name changes, existing .thin files can no longer be opened. There is no offline recovery path and no passphrase fallback today.
- If the user loses their Internet Identity, their files cannot be opened.

## Out of scope

- Malware, keyloggers or malicious extensions on the user's device.
- Compromise of the user's Internet Identity or passkeys.
- Attacks on the Internet Computer protocol, Internet Identity, or browser cryptography themselves.
- What users do with decrypted files after saving them.
