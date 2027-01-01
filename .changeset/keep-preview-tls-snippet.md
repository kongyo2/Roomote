---
'@roomote/web': patch
---

Fixed the self-hosting installer overwriting a customized or emptied `ROOMOTE_CADDY_WILDCARD_TLS_SNIPPET` on every rerun. The value now resets only when the TLS mode changes.
