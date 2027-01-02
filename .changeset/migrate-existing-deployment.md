---
'@roomote/web': minor
---

An existing single-host deployment can move between Roomote distributions, for example from the upstream release to this fork, with `deploy/migrate.sh`. The script shows the plan, backs up the deployment, keeps its data, secrets and domain, restarts the previous release when a step fails, and returns to the previous distribution with `--back`.
