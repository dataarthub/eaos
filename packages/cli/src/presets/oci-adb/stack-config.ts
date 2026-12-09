import { defaultOciPulumiDirectory } from './project-paths'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import * as pulumi from '@pulumi/pulumi'
import * as oci from '@pulumi/oci'
import {
  createOciAutonomousDatabase,
  createOciBastion,
  createOciCompute,
  createOciNetworkLoadBalancer,
  createOciPrivateNetwork,
  createOciVault,
  createOciVaultKey,
  lookupOciAllServicesNetwork,
  ociComputeProfiles,
  selectOciAdbConnectionString,
} from './infra'
import { createOciWorkerApiIngressRule, type OciWorkerApiIngress } from './infra'

/**
 * Declarative non-secret configuration for a single OCI Compute instance in `infra.json`.
 * @see {@link OciAdbInfraJson} for the complete declarative stack configuration contract.
 */
export interface ComputeNodeJson {
  /** Reviewed OCI image OCID compatible with the selected shape. */
  imageId: string
  /** Optional OCI instance shape; omitted uses the role default (`amdMicro` for edge, `arm` for worker/ai). */
  shape?: string
  /** Optional shape resource allocation (`memoryInGbs`, `ocpus`, `vcpus`). */
  shapeConfig?: oci.core.InstanceArgs['shapeConfig']
  /** Optional boot volume size in GiB as an OCI string; omitted uses `50` (`90` for `ai`). */
  bootVolumeSizeInGbs?: string
  /** Whether to assign a public IP on the primary VNIC. */
  assignPublicIp?: boolean
  /** Optional Pulumi logical resource name overriding the default `${appName}-${role}`. */
  logicalName?: string
  /** Optional Pulumi deletion protection flag. */
  protect?: boolean
  /** Optional Pulumi `ignoreChanges` paths preserved during existing host adoption. */
  ignoreChanges?: string[]
}

/**
 * Declarative, strictly non-secret `infra.json` schema consumed by {@link createOciAdbStackFromConfig}.
 * @see {@link resolveOciAdbInfraJson} for validation, secret-key rejection and default resolution.
 */
export interface OciAdbInfraJson {
  /** Lowercase resource prefix (`^[a-z][a-z0-9-]{0,48}$`). */
  appName: string
  /** Host-selected OCI compartment OCID. */
  compartmentId: string
  /** Reviewed OCI availability domain for Compute resources. */
  availabilityDomain: string
  /** Explicit restricted IPv4 CIDR allowed for SSH ingress; `/0` is rejected. */
  sshCidr: string
  /** OCI Object Storage namespace; required when storage is enabled. */
  objectStorageNamespace?: string
  /** Two-subnet VCN configuration; omitted uses standard `10.0.0.0/16` defaults. */
  network?: {
    /** Optional VCN prefix overriding `appName`. */
    logicalName?: string
    /** Optional VCN CIDR block; defaults to `10.0.0.0/16`. */
    vcnCidr?: string
    /** Optional public subnet CIDR block; defaults to `10.0.0.0/24`. */
    publicSubnetCidr?: string
    /** Optional private subnet CIDR block; defaults to `10.0.1.0/24`. */
    privateSubnetCidr?: string
    /** Optional API binding for a separate worker. Requires both edge and worker compute. */
    workerApi?: OciWorkerApiIngress
    /** Optional Pulumi deletion protection flag. */
    protect?: boolean
  }
  /** Compute nodes; omitted or `false` nodes are skipped without creating resources. */
  compute?: {
    /** Edge instance configuration or `false` to skip. */
    edge?: ComputeNodeJson | false
    /** Worker instance configuration or `false` to skip. */
    worker?: ComputeNodeJson | false
    /** AI host instance configuration or `false` to skip. */
    ai?: ComputeNodeJson | false
  }
  /** Autonomous Database declaration; omitted or `false` skips database provisioning. */
  database?:
    | {
        /** Explicitly enable or disable database declaration; defaults to `true` when object is present. */
        enabled?: boolean
        /** Database name selected by the host. */
        name: string
        /** Supported Oracle database version; defaults to `26ai`. */
        version?: string
        /** Optional Pulumi logical resource name overriding `${appName}-db`. */
        logicalName?: string
        /** Optional Pulumi deletion protection flag; defaults to `true`. */
        protect?: boolean
        /** Optional Pulumi `ignoreChanges` paths. */
        ignoreChanges?: string[]
      }
    | false
  /** OCI Bastion declaration; omitted or `false` skips Bastion provisioning. */
  bastion?:
    | {
        /** Explicitly enable or disable Bastion declaration; defaults to `true` when object is present. */
        enabled?: boolean
        /** Optional Pulumi logical resource name overriding `${appName}-bastion`. */
        logicalName?: string
        /** Allowed client CIDR blocks; defaults to `[sshCidr]`. */
        clientCidrBlockAllowLists?: string[]
        /** Maximum session TTL in seconds; defaults to `10800`. */
        maxSessionTtlInSeconds?: number
        /** Optional Pulumi deletion protection flag; defaults to `false`. */
        protect?: boolean
      }
    | false
  /** OCI Network Load Balancer targeting `edge`; omitted or `false` skips NLB provisioning. */
  loadBalancer?:
    | {
        /** Explicitly enable or disable NLB declaration; defaults to `true` when object is present. */
        enabled?: boolean
        /** Optional Pulumi logical resource name overriding `${appName}-nlb`. */
        logicalName?: string
        /** Optional Pulumi deletion protection flag; defaults to `false`. */
        protect?: boolean
        /** TCP listener ports; defaults to `[80, 443]`. */
        ports?: number[]
      }
    | false
  /** OCI KMS Vault and Master Key declaration; enabled by default unless `false`. */
  vault?:
    | {
        /** Explicitly enable or disable Vault declaration; defaults to `true`. */
        enabled?: boolean
        /** Optional Vault logical resource name overriding `${appName}-vault`. */
        logicalName?: string
        /** Optional KMS Master Key logical resource name overriding `${appName}-key`. */
        keyLogicalName?: string
        /** Optional Pulumi deletion protection flag; defaults to `true`. */
        protect?: boolean
      }
    | false
  /** Private Object Storage bucket declaration; enabled when `objectStorageNamespace` is set unless `false`. */
  storage?:
    | {
        /** Explicitly enable or disable Object Storage bucket declaration; defaults to `true` when namespace is present. */
        enabled?: boolean
        /** Bucket name; defaults to `${appName}-objects`. */
        bucketName?: string
        /** Optional Pulumi logical resource name overriding `${appName}-objects`. */
        logicalName?: string
        /** Optional Pulumi deletion protection flag; defaults to `true`. */
        protect?: boolean
      }
    | false
}

