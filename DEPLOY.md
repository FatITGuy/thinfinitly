# Deploying Thinfinitly (thinfinitly.icp.diceco.io)

Status Nov 15, 2026 6:55 PM ET: **live on mainnet** at https://5nq5n-ayaaa-aaaam-qjtta-cai.icp0.io/ (frontend) with backend `5kr3z-naaaa-aaaam-qjttq-cai`.
Custom domain thinfinitly.icp.diceco.io: **not registered yet** (waiting on Namecheap DNS). Further mainnet spending needs the user's OK.
Tooling: icp-cli 1.8.0 (`~/.local/bin/icp`), Rust via `~/.cargo/bin`. Identity: `plain-wallet-deployer`
(default; **never print/export the PEM or seed**).

```bash
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
cd /workspace/thinfinitly-icp
```

---

## ⚠️ Decisions that must be locked in BEFORE the first real user signs in

These three things together make up each user's key. Change any of them later and **every existing .thin file
becomes impossible to open, forever.**

1. **Internet Identity derivation origin = the FRONTEND CANISTER's own address `https://5nq5n-ayaaa-aaaam-qjtta-cai.icp0.io`**
   (user decision, Nov 15, 2026, set before any real user signed in; built in via `scripts/presync-frontend.mjs`).
   - II gives a person a different principal on every origin. The app always asks II for the principal of the canister URL.
     On that URL nothing extra is needed. On every other host the app passes `derivationOrigin: "https://<frontend-id>.icp0.io"`,
     and the canister serves `/.well-known/ii-alternative-origins` (JSON, CORS `*`) listing:
     `https://thinfinitly.icp.diceco.io`, `https://<frontend-id>.icp.net`, `https://<frontend-id>.ic0.app`.
   - Why: the canister URL can never expire or be repointed, unlike a custom domain, so users can always sign in, even if
     DNS for diceco.io breaks (they just use the canister URL).
   - Sign-in works on the canister URLs right away; on the custom domain it works as soon as DNS + registration are done.
   - **Never change it** (and never move the frontend to a new canister): everyone would get a new principal and lose access to their files.
2. **The backend canister ID.** vetKeys are scoped to the canister that asks for them. If the backend canister is ever
   deleted or replaced by a new one, every user's key changes. Keep it funded forever (it freezes before it's deleted;
   a frozen canister just stops handing out keys until topped up, no data is lost). Upgrades are fine.
3. **vetKD context `thinfinitly-v1`** (backend `CONTEXT`) and the key name `key_1`. Never change them on mainnet.

Trust note: DiceCo never receives files or keys. However, a *controller* of the backend could in theory install
malicious code that asks for a user's key. Mitigations: publish the source and the backend module hash
(`icp canister status backend -e production` shows it), keep controllers to the deployer + the user's II,
announce upgrades. Phase 2 can add an optional user passphrase mixed into the file key.

---

## 0. Local test (already done Nov 15, 2026: all green)
```bash
npm install
icp network start -d && icp deploy -e local
node tests/format.test.mjs && node tests/e2e.test.mjs && node tests/ui.e2e.mjs
icp network stop
```

## 1. Cycles plan (original estimate; actual launch funding is in the deploy log: ~1 year) (published costs; 1T cycles = 1 XDR ≈ $1.37; last mint was 0.5034 ICP per 0.81T ≈ 0.62 ICP per 1T)

Measured locally: frontend idle burn ≈ 1.34B cycles/day (0.49T/yr, 18.6 MB asset canister, same as the hub);
backend ≈ 0.91B/day (0.33T/yr, 1.6 MB). Mainnet vetKD `key_1` = **26.15B cycles (~3.6¢) per sign-in session**.

| Canister | Create with | Spent at once | Leaves | Covers |
|---|---|---|---|---|
| frontend | **1.1T** | 0.5T creation fee + upload | ~0.6T | ~14 months idle (freezes ~30 days before empty) |
| backend | **3.0T** | 0.5T creation fee + install | ~2.5T | ~1 yr idle (0.33T) + ~80 sign-ins (2.1T) |
| **Total** | **4.1T** (≈ 2.55 ICP) | | | |

Deployer today (from `/workspace/plain-wallet-icp/cycles-log.txt` / hub DEPLOY.md): **1.07431321 ICP unminted + ~0.21T cycles**.
That's ~1.93T if everything is minted: **not enough** for this plan without leaving zero reserve.
→ **Send ~1.5 ICP more to the deployer** (account shown by `icp token balance -n ic` / NNS), then mint ~3.9T and keep the 0.21T reserve.

Lean alternative (not recommended): frontend 0.8T + backend 1.15T = 1.95T uses all current funds: only ~6 months
of frontend runway and ~25 sign-ins before a top-up, and no reserve.

