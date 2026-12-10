# @alneas/eaos-cli

## 0.6.0

### Compatibility

- Use Server ^0.4.0 and React ^0.4.0 when the optional React integration is installed. Publish the matching Server and React packages before the CLI.

### Minor Changes

- Add `renderWorkerKamalConfig` at `@alneas/eaos-cli/platform/worker-kamal`. Hosts can assemble the final API worker configuration from Framework output and supply their own SSH settings, Docker options, mounts, and environment bindings. Existing generation commands and worker defaults are unchanged. Before adopting the helper, render both configurations locally and compare placement, ports, memory, and host bindings.

- Add `runWorkerImagePreflight` to the existing `@alneas/eaos-cli/platform/deploy` entrypoint. Run a reviewed command on the worker in a read-only container pulled by digest, with optional temporary registry login over stdin.

### Documentation

- Align the English and Japanese OCI guide examples and document the worker configuration review. Align the installation instructions with the 0.6 release series and document caller responsibility for administrative ingress CIDRs.

## 0.5.0

### Minor Changes

- bef7cfe: Allow Kamal deployments to run the API only on the configured worker. Set `deployment.kamal.worker.only` to `true` with `deployment.target` set to `kamal`. The generated edge config manages ingress and identity accessories, while application deployment and update commands target the worker. The worker uses the backend image and service name unless separate worker values are specified. The worker-only API defaults to a 256m memory limit, shared with the operations renderer. Existing single-host and split layouts retain their existing settings. For an existing deployment, review and retire the old edge API separately before operating it as a single-worker deployment.

  Standard releases deploy only the worker and frontend in worker-only mode. A configured ARM agent does not block API and Web releases; its deployment remains a separate operation.
- Verify each backend’s installed Lifecycle releases before deploying from the standard Platform release workflow. Image-only host commands can use the same read-only verification via `verifyPlatformLifecycleRelease`.
- Declare an exact API endpoint upload limit in `deployment.nginx.apiBodyLimits`. The generated nginx configuration applies the requested limit only to that route and retains the standard upstream and headers.
- Generate new OCI ADB preset projects under `infra/pulumi`, the default location already used by `preset:sync`. Initialization and bootstrap still recognize existing projects under `pulumi`. For those projects, supply the legacy paths explicitly to `preset:sync`.

  Release input verification includes the package manifest and lockfiles at the root of a declared package workspace.
- Define shared OCI Vault runtime access defaults for edge, API worker and ARM. Provide a region-checked reader for CURRENT text and JSON bundles and a standard file plan for Kratos, PostgreSQL, TLS and agent secrets. Existing Vault resources can be retained while hosts adopt the defaults.
- bef7cfe: Generate worker API ingress only for an explicitly configured split deployment. Set `network.workerApi` in `infra.json`, or pass `workerApi` to the OCI resource factory, with the edge IPv4 address and worker API port. The generated rule grants that edge host a single TCP port. Existing stacks using an implicit TCP 3000 rule should set the worker binding before upgrading and review their preview. Explicit legacy `workerApiSource` declarations continue to render their existing rule.
- Provide a shared Docker publisher for immutable Platform images with registry digest verification.
- Add `platform:web-files` to publish a built static frontend to the declared Kamal edge over SSH. The command checks the archive, preserves existing releases and supports rollback without rebuilding the image.

## 0.4.0

### Minor Changes

- Add declarative JSON-driven OCI/ADB stack builder (`resolveOciAdbInfraJson`, `createOciAdbStackFromConfig`), minimal 3-file OCI preset boilerplate, and offline/CLI non-secret OCI drift sync (`planInfraJsonSyncFromState`, `syncInfraJsonFromState`, `eaos preset:sync`).
- Add defaults-first JSON-to-Kamal renderer (`renderOperationsKamalConfig`, `writeOperationsKamalConfigs`), minimal boilerplate generator (`renderOperationsBoilerplate`, `initOperationsKamal`), and CLI subcommands (`eaos kamal:init`, `eaos kamal:render` with `--check`).
- Add Oracle Liquibase Formatted SQL release generator from DataContracts (`renderOracleLiquibaseSql`, `renderOracleLiquibaseFromContract`), idempotent `MARK_RAN` baseline builder (`renderOracleBaselineSql`), offline table/column/VPD/GRANT drift planner (`planOracleDriftFromSnapshot`), and CLI subcommands (`eaos db:liquibase:generate`, `db:liquibase:baseline`, `db:liquibase:drift`).

### Upgrade

