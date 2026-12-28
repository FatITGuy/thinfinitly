// Candid interface for the Thinfinitly backend (keep in sync with backend/backend.did).
export const idlFactory = ({ IDL }) => {
  const BlobResult = IDL.Variant({ Ok: IDL.Vec(IDL.Nat8), Err: IDL.Text });
  const Usage = IDL.Record({ used_today: IDL.Nat32, limit_per_day: IDL.Nat32, resets_at_ns: IDL.Nat64 });
  const Config = IDL.Record({ key_name: IDL.Text, daily_limit_per_user: IDL.Nat32, daily_limit_global: IDL.Nat32, context: IDL.Text });
  const Stats = IDL.Record({ day: IDL.Nat64, global_used_today: IDL.Nat32, users_today: IDL.Nat32, total_derivations: IDL.Nat64 });
  return IDL.Service({
    public_key: IDL.Func([], [BlobResult], []),
    derive_my_key: IDL.Func([IDL.Vec(IDL.Nat8)], [BlobResult], []),
    my_usage: IDL.Func([], [Usage], ["query"]),
    config: IDL.Func([], [Config], ["query"]),
    stats: IDL.Func([], [Stats], ["query"]),
  });
};
