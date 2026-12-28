// Gets the signed-in user's vetKey from the Thinfinitly backend and turns it into a root key.
// The vetKey is delivered encrypted to a one-time transport key that exists only in this
// browser tab, then verified against the canister's vetKD public key.
import { Actor } from "@dfinity/agent";
import { Principal } from "@dfinity/principal";
import { TransportSecretKey, EncryptedVetKey, DerivedPublicKey, MasterPublicKey } from "@dfinity/vetkeys";
import { idlFactory } from "./backend-idl.js";
import { rootKeyFromVetKey, VETKD_CONTEXT } from "./thin-format.js";

export function backendActor(agent, canisterId) {
  return Actor.createActor(idlFactory, { agent, canisterId });
}

const unwrap = (r) => { if ("Err" in r) throw new Error(r.Err); return new Uint8Array(r.Ok); };

/**
 * On mainnet with key_1 we can also check the canister's public key offline against the
 * hard-coded production master key, so a misbehaving canister can't hand us a fake key.
 */
function expectedMainnetKey(canisterId, keyName) {
  if (keyName !== "key_1" && keyName !== "test_key_1") return null;
  const master = MasterPublicKey.productionKey(keyName);
  return master.deriveCanisterKey(Principal.from(canisterId).toUint8Array())
    .deriveSubKey(new TextEncoder().encode(VETKD_CONTEXT));
}

/**
 * @returns {Promise<CryptoKey>} non-extractable root key for this user
 */
export async function getUserRootKey({ actor, principal, canisterId, verifyAgainstMainnet = false }) {
  const tsk = TransportSecretKey.random();
  const [encKey, pkBytes] = await Promise.all([
    actor.derive_my_key(tsk.publicKeyBytes()).then(unwrap),
    actor.public_key().then(unwrap),
  ]);
  const dpk = DerivedPublicKey.deserialize(pkBytes);
  if (verifyAgainstMainnet) {
    const cfg = await actor.config();
    const exp = expectedMainnetKey(canisterId, cfg.key_name);
    if (exp && !bytesEqual(exp.publicKeyBytes(), dpk.publicKeyBytes())) {
      throw new Error("The key service returned an unexpected public key. Stopping for safety.");
    }
  }
  const p = typeof principal === "string" ? Principal.fromText(principal) : principal;
  const vetKey = EncryptedVetKey.deserialize(encKey).decryptAndVerify(tsk, dpk, p.toUint8Array());
  return rootKeyFromVetKey(vetKey);
}

function bytesEqual(a, b) { return a.length === b.length && a.every((v, i) => v === b[i]); }
