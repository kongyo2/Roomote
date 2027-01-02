---
'@roomote/web': minor
---

Added **Finish setup**, which completes first-run setup at any time with whatever is connected. Checking setup progress no longer starts another setup response. Setup now asks before it starts a guided conversation with your inference provider, and deleting that conversation returns to the same choice. Manual setup lists source control, integrations, a sandbox, and starter tasks as a checklist and does not use your inference provider unless you start a task. It remembers the starter tasks you started, and other pages link back to it until you finish setup. When a GitHub App is already configured, the source control step can connect it instead of creating another one. You can switch between guided and manual setup until setup is complete.