/**
 * Resolved Compute node configuration with defaults applied.
 * @see {@link ResolvedOciAdbInfraJson} for the enclosing resolved stack configuration.
 */
export interface ResolvedComputeNode {
  /** Reviewed OCI image OCID. */
  imageId: string
  /** Resolved OCI instance shape. */
  shape: string
  /** Optional shape resource allocation. */
  shapeConfig?: oci.core.InstanceArgs['shapeConfig']
  /** Boot volume size in GiB as an OCI string. */
  bootVolumeSizeInGbs: string
  /** Whether a public IP is assigned to the VNIC. */
  assignPublicIp: boolean
  /** Pulumi logical resource name. */
  logicalName: string
  /** Pulumi deletion protection flag. */
  protect: boolean
  /** Pulumi `ignoreChanges` paths. */
  ignoreChanges: string[]
}

/**
 * Fully resolved, validated non-secret OCI stack plan derived from {@link OciAdbInfraJson}.
 * @see {@link resolveOciAdbInfraJson} for the canonical resolution function.
 */
export interface ResolvedOciAdbInfraJson {
  /** Lowercase resource prefix. */
  appName: string
  /** OCI compartment OCID. */
  compartmentId: string
  /** Reviewed OCI availability domain. */
  availabilityDomain: string
  /** Restricted IPv4 SSH CIDR. */
  sshCidr: string
  /** Optional OCI Object Storage namespace. */
  objectStorageNamespace?: string
  /** Resolved two-subnet VCN settings. */
  network: {
    /** VCN resource prefix. */
    logicalName: string
    /** VCN CIDR block. */
    vcnCidr: string
    /** Public subnet CIDR block. */
    publicSubnetCidr: string
    /** Private subnet CIDR block. */
    privateSubnetCidr: string
    /** Explicit edge-to-worker API binding, when selected. */
    workerApi?: OciWorkerApiIngress
    /** Pulumi deletion protection flag. */
    protect: boolean
  }
  /** Resolved Compute node settings by role. */
  compute: {
    /** Resolved edge node if enabled. */
    edge?: ResolvedComputeNode
    /** Resolved worker node if enabled. */
    worker?: ResolvedComputeNode
    /** Resolved AI node if enabled. */
    ai?: ResolvedComputeNode
  }
  /** Resolved Autonomous Database settings if enabled. */
  database?: {
    /** Database name. */
    name: string
    /** Oracle database version. */
    version: string
    /** Pulumi logical resource name. */
    logicalName: string
    /** Pulumi deletion protection flag. */
    protect: boolean
    /** Pulumi `ignoreChanges` paths. */
    ignoreChanges: string[]
  }
  /** Resolved Bastion settings if enabled. */
  bastion?: {
    /** Pulumi logical resource name. */
    logicalName: string
    /** Allowed client CIDR blocks. */
    clientCidrBlockAllowLists: string[]
    /** Maximum session TTL in seconds. */
    maxSessionTtlInSeconds: number
    /** Pulumi deletion protection flag. */
    protect: boolean
  }
  /** Resolved Network Load Balancer settings if enabled. */
  loadBalancer?: {
    /** Pulumi logical resource name. */
    logicalName: string
    /** Pulumi deletion protection flag. */
    protect: boolean
    /** Target TCP listener ports. */
    ports: number[]
  }
  /** Resolved KMS Vault settings if enabled. */
  vault?: {
    /** Vault Pulumi logical resource name. */
    logicalName: string
    /** KMS Master Key Pulumi logical resource name. */
    keyLogicalName: string
    /** Pulumi deletion protection flag. */
    protect: boolean
  }
  /** Resolved Object Storage bucket settings if enabled. */
  storage?: {
    /** Bucket name. */
    bucketName: string
    /** Pulumi logical resource name. */
    logicalName: string
    /** Pulumi deletion protection flag. */
    protect: boolean
  }
  /** Optional components explicitly skipped because they were omitted or disabled in `infra.json`. */
  skipped: string[]
}

