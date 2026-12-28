// Gets the signed-in user's vetKey from the Thinfinitly backend and turns it into a root key.
// The vetKey is delivered encrypted to a one-time transport key that exists only in this
// browser tab, then verified against the pinned production vetKD public key.
import { Actor } from "@dfinity/agent";
import { Principal } from "@dfinity/principal";
import { TransportSecretKey, EncryptedVetKey, DerivedPublicKey, MasterPublicKey } from "@dfinity/vetkeys";
import { idlFactory } from "./backend-idl.js";
import { rootKeyFromVetKey, VETKD_CONTEXT } from "./thin-format.js";

// Pinned production vetKD parameters. Changing any of these changes every user's key.
// Never ask the backend which key name or whether to verify: fail closed on any mismatch.
export const PRODUCTION_BACKEND_CANISTER_ID = "5kr3z-naaaa-aaaam-qjttq-cai";
export const PRODUCTION_KEY_NAME = "key_1";
export const PRODUCTION_VETKD_CURVE = "bls12_381_g2";
export const PRODUCTION_VETKD_CONTEXT = VETKD_CONTEXT;

export function backendActor(agent, canisterId) {
  return Actor.createActor(idlFactory, { agent, canisterId });
}

const unwrap = (r) => {
  if (!r || typeof r !== "object") throw new Error("The key service returned an invalid response. Stopping for safety.");
  if ("Err" in r) throw new Error(r.Err);
  if (!("Ok" in r) || !r.Ok) throw new Error("The key service returned an empty response. Stopping for safety.");
  const bytes = new Uint8Array(r.Ok);
  if (bytes.length === 0) throw new Error("The key service returned empty key bytes. Stopping for safety.");
  return bytes;
};

/**
 * Derives the expected production canister vetKD DerivedPublicKey strictly offline from the
 * hard-coded ICP production master key (key_1 on BLS12-381 G2), the pinned production backend
 * canister ID, and the pinned derivation context ("thinfinitly-v1").
 */
export function expectedProductionDerivedPublicKey() {
  const master = MasterPublicKey.productionKey(PRODUCTION_KEY_NAME);
  return master
    .deriveCanisterKey(Principal.fromText(PRODUCTION_BACKEND_CANISTER_ID).toUint8Array())
    .deriveSubKey(new TextEncoder().encode(PRODUCTION_VETKD_CONTEXT));
}

/**
 * @returns {Promise<CryptoKey>} non-extractable root key for this user
 */
export async function getUserRootKey({ actor, principal, canisterId, allowUnverifiedLocal = false }) {
  if (!principal) throw new Error("Missing signed-in identity. Stopping for safety.");
  const p = typeof principal === "string" ? Principal.fromText(principal) : principal;
  if (p.isAnonymous()) throw new Error("Anonymous identity cannot derive a file key. Please sign in again.");

  let verificationKey;
  if (!allowUnverifiedLocal) {
    if (canisterId !== PRODUCTION_BACKEND_CANISTER_ID) {
      throw new Error("Unexpected key service canister ID. Stopping for safety.");
    }
    verificationKey = expectedProductionDerivedPublicKey();
  }

  const tsk = TransportSecretKey.random();
  const [encKey, pkBytes] = await Promise.all([
    actor.derive_my_key(tsk.publicKeyBytes()).then(unwrap),
    actor.public_key().then(unwrap),
  ]);

  let dpk;
  try {
    dpk = DerivedPublicKey.deserialize(pkBytes);
  } catch {
    throw new Error("The key service returned a malformed public key. Stopping for safety.");
  }

  if (!allowUnverifiedLocal) {
    if (!verificationKey || !bytesEqual(verificationKey.publicKeyBytes(), dpk.publicKeyBytes())) {
      throw new Error("The key service returned an unexpected public key. Stopping for safety.");
    }
  } else {
    verificationKey = dpk;
  }

  let vetKey;
  try {
    vetKey = EncryptedVetKey.deserialize(encKey).decryptAndVerify(tsk, verificationKey, p.toUint8Array());
  } catch {
    throw new Error("The key returned by the key service failed verification. Stopping for safety.");
  }
  return rootKeyFromVetKey(vetKey);
}

function bytesEqual(a, b) { return a.length === b.length && a.every((v, i) => v === b[i]); }
