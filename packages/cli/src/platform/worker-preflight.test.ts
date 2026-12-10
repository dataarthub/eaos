import { expect, test } from 'bun:test'
import { runWorkerImagePreflight } from './worker-preflight'

const digest = 'registry.example.com/example-api@sha256:' + 'a'.repeat(64)
const options = {
  host: 'worker.example.com', sshArgs: ['-F', '.ssh/config'],
  repoDigest: digest, command: ['bun', 'dist/check-release.js', 'with spaces'],
  bindings: { NODE_ENV: 'production' },
}

test('checks the recorded image with an isolated login and a read-only container', () => {
  let args: string[] = []
  let stdin: string | undefined
  runWorkerImagePreflight({ ...options, registry: { username: "operator'name", password: 'fixture-password' } }, (argv, input) => {
    args = argv
    stdin = input
  })
  expect(args.slice(0, -1)).toEqual(['-F', '.ssh/config', '--', options.host])
  const script = args.at(-1)!
  expect(script).toContain('--rm --network host --read-only --tmpfs /tmp --pull=always')
  expect(script).toContain('DOCKER_CONFIG')
  expect(script).toContain('--password-stdin')
  expect(script).toContain("'" + digest + "'")
  expect(script).toContain("'with spaces'")
  expect(script).not.toContain('fixture-password')
  expect(stdin).toBe('fixture-password\n')
})

test('rejects an invalid target and omits credential-bearing errors', () => {
  const unexpected = () => { throw Error('unexpected execution') }
  expect(() => runWorkerImagePreflight({ ...options, repoDigest: 'registry.example.com/example-api:latest' }, unexpected)).toThrow('repository digest')
  expect(() => runWorkerImagePreflight({ ...options, host: '-host' }, unexpected)).toThrow('SSH host')
  expect(() => runWorkerImagePreflight(options, () => { throw Error('fixture-password') })).toThrow('Worker image preflight failed')
})