/**
 * Sensitive runtime inputs supplied outside `infra.json` (explicitly or via `process.env`).
 * @see {@link createOciAdbStackFromConfig} for stack creation usage.
 */
export interface OciAdbStackSecrets {
  /** ADB `ADMIN` password; falls back to `process.env.EAOS_ADB_ADMIN_PASSWORD` when database is enabled. */
  adminPassword?: pulumi.Input<string>
  /** Authorized SSH public keys; falls back to `process.env.EAOS_SSH_AUTHORIZED_KEYS` when compute is enabled. */
  sshAuthorizedKeys?: pulumi.Input<string>
}

/**
 * Options accepted by {@link createOciAdbStackFromConfig}.
 * @see {@link createOciAdbStackFromConfig} for the canonical stack builder.
 */
export interface OciAdbStackOptions {
  /** Sensitive Inputs; defaults to `process.env` (`EAOS_ADB_ADMIN_PASSWORD`, `EAOS_SSH_AUTHORIZED_KEYS`). */
  secrets?: OciAdbStackSecrets
  /** Optional Pulumi resource options such as provider, parent, or custom timeouts. */
  resourceOptions?: pulumi.CustomResourceOptions
  /** Optional host hook to adjust resolved non-secret settings before resources are declared. */
  customize?: (resolved: ResolvedOciAdbInfraJson) => ResolvedOciAdbInfraJson
}

/**
 * Minimal subset of a `pulumi stack export` resource entry inspected by {@link planInfraJsonSyncFromState}.
 * @see {@link PulumiStackExport} for the enclosing stack export structure.
 */
export interface PulumiExportResource {
  /** Pulumi URN identifying resource type and logical name. */
  urn: string
  /** Pulumi resource type token. */
  type: string
  /** Optional recorded input properties from Pulumi state. */
  inputs?: Record<string, unknown>
  /** Optional recorded output properties from Pulumi state. */
  outputs?: Record<string, unknown>
}

/**
 * Minimal subset of `pulumi stack export` JSON inspected by {@link planInfraJsonSyncFromState}.
 * @see {@link planInfraJsonSyncFromState} for the drift sync planner.
 */
export interface PulumiStackExport {
  /** Stack deployment payload containing exported resources. */
  deployment?: {
    /** Exported Pulumi resource records. */
    resources?: PulumiExportResource[]
  }
}

/**
 * Single non-secret field difference detected between `infra.json` and exported OCI/Pulumi state.
 * @see {@link planInfraJsonSyncFromState} for the drift sync planner.
 */
export interface InfraJsonSyncChange {
  /** Dot-separated path inside `OciAdbInfraJson` (for example `compute.edge.shape`). */
  path: string
  /** Previous non-secret value in `infra.json`. */
  before: unknown
  /** Observed non-secret value from OCI/Pulumi state. */
  after: unknown
}

const FORBIDDEN_SECRET_KEYS = new Set(['adminpassword', 'password', 'secret', 'secretcontent', 'token', 'privatekey', 'sshauthorizedkeys'])

function assertNoSecretKeys(value: unknown, path = 'infra'): void {
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    value.forEach((item, idx) => assertNoSecretKeys(item, `${path}[${idx}]`))
    return
  }
  for (const [key, nested] of Object.entries(value)) {
    const lower = key.toLowerCase()
    if (FORBIDDEN_SECRET_KEYS.has(lower) || /(password|secret|private_?key|access_?token)$/.test(lower)) {
      throw new Error(`OCI infra.json must stay non-secret: remove "${path}.${key}" and supply secrets via env/BWS`)
    }
    assertNoSecretKeys(nested, `${path}.${key}`)
  }
}

function validateRestrictedCidr(sshCidr: string): void {
  const [address, prefix] = (sshCidr ?? '').split('/')
  const octets = address?.split('.') ?? []
  if (
    octets.length !== 4 ||
    octets.some(n => !/^\d{1,3}$/.test(n) || Number(n) > 255) ||
    !/^\d{1,2}$/.test(prefix ?? '') ||
    Number(prefix) < 1 ||
    Number(prefix) > 32
  ) {
    throw new Error('OCI preset: provide a restricted IPv4 SSH CIDR')
  }
}

