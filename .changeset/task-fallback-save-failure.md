---
'@roomote/web': patch
---

Fixed tasks restarting repeatedly on a failing model when a switch to the fallback model could not be saved. Stopping a task during a switch now keeps it stopped.
