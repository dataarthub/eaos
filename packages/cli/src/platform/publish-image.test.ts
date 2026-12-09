import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { publishPlatformImage } from './publish-image'

test('registry publication verifies by digest, reuses a matching receipt, and refuses an occupied tag', () => {
  const root = mkdtempSync(join(tmpdir(), 'eaos-registry-publication-'))
  const mock = join(root, 'docker')
  const log = join(root, 'calls')
  const state = join(root, 'pushed')
  const contextDigest = 'a'.repeat(64)
  const digest = 'b'.repeat(64)
  const imageName = 'nrt.ocir.io/example/backend:v1'
  try {
    mkdirSync(join(root, 'config'))
    writeFileSync(mock, `#!/bin/sh
printf '%s\\n' "$2" >> "$MOCK_LOG"
test -z "\${BWS_ACCESS_TOKEN+x}\${FIXTURE_BWS_ACCESS_TOKEN+x}" || exit 3
if [ "$1" = context ]; then
  printf '%s\\n' 'unix:///fixture/docker.sock'
  exit 0
fi
if [ "$2" = build ]; then
  test -f "$DOCKER_CONFIG/config.json" || exit 2
  touch "$MOCK_STATE"
  exit 0
fi
ref="$4"
if ! test -f "$MOCK_STATE"; then
  printf '%s: not found\\n' "$ref" >&2
  exit 1
fi
printf '%s\\n' '{"manifest":{"digest":"sha256:${digest}","mediaType":"application/vnd.oci.image.manifest.v1+json"},"image":{"os":"linux","architecture":"amd64","config":{"Labels":{"service":"backend","'${'$'}{MOCK_CONTEXT_LABEL:-org.eaos.release-context-sha256}'":"${contextDigest}"}}}}'
`, { mode: 0o700 })
    const options = {
      cwd: root,
      env: { PATH: root + ':/usr/bin:/bin', BWS_ACCESS_TOKEN: 'fixture-token', FIXTURE_BWS_ACCESS_TOKEN: 'fixture-token', DOCKER_CONFIG: join(root, 'config'), MOCK_LOG: log, MOCK_STATE: state },
      context: root, contextDigest, imageName, service: 'backend', dockerfile: 'Dockerfile',
      registry: { username: 'fixture', password: 'fixture-token' },
    }
    const record = 'nrt.ocir.io/example/backend@sha256:' + digest
    expect(publishPlatformImage(options)).toBe(record)
    expect(publishPlatformImage({ ...options, recordedDigest: record })).toBe(record)
    expect(() => publishPlatformImage({ ...options, contextDigest: 'c'.repeat(64) })).toThrow('differs')
    expect(() => publishPlatformImage({ ...options, recordedDigest: record.replace(digest, 'd'.repeat(64)) })).toThrow('differs')
    const legacyContextLabel = 'com.example.release-context-sha256'
    const legacy = { ...options, env: { ...options.env, MOCK_CONTEXT_LABEL: legacyContextLabel } }
    expect(() => publishPlatformImage(legacy)).toThrow('differs')
    expect(publishPlatformImage({ ...legacy, legacyContextLabel })).toBe(record)
    expect(publishPlatformImage({ ...legacy, recordedDigest: record })).toBe(record)
    expect(() => publishPlatformImage({ ...legacy, legacyContextLabel: 'com.example.other' })).toThrow('differs')
    expect(readFileSync(log, 'utf8').trim().split('\n').filter(call => call === 'build')).toEqual(['build'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
