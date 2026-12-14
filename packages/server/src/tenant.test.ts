import { describe, expect, test } from 'bun:test'
import { createTenantResolver } from './tenant'

describe('TenantResolver', () => {
  const resolver = createTenantResolver({
    defaultTenantId: 'tenant-a',
    domainTenantMap: {
      'acme.example': 'tenant-a',
      'acme-alias.example': 'tenant-a',
      'partner.example': 'partner',
    },
    hostTenantMap: {
      'special.corp.example': 'special-tenant',
    },
  })

  test('resolves tenant from email domain', () => {
    expect(resolver.resolveFromEmail('user@acme.example')).toBe('tenant-a')
    expect(resolver.resolveFromEmail('user@acme-alias.example')).toBe('tenant-a')
    expect(resolver.resolveFromEmail('john@partner.example')).toBe('partner')
    expect(resolver.resolveFromEmail('unknown@external.example')).toBeNull()
  })

  test('resolves tenant only from explicit trusted host mappings', () => {
    expect(resolver.resolveFromHost('special.corp.example')).toBe('special-tenant')
    expect(resolver.resolveFromHost('tenant-xyz.example.com')).toBeNull()
    expect(resolver.resolveFromHost('app.acme-alias.example')).toBeNull()
    expect(resolver.resolveFromHost('localhost:3000')).toBeNull()
  })

  test('falls back to defaultTenantId when no matches', () => {
    expect(resolver.resolve({ email: 'user@other.example', host: 'app.example.com' })).toBe('tenant-a')
  })

  test('respects explicit tenant ID if provided', () => {
    expect(resolver.resolve({ explicitTenantId: 'override-tenant', email: 'user@acme.example' })).toBe('override-tenant')
  })

  test('does not treat email domains as authenticated tenant claims', () => {
    expect(resolver.resolve({ email: 'john@partner.example' })).toBe('tenant-a')
    expect(resolver.resolve({ host: 'special.corp.example', email: 'john@partner.example' })).toBe('special-tenant')
  })
})
