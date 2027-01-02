# Changelog

This file tracks product releases for Roomote (single monorepo version). Automated release entries are prepended by `pnpm run version`.

## 1.25.3 (2026-12-19)

Roomote 1.25.3 updates runtime dependencies to address security advisories and keeps anonymous setup analytics from recording page query data.

### Highlights

- Update archive, XML-parsing, pattern-matching, process-spawning, and protobuf dependencies with security fixes.
- Record only the recognized setup step in anonymous setup pageviews, dropping any other query data.

### Patch changes

- Fixed anonymous setup pageview analytics keeping the full page query string. Only the recognized setup step is now recorded, and any other query data is dropped before the event is sent.
- Updated runtime dependencies to address security advisories, including archive creation for Daytona and E2B sandbox uploads (tar), XML parsing for Snowflake and Azure integrations (fast-xml-parser), glob and pattern matching (glob, minimatch), process spawning (cross-spawn), and protobuf decoding used by gRPC, telemetry export, Docker, and Modal clients (protobufjs).

## 1.25.2 (2026-12-10)

Roomote 1.25.2 makes automation destination selection more reliable and completes first-time Linear setup in one flow.

### Highlights

- Choose a Slack, Discord, or Email destination for built-in automations even when no default channel is configured.
- Continue directly to Linear workspace authorization after saving first-time OAuth app credentials.

### Patch changes

- Fixed built-in automation destination pickers (such as Security Auditor) snapping back to Default when Slack, Discord, or Email was chosen and no default channel existed. The picker now stays on the chosen provider and shows its channel or address selector.
- Fixed Linear setup stopping after the OAuth app credentials were saved, which left Linear unconnected on the Integrations page until it was selected again. When Linear is not connected yet, the setup dialog's button now reads Save and connect and continues straight into authorizing the Linear workspace.

## 1.25.1 (2026-12-08)

Roomote 1.25.1 strengthens automatic tool setup for task checkouts and updates runtime dependencies to address security advisories.

### Highlights

- Prevent automatic repository-selected tool installation in pull-request, commit-pinned, and task-selected non-default checkouts while keeping administrator-selected workspace tools available.
- Keep tool-configuration safeguards across task resumptions and prevent branch switches from implicitly installing new tools.
- Update websocket, HTML-sanitization, XML-parsing, scheduling, and HTTP dependencies with security fixes.

### Patch changes

- Updated `ws`, `dompurify`, and `fast-xml-parser` to patched releases for recently disclosed advisories, including a websocket ping-flood memory exhaustion issue.
- Keep task setup from automatically loading or installing repository-selected tools in pull-request, commit-pinned, and task-selected non-default checkouts, while retaining administrator-selected workspace tools and the original safeguards when tasks resume. Implicit mise tool installation is disabled for every run, so switching branches cannot silently install new tools; commands explicitly run by an agent can still execute repository code.

## 1.25.0 (2026-11-24)

Roomote 1.25.0 lets you run tasks through custom Responses API gateways with native streaming and tool calling.

### Highlights

- Choose Responses API for an OpenAI-compatible connection in Models settings or first-run setup; no translation proxy is needed.
- Existing connections keep Chat Completions by default, and changing protocols preserves connection and model IDs.

### Minor changes

- OpenAI-compatible connections now support a per-connection choice of Chat Completions or Responses API, including native streaming function calls and tool-output continuation for Responses-only gateways without a translation proxy. Choose the protocol in Models settings or first-run setup; existing connections keep Chat Completions, and connection and model IDs stay unchanged. Thanks to @Jianxiong-voidtech for reporting [#3727](https://github.com/RooCodeInc/Roomote/issues/3727).
