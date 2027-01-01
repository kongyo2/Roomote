---
'@roomote/web': patch
---

Fixed the GitHub review check missing from the newest commit when a push arrived while the pull request's review was still queued. The check now moves to the latest commit and the check on the superseded commit is cancelled.
