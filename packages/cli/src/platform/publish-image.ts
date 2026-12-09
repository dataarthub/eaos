import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { resolve } from 'node:path'

const contextLabel = 'org.eaos.release-context-sha256'

/**
 * Reviewed single-platform image publication inputs.
 * @see {@link publishPlatformImage} for the canonical invocation.
 */
export interface PlatformImagePublication {
  /** Working directory for Docker and its CLI configuration. */
  cwd: string
  /** Environment for Docker; registry credentials come from the explicit binding. */
  env: NodeJS.ProcessEnv
  /** Immutable build context directory containing only reviewed build inputs. */
  context: string
  /** SHA-256 fingerprint of the build context. */
  contextDigest: string
  /** Explicit registry, repository and immutable tag. */
  imageName: string
  /** Expected container service label. */
  service: string
  /** Dockerfile relative to the context directory. */
  dockerfile: string
  /** Previous immutable receipt, when verifying an existing publication. */
  recordedDigest?: string
  /** Optional host-selected context fingerprint label for verifying images built before adoption. */
  legacyContextLabel?: string
  /** Credential binding for this registry in an ephemeral Docker config. */
  registry: {
    /** Full registry login username. */
    username: string
    /** Registry authentication token. */
    password: string
  }
}

/**
 * Publish an immutable Linux/amd64 image, then verify the tag and digest.
 * @param options - Reviewed context, expected service label and registry credential binding.
 * @returns Verified registry manifest reference including the SHA-256 digest.
 * @throws Rejects existing conflicting images, invalid inputs, authentication failures or mismatched metadata.
 * @remarks Builds and pushes using Docker over a Unix socket. Keep OCIR tags immutable to prevent competing writers from reassigning a tag.
 * @example
 * import { publishPlatformImage } from '@alneas/eaos-cli/platform'
 * export const publish = (input: Parameters<typeof publishPlatformImage>[0]) => publishPlatformImage(input)
 */
