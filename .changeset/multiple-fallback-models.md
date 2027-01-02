---
'@roomote/web': minor
---

Each model role can now have up to five fallback models, tried in order, each with its own reasoning level. An existing fallback becomes the first entry. Each switch row in the transcript now names the role that switched and the model that failed, and says when the provider returned a server error. A saved fallback that is no longer usable, for example because an environment variable now selects that model, no longer blocks other fallback changes. If you roll back to the previous release, it uses only the first entry, and saving model settings or removing a provider there discards the others.
