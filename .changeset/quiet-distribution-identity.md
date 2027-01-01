---
'@roomote/web': patch
---

Made the Ping service opt-in: product-update subscriptions, platform issue reports, and managed telemetry are sent only when `R_PING_BASE_URL` is set. The update notice, bug and feature links, and **Help** now follow this distribution's own GitHub repository, and a stale update notice is cleared when that repository has no release. Images built from a checkout now show the update notice too, based on the newest release in their bundled changelog. Onboarding and platform issue alerts offer to contact Roomote only when that service is configured and this deployment is allowed to send to it, and **About Roomote** identifies this unofficial version.
