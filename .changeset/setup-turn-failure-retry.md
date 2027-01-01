---
'@roomote/web': patch
---

Fixed setup conversations that went silent when a step failed. The conversation now shows the error with a Retry action, including when an answer submitted during setup could not be processed after repeated attempts, and a provider key rejected as unauthorized is reported as a credential problem.
