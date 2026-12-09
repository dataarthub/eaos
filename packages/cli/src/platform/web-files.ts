import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, createReadStream, openSync } from 'node:fs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { readJson, safePath } from './files'
import { resolveManifest } from './render'
import { webFilesInstaller } from './web-files-installer'

interface WebFileOptions {
  remoteRoot: string
  config?: string
  directory?: string
  sshConfig?: string
  identity?: string
}

const shellArgument = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"

export async function deployWebFiles(root: string, action: string, version: string, options: WebFileOptions) {
  if (action !== 'publish' && action !== 'rollback') throw new Error('Web files: choose publish or rollback')
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(version) || version.toLowerCase() === 'latest') {
    throw new Error('Web files: specify an immutable version')
  }
  if (!/^\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/.test(options.remoteRoot) ||
      posix.normalize(options.remoteRoot) !== options.remoteRoot || options.remoteRoot === '/') {
    throw new Error('Web files: specify an absolute release directory')
  }
  const manifest = await readJson(await safePath(root, options.config ?? 'eaos.platform.json'))
  const { deployment } = resolveManifest(manifest.data)
  const edge = deployment.kamal
  if (!edge) throw new Error('Web files: a Kamal edge host is required')
  const ssh = ['-o', 'BatchMode=yes']
  if (options.sshConfig) ssh.push('-F', await safePath(root, options.sshConfig))
  if (options.identity) ssh.push('-i', await safePath(root, options.identity), '-o', 'IdentitiesOnly=yes')
  ssh.push('-l', edge.ssh.user, '-p', String(edge.ssh.port), edge.host)
  const temp = action === 'publish' ? await mkdtemp(join(tmpdir(), 'eaos-web-files-')) : undefined
  let input: number | undefined
  try {
    let digest = '-'
    if (temp) {
      if (!options.directory) throw new Error('Web files: select a built frontend directory')
      const directory = await safePath(root, options.directory)
      if (!(await stat(await safePath(directory, 'index.html'))).isFile()) throw new Error('Web files: missing index.html')
      const archive = join(temp, 'site.tar.gz')
      const packed = spawnSync('tar', ['--no-xattrs', '-czf', archive, '-C', directory, '.'], {
        env: { ...process.env, COPYFILE_DISABLE: '1' }, stdio: ['ignore', 'inherit', 'inherit'],
      })
      if (packed.error || packed.status !== 0) throw new Error('Web files: could not package the frontend')
      const checksum = createHash('sha256')
      for await (const chunk of createReadStream(archive)) checksum.update(chunk)
      digest = checksum.digest('hex')
      input = openSync(archive, 'r')
    }
    const command = ['python3', '-c', webFilesInstaller, options.remoteRoot, action, version, digest].map(shellArgument).join(' ')
    const result = spawnSync('ssh', [...ssh, command], { cwd: root, stdio: [input ?? 'ignore', 'inherit', 'inherit'] })
    if (result.error || result.status !== 0) throw new Error('Web files: edge operation failed')
  } finally {
    if (input !== undefined) closeSync(input)
    if (temp) await rm(temp, { recursive: true, force: true })
  }
}
