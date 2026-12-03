import { expect, test } from 'bun:test'
import { Command } from 'commander'
import type { DataContract } from '@alneas/eaos-server/lifecycle-engine'
import { registerArchitectureCommands } from '../commands/architecture'
import {
  planOracleDriftFromSnapshot,
  renderOracleBaselineSql,
  renderOracleLiquibaseFromContract,
  renderOracleLiquibaseSql,
} from './liquibase'

test('renderOracleLiquibaseSql emits preconditions, tableExists guard, VPD policy, and EAOS_APP grant', () => {
  const sql = renderOracleLiquibaseSql({
    dbName: 'ALNEASDB',
    appUser: 'EAOS_APP',
    tables: [
      {
        name: 'eaos_knowledge_docs',
        columns: [
          { name: 'tenant_id', type: 'VARCHAR2(256)', nullable: false },
          { name: 'id', type: 'VARCHAR2(256)', nullable: false },
          { name: 'payload', type: 'CLOB', nullable: false, check: 'payload IS JSON' },
        ],
        primaryKey: ['tenant_id', 'id'],
      },
    ],
    vpdPolicies: [
      {
        tableName: 'EAOS_KNOWLEDGE_DOCS',
        policyName: 'ALNEAS_KNOWLEDGE_TENANT',
        policyFunction: 'USER_DIRECTORY_TENANT_PREDICATE',
      },
    ],
  })

  expect(sql).toContain('--liquibase formatted sql')
  expect(sql).toContain("DB_NAME')='ALNEASDB'")
  expect(sql).toContain("all_tables WHERE owner = 'ADMIN' AND table_name = 'EAOS_KNOWLEDGE_DOCS'")
  expect(sql).toContain('CREATE TABLE eaos_knowledge_docs')
  expect(sql).toContain('DBMS_RLS.ADD_POLICY')
  expect(sql).toContain('GRANT DELETE,INSERT,SELECT,UPDATE ON ADMIN.EAOS_KNOWLEDGE_DOCS TO EAOS_APP;')
})

test('renderOracleLiquibaseFromContract extracts Oracle DDL from a DataContract', () => {
  const contract = {
    id: 'knowledge-search',
    version: '1.0.0',
    migrations: [
      {
        id: '001-knowledge',
        scope: 'database',
        sql: {
          oracle: [
            'CREATE TABLE eaos_knowledge_docs (tenant_id VARCHAR2(256) NOT NULL, id VARCHAR2(256) NOT NULL, PRIMARY KEY (tenant_id, id))',
          ],
        },
      },
    ],
  } as unknown as DataContract

  const sql = renderOracleLiquibaseFromContract(contract, { dbName: 'ALNEASDB', appUser: 'EAOS_APP' })
  expect(sql).toContain('--logicalFilePath:eaos/knowledge-search-1.0.0')
  expect(sql).toContain('CREATE TABLE eaos_knowledge_docs')
  expect(sql).toContain('TO EAOS_APP;')
})

test('renderOracleBaselineSql produces idempotent MARK_RAN preconditions', () => {
  const sql = renderOracleBaselineSql({
    version: '202612',
    dbName: 'ALNEASDB',
    tables: [{ name: 'eaos_notes', columns: [{ name: 'id', type: 'VARCHAR2(256)', nullable: false }], primaryKey: ['id'] }],
    grants: [{ tableName: 'eaos_notes', grantee: 'EAOS_APP', privileges: ['SELECT', 'INSERT'] }],
  })
  expect(sql).toContain('--preconditions onFail:MARK_RAN onError:HALT')
  expect(sql).toContain("user_tables WHERE table_name = 'EAOS_NOTES'")
  expect(sql).toContain("user_tab_privs WHERE table_name = 'EAOS_NOTES'")
})

test('planOracleDriftFromSnapshot detects missing column, VPD, and privilege drift', () => {
  const plan = planOracleDriftFromSnapshot(
    {
      dbName: 'ALNEASDB',
      tables: [
        { name: 'eaos_notes', columns: [{ name: 'id', type: 'VARCHAR2(256)' }, { name: 'summary', type: 'VARCHAR2(512)' }] },
      ],
      vpdPolicies: [{ tableName: 'eaos_notes', policyName: 'ALNEAS_NOTES_TENANT', policyFunction: 'TENANT_FN' }],
      grants: [{ tableName: 'eaos_notes', grantee: 'EAOS_APP', privileges: ['SELECT', 'INSERT'] }],
    },
    {
      tables: [{ name: 'eaos_notes', columns: [{ name: 'id', type: 'VARCHAR2(256)' }] }],
      vpdPolicies: [],
      grants: [{ tableName: 'eaos_notes', grantee: 'EAOS_APP', privileges: ['SELECT'] }],
    },
  )
  expect(plan.driftCount).toBe(3)
  expect(plan.items.map(i => i.kind)).toEqual(['column-missing', 'vpd-missing', 'grant-missing'])
  expect(plan.formattedSql).toContain('ALTER TABLE eaos_notes ADD (summary VARCHAR2(512));')
  expect(plan.syncCommands[0]).toContain('changelog-sync')
})

test('registerArchitectureCommands exposes db:liquibase:generate, baseline, and drift', () => {
  const program = new Command('eaos')
  registerArchitectureCommands(program)
  const names = program.commands.map(c => c.name())
  expect(names).toEqual(expect.arrayContaining(['db:liquibase:generate', 'db:liquibase:baseline', 'db:liquibase:drift']))
})
