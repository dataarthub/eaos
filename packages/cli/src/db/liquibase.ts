import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import type { DataContract } from '@alneas/eaos-server/lifecycle-engine'

/**
 * Column definition used when emitting or diffing Oracle Liquibase DDL.
 * @see {@link OracleLiquibaseTableSpec} for enclosing table definitions.
 */
export interface OracleLiquibaseColumnSpec {
  /** Column identifier (normalized as lowercase in DDL and uppercase in Oracle dictionary comparisons). */
  name: string
  /** Oracle column SQL type (for example `VARCHAR2(256)` or `CLOB`). */
  type: string
  /** Whether NULL values are permitted; `false` emits `NOT NULL`. */
  nullable?: boolean
  /** Optional inline SQL `CHECK (...)` expression without enclosing parentheses. */
  check?: string
}

/**
 * Table specification used by the Oracle Liquibase release, baseline, and drift helpers.
 * @see {@link renderOracleLiquibaseSql} for release SQL rendering.
 */
export interface OracleLiquibaseTableSpec {
  /** Oracle table name. */
  name: string
  /** Ordered table column definitions. */
  columns: OracleLiquibaseColumnSpec[]
  /** Optional ordered primary-key column names. */
  primaryKey?: string[]
  /** Optional pre-rendered `CREATE TABLE ...` statement overriding column synthesis (used by DataContract releases). */
  rawCreateSql?: string
}

/**
 * Oracle Virtual Private Database (VPD) row-level security policy attached via `DBMS_RLS.ADD_POLICY`.
 * @see {@link renderOracleLiquibaseSql} for release SQL rendering.
 */
export interface OracleVpdPolicySpec {
  /** Target table name protected by the VPD policy. */
  tableName: string
  /** Policy name registered in `USER_POLICIES`. */
  policyName: string
  /** Policy predicate function name. */
  policyFunction: string
  /** Schema owning `policyFunction`; defaults to `ADMIN`. */
  functionSchema?: string
  /** Statement types guarded by the policy; defaults to `SELECT,INSERT,UPDATE,DELETE`. */
  statementTypes?: string
}

/**
 * Explicit Oracle object privilege grant specification for application schemas/users (for example `EAOS_APP`).
 * @see {@link renderOracleLiquibaseSql} for release SQL rendering.
 */
export interface OracleTableGrantSpec {
  /** Target table name. */
  tableName: string
  /** Database user or role receiving privileges (for example `EAOS_APP`). */
  grantee: string
  /** Granted privileges (for example `['SELECT', 'INSERT', 'UPDATE', 'DELETE']`). */
  privileges: string[]
}

/**
 * Options for rendering a new additive Oracle Liquibase Formatted SQL release.
 * @see {@link renderOracleLiquibaseSql} for formatting and precondition guarantees.
 */
export interface OracleLiquibaseReleaseOptions {
  /** Author attribute written to each Liquibase `--changeset` header; defaults to `eaos`. */
  author?: string
  /** Changeset ID prefix; defaults to `001`. */
  idPrefix?: string
  /** Optional `logicalFilePath` metadata comment for stable `DATABASECHANGELOG` tracking. */
  logicalFilePath?: string
  /** Optional `SYS_CONTEXT('USERENV','DB_NAME')` guard value enforcing `USER='ADMIN'` and target database identity. */
  dbName?: string
  /** Owner schema checked in `tableExists` SQL preconditions; defaults to `ADMIN`. */
  schemaName?: string
  /** Application DB user granted privileges when `tables` omit custom `grants`; omitted skips default grants unless `grants` is supplied. */
  appUser?: string
  /** Tables created by this release. */
  tables: OracleLiquibaseTableSpec[]
  /** Optional VPD policies applied after table creation. */
  vpdPolicies?: OracleVpdPolicySpec[]
  /** Optional explicit grants applied after table creation and VPD policies. */
  grants?: OracleTableGrantSpec[]
}

/**
 * Options for generating an idempotent squashed Oracle baseline using `onFail:MARK_RAN`.
 * @see {@link renderOracleBaselineSql} for baseline SQL output.
 */
