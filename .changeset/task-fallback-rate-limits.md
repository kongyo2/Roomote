---
'@roomote/web': patch
---

Tasks, reviews, and subagents now switch to their fallback model when a provider keeps returning rate limits or temporary errors, instead of failing with the fallback unused. A subagent with no model left now ends its delegation instead of holding up the task.
