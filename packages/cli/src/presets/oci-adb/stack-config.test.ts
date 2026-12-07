import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, test } from 'bun:test'
import { Command } from 'commander'
import * as pulumi from '@pulumi/pulumi'
import { registerArchitectureCommands } from '../../commands/architecture'
import {
  createOciAdbStackFromConfig,
  planInfraJsonSyncFromState,
  resolveOciAdbInfraJson,
  syncInfraJsonFromState,
  type OciAdbInfraJson,
} from './stack-config'

const created: pulumi.runtime.MockResourceArgs[] = []
pulumi.runtime.setMocks(
  {
    newResource: args => {
      created.push(args)
      return {
        id: `${args.name}-id`,
        state: {
          ...args.inputs,
          ...(args.type === 'oci:Database/autonomousDatabase:AutonomousDatabase'
            ? {
                connectionStrings: [
                  {
                    profiles: [
                      {
                        consumerGroup: 'LOW',
                        tlsAuthentication: 'SERVER',
                        protocol: 'TCPS',
                        hostFormat: 'FQDN',
                        syntaxFormat: 'LONG',
                        value: 'tcps-test',
                      },
                    ],
                  },
                ],
              }
            : {}),
        },
      }
    },
    call: args =>
      args.token.includes('getServices')
        ? { services: [{ id: 'oci-all', name: 'All TEST Services In Oracle Services Network', cidrBlock: 'all-test-services' }] }
        : args.inputs,
  },
  'test-project',
  'stack-config',
  false,
)

beforeEach(() => {
  created.length = 0
})

const minimalConfig: OciAdbInfraJson = {
  appName: 'demo',
  compartmentId: 'ocid1.compartment.oc1..demo',
  availabilityDomain: 'AD-1',
  sshCidr: '203.0.113.10/32',
  objectStorageNamespace: 'ns-demo',
  compute: {
    edge: { imageId: 'ocid1.image.oc1..edge' },
  },
  database: { name: 'demodb' },
}

test('resolveOciAdbInfraJson applies defaults and marks omitted optional components as skipped', () => {
  const resolved = resolveOciAdbInfraJson(minimalConfig)
  expect(resolved.database?.version).toBe('26ai')
  expect(resolved.compute.edge?.shape).toBe('VM.Standard.E2.1.Micro')
  expect(resolved.compute.edge?.assignPublicIp).toBe(true)
  expect(resolved.vault?.logicalName).toBe('demo-vault')
  expect(resolved.storage?.bucketName).toBe('demo-objects')
  expect(resolved.skipped).toEqual(['compute.worker', 'compute.ai', 'bastion', 'loadBalancer'])
})

test('resolveOciAdbInfraJson rejects embedded secret keys and unrestricted SSH CIDR', () => {
  expect(() =>
    resolveOciAdbInfraJson({
      ...minimalConfig,
      database: { name: 'demodb', adminPassword: 'LEAK' } as unknown as OciAdbInfraJson['database'],
    }),
  ).toThrow('non-secret')

  expect(() =>
    resolveOciAdbInfraJson({
      ...minimalConfig,
      sshCidr: '0.0.0.0/0',
    }),
  ).toThrow('restricted IPv4 SSH CIDR')
})

test('createOciAdbStackFromConfig skips omitted components and creates only enabled resources', async () => {
  const stack = createOciAdbStackFromConfig(minimalConfig, {
    secrets: { adminPassword: 'fixture-admin-password', sshAuthorizedKeys: 'ssh-ed25519 AAAA fixture' },
  })
  expect(stack.worker).toBeUndefined()
  expect(stack.ai).toBeUndefined()
  expect(stack.bastion).toBeUndefined()
  expect(stack.loadBalancer).toBeUndefined()
  expect(stack.skipped).toEqual(['compute.worker', 'compute.ai', 'bastion', 'loadBalancer'])

  await pulumi.output([stack.network.vcn.id, stack.edge?.id, stack.database?.id, stack.vault?.id, stack.bucket?.id]).promise()
  const names = created.map(r => r.name)
  expect(names).toContain('demo-edge')
  expect(names).toContain('demo-db')
  expect(names).toContain('demo-vault')
  expect(names).toContain('demo-objects')
  expect(names).not.toContain('demo-worker')
  expect(names).not.toContain('demo-bastion')
  expect(names).not.toContain('demo-nlb')
  const securityList = created.find(resource => resource.name === 'demo-private-security-list')
  expect(securityList?.inputs.ingressSecurityRules.map((rule: { tcpOptions: { min: number } }) => rule.tcpOptions.min)).toEqual([22])
})

test('createOciAdbStackFromConfig supports opt-in worker/bastion/NLB, disables vault/storage/database cleanly, and honors custom logical names', async () => {
  const stack = createOciAdbStackFromConfig(
    {
      ...minimalConfig,
      compute: {
        edge: { imageId: 'ocid1.image.oc1..edge', logicalName: 'custom-edge' },
        worker: { imageId: 'ocid1.image.oc1..worker', logicalName: 'custom-worker' },
      },
      network: { workerApi: { edgeIp: '10.0.1.31', port: 8080 } },
      database: false,
      vault: false,
      storage: false,
      bastion: { enabled: true, logicalName: 'custom-bastion' },
      loadBalancer: { enabled: true, logicalName: 'custom-nlb', ports: [443] },
    },
    {
      secrets: { sshAuthorizedKeys: 'ssh-ed25519 AAAA fixture' },
    },
  )

  expect(stack.database).toBeUndefined()
  expect(stack.vault).toBeUndefined()
  expect(stack.bucket).toBeUndefined()
  expect(stack.skipped).toEqual(['compute.ai', 'database', 'vault', 'storage'])

  await pulumi.output([stack.edge?.id, stack.worker?.id, stack.bastion?.id, stack.loadBalancer?.loadBalancer.id]).promise()
  const names = created.map(r => r.name)
  expect(names).toContain('custom-edge')
  expect(names).toContain('custom-worker')
  expect(names).toContain('custom-bastion')
  expect(names).toContain('custom-nlb')
  expect(names).not.toContain('demo-db')
  expect(names).not.toContain('demo-vault')
  expect(names).not.toContain('demo-objects')
  const securityList = created.find(resource => resource.name === 'demo-private-security-list')
  expect(securityList?.inputs.ingressSecurityRules).toHaveLength(2)
  expect(securityList?.inputs.ingressSecurityRules[1]).toMatchObject({
    source: '10.0.1.31/32', tcpOptions: { min: 8080, max: 8080 },
  })
})

