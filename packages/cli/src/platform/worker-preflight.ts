import { execFileSync } from 'node:child_process'

/**
 * Inputs for a read-only worker container check. See {@link runWorkerImagePreflight}.
 */
export interface WorkerImagePreflightOptions {
  /** Reviewed worker SSH alias or hostname. */
  host: string
  /** Trusted host-specific OpenSSH options, without the destination or command. */
  sshArgs: readonly string[]
  /** Full repository reference pinned to a SHA-256 image digest. */
  repoDigest: string
  /** Trusted command and arguments to run in the image. */
  command: readonly string[]
  /** Non-secret runtime bindings, such as Vault references. */
  bindings: Readonly<Record<string, string | number>>
  /** Host working directory for relative SSH paths. */
  cwd?: string
  /** Environment for the local SSH process. */
  processEnv?: NodeJS.ProcessEnv
  /** Optional login for the registry named in the digest. */
  registry?: {
    /** Username passed to Docker login. */
    username: string
    /** Password passed via stdin and omitted from diagnostics. */
    password: string
  }
}

function quote(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'"
}

/**
 * Run a check in a fresh read-only container on a reviewed worker.
 * @param options - Trusted SSH configuration, immutable image, command, and runtime bindings.
 * @param execute - Optional execution adapter for testing; defaults to OpenSSH.
 * @returns Nothing after the check exits successfully.
 * @throws Rejects invalid inputs, a failed check, or an SSH timeout. Subprocess output is omitted.
 * @remarks The worker pulls the recorded digest and removes the container on exit. Optional registry credentials go over stdin to a temporary Docker config. The host supplies secret references and is responsible for the check command's behavior.
 * @example
 * import { runWorkerImagePreflight } from '@alneas/eaos-cli/platform/deploy'
 * export function verifyWorker(repoDigest: string) {
 *   runWorkerImagePreflight({
 *     host: 'worker.example.com', sshArgs: ['-F', '.ssh/config'],
 *     repoDigest, command: ['bun', 'dist/check-release.js'],
 *     bindings: { NODE_ENV: 'production' },
 *   })
 * }
 */
export function runWorkerImagePreflight(
  options: WorkerImagePreflightOptions,
  execute: (args: string[], input?: string) => void = (args, input) => {
    execFileSync('ssh', args, {
      cwd: options.cwd, env: options.processEnv, input: input ?? '',
      stdio: ['pipe', 'pipe', 'pipe'], timeout: 180_000,
    })
  },
): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(options.host)) throw Error('A reviewed worker SSH host is required')
  const digest = /^([a-z0-9.-]+(?::\d+)?)\/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$/.exec(options.repoDigest)
  if (!digest) throw Error('Worker image preflight requires a recorded repository digest')
  if (!options.command[0]) throw Error('Worker image preflight requires a check command')
  const registry = options.registry
  if (registry && (!registry.username || !registry.password || /[\r\n]/.test(registry.password))) {
    throw Error('Both registry credentials are required for worker image preflight')
  }
  const login = registry
    ? 'registry_config=$(mktemp -d); trap \'rm -rf "$registry_config"\' EXIT; export DOCKER_CONFIG="$registry_config"; ' +
      `docker login ${quote(digest[1])} --username ${quote(registry.username)} --password-stdin >/dev/null; `
    : ''
  const bindings = Object.entries(options.bindings).map(([name, value]) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw Error('Invalid worker image runtime binding name')
    return '--env ' + quote(name + '=' + value)
  })
  const command = 'set -eu; ' + login + 'docker run --rm --network host --read-only --tmpfs /tmp --pull=always ' +
    [...bindings, quote(options.repoDigest), ...options.command.map(quote)].join(' ')
  try {
    execute([...options.sshArgs, '--', options.host, command], registry && registry.password + '\n')
  } catch {
    throw Error('Worker image preflight failed. Verify SSH, registry access, runtime bindings, and the Lifecycle ledger.')
  }
}
