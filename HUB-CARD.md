# Draft hub card (NOT applied)

Paste into `/workspace/icp-hub/site/projects.js` (inside `window.DICECO_PROJECTS`, e.g. right after Intuitive Explorer)
only after the user approves. Keep `status: "soon"` until thinfinitly.icp.diceco.io is live and tested on mainnet,
then switch to `"live"` and add a screenshot at `site/img/thinfinitly.webp`
(e.g. from `screenshots/desktop-2-signed-in.png`, resized to the other cards' size).

```js
  {
    name: "Thinfinitly",
    pitch: "Lock any file so only you can open it. Your Internet Identity is the key, and nobody else (not even us) can peek.",
    url: "https://thinfinitly.icp.diceco.io/",
    status: "soon",
    image: "img/thinfinitly.webp",
    alt: "Thinfinitly: a gold padlock that opens to Encrypt and Decrypt buttons",
    tags: ["Encryption", "Internet Identity", "vetKeys"]
  },
```

Note: hub "soon" cards render faded with no Visit button, so `url` is ignored until it goes live.
If the image doesn't exist yet, drop the `image`/`alt` lines for now.
