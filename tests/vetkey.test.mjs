// Offline unit tests for V4: pinned production vetKD parameters and fail-closed verification.
// Run: node tests/vetkey.test.mjs
import assert from "node:assert/strict";
import { Principal } from "@dfinity/principal";
import {
  getUserRootKey,
  expectedProductionDerivedPublicKey,
  PRODUCTION_BACKEND_CANISTER_ID,
} from "../src/vetkey-client.js";

const validPrincipal = Principal.fromText("2vxsx-fae"); // anonymous
const realPrincipal = Principal.fromText("q33el-a5iri-vminr-xdart-cpuqs-oq6ns-wnij5-yuxcv-rbmtn-qznzz-2ae");
const realDpkBytes = expectedProductionDerivedPublicKey().publicKeyBytes();

let configCalled = 0;
function fakeActor({ pkBytes, encKeyBytes }) {
  return {
    async config() {
      configCalled++;
      return { key_name: "evil_unverified_key", daily_limit_per_user: 10, daily_limit_global: 100, context: "thinfinitly-v1" };
    },
    async public_key() { return { Ok: pkBytes }; },
    async derive_my_key() { return { Ok: encKeyBytes }; },
  };
}

let pass = 0;

// 1. Anonymous principal is rejected before any network call
await assert.rejects(
  getUserRootKey({
    actor: fakeActor({ pkBytes: realDpkBytes, encKeyBytes: new Uint8Array(192) }),
    principal: validPrincipal,
    canisterId: PRODUCTION_BACKEND_CANISTER_ID,
  }),
  /Anonymous/i
);
pass++;

// 2. Wrong backend canister ID is rejected (fail closed)
await assert.rejects(
  getUserRootKey({
    actor: fakeActor({ pkBytes: realDpkBytes, encKeyBytes: new Uint8Array(192) }),
    principal: realPrincipal,
    canisterId: "aaaaa-aa",
  }),
  /Unexpected key service canister ID/i
);
pass++;

// 3. Tampered public_key() bytes are rejected even if actor.config() would claim an unknown key_name
const badPk = realDpkBytes.slice();
badPk[0] ^= 0x01;
await assert.rejects(
  getUserRootKey({
    actor: fakeActor({ pkBytes: badPk, encKeyBytes: new Uint8Array(192) }),
    principal: realPrincipal,
    canisterId: PRODUCTION_BACKEND_CANISTER_ID,
  }),
  /malformed public key|unexpected public key/i
);
assert.equal(configCalled, 0, "client must NEVER call actor.config() to decide verification");
pass++;

// 4. Valid-curve-point wrong public_key() (derived for wrong canister) is rejected
const { MasterPublicKey } = await import("@dfinity/vetkeys");
const wrongCanisterDpk = MasterPublicKey.productionKey("key_1")
  .deriveCanisterKey(Principal.fromText("5nq5n-ayaaa-aaaam-qjtta-cai").toUint8Array())
  .deriveSubKey(new TextEncoder().encode("thinfinitly-v1"))
  .publicKeyBytes();
await assert.rejects(
  getUserRootKey({
    actor: fakeActor({ pkBytes: wrongCanisterDpk, encKeyBytes: new Uint8Array(192) }),
    principal: realPrincipal,
    canisterId: PRODUCTION_BACKEND_CANISTER_ID,
  }),
  /unexpected public key/i
);
pass++;

// 5. Real public_key() + tampered encrypted vetKey is rejected
await assert.rejects(
  getUserRootKey({
    actor: fakeActor({ pkBytes: realDpkBytes, encKeyBytes: new Uint8Array(192) }),
    principal: realPrincipal,
    canisterId: PRODUCTION_BACKEND_CANISTER_ID,
  }),
  /failed verification/i
);
pass++;

// 6. Empty / Err responses from backend fail closed
await assert.rejects(
  getUserRootKey({
    actor: {
      async public_key() { return { Ok: new Uint8Array(0) }; },
      async derive_my_key() { return { Ok: new Uint8Array(192) }; },
    },
    principal: realPrincipal,
    canisterId: PRODUCTION_BACKEND_CANISTER_ID,
  }),
  /empty key bytes/i
);
pass++;

assert.equal(configCalled, 0, "actor.config() must never be consulted");
console.log(`vetkey V4 fail-closed tests: ${pass} passed (actor.config calls: ${configCalled})`);