function resolveComputeNode(
  appName: string,
  role: 'edge' | 'worker' | 'ai',
  raw: ComputeNodeJson | false | undefined,
): ResolvedComputeNode | undefined {
  if (!raw) return undefined
  if (!raw.imageId) throw new Error(`OCI infra.json: compute.${role}.imageId is required when ${role} is enabled`)
  const defaultProfile = role === 'edge' ? ociComputeProfiles.amdMicro : ociComputeProfiles.arm
  return {
    imageId: raw.imageId,
    shape: raw.shape ?? defaultProfile.shape,
    shapeConfig: raw.shapeConfig ?? defaultProfile.shapeConfig,
    bootVolumeSizeInGbs: raw.bootVolumeSizeInGbs ?? (role === 'ai' ? '90' : '50'),
    assignPublicIp: raw.assignPublicIp ?? role === 'edge',
    logicalName: raw.logicalName ?? `${appName}-${role}`,
    protect: raw.protect ?? false,
    ignoreChanges: raw.ignoreChanges ?? [],
  }
}

/**
 * Validate declarative `infra.json` input, reject any embedded secrets, apply defaults, and record skipped components.
 * @param raw - Declarative non-secret `infra.json` object.
 * @returns Fully resolved non-secret configuration with explicit `skipped` list.
 * @throws Rejects secret keys in JSON, invalid `appName`, invalid/open `sshCidr`, or missing required identifiers for enabled sections.
 * @remarks Pure and offline; performs no Pulumi resource registration or network calls.
 * @example
 * import { resolveOciAdbInfraJson } from '@alneas/eaos-cli/presets/oci-adb'
 * const resolved = resolveOciAdbInfraJson({ appName: 'example', compartmentId: 'example-compartment-id', availabilityDomain: 'AD-1', sshCidr: '203.0.113.10/32', compute: { edge: { imageId: 'example-image-id' } } })
 */
export function resolveOciAdbInfraJson(raw: OciAdbInfraJson): ResolvedOciAdbInfraJson {
  assertNoSecretKeys(raw)
  if (!/^[a-z][a-z0-9-]{0,48}$/.test(raw.appName)) throw new Error('OCI preset: invalid resource prefix')
  if (!raw.compartmentId?.trim()) throw new Error('OCI infra.json: compartmentId is required')
  if (!raw.availabilityDomain?.trim()) throw new Error('OCI infra.json: availabilityDomain is required')
  validateRestrictedCidr(raw.sshCidr)

  const skipped: string[] = []
  const edge = resolveComputeNode(raw.appName, 'edge', raw.compute?.edge)
  const worker = resolveComputeNode(raw.appName, 'worker', raw.compute?.worker)
  const ai = resolveComputeNode(raw.appName, 'ai', raw.compute?.ai)
  const workerApi = raw.network?.workerApi
  if (workerApi !== undefined) {
    if (!edge || !worker) throw new Error('OCI worker API: configure both edge and worker compute')
    createOciWorkerApiIngressRule(workerApi)
  }
  if (!edge) skipped.push('compute.edge')
  if (!worker) skipped.push('compute.worker')
  if (!ai) skipped.push('compute.ai')

  let database: ResolvedOciAdbInfraJson['database']
  if (raw.database && raw.database.enabled !== false) {
    if (!raw.database.name?.trim()) throw new Error('OCI infra.json: database.name is required when database is enabled')
    database = {
      name: raw.database.name,
      version: raw.database.version ?? '26ai',
      logicalName: raw.database.logicalName ?? `${raw.appName}-db`,
      protect: raw.database.protect ?? true,
      ignoreChanges: raw.database.ignoreChanges ?? [],
    }
  } else {
    skipped.push('database')
  }

  let bastion: ResolvedOciAdbInfraJson['bastion']
  if (raw.bastion && raw.bastion.enabled !== false) {
    bastion = {
      logicalName: raw.bastion.logicalName ?? `${raw.appName}-bastion`,
      clientCidrBlockAllowLists: raw.bastion.clientCidrBlockAllowLists?.length
        ? raw.bastion.clientCidrBlockAllowLists
        : [raw.sshCidr],
      maxSessionTtlInSeconds: raw.bastion.maxSessionTtlInSeconds ?? 10800,
      protect: raw.bastion.protect ?? false,
    }
  } else {
    skipped.push('bastion')
  }

  let loadBalancer: ResolvedOciAdbInfraJson['loadBalancer']
  if (raw.loadBalancer && raw.loadBalancer.enabled !== false && edge) {
    loadBalancer = {
      logicalName: raw.loadBalancer.logicalName ?? `${raw.appName}-nlb`,
      protect: raw.loadBalancer.protect ?? false,
      ports: raw.loadBalancer.ports?.length ? raw.loadBalancer.ports : [80, 443],
    }
  } else {
    skipped.push('loadBalancer')
  }

  let vault: ResolvedOciAdbInfraJson['vault']
  if (raw.vault !== false && raw.vault?.enabled !== false) {
    vault = {
      logicalName: raw.vault?.logicalName ?? `${raw.appName}-vault`,
      keyLogicalName: raw.vault?.keyLogicalName ?? `${raw.appName}-key`,
      protect: raw.vault?.protect ?? true,
    }
  } else {
    skipped.push('vault')
  }

  let storage: ResolvedOciAdbInfraJson['storage']
  if (raw.storage !== false && raw.storage?.enabled !== false && raw.objectStorageNamespace?.trim()) {
    storage = {
      bucketName: raw.storage?.bucketName ?? `${raw.appName}-objects`,
      logicalName: raw.storage?.logicalName ?? `${raw.appName}-objects`,
      protect: raw.storage?.protect ?? true,
    }
  } else {
    skipped.push('storage')
  }

  return {
    appName: raw.appName,
    compartmentId: raw.compartmentId,
    availabilityDomain: raw.availabilityDomain,
    sshCidr: raw.sshCidr,
    objectStorageNamespace: raw.objectStorageNamespace,
    network: {
      logicalName: raw.network?.logicalName ?? raw.appName,
      vcnCidr: raw.network?.vcnCidr ?? '10.0.0.0/16',
      publicSubnetCidr: raw.network?.publicSubnetCidr ?? '10.0.0.0/24',
      privateSubnetCidr: raw.network?.privateSubnetCidr ?? '10.0.1.0/24',
      protect: raw.network?.protect ?? false,
      ...(workerApi && { workerApi }),
    },
    compute: { edge, worker, ai },
    database,
    bastion,
    loadBalancer,
    vault,
    storage,
    skipped,
  }
}