- Backward-compatible minor addition over `0.3.0`; existing `createOciAdbPreset`, `createOciCompute`, `createOciPrivateNetwork`, and `renderKamal` APIs remain unchanged. Install Core `^0.2.1` and Server `^0.3.0` (`^0.3.0` React peer remains optional for headless CLI/infra workflows).

## 0.3.0

### Minor Changes

- 11f1579: Add verified frontend artifact acquisition/staging and selected feature registration generation through CLI's platform entry. These operations validate immutable artifacts and explicit adoption without deployment or tenant activation. CLI declaration builds now run in sequential entry batches to bound retained compiler memory.

### Patch Changes

- 11f1579: Use compatible caret ranges for distributed runtime and peer dependencies. Require Core ^0.2.1 and Server ^0.3.0; keep the React ^0.3.0 peer optional. Host runtime builds preserve dynamic imports in separate chunks so optional implementations remain deferred.
- 11f1579: Compose selected connected workspace factories with required port types and exact owner/route validation. Generate selected browser bindings alongside server metadata in one transaction, rejecting edited files and preserving read-only freshness checks.
- 11f1579: Build Host runtimes with explicit local entrypoints, immutable release labels, literal process arguments and resource callbacks. Preserve flat runtime entry filenames for generated images and reject duplicate output names.
- 11f1579: Preserve URL search syntax across workspace scope changes and multipart upload bodies in scoped transport. Enforce optional registered tenant restrictions in feature boundaries. Stage verified browser entries and explicit routes directly from application package registrations while retaining their tenant scope.
- Updated dependencies [11f1579]
  - @alneas/eaos-core@0.2.1
  - @alneas/eaos-server@0.3.0
  - @alneas/eaos-react@0.3.0

### Upgrade

- Install Core 0.2.1 and Server 0.3.0 before CLI 0.3.0. UI generation also requires React 0.3.0; headless workflows keep that peer optional. Review generated artifacts before adoption. These commands do not deploy or activate a tenant.

## 0.2.0

### Changed

- Align English/Japanese setup and support guidance with actual package requirements; link the existing GitHub private reporting channel without adding a support guarantee.

- Consume matching EAOS Core, Server and optional React ^0.2.0 contracts.
- Derive generated plugin Core requirements and platform receipt framework versions from the independently versioned Core package instead of the CLI version.

### Upgrade

- Install Core and Server 0.2.0 before CLI 0.2.0. UI consumers also adopt React 0.2.0 and its Appkit React 0.3.0 requirements. Headless CLI workflows do not require React. No schema or tenant activation change is performed.

## 0.1.0

### Added

- Select independent standard-plugin modules from `@alneas/eaos-plugins` through safe package subpaths, finalize per-module deployment hashes, and stage only selected module assets without executing their runtime factories.

- Generate checksum-pinned PostgreSQL and Oracle final-schema baselines in egress-isolated local database sandboxes, rebuild exported DDL in an independent empty database, and retain source history and compiler verification. Existing SQLite and immutable-ledger rebase contracts remain compatible.
- Support Public, Standard, Pro and Corporate generation with explicit entitlement metadata and verified deployment inventories.
- Render explicit Web/LINE development clients with local persona providers, execute registered MCP tools, and expose allowlisted job, webhook and secret ports.

### Changed

- Adopt public Appkit 0.2.0 dependencies and Node.js 24 or later. Consume EAOS Core, Server and React at `^0.1.0` where required.
- Ship complete installation requirements, English guides, source-derived API references and package history.

### Fixed

- Generate Pulumi projects with the generating CLI's release version instead of the stale `^0.4.4` range.
- Inherit the main SSH user for worker/agent roles and use the provider-supported 256-byte RSA key default.

### Security

- Remove the fixed Kamal database password. Resolve mandatory host bindings through Kamal's inline secrets extractor, preserve secret bytes and token selectors, and reject missing or failed lookups without exposing values.
- Preserve Pulumi configuration as data and native Vault overrides as secret values without re-encoding them. Pin imported adapter sources and existing Pulumi operation inputs throughout a release.

### Upgrade

- For the initial standard-plugin collection candidate, install `@alneas/eaos-plugins` once and select `@alneas/eaos-plugins/approval`, `/field-customization` or `/admin` in preset manifests. Lifecycle plugin IDs and tenant binding requirements remain unchanged.

- Install the exact documented Appkit 0.2.0 peers and upgrade the host to Node.js 24 or later. Generated Kamal templates require Kamal 2.12 or later.
- Review regenerated templates. The default Pulumi directory is now `pulumi`; set `pulumiDir` explicitly when retaining the former directory. Existing customized source remains host-owned.
