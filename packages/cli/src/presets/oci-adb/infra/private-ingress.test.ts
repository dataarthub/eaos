import { expect, test } from 'bun:test'
import { defaultEoasPrivateIngressRules } from './index'
test('default split host traffic stays private and supports host-specific callers', () => {
  const rules = defaultEoasPrivateIngressRules('10.8.0.0/16', { kratosPublicSource: '10.8.1.10/32', workerApiSource: '10.8.1.11/32' }) as any[]
  expect(rules.map(rule => [rule.tcpOptions.min, rule.source])).toEqual([[4434, '10.8.0.0/16'], [4433, '10.8.1.10/32'], [3000, '10.8.1.11/32']])
  expect(rules.every(rule => rule.source !== '0.0.0.0/0')).toBe(true)
})

test('worker API does not open when no split placement is configured', () => {
  const rules = defaultEoasPrivateIngressRules('10.8.0.0/16')
  expect(rules).toHaveLength(2)
})

test.each([3000, 8080])('split worker only grants its edge host TCP %i', port => {
  const rules = defaultEoasPrivateIngressRules('10.8.0.0/16', { workerApi: { edgeIp: '10.8.1.11', port } })
  expect(rules.at(-1)).toMatchObject({
    source: '10.8.1.11/32', sourceType: 'CIDR_BLOCK', protocol: '6',
    tcpOptions: { min: port, max: port },
  })
})

test.each([
  { edgeIp: '0.0.0.0/0', port: 8080 },
  { edgeIp: '0.0.0.0', port: 8080 },
  { edgeIp: '10.8.1.11', port: 0 },
  { edgeIp: '10.8.1.11', port: 65536 },
])('worker ingress rejects invalid settings %p', workerApi => {
  expect(() => defaultEoasPrivateIngressRules('10.8.0.0/16', { workerApi })).toThrow('worker API')
})
