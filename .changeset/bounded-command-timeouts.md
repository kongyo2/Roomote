---
'@roomote/web': patch
---

Fixed sessions staying stuck on startup when a repository clone or setup command stalled. Commands now stop at their timeout together with every process they started, so retries and error reporting take over. Environments with many repositories prepare at most five of them at the same time.
