---
'@roomote/web': patch
---

Fixed Docker task containers that stopped on their own, for example after a host reboot, never being removed. Containers retained for follow-ups are kept within the configured limits.
