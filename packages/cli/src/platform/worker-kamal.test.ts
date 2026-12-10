import { expect, test } from 'bun:test'
import { renderWorkerKamalConfig, type GeneratedWorkerKamalConfig } from './worker-kamal'

const base = {
  service: 'fixture-backend',
  image: 'registry/fixture-backend',
  registry: { server: 'registry.example.com', username: ['KAMAL_REGISTRY_USERNAME'], password: ['KAMAL_REGISTRY_PASSWORD'] },
  minimum_version: '2.12.0',
  'x-eaos-image': { tag: 'reviewed' },
  ssh: { user: 'ubuntu', port: 22 },
  builder: { arch: 'amd64', args: { PORT: 3000 } },
  servers: { web: { hosts: ['fixture-worker'], options: { memory: '256m', 'network-alias': 'hono-server' } } },
  env: { clear: { PORT: 3000 }, secret: [] },
} satisfies GeneratedWorkerKamalConfig

test('the shared worker renderer preserves Framework placement and strips generation metadata', () => {
  const config = renderWorkerKamalConfig(base, { ssh: { config: ['.ssh/config'] } })
  expect(config.servers).toEqual(base.servers)
  expect(config.registry).toEqual(base.registry)
  expect(config.env).toEqual(base.env)
  expect(config.builder).toEqual(base.builder)
  expect(config.ssh).toEqual({ user: 'ubuntu', port: 22, config: ['.ssh/config'] })
  expect(config.minimum_version).toBe('2.12.0')
  expect(config).not.toHaveProperty('x-eaos-image')
})

test('explicit worker operations can replace build or runtime inputs and retain other generated settings', () => {
  const builder = { local: true, context: '.', dockerfile: 'Dockerfile', arch: ['amd64'] }
  const env = { clear: { VAULT_REFERENCE: 'fixture' }, secret: [] }
  const config = renderWorkerKamalConfig(base, { builder, env, deployTimeout: 300, minimumVersion: null, volumes: [] })
  expect(config).toMatchObject({ builder, env, deploy_timeout: 300, volumes: [] })
  expect(config.builder).not.toHaveProperty('args')
  expect(config).not.toHaveProperty('minimum_version')
  expect(config.servers).toEqual(base.servers)
})
