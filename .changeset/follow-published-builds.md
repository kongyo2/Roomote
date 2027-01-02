---
'@roomote/web': minor
---

The installer and `roomote upgrade` now find the newest published build and its deployment files on the GitHub Pages site of the selected repository, so `--version` is no longer needed. The installer refuses to attach new secrets to existing Roomote data or to move a deployment to another image namespace without a backup. Both now restart Caddy when its configuration changed, and refuse to finish an interrupted move between distributions. An upgrade without a version says which build it moves from and to, or that the newest build is already installed, and an upgrade whose images are not available stops before its backup takes Roomote offline. When a new build does not start, the command names the ways on. Fixed `roomote backup` and the backup before an upgrade leaving the services stopped and a plain database dump on disk when a step failed, and an upgrade interrupted by a lost connection leaving the new configuration and a stopped controller behind.
