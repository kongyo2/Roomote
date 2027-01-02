---
'@roomote/web': minor
---

Each model role can now have up to five fallback models, tried in order, each with its own reasoning level. An existing fallback becomes the first entry. If you roll back to the previous release, it uses only the first entry, and saving model settings or removing a provider there discards the others.
