import { defaultOciPulumiDirectory } from '../presets/oci-adb/project-paths'
import { executePlatformOperation, upPlatform } from '../platform/operations'
import type { Command } from 'commander'
import { startPluginDev } from '../dev'
import { writeContractBaseline } from '../baseline'
/**
 * Register architecture and site operation commands on a supplied Commander command tree.
 * @param program - Commander command instance to mutate; its owning host controls argument parsing.
 * @returns No value; command definitions and handlers are attached to the supplied object.
 * @throws Commander configuration errors propagate.
 * @remarks Registration itself does not execute commands. Later parsing can invoke filesystem, infrastructure or deployment operations according to the selected command; review them separately.
 * @example
 * import { registerArchitectureCommands } from '@alneas/eaos-cli/commands/architecture'
 * import { Command } from 'commander'
 * const program = new Command('example')
 * registerArchitectureCommands(program)
 */
export function registerArchitectureCommands(program: Command): void {
  program.command('preset:init').option('--config <path>', 'Platform manifest', 'eaos.platform.json').action(async options => { const { initializePreset } = await import('../presets/oci-adb/template'); console.log(await initializePreset(process.cwd(), options.config)) })
  program
    .command('preset:sync')
    .description('Sync non-secret OCI drift from Pulumi state back into infra.json')
    .option('--infra <path>', 'Path to infra.json', `${defaultOciPulumiDirectory}/infra.json`)
    .option('--state <path>', 'Offline exported Pulumi state JSON path')
    .option('--pulumi-dir <path>', 'Pulumi project directory', defaultOciPulumiDirectory)
    .option('--stack <name>', 'Explicit Pulumi stack name')
    .option('--refresh', 'Run pulumi refresh --yes before exporting state', false)
    .option('--apply', 'Write updated non-secret fields to infra.json', false)
    .option('--json', 'Emit JSON output', false)
    .action(async options => {
      const { syncInfraJsonFromState } = await import('../presets/oci-adb/stack-config')
      const result = await syncInfraJsonFromState(process.cwd(), {
        infraPath: options.infra,
        statePath: options.state,
        pulumiDir: options.pulumiDir,
        stack: options.stack,
        refresh: Boolean(options.refresh),
        apply: Boolean(options.apply),
      })
      if (options.json) {
        console.log(JSON.stringify(result, null, 2))
        return
      }
      if (result.changeCount === 0) {
        console.log(`No non-secret drift found (${result.infraPath}).`)
        return
      }
      for (const change of result.changes) {
        console.log(`${change.path}: ${JSON.stringify(change.before)} -> ${JSON.stringify(change.after)}`)
      }
      console.log(result.applied ? `Applied ${result.changeCount} update(s) to ${result.infraPath}.` : `Dry-run: ${result.changeCount} update(s) pending. Re-run with --apply to write ${result.infraPath}.`)
    })
  program.command('up').option('--config <path>', 'Platform manifest', 'eaos.platform.json').option('--plan', 'Inspect local commands without executing').action(async options => console.log(await upPlatform(process.cwd(), options)))
  program
    .command('kamal:init')
    .description('Initialize minimal defaults-first platform.operations.json and .kamal/secrets boilerplate')
    .option('--app <name>', 'Application name prefix', 'eaos-platform')
    .option('--host <host>', 'SSH host or alias', 'app-host')
    .option('--registry <server>', 'Container registry server', 'kix.ocir.io')
    .option('--namespace <ns>', 'Container registry namespace', 'example-namespace')
    .option('--force', 'Overwrite existing files', false)
    .option('--json', 'Emit JSON output', false)
    .action(async options => {
      const { initOperationsKamal } = await import('../platform/kamal')
      const result = await initOperationsKamal(process.cwd(), {
        appName: options.app,
        host: options.host,
        registry: options.registry,
        namespace: options.namespace,
        force: Boolean(options.force),
      })
      console.log(options.json ? JSON.stringify(result, null, 2) : `Initialized Kamal boilerplate: ${result.created.join(', ')}`)
    })
  program
    .command('kamal:render')
    .description('Render or verify generated Kamal configs from platform.operations.json')
    .option('--config <path>', 'Operations config JSON path', 'platform.operations.json')
    .option('--role <role>', 'Role to render (backend|frontend|all)', 'all')
    .option('--out <dir>', 'Output directory', '.eaos/deployments')
    .option('--build-context <path>', 'Backend Docker build context override')
    .option('--check', 'Fail if generated Kamal files are missing or stale without modifying disk', false)
    .option('--json', 'Emit JSON output', false)
    .action(async options => {
      const { writeOperationsKamalConfigs } = await import('../platform/kamal')
      const result = await writeOperationsKamalConfigs(process.cwd(), {
        configPath: options.config,
        role: options.role,
        outDir: options.out,
        buildContext: options.buildContext,
        check: Boolean(options.check),
      })
      console.log(
        options.json
          ? JSON.stringify(result, null, 2)
          : `${result.checked ? 'Verified' : 'Generated'} Kamal configs (${result.roles.join(', ')}): ${result.files.join(', ')}`,
      )
    })
  for (const operation of ['bootstrap', 'release'] as const) program.command(operation).option('--config <path>', 'Platform manifest', 'eaos.platform.json').option('--operations <path>', 'Trusted host adapters (executes code)', 'eaos.operations.ts').option('--stack <name>', 'Explicit infrastructure stack for bootstrap').option('--plan', 'Inspect without executing host code or infrastructure').action(async options => console.log(await executePlatformOperation(process.cwd(), operation, options)))
  program.command('dev').option('--config <path>', 'Trusted plugin/dev config entry', 'src/index.ts').option('--port <port>', 'Loopback port', '4310').action(async options => { await startPluginDev(process.cwd(), options) })
  program.command('db:baseline').requiredOption('--version <version>').option('--contract <path>', 'Canonical contract JSON', 'data-contract.json').option('--out <path>', 'New baseline directory', 'baseline').option('--postgres-image <digest>', 'Local checksum-pinned PostgreSQL sandbox image').option('--oracle-image <digest>', 'Local checksum-pinned Oracle sandbox image').action(async options => console.log(await writeContractBaseline(process.cwd(), options)))
  program
    .command('db:liquibase:generate')
    .description('Generate an Oracle Liquibase Formatted SQL release from a DataContract JSON')
    .requiredOption('--contract <path>', 'DataContract JSON path')
    .option('--db-name <name>', 'Expected Oracle DB_NAME for preconditions')
    .option('--app-user <user>', 'Application DB user granted table privileges', 'EAOS_APP')
    .option('--author <name>', 'Changeset author', 'eaos')
    .option('--out <path>', 'Write Formatted SQL to output path')
    .action(async options => {
      const { readJsonInput, renderOracleLiquibaseFromContract, writeFormattedSql } = await import('../db/liquibase')
      const contract = await readJsonInput<Parameters<typeof renderOracleLiquibaseFromContract>[0]>(process.cwd(), options.contract)
      const sql = renderOracleLiquibaseFromContract(contract, {
        dbName: options.dbName,
        appUser: options.appUser,
        author: options.author,
      })
      if (options.out) {
        const written = await writeFormattedSql(process.cwd(), options.out, sql)
        console.log(written)
      } else {
        console.log(sql)
      }
    })
  program
    .command('db:liquibase:baseline')
    .description('Render a squashed MARK_RAN Oracle Liquibase Formatted SQL baseline from a schema snapshot JSON')
    .requiredOption('--snapshot <path>', 'Schema snapshot JSON path')
    .requiredOption('--version <YYYYMM>', 'Baseline version label')
    .option('--db-name <name>', 'Expected Oracle DB_NAME')
    .option('--out <path>', 'Write Formatted SQL baseline to output path')
    .action(async options => {
      const { readJsonInput, renderOracleBaselineSql, writeFormattedSql } = await import('../db/liquibase')
      const snap = await readJsonInput<Parameters<typeof renderOracleBaselineSql>[0]>(process.cwd(), options.snapshot)
      const sql = renderOracleBaselineSql({ ...snap, version: options.version, dbName: options.dbName ?? snap.dbName })
      if (options.out) {
        const written = await writeFormattedSql(process.cwd(), options.out, sql)
        console.log(written)
      } else {
        console.log(sql)
      }
    })
  program
    .command('db:liquibase:drift')
    .description('Compare expected vs observed Oracle schema snapshots (tables, VPD, grants) and emit adoption SQL')
    .requiredOption('--expected <path>', 'Expected schema snapshot JSON path')
    .requiredOption('--observed <path>', 'Observed schema snapshot JSON path')
    .option('--out <path>', 'Write adoption Formatted SQL to output path')
    .option('--json', 'Emit JSON drift plan', false)
    .action(async options => {
      const { planOracleDriftFromSnapshot, readJsonInput, writeFormattedSql } = await import('../db/liquibase')
      const expected = await readJsonInput<Parameters<typeof planOracleDriftFromSnapshot>[0]>(process.cwd(), options.expected)
      const observed = await readJsonInput<Parameters<typeof planOracleDriftFromSnapshot>[1]>(process.cwd(), options.observed)
      const plan = planOracleDriftFromSnapshot(expected, observed)
      if (options.out && plan.driftCount > 0) {
        await writeFormattedSql(process.cwd(), options.out, plan.formattedSql)
      }
      console.log(options.json ? JSON.stringify(plan, null, 2) : plan.formattedSql)
    })
}
