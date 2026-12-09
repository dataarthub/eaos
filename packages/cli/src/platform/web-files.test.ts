import { expect, test } from 'bun:test'
import { chmod, mkdir, mkdtemp, readFile, readlink, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deployWebFiles } from './web-files'

test('publishes and rolls back a complete static release via the declared edge', async () => {
  const root = await mkdtemp(join(tmpdir(), 'eaos-web-files-'))
  const oldPath = process.env.PATH
  try {
    const remote = join(root, 'published')
    await mkdir(join(root, 'build'))
    await mkdir(join(root, 'bin'))
    await writeFile(join(root, 'eaos.platform.json'), JSON.stringify({
      platform: { appName: 'example', baseDomain: 'example.com', networkName: 'kamal' },
      deployment: { target: 'kamal', images: { backend: 'registry.example.com/api:v1', frontend: 'registry.example.com/web:v1' }, kamal: { host: 'edge-host', ssh: { user: 'ubuntu', port: 2222 } } },
    }))
    const ssh = join(root, 'bin', 'ssh')
    await writeFile(ssh, "#!/bin/sh\nfor arg do last=$arg; done\ncase \" $* \" in *' -l ubuntu -p 2222 edge-host '*) exec /bin/sh -c \"$last\";; *) exit 42;; esac\n")
    await chmod(ssh, 0o700)
    process.env.PATH = join(root, 'bin') + ':' + oldPath
    const publish = (version: string) => deployWebFiles(root, 'publish', version, { directory: 'build', remoteRoot: remote })
    await writeFile(join(root, 'build/index.html'), 'first')
    await publish('v1')
    await writeFile(join(root, 'build/index.html'), 'second')
    await publish('v2')
    await expect(publish('v2')).rejects.toThrow('Web files')
    await expect(readFile(join(remote, 'current/index.html'), 'utf8')).resolves.toBe('second')
    await deployWebFiles(root, 'rollback', 'v1', { remoteRoot: remote })
    await expect(readlink(join(remote, 'current'))).resolves.toBe('releases/v1')
    await expect(readFile(join(remote, 'current/index.html'), 'utf8')).resolves.toBe('first')
    await expect(deployWebFiles(root, 'rollback', '../v2', { remoteRoot: remote })).rejects.toThrow('version')
  } finally {
    if (oldPath === undefined) delete process.env.PATH
    else process.env.PATH = oldPath
    await rm(root, { recursive: true, force: true })
  }
})