export function publishPlatformImage(options: PlatformImagePublication): string {
  const { cwd, env, context, contextDigest, imageName, service, dockerfile, recordedDigest, legacyContextLabel } = options
  const match = /^([a-z0-9][a-z0-9.-]+)\/([a-z0-9][a-z0-9._/-]*):([A-Za-z0-9_][A-Za-z0-9_.-]{0,127})$/.exec(imageName)
  if (!match || /^(?:latest|local|dev)$/i.test(match[3]) || !/^[a-f0-9]{64}$/.test(contextDigest) ||
      !/^[a-z0-9][a-z0-9-]{0,62}$/.test(service) || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(dockerfile)) {
    throw new Error('Explicit image tag, context digest, service, and Dockerfile required')
  }
  if (legacyContextLabel !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(legacyContextLabel)) {
    throw new Error('Invalid legacy context label')
  }
  const [, registry, path] = match
  const repository = registry + '/' + path
  if (recordedDigest && (!recordedDigest.startsWith(repository + '@sha256:') ||
      !/^[a-f0-9]{64}$/.test(recordedDigest.slice(repository.length + 8)))) {
    throw new Error('Invalid recorded registry digest')
  }
  const { username, password } = options.registry
  if (!username || username.includes(':') || !password || /[\r\n\0]/.test(username + password)) {
    throw new Error('Invalid registry credential binding')
  }
  const dockerEnv: NodeJS.ProcessEnv = { ...env }
  for (const key of Object.keys(dockerEnv)) {
    if (key === 'BWS_ACCESS_TOKEN' || key.endsWith('_BWS_ACCESS_TOKEN')) delete dockerEnv[key]
  }
  delete dockerEnv.KAMAL_REGISTRY_PASSWORD
  delete dockerEnv.OCI_AUTH_TOKEN
  const dockerHost = dockerEnv.DOCKER_HOST ?? execFileSync('docker', [
    'context', 'inspect', '--format', '{{ (index .Endpoints "docker").Host }}',
  ], { cwd, env: dockerEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  if (!dockerHost.startsWith('unix://')) throw new Error('Publication requires a local or tunneled Docker Unix socket')

  const currentConfigDir = resolve(env.DOCKER_CONFIG ?? resolve(homedir(), '.docker'));
  const currentConfigPath = resolve(currentConfigDir, 'config.json');
  const cliPluginsExtraDirs = [resolve(currentConfigDir, 'cli-plugins')];
  if (existsSync(currentConfigPath)) {
    try {
      const configured = JSON.parse(readFileSync(currentConfigPath, 'utf8')).cliPluginsExtraDirs;
      if (Array.isArray(configured)) cliPluginsExtraDirs.unshift(...configured.filter(path => typeof path === 'string'));
    } catch {
      throw new Error('Could not read Docker plugin configuration; output omitted');
    }
  }
  const configDir = mkdtempSync(resolve(tmpdir(), 'eaos-docker-auth-'));
  dockerEnv.DOCKER_HOST = dockerHost
  dockerEnv.DOCKER_CONFIG = configDir
  delete dockerEnv.DOCKER_CONTEXT
  delete dockerEnv.BUILDX_CONFIG
  delete dockerEnv.BUILDX_BUILDER
  const auth = Buffer.from(username + ':' + password).toString('base64');

  function inspect(reference: string, allowMissing = false) {
    let output: string;
    try {
      output = execFileSync('docker', ['buildx', 'imagetools', 'inspect', reference, '--format',
        '{"manifest":{{json .Manifest}},"image":{{json .Image}}}'],
      { cwd, env: dockerEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      const failure = error as { status?: number; stderr?: Buffer | string };
      const lines = failure.stderr?.toString().trim().split('\n') ?? [];
      if (allowMissing && failure.status === 1 && lines.length === 1 &&
          [reference + ': not found', 'ERROR: ' + reference + ': not found'].includes(lines[0])) return undefined;
      throw new Error('Could not verify the registry tag; output omitted');
    }
    let details: { manifest?: { digest?: string; mediaType?: string }; image?: {
      os?: string; architecture?: string; config?: { Labels?: Record<string, string> };
    } };
    try {
      details = JSON.parse(output);
    } catch {
      throw new Error('Could not parse the registry image metadata; output omitted');
    }
    const { manifest: descriptor, image: config } = details;
    if (!descriptor?.digest || !/^sha256:[a-f0-9]{64}$/.test(descriptor.digest) ||
        !['application/vnd.oci.image.manifest.v1+json', 'application/vnd.docker.distribution.manifest.v2+json'].includes(descriptor.mediaType ?? '') ||
        config?.os !== 'linux' || config.architecture !== 'amd64') {
      throw new Error('Unexpected registry image format or platform');
    }
    const digest = repository + '@' + descriptor.digest;
    const label = config.config?.Labels;
    const publishedContext = label?.[contextLabel] ?? (legacyContextLabel ? label?.[legacyContextLabel] : undefined)
    if (label?.service !== service ||
        (recordedDigest ? recordedDigest !== digest : publishedContext !== contextDigest)) {
      throw new Error('Existing image differs from the verified release');
    }
    return digest;
  }

  try {
    writeFileSync(resolve(configDir, 'config.json'), JSON.stringify({ cliPluginsExtraDirs, auths: { [registry]: { auth } } }), { mode: 0o600 });
    let digest = inspect(imageName, !recordedDigest);
    if (!digest) {
      try {
        execFileSync('docker', ['buildx', 'build', '--builder', 'default', '--platform', 'linux/amd64',
        '--provenance=false', '--sbom=false', '--label', contextLabel + '=' + contextDigest,
        '--build-arg', 'KAMAL_SERVICE=' + service, '--file', resolve(context, dockerfile),
        '--tag', imageName, '--push', context],
      { cwd, env: dockerEnv, stdio: ['ignore', 'ignore', 'ignore'] });
      } catch {
        throw new Error('Registry image build or push failed; output omitted')
      }
      digest = inspect(imageName);
    }
    if (!digest || inspect(digest) !== digest) throw new Error('Could not verify the published image by digest');
    return digest;
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
}
