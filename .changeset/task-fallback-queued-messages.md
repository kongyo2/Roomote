---
'@roomote/web': patch
---

Fixed messages queued during a switch to a fallback model being sent to the model that had failed, which could end the task.
