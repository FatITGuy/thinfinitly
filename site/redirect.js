// Redirect the mutable DiceCo custom domain to the certified ICP canister origin,
// preserving path, query string and fragment. Loaded first under strict CSP (script-src 'self').
(function () {
  var CANONICAL_HOST = "5nq5n-ayaaa-aaaam-qjtta-cai.icp0.io";
  if (window.location.hostname === "thinfinitly.icp.diceco.io") {
    var target = "https://" + CANONICAL_HOST
      + window.location.pathname
      + window.location.search
      + window.location.hash;
    window.location.replace(target);
  }
})();