export interface OracleLiquibaseBaselineOptions {
  /** Baseline version label included in changeset IDs (for example `202612`). */
  version: string
  /** Optional `SYS_CONTEXT('USERENV','DB_NAME')` guard ensuring the baseline runs only on the intended DB. */
  dbName?: string
  /** Author attribute written to each changeset header; defaults to `eaos-baseline`. */
  author?: string
  /** Tables included in the squashed baseline. */
  tables: OracleLiquibaseTableSpec[]
  /** Optional VPD policies included in the squashed baseline. */
  vpdPolicies?: OracleVpdPolicySpec[]
  /** Optional explicit grants included in the squashed baseline. */
  grants?: OracleTableGrantSpec[]
}

/**
 * Snapshot of Oracle tables, VPD policies, and object privileges used for offline drift comparison.
 * @see {@link planOracleDriftFromSnapshot} for comparing expected and observed snapshots.
 */
export interface OracleSchemaSnapshot {
  /** Optional `SYS_CONTEXT('USERENV','DB_NAME')` guard for generated adoption SQL. */
  dbName?: string
  /** Tables present in the snapshot. */
  tables: OracleLiquibaseTableSpec[]
  /** VPD policies present in the snapshot (`USER_POLICIES`). */
  vpdPolicies?: OracleVpdPolicySpec[]
  /** Object grants present in the snapshot (`USER_TAB_PRIVS`). */
  grants?: OracleTableGrantSpec[]
}

/**
 * Single unmanaged schema difference discovered between expected contracts/releases and an observed Oracle snapshot.
 * @see {@link OracleDriftPlan} for enclosing drift analysis output.
 */
export interface OracleDriftItem {
  /** Drift category covering tables, columns, VPD policies, and privileges. */
  kind: 'table-missing' | 'column-missing' | 'vpd-missing' | 'grant-missing'
  /** Uppercase object identifier affected by the drift item. */
  target: string
  /** Human-readable non-secret explanation of the difference. */
  detail: string
  /** Oracle SQL statement generated to reconcile the drift. */
  sql: string
}

/**
 * Result returned by {@link planOracleDriftFromSnapshot}.
 * @see {@link planOracleDriftFromSnapshot} for usage details.
 */
export interface OracleDriftPlan {
  /** Total count of detected drift items. */
  driftCount: number
  /** Ordered list of detected table, column, VPD policy, and grant discrepancies. */
  items: OracleDriftItem[]
  /** Ready-to-review Liquibase Formatted SQL adoption changelog. */
  formattedSql: string
  /** Suggested Liquibase `changelog-sync` commands for already-applied databases. */
  syncCommands: string[]
}

