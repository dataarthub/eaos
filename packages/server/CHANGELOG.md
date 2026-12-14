# @alneas/eaos-server

## 0.4.1

- Preserve enabled tenants on reviewed compatible lifecycle updates and framework-only range expansions. Inspect the plan and coordinate worker cutover before switching traffic. Existing state requires no conversion.

## 0.4.0

### Added

- Add the encrypted credential store and Hono routes for tenant-scoped provider credentials. Hosts supply atomic persistence, live authorization, key wrapping, and audit. HTTP summaries show only host-approved masked fields. Runner decryption is an explicit opt-in.

### Upgrade

- Mount the new routes behind the host's browser-origin policy. Use a managed production key wrapper and provision the backing repository before enabling credential storage.

## 0.3.0

### Minor Changes

- 11f1579: Add host-injected manifest/module admission, live request authorization and safe client availability helpers through Server's extensions entry. Applications keep their membership lookups, environment policies and resource authorization.

- 11f1579: Add the `/host` entry for standard authenticated backend startup with explicit feature adoption, injected membership/Lifecycle/entitlement capabilities and shared current-request MCP binding. Hosts retain their concrete providers, application routers and process listener. Empty adoption remains empty, tenant-scoped extensions preserve admission, and missing Lifecycle fails closed in the standard API. Existing Engine and extension APIs remain supported.

### Patch Changes

- Clarify Host-owned identity and persistence bindings for shared directory and audited contract services. Add the development integration guide with verified imports and distinguish the published 0.2.0 baseline from the new 0.3.0 APIs.

- 11f1579: Use compatible caret ranges for distributed runtime and peer dependencies. Require Core ^0.2.1 while preserving the Appkit Core ^0.2.2 peer and exact lockfile resolutions.
- 11f1579: Provide common directory/person routes over normalized live identity and tenant repository ports. Keep provider membership authority separate from business people, validate explicit contact fields and enforce current write roles and browser origins.
- 11f1579: Provide the common control-plane entitlement service and privileged administration routes. Preserve atomic command replay, revision CAS, durable audit, current authorization, tenant scope and mutation origin checks while injecting Host database and identity connections.
- Updated dependencies [11f1579]
  - @alneas/eaos-core@0.2.1

### Upgrade

- Install Core 0.2.1 before Server 0.3.0. The new Host entry is opt-in: provide verified identity, live authorization, Lifecycle admission and durable provider bindings explicitly. Existing engine and extension entrypoints remain supported. Installation performs no migration or tenant activation.

## 0.2.0

### Added

- Expose canonical `createChatClient` and `createToolAgent` execution APIs backed by existing Appkit chat, Action and execution-session primitives. Connect live authorization, model routes, limits, cancellation, guards, budgets, usage and observations.
- Route built-in LiteLLM tasks through the same chat client. Support Host-owned authentication headers and optional shared chat configuration without changing injected-executor priority or Goose/Hermes process execution.

### Changed

- Align English/Japanese setup and support guidance with actual package requirements; link the existing GitHub private reporting channel without adding a support guarantee.

- Consume EAOS Core ^0.2.0 and reauthorize after asynchronous guards/accounting/telemetry, before returning output. Recheck retained tool history before each subsequent model request.
- Require explicit model-to-adapter bindings when a model registry is configured. Reject protocol-reserved provider parameters rather than allowing them to override the selected model or messages.

### Upgrade

- Built-in LiteLLM now requests OpenAI-compatible SSE streams. JSON-only custom endpoints must provide a compatible Host adapter or injected executor. Existing task result envelopes, endpoint/model/fetch options, HTTP status errors, output ceilings and process dispatch remain supported; common stream, cancellation and validation failures use shared chat diagnostics.
- Provider usage may be unavailable in Appkit events. Host accounting receives unknown usage explicitly and must reconcile it instead of treating it as zero; accounting failures propagate. Keep external side-effect idempotency and durable accounting in the Host.
- Install Core 0.2.0 before Server 0.2.0. This update performs no migrations or tenant activation.

## 0.1.0

### Added

- Allow unrestricted, unmetered Public entitlement rules to skip an external paid entitlement runtime. Authentication and host lifecycle/resource admission remain mandatory.

### Changed

- Adopt public `@alneas/appkit-core@0.2.0`, require Node.js 24 or later, and consume `@alneas/eaos-core@^0.1.0`.
- Use the portable storage download contract: downloads return `Uint8Array` or `null`. Decode text with `TextDecoder`; Node hosts can explicitly wrap bytes with `Buffer`.
- Ship English guides, source-derived API references, complete installation requirements and package history.

### Fixed

- Read current tenant contracts inside the quota reservation's existing transaction instead of nesting a control database transaction.

### Upgrade

- Install the exact Appkit Core 0.2.0 peer, upgrade Node.js to 24 or later, and update adapters expecting a Buffer-only download result.
