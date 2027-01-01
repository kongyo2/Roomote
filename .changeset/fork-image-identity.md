---
'@roomote/web': patch
---

Fixed published app images deriving their worker image from upstream's registry when run without the bundled Compose file: an app image can now carry the repository of the worker image published with it. Both images also include the LICENSE and NOTICE files.
