---
'@roomote/web': patch
---

Fixed sessions staying stuck on startup when a repository clone or setup command stalled. A command that reaches its timeout is now stopped together with the processes still attached to it, so retries and error reporting take over. A background process that had already separated from the command is left running, but no longer holds up the command past its timeout. Environments with many repositories prepare at most five of them at the same time.