function resolveSecretInput(explicit: pulumi.Input<string> | undefined, envKey: string, label: string): pulumi.Output<string> {
  if (explicit !== undefined) return pulumi.secret(explicit)
  const fromEnv = process.env[envKey]?.trim()
  if (!fromEnv) {
    throw new Error(`Missing required secret "${label}" (pass options.secrets or set ${envKey} via BWS/env)`)
  }
  return pulumi.secret(fromEnv)
}

/**
 * Declare OCI resources driven by declarative `infra.json`, skipping omitted optional components and injecting secrets via Pulumi secret Inputs.
 * @param raw - Declarative non-secret `infra.json` object.
 * @param options - Optional secret inputs (`secrets`), Pulumi `resourceOptions`, and `customize` hook.
 * @returns Declared OCI resources (with skipped entries as `undefined`), `skipped` component names, and non-secret `bindings`.
 * @throws Rejects invalid `infra.json`, embedded secrets, or missing required secrets for enabled compute/database components.
 * @remarks Registers real Pulumi resources when invoked. Omitted optional sections (`worker`, `ai`, `database`, `bastion`, `loadBalancer`) create zero resources. Importing this module alone creates no resources.
 * @example
 * import { createOciAdbStackFromConfig } from '@alneas/eaos-cli/presets/oci-adb'
 * export function buildStack(infra: Parameters<typeof createOciAdbStackFromConfig>[0]) { return createOciAdbStackFromConfig(infra) }
 */
