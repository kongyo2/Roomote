---
'@roomote/web': patch
---

Fixed `roomote backup`, `roomote upgrade`, and `roomote restore` leaving task containers running. Tasks on the host are now stopped first, as documented, instead of being cut off from Roomote while they work.
