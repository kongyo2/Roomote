---
'@roomote/web': patch
---

Changed the installer, host CLI, Compose files, and deploy scripts to fetch deployment files and images from this fork by default. Passing `--repo RooCodeInc/Roomote` to the installer selects upstream's files and images together. The DigitalOcean deploy script now requires `--version` or `ROOMOTE_VERSION` instead of defaulting to an upstream release tag.