export function createOciAdbStackFromConfig(raw: OciAdbInfraJson, options: OciAdbStackOptions = {}) {
  let resolved = resolveOciAdbInfraJson(raw)
  if (options.customize) resolved = options.customize(resolved)

  const baseOpts = options.resourceOptions
  const network = createOciPrivateNetwork(
    resolved.network.logicalName,
    {
      compartmentId: resolved.compartmentId,
      cidrBlock: resolved.network.vcnCidr,
      publicSubnetCidrBlock: resolved.network.publicSubnetCidr,
      privateSubnetCidrBlock: resolved.network.privateSubnetCidr,
      serviceNetwork: lookupOciAllServicesNetwork(baseOpts),
      publicIngress: [
        ...[80, 443].map(port => ({ protocol: '6', source: '0.0.0.0/0', sourceType: 'CIDR_BLOCK', tcpOptions: { min: port, max: port } })),
        { protocol: '6', source: resolved.sshCidr, sourceType: 'CIDR_BLOCK', tcpOptions: { min: 22, max: 22 } },
        ...[4433, 4434].map(port => ({ protocol: '6', source: resolved.network.privateSubnetCidr, sourceType: 'CIDR_BLOCK', tcpOptions: { min: port, max: port } })),
      ],
      privateIngress: [{ protocol: '6', source: resolved.network.publicSubnetCidr, sourceType: 'CIDR_BLOCK', tcpOptions: { min: 22, max: 22 } }],
      workerApi: resolved.network.workerApi,
    },
    resolved.network.protect ? { ...baseOpts, protect: true } : baseOpts,
  )

  const hasCompute = Boolean(resolved.compute.edge || resolved.compute.worker || resolved.compute.ai)
  const sshAuthorizedKeys = hasCompute
    ? resolveSecretInput(options.secrets?.sshAuthorizedKeys, 'EAOS_SSH_AUTHORIZED_KEYS', 'sshAuthorizedKeys')
    : undefined

  const declareNode = (node: ResolvedComputeNode | undefined) => {
    if (!node) return undefined
    const subnetId = node.assignPublicIp ? network.publicSubnet.id : network.privateSubnet.id
    return createOciCompute(
      node.logicalName,
      {
        compartmentId: resolved.compartmentId,
        availabilityDomain: resolved.availabilityDomain,
        subnetId,
        imageId: node.imageId,
        shape: node.shape,
        shapeConfig: node.shapeConfig,
        bootVolumeSizeInGbs: node.bootVolumeSizeInGbs,
        sshAuthorizedKeys,
        instance: {
          createVnicDetails: {
            subnetId,
            assignPublicIp: node.assignPublicIp ? 'true' : 'false',
          },
        },
      },
      {
        ...baseOpts,
        ...(node.protect ? { protect: true } : {}),
        ...(node.ignoreChanges.length ? { ignoreChanges: node.ignoreChanges } : {}),
      },
    )
  }

  const edge = declareNode(resolved.compute.edge)
  const worker = declareNode(resolved.compute.worker)
  const ai = declareNode(resolved.compute.ai)

  const bastion = resolved.bastion
    ? createOciBastion(
        resolved.bastion.logicalName,
        {
          compartmentId: resolved.compartmentId,
          targetSubnetId: network.privateSubnet.id,
          clientCidrBlockAllowLists: resolved.bastion.clientCidrBlockAllowLists,
          maxSessionTtlInSeconds: resolved.bastion.maxSessionTtlInSeconds,
        },
        resolved.bastion.protect ? { ...baseOpts, protect: true } : baseOpts,
      )
    : undefined

  const loadBalancer =
    resolved.loadBalancer && edge
      ? createOciNetworkLoadBalancer(
          resolved.loadBalancer.logicalName,
          {
            compartmentId: resolved.compartmentId,
            subnetId: network.publicSubnet.id,
            targetId: edge.id,
            loadBalancer: {
              name: resolved.loadBalancer.logicalName,
              options: resolved.loadBalancer.protect ? { protect: true } : undefined,
            },
            listeners: resolved.loadBalancer.ports.map(port => ({
              key: port === 80 ? 'http' : port === 443 ? 'https' : `port-${port}`,
              port,
            })),
          },
          baseOpts,
        )
      : undefined

  const database = resolved.database
    ? createOciAutonomousDatabase(
        resolved.database.logicalName,
        {
          compartmentId: resolved.compartmentId,
          dbName: resolved.database.name,
          dbVersion: resolved.database.version,
          adminPassword: resolveSecretInput(options.secrets?.adminPassword, 'EAOS_ADB_ADMIN_PASSWORD', 'adminPassword'),
          whitelistedIps: [network.vcn.id],
        },
        {
          ...baseOpts,
          protect: resolved.database.protect,
          ...(resolved.database.ignoreChanges.length ? { ignoreChanges: resolved.database.ignoreChanges } : {}),
        },
      )
    : undefined

  const vault = resolved.vault
    ? createOciVault(
        resolved.vault.logicalName,
        { compartmentId: resolved.compartmentId },
        { ...baseOpts, protect: resolved.vault.protect },
      )
    : undefined

  const key =
    resolved.vault && vault
      ? createOciVaultKey(
          resolved.vault.keyLogicalName,
          { compartmentId: resolved.compartmentId, managementEndpoint: vault.managementEndpoint },
          { ...baseOpts, protect: resolved.vault.protect },
        )
      : undefined

  const bucket =
    resolved.storage && resolved.objectStorageNamespace
      ? new oci.objectstorage.Bucket(
          resolved.storage.logicalName,
          {
            compartmentId: resolved.compartmentId,
            namespace: resolved.objectStorageNamespace,
            name: resolved.storage.bucketName,
            accessType: 'NoPublicAccess',
            versioning: 'Enabled',
            storageTier: 'Standard',
          },
          { ...baseOpts, protect: resolved.storage.protect },
        )
      : undefined

  return {
    network,
    edge,
    worker,
    ai,
    bastion,
    loadBalancer,
    database,
    vault,
    key,
    bucket,
    skipped: resolved.skipped,
    bindings: {
      ...(edge ? { edgeHost: edge.publicIp, edgePrivateAddress: edge.privateIp } : {}),
      ...(worker ? { workerPrivateAddress: worker.privateIp } : {}),
      ...(ai ? { aiPrivateAddress: ai.privateIp } : {}),
      ...(bastion ? { bastionId: bastion.id } : {}),
      ...(loadBalancer ? { loadBalancerId: loadBalancer.loadBalancer.id } : {}),
      ...(database ? { databaseId: database.id, databaseConnection: pulumi.secret(selectOciAdbConnectionString(database)) } : {}),
      ...(vault ? { vaultId: vault.id } : {}),
      ...(key ? { keyId: key.id } : {}),
      ...(bucket ? { bucket: bucket.name, namespace: bucket.namespace } : {}),
    },
  }
}

function logicalNameFromUrn(urn: string): string {
  const idx = urn.lastIndexOf('::')
  return idx >= 0 ? urn.slice(idx + 2) : urn
}

function readStateField(res: PulumiExportResource, field: string): unknown {
  return res.outputs?.[field] ?? res.inputs?.[field]
}

function equalJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * Diff plan returned by {@link planInfraJsonSyncFromState}.
 * @see {@link planInfraJsonSyncFromState} for usage and non-secret guarantees.
 */
export interface PlanInfraJsonSyncResult {
  /** Detected non-secret differences between `infra.json` and exported Pulumi state. */
  changes: InfraJsonSyncChange[]
  /** Next `infra.json` object with non-secret drift applied (current object is never mutated). */
  next: OciAdbInfraJson
}