Ongoing: ~0.8T/yr idle for both (~$1.15) + 0.026T per sign-in (50/month ≈ 15.7T/yr ≈ $21).
Worst case if someone spams with many identities: global cap 100 derivations/day = 2.6T/day max until it hits the cap
(the backend then freezes rather than being deleted; top up and/or lower the cap).

## 2. Mint (needs OK)
```bash
icp token balance -n ic
icp cycles balance -n ic
icp cycles mint --cycles 3.9t -n ic        # ≈ 2.42 ICP at the last rate; check the quote it prints
icp cycles balance -n ic                   # expect ≈ 4.1T
```

## 3. Create the canisters with explicit cycles (needs OK)
`icp deploy` would otherwise create each canister with the **2T default**. Create them first:
```bash
icp canister create frontend -e production --cycles 1.1t
icp canister create backend  -e production --cycles 3t
icp canister status frontend -e production   # note the frontend canister id = FRONTEND_ID
```
Back up the IDs right away: `cp -r .icp/data ~/backups/thinfinitly-data-$(date +%Y%m%d-%H%M)/` (if present) and save both IDs in the log below.

## 4. Custom domain DNS (Namecheap > Advanced DNS for diceco.io; Host is relative to diceco.io)
| Type | Host | Value |
|---|---|---|
| CNAME | `thinfinitly.icp` | `thinfinitly.icp.diceco.io.icp1.io` |
| TXT | `_canister-id.thinfinitly.icp` | `FRONTEND_ID` |
| CNAME | `_acme-challenge.thinfinitly.icp` | `_acme-challenge.thinfinitly.icp.diceco.io.icp2.io` |

These don't conflict with `icp` (hub) or `intuitivex.icp`. Don't touch securebox.diceco.io.

## 5. Deploy code (needs OK; uses the cycles already in the canisters)
```bash
icp deploy -e production
icp canister call backend config '()' -e production      # must say key_name = "key_1", 10/user/day, 100/day
curl -s https://FRONTEND_ID.icp0.io/config.js            # network "ic", derivationOrigin https://FRONTEND_ID.icp0.io
curl -s https://FRONTEND_ID.icp0.io/.well-known/ic-domains                   # thinfinitly.icp.diceco.io
curl -s https://FRONTEND_ID.icp0.io/.well-known/ii-alternative-origins       # lists thinfinitly.icp.diceco.io + FRONTEND_ID.icp.net/.ic0.app
```
Never use `-e ic` for this project (it works and also uses key_1, but `production` is the documented path with 30-day freezing thresholds).

## 6. Register the custom domain
```bash
dig +short CNAME thinfinitly.icp.diceco.io; dig +short TXT _canister-id.thinfinitly.icp.diceco.io
curl -sL "https://icp.net/custom-domains/v1/thinfinitly.icp.diceco.io/validate"
curl -sL -X POST "https://icp.net/custom-domains/v1/thinfinitly.icp.diceco.io"
curl -sL "https://icp.net/custom-domains/v1/thinfinitly.icp.diceco.io"       # until registration_status = registered
curl -sI https://thinfinitly.icp.diceco.io/ | head -3
# then sign in once on https://thinfinitly.icp.diceco.io and confirm the same principal as on the canister URL
```

## 7. Hand over control (deployer kept)
```bash
icp canister settings update frontend -e production --add-controller xfkrn-3vyjk-4jgvk-3uy5u-d2ioy-poyst-ggh3z-t4u3z-4j3rd-xx2lz-xae
icp canister settings update backend  -e production --add-controller xfkrn-3vyjk-4jgvk-3uy5u-d2ioy-poyst-ggh3z-t4u3z-4j3rd-xx2lz-xae
icp canister settings show backend -e production
```

## 8. Launch check (costs ~26B cycles per sign-in)
- The user signs in at https://thinfinitly.icp.diceco.io with their real II passkey, locks a small file, unlocks it,
  then opens `https://FRONTEND_ID.icp0.io` and confirms the same principal (shown in the top pill) can unlock it too.
- The frontend also checks the backend's vetKD public key against the hard-coded mainnet `key_1` master key (`verifyKey: true`).
- Record cycles after: `icp canister status backend -e production` → log balance + idle burn.

## 9. After launch
- Add both canisters to the every-60-days cycles check (same routine as the hub/Intuitive Explorer/QuikVault).
- Hub card: `HUB-CARD.md` (status "soon" → "live"), only with the user's OK.
- Top-ups: `icp canister top-up <id> --amount 1t -n ic` or NNS app "Add cycles".
- Change limits later: edit `environments.production.init_args.backend` in icp.yaml, `icp deploy backend -e production` (state is kept).

## Deploy log

