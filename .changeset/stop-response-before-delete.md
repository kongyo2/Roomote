---
'@roomote/web': patch
---

Fixed deleting or archiving a session failing while its response was running, waiting for the model, or retrying. The response is now stopped first. A reply still waiting behind that response no longer brings the deleted session back.