/**
 * Plan non-secret `infra.json` updates from an exported Pulumi state (`pulumi stack export` after `pulumi refresh`) so direct OCI Console/CLI changes can be reflected back into `infra.json`.
 * @param current - Current declarative `infra.json` object (never mutated).
 * @param exportedState - Parsed `pulumi stack export` payload.
 * @returns List of non-secret field differences (`changes`) and the updated `next` `OciAdbInfraJson`.
 * @throws Rejects invalid `current` configuration via {@link resolveOciAdbInfraJson}.
 * @remarks Pure and offline; never reads or copies secrets (`adminPassword`, `metadata`, `ssh_authorized_keys`, `secretContent`).
 * @example
 * import { planInfraJsonSyncFromState } from '@alneas/eaos-cli/presets/oci-adb'
 * const sync = planInfraJsonSyncFromState(currentInfraJson, exportedStackJson)
 */
export function planInfraJsonSyncFromState(
  current: OciAdbInfraJson,
  exportedState: PulumiStackExport,
): PlanInfraJsonSyncResult {
  const resolved = resolveOciAdbInfraJson(current)
  const next: OciAdbInfraJson = structuredClone(current)
  const changes: InfraJsonSyncChange[] = []
  const resources = exportedState.deployment?.resources ?? []

  const findResource = (type: string, logicalName: string): PulumiExportResource | undefined =>
    resources.find(r => r.type === type && logicalNameFromUrn(r.urn) === logicalName)

  const vcn = findResource('oci:Core/vcn:Vcn', `${resolved.network.logicalName}-vcn`)
  const observedVcnCidr = vcn ? readStateField(vcn, 'cidrBlock') : undefined
  if (typeof observedVcnCidr === 'string' && observedVcnCidr !== resolved.network.vcnCidr) {
    changes.push({ path: 'network.vcnCidr', before: current.network?.vcnCidr ?? resolved.network.vcnCidr, after: observedVcnCidr })
    next.network = { ...(next.network ?? {}), vcnCidr: observedVcnCidr }
  }

  for (const role of ['edge', 'worker', 'ai'] as const) {
    const node = resolved.compute[role]
    if (!node) continue
    const inst = findResource('oci:Core/instance:Instance', node.logicalName)
    if (!inst) continue

    const targetNode: ComputeNodeJson = { ...((next.compute?.[role] && typeof next.compute[role] === 'object' ? next.compute[role] : { imageId: node.imageId }) as ComputeNodeJson) }
    const observedShape = readStateField(inst, 'shape')
    if (typeof observedShape === 'string' && observedShape !== node.shape) {
      changes.push({ path: `compute.${role}.shape`, before: node.shape, after: observedShape })
      targetNode.shape = observedShape
    }

    const observedShapeConfig = readStateField(inst, 'shapeConfig') as Record<string, unknown> | undefined
    if (observedShapeConfig && typeof observedShapeConfig === 'object') {
      const normalizedObserved = {
        ...(typeof observedShapeConfig.memoryInGbs === 'number' ? { memoryInGbs: observedShapeConfig.memoryInGbs } : {}),
        ...(typeof observedShapeConfig.ocpus === 'number' ? { ocpus: observedShapeConfig.ocpus } : {}),
        ...(typeof observedShapeConfig.vcpus === 'number' ? { vcpus: observedShapeConfig.vcpus } : {}),
      }
      if (Object.keys(normalizedObserved).length && !equalJson(normalizedObserved, node.shapeConfig ?? {})) {
        changes.push({ path: `compute.${role}.shapeConfig`, before: node.shapeConfig, after: normalizedObserved })
        targetNode.shapeConfig = normalizedObserved
      }
    }

    const observedSource = readStateField(inst, 'sourceDetails') as Record<string, unknown> | undefined
    if (observedSource && typeof observedSource === 'object') {
      if (typeof observedSource.sourceId === 'string' && observedSource.sourceId !== node.imageId) {
        changes.push({ path: `compute.${role}.imageId`, before: node.imageId, after: observedSource.sourceId })
        targetNode.imageId = observedSource.sourceId
      }
      if (typeof observedSource.bootVolumeSizeInGbs === 'string' && observedSource.bootVolumeSizeInGbs !== node.bootVolumeSizeInGbs) {
        changes.push({ path: `compute.${role}.bootVolumeSizeInGbs`, before: node.bootVolumeSizeInGbs, after: observedSource.bootVolumeSizeInGbs })
        targetNode.bootVolumeSizeInGbs = observedSource.bootVolumeSizeInGbs
      }
    }

    next.compute = { ...(next.compute ?? {}), [role]: targetNode }
  }

  if (resolved.database) {
    const db = findResource('oci:Database/autonomousDatabase:AutonomousDatabase', resolved.database.logicalName)
    if (db) {
      const targetDb = { ...(typeof next.database === 'object' && next.database ? next.database : { name: resolved.database.name }) }
      const observedName = readStateField(db, 'dbName')
      if (typeof observedName === 'string' && observedName !== resolved.database.name) {
        changes.push({ path: 'database.name', before: resolved.database.name, after: observedName })
        targetDb.name = observedName
      }
      const observedVersion = readStateField(db, 'dbVersion')
      if (typeof observedVersion === 'string' && observedVersion !== resolved.database.version) {
        changes.push({ path: 'database.version', before: resolved.database.version, after: observedVersion })
        targetDb.version = observedVersion
      }
      next.database = targetDb
    }
  }

  if (resolved.bastion) {
    const bast = findResource('oci:Bastion/bastion:Bastion', resolved.bastion.logicalName)
    if (bast) {
      const targetBast = { ...(typeof next.bastion === 'object' && next.bastion ? next.bastion : {}) }
      const observedCidrs = readStateField(bast, 'clientCidrBlockAllowLists')
      if (Array.isArray(observedCidrs) && !equalJson(observedCidrs, resolved.bastion.clientCidrBlockAllowLists)) {
        changes.push({
          path: 'bastion.clientCidrBlockAllowLists',
          before: resolved.bastion.clientCidrBlockAllowLists,
          after: observedCidrs,
        })
        targetBast.clientCidrBlockAllowLists = observedCidrs as string[]
      }
      const observedTtl = readStateField(bast, 'maxSessionTtlInSeconds')
      if (typeof observedTtl === 'number' && observedTtl !== resolved.bastion.maxSessionTtlInSeconds) {
        changes.push({
          path: 'bastion.maxSessionTtlInSeconds',
          before: resolved.bastion.maxSessionTtlInSeconds,
          after: observedTtl,
        })
        targetBast.maxSessionTtlInSeconds = observedTtl
      }
      next.bastion = targetBast
    }
  }

  return { changes, next }
}

