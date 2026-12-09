import { expect, test } from 'bun:test'
import { createOciVaultReader, ociRuntimeVaultAccess, renderOciRuntimeFiles } from './runtime-vault'

test('runtime roles receive only their default secret, plus explicit access', () => {
  expect(ociRuntimeVaultAccess(true)).toEqual({ edge: ['edge'], worker: ['backend'], arm: ['agent'] })
  expect(ociRuntimeVaultAccess(false).edge).toEqual(['edge', 'backend'])
  expect(ociRuntimeVaultAccess(true, { edge: ['backend', 'edge'] }).edge).toEqual(['edge', 'backend'])
})

test('reads CURRENT text and JSON using the same reader and rejects a foreign region', async () => {
  const calls: string[] = []
  const id = 'ocid1.vaultsecret.oc1.ap-osaka-1.example'
  const reader = createOciVaultReader('ap-osaka-1', async request => {
    calls.push(request.secretId + ':' + request.stage)
    return { contentType: 'BASE64', content: Buffer.from('{"user":"app"}').toString('base64') }
  })
  expect(await reader.text(id)).toBe('{"user":"app"}')
  expect(await reader.json(id)).toEqual({ user: 'app' })
  await expect(reader.text('ocid1.vaultsecret.oc1.ap-tokyo-1.example')).rejects.toThrow('Vault reference')
  expect(calls).toEqual([id + ':CURRENT', id + ':CURRENT'])
})

test('edge gets standard identity files with optional TLS; agent env rejects newlines', () => {
  const edge = { postgresPassword: 'password', kratos: { dsn: 'postgres://example' } }
  expect(renderOciRuntimeFiles('edge', edge, { tls: false }).map(f => [f.path, f.mode])).toEqual([
    ['postgres-password', 0o600], ['kratos-runtime.yml', 0o600],
  ])
  expect(renderOciRuntimeFiles('edge', { ...edge, tlsCert: 'cert', tlsKey: 'key' }).map(f => f.path)).toEqual([
    'postgres-password', 'kratos-runtime.yml', 'tls/cert.pem', 'tls/key.pem',
  ])
  expect(() => renderOciRuntimeFiles('agent', { tlsCert: 'cert', tlsKey: 'key', token: 'one\ntwo' })).toThrow('single line')
})
