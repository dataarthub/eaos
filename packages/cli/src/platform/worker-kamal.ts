/** Worker configuration emitted by platform generation. Pass it to {@link renderWorkerKamalConfig}. */
export interface GeneratedWorkerKamalConfig {
  /** Kamal service name. */
  service: string
  /** Image repository without its release tag. */
  image: string
  /** Registry and credential binding names. */
  registry: {
    /** Registry hostname. */
    server: string
    /** Environment binding names for the registry username. */
    username: string[]
    /** Environment binding names for the registry password. */
    password: string[]
  }
  /** Generated SSH user and port. */
  ssh: {
    /** SSH login user selected by platform generation. */
    user: string
    /** SSH port selected by platform generation. */
    port: number
  }
  /** Docker builder settings. */
  builder: Record<string, unknown>
  /** Worker host and Docker options. */
  servers: {
    /** Kamal role that runs the worker API. */
    web: {
      /** SSH hosts generated for this role. */
      hosts: string[]
      /** Generated Docker options for the role. */
      options: Record<string, unknown>
    }
  }
  /** Worker runtime environment. */
  env: {
    /** Non-secret container environment values. */
    clear: Record<string, string | number>
    /** Names of runtime secret bindings. */
    secret?: string[]
  }
  /** Minimum Kamal version from the generated settings. */
  minimum_version?: string
  /** Internal Framework image metadata. */
  'x-eaos-image'?: unknown
}

/** Host-owned settings passed to {@link renderWorkerKamalConfig}. */
export interface WorkerKamalOperations {
  /** SSH configuration and identity paths to apply to the generated SSH settings. */
  ssh?: {
    /** Override the generated SSH login user. */
    user?: string
    /** Override the generated SSH port. */
    port?: number
    /** SSH configuration file paths used by Kamal. */
    config?: string[]
    /** Identity file paths used by Kamal. */
    keys?: string[]
    /** Ask the SSH client to use only the configured identities. */
    keys_only?: boolean
  }
  /** Complete builder settings for this host when it supplies its own build context. */
  builder?: Record<string, unknown>
  /** Complete runtime environment when the host supplies its own bindings. */
  env?: GeneratedWorkerKamalConfig['env']
  /** Additional worker Docker options such as a site-specific memory limit. */
  serverOptions?: Record<string, string>
  /** Container volume bindings. */
  volumes?: string[]
  /** Maximum wait for the deployment startup in seconds. */
  deployTimeout?: number
  /** Explicit version requirement, or null to omit the generated requirement. */
  minimumVersion?: string | null
}

/**
 * Assemble deployable Kamal configuration from the generated worker definition.
 * @param generated - Framework output from `kamal-worker.yml`.
 * @param operations - Trusted host-specific operational settings.
 * @returns Kamal worker configuration with generated placement and operator bindings.
 * @remarks The caller supplies runtime secret references and decides how to resolve them. This function does not read files or deploy containers.
 * @example
 * import { renderWorkerKamalConfig } from '@alneas/eaos-cli/platform/worker-kamal'
 *
 * const configuration = renderWorkerKamalConfig({
 *   service: 'example-api',
 *   image: 'registry.example.com/example-api',
 *   registry: { server: 'registry.example.com', username: ['KAMAL_REGISTRY_USERNAME'], password: ['KAMAL_REGISTRY_PASSWORD'] },
 *   ssh: { user: 'ubuntu', port: 22 },
 *   builder: { arch: 'amd64' },
 *   servers: { web: { hosts: ['worker.example.com'], options: { memory: '256m' } } },
 *   env: { clear: { NODE_ENV: 'production' } },
 * }, { ssh: { config: ['.ssh/config'] } })
 * console.log(configuration.ssh)
 */
export function renderWorkerKamalConfig(
  generated: GeneratedWorkerKamalConfig,
  operations: WorkerKamalOperations = {},
) {
  const { 'x-eaos-image': _metadata, minimum_version, ...worker } = generated
  const minimum = operations.minimumVersion === undefined ? minimum_version : operations.minimumVersion
  return {
    ...worker,
    ...(minimum === undefined || minimum === null ? {} : { minimum_version: minimum }),
    ...(operations.deployTimeout === undefined ? {} : { deploy_timeout: operations.deployTimeout }),
    ...(operations.volumes === undefined ? {} : { volumes: operations.volumes }),
    ssh: { ...worker.ssh, ...operations.ssh },
    builder: operations.builder ?? worker.builder,
    servers: {
      ...worker.servers,
      web: {
        ...worker.servers.web,
        options: { ...worker.servers.web.options, ...operations.serverOptions },
      },
    },
    env: operations.env ?? worker.env,
  }
}