/**
 * Options for synchronizing non-secret OCI drift from Pulumi state into `infra.json`.
 * @see {@link syncInfraJsonFromState} for usage and safety guarantees.
 */
export interface SyncInfraJsonOptions {
  /** Path to `infra.json` relative to `cwd` or absolute; defaults to `infra/pulumi/infra.json`. */
  infraPath?: string
  /** Optional path to an exported Pulumi state JSON file (`pulumi stack export`) for offline diffing. */
  statePath?: string
  /** Pulumi working directory used when invoking `pulumi`; defaults to `infra/pulumi`. */
  pulumiDir?: string
  /** Explicit Pulumi stack name passed via `--stack`. */
  stack?: string
  /** Run `pulumi refresh --yes` before exporting state; defaults to `false`. */
  refresh?: boolean
  /** Write updated non-secret fields to `infra.json` when diffs are found; defaults to `false` (dry-run). */
  apply?: boolean
}

/**
 * Summary returned by {@link syncInfraJsonFromState}.
 * @see {@link syncInfraJsonFromState} for execution details.
 */
export interface SyncInfraJsonResult {
  /** Resolved filesystem path of the target `infra.json`. */
  infraPath: string
  /** True only when `apply` was requested and `infra.json` was written with updates. */
  applied: boolean
  /** Number of non-secret field updates detected. */
  changeCount: number
  /** Detailed list of non-secret field differences. */
  changes: InfraJsonSyncChange[]
}

/**
 * Reflect direct OCI Console/CLI changes from Pulumi state into `infra.json` without touching secrets.
 * @param cwd - Base project directory for resolving relative paths.
 * @param options - Source state/Pulumi options plus `refresh` and `apply` controls (dry-run by default).
 * @returns The detected non-secret changes and whether `infra.json` was updated.
 * @throws Missing/invalid `infra.json`, failed `pulumi` invocation, or invalid exported state JSON throws.
 * @remarks Read-only by default (`apply=false`, `refresh=false`). Never reads or writes secrets (`adminPassword`, `metadata`, `ssh_authorized_keys`, `secretContent`).
 * @example
 * import { syncInfraJsonFromState } from '@alneas/eaos-cli/presets/oci-adb'
 * const summary = await syncInfraJsonFromState(process.cwd(), { statePath: 'state-export.json' })
 */
export async function syncInfraJsonFromState(
  cwd: string,
  options: SyncInfraJsonOptions = {},
): Promise<SyncInfraJsonResult> {
  const infraPath = resolve(cwd, options.infraPath ?? `${defaultOciPulumiDirectory}/infra.json`)
  const current = JSON.parse(await readFile(infraPath, 'utf8')) as OciAdbInfraJson

  let exportedState: PulumiStackExport
  if (options.statePath) {
    exportedState = JSON.parse(await readFile(resolve(cwd, options.statePath), 'utf8')) as PulumiStackExport
  } else {
    const pulumiCwd = resolve(cwd, options.pulumiDir ?? defaultOciPulumiDirectory)
    const stackArgs = options.stack ? ['--stack', options.stack] : []
    if (options.refresh) {
      execFileSync('pulumi', ['refresh', '--yes', ...stackArgs], { cwd: pulumiCwd, stdio: 'inherit' })
    }
    const rawState = execFileSync('pulumi', ['stack', 'export', ...stackArgs], {
      cwd: pulumiCwd,
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
    })
    exportedState = JSON.parse(rawState) as PulumiStackExport
  }

  const { changes, next } = planInfraJsonSyncFromState(current, exportedState)
  const applied = Boolean(options.apply && changes.length > 0)
  if (applied) {
    await writeFile(infraPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  }

  return {
    infraPath,
    applied,
    changeCount: changes.length,
    changes,
  }
}
