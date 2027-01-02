---
'@roomote/web': patch
---

Fixed background updates, automation runs, and queued messages being marked as handled when a session switched to its fallback model and then failed or was interrupted. Discord no longer drops the answer to a queued message after such a switch.
