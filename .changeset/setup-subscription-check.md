---
'@roomote/web': patch
---

Fixed setup continuing with a ChatGPT, GitHub Copilot, or Grok subscription that could not serve requests, and repeating a setup step that had already ended. Setup now tests the subscription first, and a setup conversation that hits a provider error explains how to recover.