const IDENTIFIER_PATTERN = /^[A-Za-z][A-Za-z0-9_$#]{0,127}$/

function assertIdentifier(value: string, label: string): string {
  const trimmed = value.trim()
  if (!IDENTIFIER_PATTERN.test(trimmed)) {
    throw new Error(`Invalid Oracle ${label} identifier: ${value}`)
  }
  return trimmed
}

function normalizePrivs(privileges: readonly string[]): string[] {
  return [...new Set(privileges.map(p => p.trim().toUpperCase()))].sort()
}

function buildCreateTableSql(table: OracleLiquibaseTableSpec): string {
  if (table.rawCreateSql?.trim()) {
    return `${table.rawCreateSql.trim().replace(/;\s*$/, '')};`
  }
  const tableName = assertIdentifier(table.name, 'table').toLowerCase()
  const parts = table.columns.map(col => {
    const colName = assertIdentifier(col.name, 'column').toLowerCase()
    return `  ${colName} ${col.type}${col.nullable === false ? ' NOT NULL' : ''}${col.check ? ` CHECK (${col.check})` : ''}`
  })
  if (table.primaryKey?.length) {
    const pkCols = table.primaryKey.map(c => assertIdentifier(c, 'primaryKey column').toLowerCase())
    parts.push(`  PRIMARY KEY (${pkCols.join(', ')})`)
  }
  return `CREATE TABLE ${tableName} (\n${parts.join(',\n')}\n);`
}

function dbNamePreconditionLines(dbName?: string): string[] {
  if (!dbName) return []
  const safeDb = assertIdentifier(dbName, 'dbName')
  return [
    '--preconditions onFail:HALT onError:HALT',
    `--precondition-sql-check expectedResult:1 SELECT CASE WHEN USER='ADMIN' AND SYS_CONTEXT('USERENV','DB_NAME')='${safeDb}' THEN 1 ELSE 0 END FROM dual`,
    '',
  ]
}

/**
 * Render an additive Oracle Liquibase Formatted SQL changelog with database identity preconditions,
 * `tableExists` SQL guards, optional VPD policies, and explicit object grants.
 * @param options - Release metadata, tables, optional VPD policies, and explicit grants.
 * @returns Complete Liquibase Formatted SQL document ready to commit and review via `update-sql`.
 * @throws Rejects invalid Oracle identifiers (`table`, `column`, `dbName`, `appUser`, `policyName`).
 * @remarks Pure and offline; never mutates a database or modifies existing applied changesets.
 * @example
 * import { renderOracleLiquibaseSql } from '@alneas/eaos-cli/baseline'
 * const sql = renderOracleLiquibaseSql({ dbName: 'ALNEASDB', tables: [{ name: 'eaos_notes', columns: [{ name: 'id', type: 'VARCHAR2(256)', nullable: false }], primaryKey: ['id'] }] })
 */
export function renderOracleLiquibaseSql(options: OracleLiquibaseReleaseOptions): string {
  const author = options.author ?? 'eaos'
  const idPrefix = options.idPrefix ?? '001'
  const schemaName = assertIdentifier(options.schemaName ?? 'ADMIN', 'schemaName').toUpperCase()
  const lines: string[] = ['--liquibase formatted sql']
  if (options.logicalFilePath) {
    lines.push(`--logicalFilePath:${options.logicalFilePath}`)
  }
  lines.push('', ...dbNamePreconditionLines(options.dbName))

  for (const table of options.tables) {
    const upperTable = assertIdentifier(table.name, 'table').toUpperCase()
    const slug = upperTable.toLowerCase()
    lines.push(
      `--changeset ${author}:${idPrefix}-${slug}`,
      '--preconditions onFail:HALT onError:HALT',
      `--precondition-sql-check expectedResult:0 SELECT COUNT(*) FROM all_tables WHERE owner = '${schemaName}' AND table_name = '${upperTable}'`,
      buildCreateTableSql(table),
      '',
    )
  }

  for (const policy of options.vpdPolicies ?? []) {
    const upperTable = assertIdentifier(policy.tableName, 'table').toUpperCase()
    const upperPolicy = assertIdentifier(policy.policyName, 'policyName').toUpperCase()
    const fnSchema = assertIdentifier(policy.functionSchema ?? schemaName, 'functionSchema').toUpperCase()
    const policyFn = assertIdentifier(policy.policyFunction, 'policyFunction').toUpperCase()
    const statements = policy.statementTypes ?? 'SELECT,INSERT,UPDATE,DELETE'
    lines.push(
      `--changeset ${author}:${idPrefix}-${upperTable.toLowerCase()}-vpd endDelimiter:/`,
      `BEGIN DBMS_RLS.ADD_POLICY(object_schema=>'${schemaName}',object_name=>'${upperTable}',policy_name=>'${upperPolicy}',function_schema=>'${fnSchema}',policy_function=>'${policyFn}',statement_types=>'${statements}',update_check=>TRUE,enable=>TRUE,policy_type=>DBMS_RLS.DYNAMIC); END;`,
      '/',
      '',
    )
  }

  const effectiveGrants: OracleTableGrantSpec[] =
    options.grants ??
    (options.appUser
      ? options.tables.map(t => ({
          tableName: t.name,
          grantee: options.appUser!,
          privileges: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
        }))
      : [])

  for (const grant of effectiveGrants) {
    const upperTable = assertIdentifier(grant.tableName, 'table').toUpperCase()
    const grantee = assertIdentifier(grant.grantee, 'grantee').toUpperCase()
    const privs = normalizePrivs(grant.privileges)
    if (!privs.length) continue
    lines.push(
      `--changeset ${author}:${idPrefix}-${upperTable.toLowerCase()}-${grantee.toLowerCase()}-grant`,
      `GRANT ${privs.join(',')} ON ${schemaName}.${upperTable} TO ${grantee};`,
      '',
    )
  }

  return lines.join('\n')
}

/**
 * Extract Oracle DDL from a reviewed `DataContract` and render an additive Liquibase Formatted SQL release.
 * @param contract - Reviewed DataContract containing Oracle SQL migrations and table declarations.
 * @param options - Target database name, optional author/idPrefix, and optional VPD/grant overrides.
 * @returns Formatted SQL changelog derived from the DataContract's Oracle DDL statements.
 * @throws When the contract defines no Oracle SQL statements (`migration.sql.oracle`) or contains invalid identifiers.
 * @remarks Keeps the DataContract JSON as the single schema authority; the emitted `.sql` release is committed as an immutable Liquibase artifact.
 * @example
 * import { renderOracleLiquibaseFromContract } from '@alneas/eaos-cli/baseline'
 * const sql = renderOracleLiquibaseFromContract(contract, { dbName: 'ALNEASDB', appUser: 'EAOS_APP' })
 */
export function renderOracleLiquibaseFromContract(
  contract: DataContract,
  options: Omit<OracleLiquibaseReleaseOptions, 'tables'> = {},
): string {
  const oracleTables: OracleLiquibaseTableSpec[] = []
  const migrations = contract.migrations ?? []
  for (const migration of migrations) {
    const oracleSql = migration.sql?.oracle ?? []
    for (const stmt of oracleSql) {
      const match = stmt.match(/CREATE\s+TABLE\s+(?:[A-Za-z0-9_$#]+\.)?([A-Za-z][A-Za-z0-9_$#]*)\b/i)
      if (match) {
        oracleTables.push({ name: match[1], columns: [], rawCreateSql: stmt })
      }
    }
  }
  if (!oracleTables.length) {
    throw new Error(`DataContract "${contract.id}" has no Oracle CREATE TABLE DDL in migrations[].sql.oracle`)
  }
  return renderOracleLiquibaseSql({
    ...options,
    logicalFilePath: options.logicalFilePath ?? `eaos/${contract.id}-${contract.version}`,
    tables: oracleTables,
  })
}

/**
 * Render an idempotent squashed Oracle baseline changelog (`onFail:MARK_RAN`) so existing databases pass cleanly
 * while fresh databases receive the full baseline DDL, VPD policies, and object grants.
 * @param options - Baseline version label, optional DB guard, tables, VPD policies, and grants.
 * @returns Liquibase Formatted SQL baseline document preserving existing `DATABASECHANGELOG` compatibility.
 * @throws Rejects invalid Oracle identifiers (`table`, `column`, `dbName`, `policyName`, `grantee`).
 * @remarks Existing fine-grained releases can be archived once this baseline is committed; applied history rows remain intact in `DATABASECHANGELOG`.
 * @example
 * import { renderOracleBaselineSql } from '@alneas/eaos-cli/baseline'
 * const sql = renderOracleBaselineSql({ version: '202612', tables: [{ name: 'eaos_notes', columns: [{ name: 'id', type: 'VARCHAR2(256)', nullable: false }], primaryKey: ['id'] }] })
 */
export function renderOracleBaselineSql(options: OracleLiquibaseBaselineOptions): string {
  const author = options.author ?? 'eaos-baseline'
  const lines: string[] = [
    '--liquibase formatted sql',
    `-- Baseline v${options.version}: idempotent fresh-install + MARK_RAN safe on existing databases.`,
    '',
    ...dbNamePreconditionLines(options.dbName),
  ]

  for (const table of options.tables) {
    const upperTable = assertIdentifier(table.name, 'table').toUpperCase()
    lines.push(
      `--changeset ${author}:${options.version}-${upperTable.toLowerCase()}`,
      '--preconditions onFail:MARK_RAN onError:HALT',
      `--precondition-sql-check expectedResult:0 SELECT COUNT(*) FROM user_tables WHERE table_name = '${upperTable}'`,
      buildCreateTableSql(table),
      '',
    )
  }

  for (const policy of options.vpdPolicies ?? []) {
    const upperTable = assertIdentifier(policy.tableName, 'table').toUpperCase()
    const upperPolicy = assertIdentifier(policy.policyName, 'policyName').toUpperCase()
    const fnSchema = assertIdentifier(policy.functionSchema ?? 'ADMIN', 'functionSchema').toUpperCase()
    const policyFn = assertIdentifier(policy.policyFunction, 'policyFunction').toUpperCase()
    const statements = policy.statementTypes ?? 'SELECT,INSERT,UPDATE,DELETE'
    lines.push(
      `--changeset ${author}:${options.version}-${upperTable.toLowerCase()}-vpd endDelimiter:/`,
      '--preconditions onFail:MARK_RAN onError:HALT',
      `--precondition-sql-check expectedResult:0 SELECT COUNT(*) FROM user_policies WHERE object_name = '${upperTable}' AND policy_name = '${upperPolicy}'`,
      `BEGIN DBMS_RLS.ADD_POLICY(object_schema=>'ADMIN',object_name=>'${upperTable}',policy_name=>'${upperPolicy}',function_schema=>'${fnSchema}',policy_function=>'${policyFn}',statement_types=>'${statements}',update_check=>TRUE,enable=>TRUE,policy_type=>DBMS_RLS.DYNAMIC); END;`,
      '/',
      '',
    )
  }

  for (const grant of options.grants ?? []) {
    const upperTable = assertIdentifier(grant.tableName, 'table').toUpperCase()
    const grantee = assertIdentifier(grant.grantee, 'grantee').toUpperCase()
    const privs = normalizePrivs(grant.privileges)
    if (!privs.length) continue
    lines.push(
      `--changeset ${author}:${options.version}-${upperTable.toLowerCase()}-grant`,
      '--preconditions onFail:MARK_RAN onError:HALT',
      `--precondition-sql-check expectedResult:0 SELECT CASE WHEN COUNT(*) >= ${privs.length} THEN 1 ELSE 0 END FROM user_tab_privs WHERE table_name = '${upperTable}' AND grantee = '${grantee}'`,
      `GRANT ${privs.join(',')} ON ADMIN.${upperTable} TO ${grantee};`,
      '',
    )
  }

  return lines.join('\n')
}

/**
 * Compare expected and observed Oracle schema snapshots (covering tables, columns, VPD policies, and object grants)
 * and plan an adoption Formatted SQL changelog plus `liquibase changelog-sync` instruction.
 * @param expected - Desired schema snapshot derived from DataContracts or reviewed specifications.
 * @param observed - Observed live Oracle dictionary snapshot (`USER_TAB_COLUMNS`, `USER_POLICIES`, `USER_TAB_PRIVS`).
 * @returns Counted drift items, Formatted SQL reconciliation script, and `changelog-sync` guidance.
 * @throws Rejects invalid Oracle identifiers in expected/observed specifications.
 * @remarks Pure and offline; reads no live database or credentials directly.
 * @example
 * import { planOracleDriftFromSnapshot } from '@alneas/eaos-cli/baseline'
 * const drift = planOracleDriftFromSnapshot({ tables: [{ name: 'eaos_notes', columns: [{ name: 'id', type: 'VARCHAR2(256)' }] }] }, { tables: [] })
 */
export function planOracleDriftFromSnapshot(
  expected: OracleSchemaSnapshot,
  observed: OracleSchemaSnapshot,
): OracleDriftPlan {
  const items: OracleDriftItem[] = []
  const sqlBlocks: string[] = ['--liquibase formatted sql', '', ...dbNamePreconditionLines(expected.dbName)]

  const observedTables = new Map(observed.tables.map(t => [assertIdentifier(t.name, 'table').toUpperCase(), t]))
  for (const table of expected.tables) {
    const upperTable = assertIdentifier(table.name, 'table').toUpperCase()
    const obsTable = observedTables.get(upperTable)
    if (!obsTable) {
      const sql = buildCreateTableSql(table)
      items.push({ kind: 'table-missing', target: upperTable, detail: 'Table absent in observed snapshot', sql })
      sqlBlocks.push(`--changeset eaos-drift:adopt-${upperTable.toLowerCase()}`, sql, '')
      continue
    }
    const obsCols = new Set(obsTable.columns.map(c => c.name.toUpperCase()))
    for (const col of table.columns) {
      const upperCol = assertIdentifier(col.name, 'column').toUpperCase()
      if (!obsCols.has(upperCol)) {
        const sql = `ALTER TABLE ${upperTable.toLowerCase()} ADD (${upperCol.toLowerCase()} ${col.type}${col.nullable === false ? ' NOT NULL' : ''}${col.check ? ` CHECK (${col.check})` : ''});`
        items.push({ kind: 'column-missing', target: `${upperTable}.${upperCol}`, detail: `Column ${upperCol} (${col.type}) missing`, sql })
        sqlBlocks.push(`--changeset eaos-drift:adopt-${upperTable.toLowerCase()}-${upperCol.toLowerCase()}`, sql, '')
      }
    }
  }

  const obsPolicies = new Set(
    (observed.vpdPolicies ?? []).map(p => `${p.tableName.toUpperCase()}::${p.policyName.toUpperCase()}`),
  )
  for (const policy of expected.vpdPolicies ?? []) {
    const upperTable = assertIdentifier(policy.tableName, 'table').toUpperCase()
    const upperPolicy = assertIdentifier(policy.policyName, 'policyName').toUpperCase()
    const key = `${upperTable}::${upperPolicy}`
    if (!obsPolicies.has(key)) {
      const fnSchema = assertIdentifier(policy.functionSchema ?? 'ADMIN', 'functionSchema').toUpperCase()
      const policyFn = assertIdentifier(policy.policyFunction, 'policyFunction').toUpperCase()
      const stmts = policy.statementTypes ?? 'SELECT,INSERT,UPDATE,DELETE'
      const sql = `BEGIN DBMS_RLS.ADD_POLICY(object_schema=>'ADMIN',object_name=>'${upperTable}',policy_name=>'${upperPolicy}',function_schema=>'${fnSchema}',policy_function=>'${policyFn}',statement_types=>'${stmts}',update_check=>TRUE,enable=>TRUE,policy_type=>DBMS_RLS.DYNAMIC); END;\n/`
      items.push({ kind: 'vpd-missing', target: key, detail: `VPD policy ${upperPolicy} missing`, sql })
      sqlBlocks.push(`--changeset eaos-drift:adopt-${upperTable.toLowerCase()}-vpd endDelimiter:/`, sql, '')
    }
  }

  const obsGrants = new Map(
    (observed.grants ?? []).map(g => [`${g.tableName.toUpperCase()}::${g.grantee.toUpperCase()}`, normalizePrivs(g.privileges)]),
  )
  for (const grant of expected.grants ?? []) {
    const upperTable = assertIdentifier(grant.tableName, 'table').toUpperCase()
    const grantee = assertIdentifier(grant.grantee, 'grantee').toUpperCase()
    const key = `${upperTable}::${grantee}`
    const actualPrivs = obsGrants.get(key) ?? []
    const missing = normalizePrivs(grant.privileges).filter(p => !actualPrivs.includes(p))
    if (missing.length > 0) {
      const sql = `GRANT ${missing.join(',')} ON ADMIN.${upperTable} TO ${grantee};`
      items.push({ kind: 'grant-missing', target: key, detail: `Missing privileges: ${missing.join(', ')}`, sql })
      sqlBlocks.push(`--changeset eaos-drift:adopt-${upperTable.toLowerCase()}-grant`, sql, '')
    }
  }

  return {
    driftCount: items.length,
    items,
    formattedSql: items.length > 0 ? sqlBlocks.join('\n') : '--liquibase formatted sql\n-- No unmanaged schema drift detected.\n',
    syncCommands: items.length > 0 ? ['liquibase --changelog-file=<adopted-changelog.sql> changelog-sync'] : [],
  }
}

/**
 * Helper used by CLI commands (`db:liquibase:*`) to read JSON inputs and optionally write Formatted SQL output files.
 * @typeParam T - Expected decoded JSON type.
 * @param cwd - Working directory used for resolving relative input/output paths.
 * @param inputPath - Relative or absolute JSON file path.
 * @returns Parsed JSON payload.
 * @throws Read or JSON parsing failures propagate.
 * @remarks Pure file-reading helper for local CLI workflows.
 * @example
 * import { readJsonInput } from '@alneas/eaos-cli/baseline'
 * const data = await readJsonInput(process.cwd(), 'contract.json')
 */
export async function readJsonInput<T>(cwd: string, inputPath: string): Promise<T> {
  return JSON.parse(await readFile(resolve(cwd, inputPath), 'utf8')) as T
}

/**
 * Write generated Formatted SQL text to a relative or absolute output path, creating parent directories as needed.
 * @param cwd - Working directory used for resolving `outPath`.
 * @param outPath - Relative or absolute output file path.
 * @param content - Formatted SQL text to write.
 * @returns Resolved filesystem path written.
 * @throws Filesystem errors propagate.
 * @remarks Writes only the requested Formatted SQL file; never modifies existing applied releases automatically unless explicitly targeted.
 * @example
 * import { writeFormattedSql } from '@alneas/eaos-cli/baseline'
 * await writeFormattedSql(process.cwd(), 'db/releases/002_notes/changelog.sql', '--liquibase formatted sql\n')
 */
export async function writeFormattedSql(cwd: string, outPath: string, content: string): Promise<string> {
  const abs = resolve(cwd, outPath)
  await mkdir(dirname(abs), { recursive: true })
  await writeFile(abs, `${content.trimEnd()}\n`, 'utf8')
  return abs
}
