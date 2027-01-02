---
'@roomote/web': patch
---

A session whose fallback model also failed, timed out, or rejected the request now starts its next message on the model it used before, instead of the fallback that just failed.