test('planInfraJsonSyncFromState reflects direct OCI non-secret drift into infra.json without touching secrets', () => {
  const current: OciAdbInfraJson = structuredClone(minimalConfig)
  const exportedState = {
    deployment: {
      resources: [
        {
          urn: 'urn:pulumi:dev::demo::oci:Core/vcn:Vcn::demo-vcn',
          type: 'oci:Core/vcn:Vcn',
          outputs: { cidrBlock: '10.20.0.0/16' },
        },
        {
          urn: 'urn:pulumi:dev::demo::oci:Core/instance:Instance::demo-edge',
          type: 'oci:Core/instance:Instance',
          outputs: {
            shape: 'VM.Standard.A1.Flex',
            shapeConfig: { memoryInGbs: 12, ocpus: 2 },
            sourceDetails: { sourceId: 'ocid1.image.oc1..new-edge', bootVolumeSizeInGbs: '80' },
            metadata: { ssh_authorized_keys: 'PRIVATE_OR_SSH_SECRET_MUST_NEVER_BE_COPIED' },
          },
        },
        {
          urn: 'urn:pulumi:dev::demo::oci:Database/autonomousDatabase:AutonomousDatabase::demo-db',
          type: 'oci:Database/autonomousDatabase:AutonomousDatabase',
          outputs: {
            dbName: 'demodb',
            dbVersion: '26ai-next',
            adminPassword: 'DB_SECRET_MUST_NEVER_BE_COPIED',
          },
        },
      ],
    },
  }

  const sync = planInfraJsonSyncFromState(current, exportedState)
  expect(sync.changes.map(c => c.path)).toEqual([
    'network.vcnCidr',
    'compute.edge.shape',
    'compute.edge.shapeConfig',
    'compute.edge.imageId',
    'compute.edge.bootVolumeSizeInGbs',
    'database.version',
  ])
  expect(sync.next.network?.vcnCidr).toBe('10.20.0.0/16')
  expect(sync.next.compute?.edge && typeof sync.next.compute.edge === 'object' ? sync.next.compute.edge.shape : undefined).toBe('VM.Standard.A1.Flex')
  expect(sync.next.database && typeof sync.next.database === 'object' ? sync.next.database.version : undefined).toBe('26ai-next')
  // Current object was not mutated
  expect(current.network).toBeUndefined()
  // Secrets from Pulumi state never appear in changes or next
  const serialized = JSON.stringify(sync)
  expect(serialized).not.toContain('DB_SECRET_MUST_NEVER_BE_COPIED')
  expect(serialized).not.toContain('PRIVATE_OR_SSH_SECRET_MUST_NEVER_BE_COPIED')
})

test('syncInfraJsonFromState defaults to dry-run and writes non-secret changes only when apply=true', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'eaos-preset-sync-'))
  try {
    const infraPath = join(dir, 'infra.json')
    const statePath = join(dir, 'state.json')
    writeFileSync(infraPath, JSON.stringify(minimalConfig, null, 2))
    writeFileSync(
      statePath,
      JSON.stringify({
        deployment: {
          resources: [
            {
              urn: 'urn:pulumi:dev::demo::oci:Core/instance:Instance::demo-edge',
              type: 'oci:Core/instance:Instance',
              outputs: {
                shape: 'VM.Standard.A1.Flex',
                sourceDetails: { sourceId: 'ocid1.image.oc1..updated', bootVolumeSizeInGbs: '64' },
                metadata: { ssh_authorized_keys: 'SHOULD_NOT_BE_WRITTEN' },
              },
            },
          ],
        },
      }),
    )

    const dryRun = await syncInfraJsonFromState(dir, { infraPath: 'infra.json', statePath: 'state.json' })
    expect(dryRun.applied).toBe(false)
    expect(dryRun.changeCount).toBe(3)
    expect(readFileSync(infraPath, 'utf8')).toBe(JSON.stringify(minimalConfig, null, 2))

    const applied = await syncInfraJsonFromState(dir, { infraPath: 'infra.json', statePath: 'state.json', apply: true })
    expect(applied.applied).toBe(true)
    expect(applied.changeCount).toBe(3)
    const written = readFileSync(infraPath, 'utf8')
    expect(written).toContain('VM.Standard.A1.Flex')
    expect(written).toContain('ocid1.image.oc1..updated')
    expect(written).not.toContain('SHOULD_NOT_BE_WRITTEN')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('registerArchitectureCommands registers preset:sync with dry-run defaults', () => {
  const program = new Command('eaos')
  registerArchitectureCommands(program)
  const cmd = program.commands.find(c => c.name() === 'preset:sync')
  expect(cmd).toBeDefined()
  const flags = cmd?.options.map(o => o.long) ?? []
  expect(flags).toEqual(expect.arrayContaining(['--infra', '--state', '--pulumi-dir', '--stack', '--refresh', '--apply', '--json']))
})