### 2026-11-15 6:55 PM ET: first mainnet deploy (funded for ~1 year, per the user)
- Identity `plain-wallet-deployer` (`xy6nr-u34qy-n4myh-zyybx-dwfaj-ctf2a-gnybv-3c6ma-kzgpg-6xl7v-cqe`). PEM/seed never printed or exported.
- Before: 6.07431321 ICP, 209_800_014_134 cycles.
- `icp cycles mint --cycles 2.6t -n ic` → minted 2_600_000_010_056 cycles for **1.56982954 ICP**. After: **4.50448367 ICP unminted**, 2_809_800_024_190 cycles.
- `icp canister create frontend -e production --cycles 1.1t` → **frontend `5nq5n-ayaaa-aaaam-qjtta-cai`**
- `icp canister create backend -e production --cycles 1.5t` → **backend `5kr3z-naaaa-aaaam-qjttq-cai`**
- Deployer cycles after creation: **209_600_024_190** (~0.21T reserve).
- IDs backed up: `~/backups/thinfinitly-production.ids.json` and `~/backups/thinfinitly-data-<timestamp>/` (copy of `.icp/data`).
- `icp deploy -e production` (derivationOrigin = https://5nq5n-ayaaa-aaaam-qjtta-cai.icp0.io), 24 assets synced.
- Added controller `xfkrn-3vyjk-4jgvk-3uy5u-d2ioy-poyst-ggh3z-t4u3z-4j3rd-xx2lz-xae` (user II2) to both; deployer kept. Verified in `canister status`.
- Baseline: frontend cycles=591_790_466_682, idle_burn_per_day=1_412_508_057 (0.52T/yr), memory 21.5 MB → zero ~Jan 8, 2028, **freeze ~Dec 9, 2027**.
  backend cycles=997_751_464_324, idle_burn_per_day=905_149_948 (0.33T/yr), memory 1.6 MB, module 0x1fe91ee9… → idle-only freeze ~Oct 2029, but each sign-in costs ~26.15B: **~24 sign-ins fit in year 1** before it nears freezing. Top up the backend as real usage appears (the 60-day check watches it).
- Verification:
  - https://5nq5n-ayaaa-aaaam-qjtta-cai.icp0.io/ and .icp.net/ → 200, title "Thinfinitly: lock any file so only you can open it"; all assets 200; strict CSP header present; headless Chrome: no console/CSP errors, sign-in opens https://id.ai/#authorize on both hosts (II accepted the derivation origin on .icp.net). `.ic0.app` returns 400 `client_domain_canister_mismatch` (normal for new canisters; same as the hub).
  - `/.well-known/ic-domains` = `thinfinitly.icp.diceco.io`.
  - `/.well-known/ii-alternative-origins` = thinfinitly.icp.diceco.io, <id>.icp.net, <id>.ic0.app; `content-type: application/json`, `access-control-allow-origin: *`.
  - Backend `config` → key_name "key_1", 10/user/day, 100/day, context "thinfinitly-v1". Its vetKD public key matches the one derived offline from the mainnet key_1 master key.
  - Anonymous `derive_my_key` → `Err "Please sign in with Internet Identity first."`
  - No vetKD derivation done yet on mainnet (the user's first real sign-in will be the first).
- Custom domain NOT registered yet. Namecheap (Advanced DNS, domain diceco.io):
  | Type | Host | Value |
  |---|---|---|
  | CNAME | `thinfinitly.icp` | `thinfinitly.icp.diceco.io.icp1.io` |
  | TXT | `_canister-id.thinfinitly.icp` | `5nq5n-ayaaa-aaaam-qjtta-cai` |
  | CNAME | `_acme-challenge.thinfinitly.icp` | `_acme-challenge.thinfinitly.icp.diceco.io.icp2.io` |
  Then run step 6 (validate + POST registration).
- Baselines appended to `/workspace/plain-wallet-icp/cycles-log.txt`.

- 2026-11-15 ~6:15 PM ET: local only. Local ids: frontend `4fbx2-kt777-77775-aaabq-cai`, backend `4caro-hl777-77775-aaaba-cai` (PocketIC, throwaway). All tests passed.

### Nov 15, 2026, ~7:45 PM ET: frontend-only redeploy (original lock animations restored)
- `icp deploy frontend -e production`: 25 assets synced, state hash 3ad9cbdf…d600. No new canisters, no minting, backend untouched.
- Lock choreography now matches the original 1:1 (see `screenshots/anim-compare/`, `screenshots/anim-orig.mp4` vs `anim-new.mp4`, script `tests/anim-compare.mjs`).
- Verified: `/`, `/.well-known/ii-alternative-origins`, `/.well-known/ic-domains` serve correctly on icp0.io; custom domain returns 200; mainnet-check + mainnet-smoke pass.
