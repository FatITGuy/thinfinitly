// Local end-to-end test against the deployed local canisters (icp network + icp deploy -e local).
// Uses throwaway in-memory Ed25519 identities (never saved or printed) to stand in for two
// different Internet Identity users. Checks:
//   1. anonymous callers are rejected
//   2. user A: vetKey -> encrypt test files -> decrypt -> byte-for-byte identical
//   3. user B (different principal) cannot decrypt A's file
//   4. tampering is detected
//   5. per-principal daily rate limit
// Usage: node tests/e2e.test.mjs   (reads canister ids from .icp/cache/mappings or env BACKEND_ID)
import { HttpAgent, AnonymousIdentity } from "@dfinity/agent";
import { Ed25519KeyIdentity } from "@dfinity/identity";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { execSync } from "node:child_process";
import assert from "node:assert/strict";
import { backendActor, getUserRootKey } from "../src/vetkey-client.js";
import { encryptBlob, decryptBlob, ThinError, CHUNK_SIZE } from "../src/thin-format.js";

const HOST = process.env.ICP_HOST || "http://localhost:8000";
function backendId() {
  if (process.env.BACKEND_ID) return process.env.BACKEND_ID;
  const out = execSync("icp canister status backend -e local 2>/dev/null || true", { env: { ...process.env, PATH: `${process.env.HOME}/.local/bin:${process.env.PATH}` } }).toString();
  const m = out.match(/[a-z0-9]{5}(-[a-z0-9]{5}){3}-cai/);
  if (m) return m[0];
  throw new Error("Can't find the backend canister id; set BACKEND_ID");
}
const canisterId = backendId();
const agentFor = (identity) => HttpAgent.create({ host: HOST, identity, shouldFetchRootKey: true });
const rnd = (n) => { const b = new Uint8Array(n); for (let o = 0; o < n; o += 65536) crypto.getRandomValues(b.subarray(o, Math.min(n, o + 65536))); return b; };
const sameBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const results = [];
const ok = (name) => { results.push(name); console.log(`  PASS  ${name}`); };

console.log(`backend ${canisterId} @ ${HOST}`);

// 1. anonymous rejected
{
  const actor = backendActor(await agentFor(new AnonymousIdentity()), canisterId);
  const r = await actor.derive_my_key(new Uint8Array(48));
  assert.ok("Err" in r && /sign in/i.test(r.Err), "anonymous must be rejected");
  ok(`anonymous principal rejected ("${r.Err}")`);
}

const idA = Ed25519KeyIdentity.generate(), idB = Ed25519KeyIdentity.generate();
const actorA = backendActor(await agentFor(idA), canisterId);
const actorB = backendActor(await agentFor(idB), canisterId);
assert.notEqual(idA.getPrincipal().toText(), idB.getPrincipal().toText());

// 2. round-trip for user A (several sizes incl. multi-chunk)
const t0 = Date.now();
const keyA = await getUserRootKey({ actor: actorA, principal: idA.getPrincipal(), canisterId, allowUnverifiedLocal: true });
ok(`user A got and verified a vetKey (${Date.now() - t0} ms)`);
const keyA2 = await getUserRootKey({ actor: actorA, principal: idA.getPrincipal(), canisterId, allowUnverifiedLocal: true });
const files = [
  { name: "hello.txt", type: "text/plain", data: new TextEncoder().encode("Hello from Thinfinitly! 🔒\n") },
  { name: "empty.bin", type: "", data: new Uint8Array(0) },
  { name: "photo-sized.jpg", type: "image/jpeg", data: rnd(3 * CHUNK_SIZE + 4321) },
];
const lockedA = [];
for (const f of files) {
  const thin = await encryptBlob(keyA, new Blob([f.data]), { name: f.name, type: f.type });
  // decrypt with a freshly derived key (new transport key, same user) => proves determinism across sessions
  const out = await decryptBlob(keyA2, thin);
  const back = new Uint8Array(await out.blob.arrayBuffer());
  assert.ok(sameBytes(back, f.data), `bytes differ for ${f.name}`);
  assert.equal(out.name, f.name); assert.equal(out.type, f.type);
  lockedA.push(thin);
  ok(`round-trip ${f.name} (${f.data.length} B -> ${thin.size} B .thin), byte-identical, name/type restored`);
}

// 3. different principal cannot decrypt
const keyB = await getUserRootKey({ actor: actorB, principal: idB.getPrincipal(), canisterId, allowUnverifiedLocal: true });
for (const [i, thin] of lockedA.entries()) {
  await assert.rejects(decryptBlob(keyB, thin), (e) => e instanceof ThinError && e.code === "wrong-key");
}
ok(`user B (different principal) cannot decrypt any of A's ${lockedA.length} files (wrong-key)`);
// and B can't obtain A's key: the backend always uses the caller as input. B's key verifies only for B:
{
  const { TransportSecretKey, EncryptedVetKey, DerivedPublicKey } = await import("@dfinity/vetkeys");
  const tsk = TransportSecretKey.random();
  const r = await actorB.derive_my_key(tsk.publicKeyBytes());
  const pk = await actorB.public_key();
  assert.throws(() => EncryptedVetKey.deserialize(new Uint8Array(r.Ok)).decryptAndVerify(tsk, DerivedPublicKey.deserialize(new Uint8Array(pk.Ok)), idA.getPrincipal().toUint8Array()));
  ok("a key requested by B never verifies as A's key (backend binds the key to the caller)");
}

// 4. tamper detection
{
  const bytes = new Uint8Array(await lockedA[2].arrayBuffer());
  bytes[bytes.length - 50] ^= 0x01;
  await assert.rejects(decryptBlob(keyA, new Blob([bytes])), (e) => e.code === "damaged");
  ok("a flipped bit is detected (damaged)");
}

// 5. rate limit (per principal per day)
{
  const cfg = await actorA.config();
  const idC = Ed25519KeyIdentity.generate();
  const actorC = backendActor(await agentFor(idC), canisterId);
  const { TransportSecretKey } = await import("@dfinity/vetkeys");
  let okCount = 0, err = null;
  for (let i = 0; i < cfg.daily_limit_per_user + 1; i++) {
    const r = await actorC.derive_my_key(TransportSecretKey.random().publicKeyBytes());
    if ("Ok" in r) okCount++; else { err = r.Err; break; }
  }
  assert.equal(okCount, cfg.daily_limit_per_user);
  assert.ok(err && /limit/i.test(err));
  const usage = await actorC.my_usage();
  assert.equal(usage.used_today, cfg.daily_limit_per_user);
  ok(`rate limit: ${okCount} requests allowed, #${okCount + 1} refused ("${err}")`);
  const s = await actorA.stats();
  console.log(`  stats: ${JSON.stringify(s, (k, v) => typeof v === "bigint" ? v.toString() : v)}`);
}

console.log(`\nALL ${results.length} CHECKS PASSED`);
