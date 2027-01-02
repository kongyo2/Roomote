---
'@roomote/web': patch
---

Sessions now switch to the configured fallback model when a provider keeps returning rate limits or temporary errors, instead of waiting for up to 15 minutes and then failing.
