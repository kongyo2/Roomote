---
'@roomote/web': patch
---

Made the Ping service opt-in: product-update subscriptions, platform issue reports, and managed telemetry are sent only when `R_PING_BASE_URL` is set. The update notice, bug and feature links, and **Help** now follow this distribution's own GitHub repository, and a stale update notice is cleared when that repository has no release. Onboarding and platform issue alerts offer to contact Roomote only when that service is configured, and **About Roomote** identifies this unofficial version.
