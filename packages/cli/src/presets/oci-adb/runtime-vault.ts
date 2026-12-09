type RuntimeHost = 'edge' | 'worker' | 'arm'
type RuntimeBundle = 'edge' | 'backend' | 'agent'

/**
 * Select the default Vault bundles visible to each Platform role and add explicit exceptions.
 * @param workerOnly - True when the application API runs only on a separate worker.
 * @param additional - Optional bundled secrets independently authorized for a host role.
 * @returns A fresh role-to-bundle map. OCI resource IDs are supplied by the Platform.
 * @example
 * import { ociRuntimeVaultAccess } from '@alneas/eaos-cli/presets/oci-adb/runtime-vault'
 * const permissions = ociRuntimeVaultAccess(true)
 */
export function ociRuntimeVaultAccess(
  workerOnly: boolean,
  additional: Partial<Record<RuntimeHost, readonly RuntimeBundle[]>> = {},
): Record<RuntimeHost, RuntimeBundle[]> {
  for (const [role, bundles] of Object.entries(additional)) {
    if (!['edge', 'worker', 'arm'].includes(role) || !Array.isArray(bundles) ||
        !bundles.every(bundle => ['edge', 'backend', 'agent'].includes(bundle))) {
      throw Error('Invalid additional runtime Vault access')
    }
  }
  const edge: RuntimeBundle[] = workerOnly ? ['edge'] : ['edge', 'backend']
  return {
    edge: [...new Set([...edge, ...(additional.edge ?? [])])],
    worker: [...new Set<RuntimeBundle>(['backend', ...(additional.worker ?? [])])],
    arm: [...new Set<RuntimeBundle>(['agent', ...(additional.arm ?? [])])],
  }
}

/**
 * Read text or JSON in the CURRENT version of a Vault secret using a host-supplied OCI client.
 * @param region - OCI region to which secret references are restricted.
 * @param read - Client callback returning the secret bundle content. Authentication is host-owned.
 * @returns Readers that never include a secret value or reference in errors.
 * @throws If the region is invalid. Readers reject invalid references or missing and malformed content.
 * @example
 * import { createOciVaultReader } from '@alneas/eaos-cli/presets/oci-adb/runtime-vault'
 * export const bindVault = (read: Parameters<typeof createOciVaultReader>[1]) => createOciVaultReader('ap-tokyo-1', read)
 */
export function createOciVaultReader(
  region: string,
  read: (request: {
    /** Region-validated OCI secret OCID. */
    secretId: string
    /** Fetch the current active secret version. */
    stage: 'CURRENT'
  }) => Promise<unknown>,
) {
  if (!/^[a-z][a-z0-9-]*-[0-9]+$/.test(region)) throw Error('Invalid OCI Vault region')
  const reference = new RegExp('^ocid1\\.vaultsecret\\.oc[0-9]+\\.' + region + '\\.[a-z0-9]+(?:\\.[a-z0-9]+)*$')
  async function text(secretId: string) {
    if (!reference.test(secretId)) throw Error('Invalid OCI Vault reference for selected region')
    try {
      const bundle = await read({ secretId, stage: 'CURRENT' }) as { contentType?: unknown; content?: unknown }
      const encoded = bundle?.content
      if (bundle?.contentType !== 'BASE64' || typeof encoded !== 'string' || !encoded ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw Error()
      const bytes = Buffer.from(encoded, 'base64')
      if (bytes.toString('base64') !== encoded) throw Error()
      const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      if (!value.trim()) throw Error()
      return value
    } catch {
      throw Error('OCI Vault secret unavailable or invalid')
    }
  }
  return {
    text,
    async json(secretId: string): Promise<Record<string, unknown>> {
      const value = await text(secretId)
      try {
        const parsed: unknown = JSON.parse(value)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error()
        return parsed as Record<string, unknown>
      } catch {
        throw Error('OCI Vault secret must contain a JSON object')
      }
    },
  }
}

function requiredText(values: Record<string, unknown>, key: string) {
  const value = values[key]
  if (typeof value !== 'string' || !value.trim()) throw Error('Missing runtime Vault field: ' + key)
  return value
}

/**
 * Produce the standard secret file paths and modes used by edge identity and the ARM agent.
 * @param role - Edge or agent. Backend database credentials belong in runtime environment bindings.
 * @param values - Decoded role bundle.
 * @param options - TLS is enabled by default for edge. Kratos runtime configuration defaults to UID and GID 10000.
 * @returns The complete validated write plan, relative to the Platform runtime mount. No files are written.
 * @throws If required bundle fields are missing or invalid.
 * @example
 * import { renderOciRuntimeFiles } from '@alneas/eaos-cli/presets/oci-adb/runtime-vault'
 * const files = renderOciRuntimeFiles('edge', { postgresPassword: 'example', kratos: { dsn: 'postgres://kratos-db/kratos' } }, { tls: false })
 */
export function renderOciRuntimeFiles(
  role: 'edge' | 'agent',
  values: Record<string, unknown>,
  options: {
    /** Include edge TLS files; defaults to true. */
    tls?: boolean
    /** Numeric owner for the Kratos configuration file. */
    kratosOwner?: number
  } = {},
): {
  /** Relative location beneath the configured runtime directory. */
  path: string
  /** Full contents to write without echoing them to logs. */
  text: string
  /** POSIX permission bits for the file. */
  mode: number
  /** Optional numeric UID and GID applied by the host writer. */
  owner?: number
}[] {
  if (role === 'edge') {
    const kratos = values.kratos
    if (!kratos || typeof kratos !== 'object' || Array.isArray(kratos)) throw Error('Missing runtime Vault field: kratos')
    const owner = options.kratosOwner ?? 10_000
    if (!Number.isSafeInteger(owner) || owner < 0) throw Error('Invalid Kratos runtime file owner')
    return [
      { path: 'postgres-password', text: requiredText(values, 'postgresPassword'), mode: 0o600 },
      { path: 'kratos-runtime.yml', text: JSON.stringify(kratos), mode: 0o600, owner },
      ...(options.tls === false ? [] : [
        { path: 'tls/cert.pem', text: requiredText(values, 'tlsCert'), mode: 0o644 },
        { path: 'tls/key.pem', text: requiredText(values, 'tlsKey'), mode: 0o600 },
      ]),
    ]
  }
  if (role !== 'agent') throw Error('Invalid runtime Vault file role')
  const token = requiredText(values, 'token')
  if (/[\r\n\0]/.test(token)) throw Error('Agent runtime token must be a single line')
  return [
    { path: 'tls/tls.crt', text: requiredText(values, 'tlsCert'), mode: 0o644 },
    { path: 'tls/tls.key', text: requiredText(values, 'tlsKey'), mode: 0o600 },
    { path: 'runtime.env', text: 'EAOS_AGENT_RUNTIME_TOKEN=' + token + '\n', mode: 0o600 },
  ]
}
