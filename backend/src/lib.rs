//! Thinfinitly backend: hands each signed-in Internet Identity user their own vetKey,
//! encrypted to a one-time transport key that only their browser holds.
//!
//! - The key input is the caller's principal, so every user gets a different key and
//!   nobody can ask for someone else's key through this API.
//! - The anonymous principal is rejected.
//! - Key requests are rate limited per principal per UTC day, plus a global daily cap,
//!   so nobody can drain the canister's cycles (each mainnet derivation costs ~26.15B cycles).
//! - This canister never sees plaintext files or raw keys.

use candid::{CandidType, Deserialize, Principal};
use ic_cdk::{init, post_upgrade, pre_upgrade, query, update};
use ic_cdk_management_canister::{
    vetkd_derive_key, vetkd_public_key, VetKDCurve, VetKDDeriveKeyArgs, VetKDKeyId,
    VetKDPublicKeyArgs,
};
use std::cell::RefCell;
use std::collections::HashMap;

/// Domain separator for every key this app derives. Changing it changes every user's key,
/// which would make all existing .thin files impossible to open. Never change it after launch.
const CONTEXT: &[u8] = b"thinfinitly-v1";
const NANOS_PER_DAY: u64 = 86_400 * 1_000_000_000;
/// Size of a compressed BLS12-381 G1 point (the transport public key).
const TRANSPORT_KEY_LEN: usize = 48;

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct InitArgs {
    /// "test_key_1" (local + mainnet testing), "dfx_test_key" (local only) or "key_1" (mainnet production).
    pub key_name: String,
    pub daily_limit_per_user: u32,
    pub daily_limit_global: u32,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct Config {
    pub key_name: String,
    pub daily_limit_per_user: u32,
    pub daily_limit_global: u32,
    pub context: String,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
pub struct Usage {
    pub used_today: u32,
    pub limit_per_day: u32,
    pub resets_at_ns: u64,
}

#[derive(CandidType, Deserialize, Clone, Debug, Default)]
pub struct Stats {
    pub day: u64,
    pub global_used_today: u32,
    pub users_today: u32,
    pub total_derivations: u64,
}

#[derive(CandidType, Deserialize, Clone, Debug)]
struct State {
    config: InitArgs,
    day: u64,
    global_today: u32,
    per_user_today: HashMap<Principal, u32>,
    total_derivations: u64,
    cached_public_key: Option<Vec<u8>>,
}

impl Default for State {
    fn default() -> Self {
        State {
            config: InitArgs {
                key_name: "test_key_1".into(),
                daily_limit_per_user: 20,
                daily_limit_global: 500,
            },
            day: 0,
            global_today: 0,
            per_user_today: HashMap::new(),
            total_derivations: 0,
            cached_public_key: None,
        }
    }
}

thread_local! {
    static STATE: RefCell<State> = RefCell::new(State::default());
}

fn today() -> u64 {
    ic_cdk::api::time() / NANOS_PER_DAY
}

/// Starts a fresh day's counters if the UTC day changed.
fn roll_day(s: &mut State) {
    let d = today();
    if s.day != d {
        s.day = d;
        s.global_today = 0;
        s.per_user_today.clear();
    }
}

fn key_id(s: &State) -> VetKDKeyId {
    VetKDKeyId {
        curve: VetKDCurve::Bls12_381_G2,
        name: s.config.key_name.clone(),
    }
}

fn validate(args: &InitArgs) {
    let ok_names = ["key_1", "test_key_1", "dfx_test_key"];
    if !ok_names.contains(&args.key_name.as_str()) {
        ic_cdk::trap(format!("key_name must be one of {ok_names:?}"));
    }
    if args.daily_limit_per_user == 0 || args.daily_limit_global == 0 {
        ic_cdk::trap("limits must be > 0");
    }
}

#[init]
fn init(args: Option<InitArgs>) {
    STATE.with_borrow_mut(|s| {
        if let Some(a) = args {
            validate(&a);
            s.config = a;
        }
        s.day = today();
    });
}

#[pre_upgrade]
fn pre_upgrade() {
    let s = STATE.with_borrow(|s| s.clone());
    ic_cdk::storage::stable_save((s,)).expect("failed to save state");
}

#[post_upgrade]
fn post_upgrade(args: Option<InitArgs>) {
    let restored: Result<(State,), String> = ic_cdk::storage::stable_restore();
    STATE.with_borrow_mut(|s| {
        if let Ok((old,)) = restored {
            *s = old;
        }
        if let Some(a) = args {
            validate(&a);
            if a.key_name != s.config.key_name {
                // Different master key = different public key.
                s.cached_public_key = None;
            }
            s.config = a;
        }
        roll_day(s);
    });
}

fn require_signed_in() -> Result<Principal, String> {
    let caller = ic_cdk::api::msg_caller();
    if caller == Principal::anonymous() {
        return Err("Please sign in with Internet Identity first.".into());
    }
    Ok(caller)
}

/// The app's vetKD public key for CONTEXT. The browser uses it to check that the key it
/// receives is genuine. Free to compute; cached after the first call.
#[update]
async fn public_key() -> Result<Vec<u8>, String> {
    if let Some(pk) = STATE.with_borrow(|s| s.cached_public_key.clone()) {
        return Ok(pk);
    }
    let kid = STATE.with_borrow(key_id);
    let res = vetkd_public_key(&VetKDPublicKeyArgs {
        canister_id: None,
        context: CONTEXT.to_vec(),
        key_id: kid,
    })
    .await
    .map_err(|e| format!("vetkd_public_key failed: {e:?}"))?;
    STATE.with_borrow_mut(|s| s.cached_public_key = Some(res.public_key.clone()));
    Ok(res.public_key)
}

/// Derives the caller's own vetKey (input = caller principal), encrypted to `transport_public_key`.
/// Only the browser holding the matching transport secret key can decrypt it.
#[update]
async fn derive_my_key(transport_public_key: Vec<u8>) -> Result<Vec<u8>, String> {
    let caller = require_signed_in()?;
    if transport_public_key.len() != TRANSPORT_KEY_LEN {
        return Err("Invalid transport public key.".into());
    }
    // Count the request *before* the await so parallel calls can't skip the limit.
    let kid = STATE.with_borrow_mut(|s| -> Result<VetKDKeyId, String> {
        roll_day(s);
        let used = *s.per_user_today.get(&caller).unwrap_or(&0);
        if used >= s.config.daily_limit_per_user {
            return Err(format!(
                "You've reached today's limit of {} unlocks. Please try again tomorrow.",
                s.config.daily_limit_per_user
            ));
        }
        if s.global_today >= s.config.daily_limit_global {
            return Err("Thinfinitly is very busy today. Please try again tomorrow.".into());
        }
        s.per_user_today.insert(caller, used + 1);
        s.global_today += 1;
        Ok(key_id(s))
    })?;

    let res = vetkd_derive_key(&VetKDDeriveKeyArgs {
        input: caller.as_slice().to_vec(),
        context: CONTEXT.to_vec(),
        transport_public_key,
        key_id: kid,
    })
    .await
    .map_err(|e| format!("vetkd_derive_key failed: {e:?}"))?;
    STATE.with_borrow_mut(|s| s.total_derivations += 1);
    Ok(res.encrypted_key)
}

#[query]
fn my_usage() -> Usage {
    let caller = ic_cdk::api::msg_caller();
    STATE.with_borrow(|s| {
        let d = today();
        let used = if s.day == d { *s.per_user_today.get(&caller).unwrap_or(&0) } else { 0 };
        Usage {
            used_today: used,
            limit_per_day: s.config.daily_limit_per_user,
            resets_at_ns: (d + 1) * NANOS_PER_DAY,
        }
    })
}

#[query]
fn config() -> Config {
    STATE.with_borrow(|s| Config {
        key_name: s.config.key_name.clone(),
        daily_limit_per_user: s.config.daily_limit_per_user,
        daily_limit_global: s.config.daily_limit_global,
        context: String::from_utf8_lossy(CONTEXT).into(),
    })
}

/// Aggregate counters only (no principals), so this can stay public.
#[query]
fn stats() -> Stats {
    STATE.with_borrow(|s| {
        let fresh = s.day == today();
        Stats {
            day: s.day,
            global_used_today: if fresh { s.global_today } else { 0 },
            users_today: if fresh { s.per_user_today.len() as u32 } else { 0 },
            total_derivations: s.total_derivations,
        }
    })
}

ic_cdk::export_candid!();
