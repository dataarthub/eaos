import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import {
  assertPrincipal,
  atomicHash,
  PluginError,
  type AtomicRepository,
  type PluginPrincipal,
} from '../plugin-data';

/**
 * Identifies a provider record within the authenticated tenant.
 * @see EncryptedCredentialStore
 */
export interface CredentialScope {
  /** Host resource identifier, up to 128 supported identifier characters. */
  scopeId: string;
  /** Host provider identifier, up to 128 supported identifier characters. */
  provider: string;
}

/**
 * Models fields replaced as one encrypted payload.
 * @see EncryptedCredentialStore.put
 */
export type CredentialValues = Record<string, string>;

/**
 * Reports credential status and revision without decrypting the payload.
 * @see EncryptedCredentialStore
 */
export interface CredentialSummary {
  /** Host resource identifier. */
  scopeId: string;
  /** Provider identifier. */
  provider: string;
  /** Whether an active encrypted record exists. */
  configured: boolean;
  /** Wrapping key identifier, or null for a tombstone. */
  keyId: string | null;
  /** Masked prefixes of the host-approved display fields. */
  maskedValues: Record<string, string>;
  /** ISO 8601 timestamp of the last write or clear. */
  updatedAt: string;
  /** Verified user identifier for the last write or clear. */
  updatedBy: string;
  /** Positive revision required for an optimistic replacement or clear. */
  revision: number;
}

/**
 * Wraps and unwraps per-record encryption keys using a host-managed key.
 * @see EncryptedCredentialStore
 */
export interface KeyWrapper {
  /** Identifier written with newly wrapped keys. */
  readonly keyId: string;
  /**
   * Wrap a data encryption key for persistent storage.
   * @param plaintextKey - Caller-owned 32-byte key. Copy it if needed before the promise settles.
   * @returns An opaque serialized wrapped key.
   * @example
   * import type { KeyWrapper } from "@alneas/eaos-server/credentials"
   * export async function wrap(wrapper: KeyWrapper, key: Uint8Array) { return wrapper.wrapKey(key) }
   */
  wrapKey(plaintextKey: Uint8Array): Promise<string>;
  /**
   * Recover a data encryption key from its wrapped representation.
   * @param wrappedKey - Opaque string returned by the host wrapper, including any version information it needs.
   * @returns The unwrapped 32-byte key.
   * @example
   * import type { KeyWrapper } from "@alneas/eaos-server/credentials"
   * export async function unwrap(wrapper: KeyWrapper, envelope: string) { return wrapper.unwrapKey(envelope) }
   */
  unwrapKey(wrappedKey: string): Promise<Uint8Array>;
}

/**
 * Describes a credential operation without including values or encryption material.
 * @see EncryptedCredentialStore
 */
export interface CredentialAuditEntry {
  /** Verified tenant identifier. */
  tenantId: string;
  /** Verified user identifier. */
  userId: string;
  /** Write, clear, or successful/failed decryption attempt reported by the store. */
  operation: 'write' | 'delete' | 'decrypt';
  /** Affected resource identifier. */
  scopeId: string;
  /** Affected provider identifier. */
  provider: string;
  /** ISO 8601 timestamp. */
  at: string;
  /** Whether the operation completed before the audit callback. */
  success: boolean;
}

/**
 * Binds credential storage to the host repository, key manager, and live authorization policy.
 * @see EncryptedCredentialStore
 */
export interface CredentialStoreOptions {
  /** Durable, tenant-isolating atomic repository provisioned by the host. */
  repository: AtomicRepository;
  /** Host key adapter. Use a managed key in production. */
  keyWrapper: KeyWrapper;
  /**
   * Check live access before the requested operation and filter listed summaries by provider.
   * @param principal - Verified request identity.
   * @param operation - Requested action, including runner-only decrypt.
   * @param scope - Resource/provider pair; listing uses a wildcard for the provider and for the resource when no filter is supplied.
   * @returns True only when the current principal may perform that action.
   * @example
   * import type { CredentialStoreOptions } from "@alneas/eaos-server/credentials"
   * export const denyAll: CredentialStoreOptions["authorize"] = async () => false
   */
  authorize(
    principal: PluginPrincipal,
    operation: 'list' | 'read_summary' | 'write' | 'delete' | 'decrypt',
    scope: CredentialScope,
  ): Promise<boolean>;
  /**
   * Persist write, clear and decrypt outcomes in the host audit trail.
   * @param entry - Redacted event with tenant, principal, scope and status.
   * @returns No value; an async callback settles when persistence finishes.
   * @throws A callback error can surface after a committed write.
   * @example
   * import type { CredentialAuditEntry, CredentialStoreOptions } from "@alneas/eaos-server/credentials"
   * export function auditWith(sink: (event: CredentialAuditEntry) => Promise<void>): CredentialStoreOptions["audit"] {
   *   return event => sink(event)
   * }
   */
  audit?(entry: CredentialAuditEntry): Promise<void> | void;
  /** Optional clock returning the current time. Defaults to the system clock. */
  now?: () => Date;
}

interface StoredCredentialEnvelope {
  version: 1;
  status: 'active' | 'deleted';
  scopeId: string;
  provider: string;
  keyId: string | null;
  wrappedKey: string | null;
  iv: string | null;
  tag: string | null;
  ciphertext: string | null;
  maskedValues: Record<string, string>;
  updatedAt: string;
  updatedBy: string;
}

const SCOPE_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const FIELD_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const RECORD_PREFIX = 'cred:';

function scopePrefix(scopeId: string): string {
  return `${RECORD_PREFIX}${atomicHash([scopeId]).slice(0, 24)}:`;
}

function recordId(scope: CredentialScope): string {
  return `${scopePrefix(scope.scopeId)}${atomicHash([scope.provider]).slice(0, 24)}`;
}

function assertScope(scope: CredentialScope): CredentialScope {
  if (
    !scope ||
    typeof scope.scopeId !== 'string' ||
    !SCOPE_KEY_PATTERN.test(scope.scopeId) ||
    typeof scope.provider !== 'string' ||
    !SCOPE_KEY_PATTERN.test(scope.provider)
  ) {
    throw new PluginError(400, 'Invalid credential scope');
  }
  return { scopeId: scope.scopeId, provider: scope.provider };
}

function assertValues(values: unknown): CredentialValues {
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    throw new PluginError(400, 'Credential values must be an object');
  }
  const entries = Object.entries(values as Record<string, unknown>);
  if (!entries.length || entries.length > 64) {
    throw new PluginError(400, 'Credential values count out of range');
  }
  let totalBytes = 0;
  const clean: CredentialValues = {};
  for (const [key, val] of entries) {
    if (!FIELD_KEY_PATTERN.test(key)) {
      throw new PluginError(400, 'Invalid credential field name');
    }
    if (typeof val !== 'string' || val.length > 16384) {
      throw new PluginError(400, 'Invalid credential field value');
    }
    totalBytes += Buffer.byteLength(val, 'utf8');
    if (totalBytes > 65536) {
      throw new PluginError(400, 'Credential payload too large');
    }
    clean[key] = val;
  }
  return clean;
}

function maskValue(value: string): string {
  if (!value) return '';
  if (value.length <= 2) return '*'.repeat(value.length);
  const visible = value.length >= 6 ? 2 : 1;
  return `${value.slice(0, visible)}***`;
}

function buildMaskedValues(
  values: CredentialValues,
  displayFields: readonly string[] = [],
): Record<string, string> {
  const allowed = new Set(displayFields);
  const masked: Record<string, string> = {};
  for (const key of Object.keys(values)) {
    if (allowed.has(key) && values[key].length > 0) {
      masked[key] = maskValue(values[key]);
    }
  }
  return masked;
}

function toAad(tenantId: string, scope: CredentialScope): Buffer {
  return Buffer.from(
    JSON.stringify([tenantId, scope.scopeId, scope.provider]),
    'utf8',
  );
}

function toSummary(
  envelope: StoredCredentialEnvelope,
  revision: number,
): CredentialSummary {
  return {
    scopeId: envelope.scopeId,
    provider: envelope.provider,
    configured: envelope.status === 'active',
    keyId: envelope.keyId,
    maskedValues: { ...envelope.maskedValues },
    updatedAt: envelope.updatedAt,
    updatedBy: envelope.updatedBy,
    revision,
  };
}

/**
 * Creates a symmetric AES-256-GCM key wrapper for local development and tests.
 * @param masterKey - Exactly 32 bytes, supplied directly or in base64.
 * @param keyId - Nonblank wrapping key ID of at most 128 characters. Defaults to local-dev-key.
 * @returns A local key wrapper for development and tests.
 * @throws Rejects invalid key length or key ID. Unwrapping can reject invalid or unauthenticated data.
 * @remarks Production hosts inject a managed key wrapper.
 * @example
 * import { randomBytes } from "node:crypto"
 * import { createLocalKeyWrapper } from "@alneas/eaos-server/credentials"
 * const testWrapper = createLocalKeyWrapper(randomBytes(32))
 */
export function createLocalKeyWrapper(
  masterKey: Uint8Array | string,
  keyId = 'local-dev-key',
): KeyWrapper {
  const key =
    typeof masterKey === 'string'
      ? Buffer.from(masterKey, 'base64')
      : Buffer.from(masterKey);
  if (key.length !== 32) {
    throw new Error('Local master key must be 32 bytes');
  }
  if (!keyId.trim() || keyId.length > 128) {
    throw new Error('Valid keyId required');
  }
  return {
    keyId,
    async wrapKey(plaintextKey: Uint8Array): Promise<string> {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([cipher.update(plaintextKey), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([iv, tag, enc]).toString('base64');
    },
    async unwrapKey(wrappedKey: string): Promise<Uint8Array> {
      const raw = Buffer.from(wrappedKey, 'base64');
      if (raw.length < 29) {
        throw new PluginError(500, 'Corrupted wrapped key');
      }
      const iv = raw.subarray(0, 12);
      const tag = raw.subarray(12, 28);
      const enc = raw.subarray(28);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(enc), decipher.final()]);
    },
  };
}

/**
 * Stores tenant-scoped AES-256-GCM envelopes and provides masked administration summaries.
 * @remarks The host supplies managed key wrapping, a tenant-isolating atomic repository,
 * live operation authorization, and audit persistence. A failed audit callback can surface
 * after a committed write. Read the current revision before deciding whether to retry.
 * @example
 * import { EncryptedCredentialStore, type CredentialStoreOptions } from "@alneas/eaos-server/credentials"
 * export function configureCredentials(host: CredentialStoreOptions) {
 *   return new EncryptedCredentialStore(host)
 * }
 */
export class EncryptedCredentialStore {
  private readonly now: () => Date;

  /**
   * Bind the encrypted store to trusted host capabilities.
   * @param options - Required repository, live authorization and wrapping adapter; optional audit callback and clock.
   * @throws Invalid or missing host capabilities.
   */
  constructor(private readonly options: CredentialStoreOptions) {
    if (
      !options?.repository?.run ||
      !options?.keyWrapper?.keyId ||
      typeof options.keyWrapper.wrapKey !== 'function' ||
      typeof options.keyWrapper.unwrapKey !== 'function' ||
      typeof options.authorize !== 'function'
    ) {
      throw new Error(
        'Credential store repository, keyWrapper and authorize required',
      );
    }
    this.now = options.now ?? (() => new Date());
  }

  private async admit(
    principal: PluginPrincipal,
    operation: 'list' | 'read_summary' | 'write' | 'delete' | 'decrypt',
    scope: CredentialScope,
  ): Promise<void> {
    const allowed = await this.options.authorize(
      structuredClone(principal),
      operation,
      structuredClone(scope),
    );
    if (allowed !== true) {
      throw new PluginError(403, 'Credential access denied');
    }
  }

  private async recordAudit(
    principal: PluginPrincipal,
    operation: 'write' | 'delete' | 'decrypt',
    scope: CredentialScope,
    success: boolean,
  ): Promise<void> {
    if (!this.options.audit) return;
    await this.options.audit({
      tenantId: principal.tenantId,
      userId: principal.userId,
      operation,
      scopeId: scope.scopeId,
      provider: scope.provider,
      at: this.now().toISOString(),
      success,
    });
  }

  /**
   * Replace the entire credential payload, encrypt it and return the new revision.
   * @param principal - Verified caller identity.
   * @param rawScope - Host resource and provider identifiers.
   * @param rawValues - One to 64 named string values, each up to 16,384 characters and together up to 65,536 UTF-8 bytes.
   * @param options - Optional revision comparison and trusted display field list. Omitted revision uses the latest revision read in the transaction.
   * @returns The new masked summary.
   * @throws Invalid input, denied authorization, a stale revision, or repository, wrapping and audit failures.
   * @example
   * import type { CredentialScope, EncryptedCredentialStore } from "@alneas/eaos-server/credentials"
   * import type { PluginPrincipal } from "@alneas/eaos-server/plugin-data"
   * export async function invoke(store: EncryptedCredentialStore, principal: PluginPrincipal, scope: CredentialScope, token: string, revision: number) { return store.put(principal, scope, { token }, { expectedRevision: revision }) }
   */
  async put(
    principal: PluginPrincipal,
    rawScope: CredentialScope,
    rawValues: CredentialValues,
    options: {
      /** Trusted non-secret summary fields. Defaults to an empty list. */
      displayFields?: readonly string[];
      /** Optional expected revision; supply 0 to require a new record. */
      expectedRevision?: number;
    } = {},
  ): Promise<CredentialSummary> {
    assertPrincipal(principal);
    const p = structuredClone(principal);
    const scope = assertScope(rawScope);
    const values = assertValues(rawValues);
    await this.admit(p, 'write', scope);

    const dek = randomBytes(32);
    let wrappedKey: string;
    let iv: Buffer;
    let ciphertext: Buffer;
    let tag: Buffer;
    try {
      iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', dek, iv);
      cipher.setAAD(toAad(p.tenantId, scope));
      ciphertext = Buffer.concat([
        cipher.update(JSON.stringify(values), 'utf8'),
        cipher.final(),
      ]);
      tag = cipher.getAuthTag();
      wrappedKey = await this.options.keyWrapper.wrapKey(new Uint8Array(dek));
    } finally {
      dek.fill(0);
    }

    const at = this.now().toISOString();
    const envelope: StoredCredentialEnvelope = {
      version: 1,
      status: 'active',
      scopeId: scope.scopeId,
      provider: scope.provider,
      keyId: this.options.keyWrapper.keyId,
      wrappedKey,
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
      maskedValues: buildMaskedValues(values, options.displayFields),
      updatedAt: at,
      updatedBy: p.userId,
    };

    const id = recordId(scope);
    try {
      const saved = await this.options.repository.run(p, async (tx) => {
        const existing = await tx.get<StoredCredentialEnvelope>(id);
        const expected =
          options.expectedRevision !== undefined
            ? options.expectedRevision
            : (existing?.revision ?? 0);
        return tx.put<StoredCredentialEnvelope>(id, envelope, expected);
      });
      await this.recordAudit(p, 'write', scope, true);
      return toSummary(saved.value, saved.revision);
    } catch (error) {
      await this.recordAudit(p, 'write', scope, false);
      throw error;
    }
  }

  /**
   * Read masked status for a resource and provider without decrypting the payload.
   * @param principal - Verified caller identity.
   * @param rawScope - Host resource and provider identifiers.
   * @returns The masked summary, including a tombstone if cleared, or null when no record exists.
   * @throws Invalid scope, denied authorization or a repository failure.
   * @example
   * import type { CredentialScope, EncryptedCredentialStore } from "@alneas/eaos-server/credentials"
   * import type { PluginPrincipal } from "@alneas/eaos-server/plugin-data"
   * export async function invoke(store: EncryptedCredentialStore, principal: PluginPrincipal, scope: CredentialScope) { return store.getSummary(principal, scope) }
   */
  async getSummary(
    principal: PluginPrincipal,
    rawScope: CredentialScope,
  ): Promise<CredentialSummary | null> {
    assertPrincipal(principal);
    const p = structuredClone(principal);
    const scope = assertScope(rawScope);
    await this.admit(p, 'read_summary', scope);
    const row = await this.options.repository.run(p, (tx) =>
      tx.get<StoredCredentialEnvelope>(recordId(scope)),
    );
    if (!row) return null;
    return toSummary(row.value, row.revision);
  }

  /**
   * List up to 100 authorized summaries without decrypting stored values.
   * @param principal - Verified caller identity.
   * @param scopeId - Optional resource filter. Omitting it requests a tenant-wide listing.
   * @returns Authorized summaries, possibly empty.
   * @throws An invalid scope, denied listing permission or a repository/authorization failure.
   * @example
   * import type { CredentialScope, EncryptedCredentialStore } from "@alneas/eaos-server/credentials"
   * import type { PluginPrincipal } from "@alneas/eaos-server/plugin-data"
   * export async function invoke(store: EncryptedCredentialStore, principal: PluginPrincipal, scope: CredentialScope) { return store.listSummaries(principal, scope.scopeId) }
   */
  async listSummaries(
    principal: PluginPrincipal,
    scopeId?: string,
  ): Promise<CredentialSummary[]> {
    assertPrincipal(principal);
    const p = structuredClone(principal);
    if (scopeId !== undefined && !SCOPE_KEY_PATTERN.test(scopeId)) {
      throw new PluginError(400, 'Invalid scopeId');
    }
    await this.admit(p, 'list', { scopeId: scopeId ?? '*', provider: '*' });
    const prefix = scopeId ? scopePrefix(scopeId) : RECORD_PREFIX;
    const rows = await this.options.repository.run(p, (tx) =>
      tx.list<StoredCredentialEnvelope>(prefix, '', 100),
    );
    const summaries: CredentialSummary[] = [];
    for (const row of rows) {
      const allowed = await this.options.authorize(
        structuredClone(p),
        'read_summary',
        {
          scopeId: row.value.scopeId,
          provider: row.value.provider,
        },
      );
      if (allowed === true) {
        summaries.push(toSummary(row.value, row.revision));
      }
    }
    return summaries;
  }

  /**
   * Clear ciphertext and wrapped keys while preserving a revisioned tombstone.
   * @param principal - Verified caller identity.
   * @param rawScope - Host resource and provider identifiers.
   * @param expectedRevision - Optional comparison revision. Defaults to the current revision read in the transaction.
   * @returns The cleared summary, or null when no active entry exists and the comparison permits it.
   * @throws Denied access, stale or incompatible revision, or repository and audit failures.
   * @example
   * import type { CredentialScope, EncryptedCredentialStore } from "@alneas/eaos-server/credentials"
   * import type { PluginPrincipal } from "@alneas/eaos-server/plugin-data"
   * export async function invoke(store: EncryptedCredentialStore, principal: PluginPrincipal, scope: CredentialScope, revision: number) { return store.delete(principal, scope, revision) }
   */
  async delete(
    principal: PluginPrincipal,
    rawScope: CredentialScope,
    expectedRevision?: number,
  ): Promise<CredentialSummary | null> {
    assertPrincipal(principal);
    const p = structuredClone(principal);
    const scope = assertScope(rawScope);
    await this.admit(p, 'delete', scope);
    const id = recordId(scope);
    try {
      const result = await this.options.repository.run(p, async (tx) => {
        const existing = await tx.get<StoredCredentialEnvelope>(id);
        if (!existing || existing.value.status === 'deleted') {
          if (expectedRevision !== undefined && expectedRevision > 0) {
            throw new PluginError(
              409,
              'Credential not found or already deleted',
            );
          }
          return null;
        }
        const expected = expectedRevision ?? existing.revision;
        const cleared: StoredCredentialEnvelope = {
          version: 1,
          status: 'deleted',
          scopeId: scope.scopeId,
          provider: scope.provider,
          keyId: null,
          wrappedKey: null,
          iv: null,
          tag: null,
          ciphertext: null,
          maskedValues: {},
          updatedAt: this.now().toISOString(),
          updatedBy: p.userId,
        };
        return tx.put<StoredCredentialEnvelope>(id, cleared, expected);
      });
      await this.recordAudit(p, 'delete', scope, true);
      return result ? toSummary(result.value, result.revision) : null;
    } catch (error) {
      await this.recordAudit(p, 'delete', scope, false);
      throw error;
    }
  }

  /**
   * Read plaintext in memory for a currently authorized runner.
   * @param principal - Verified runner identity.
   * @param rawScope - Host resource and provider identifiers.
   * @returns Decrypted values to keep within the runner.
   * @throws Denied access, absent or cleared credentials, invalid envelopes, or key, repository and audit failures.
   * @example
   * import type { CredentialScope, EncryptedCredentialStore } from "@alneas/eaos-server/credentials"
   * import type { PluginPrincipal } from "@alneas/eaos-server/plugin-data"
   * export async function invoke(store: EncryptedCredentialStore, principal: PluginPrincipal, scope: CredentialScope) { return store.decrypt(principal, scope) }
   */
  async decrypt(
    principal: PluginPrincipal,
    rawScope: CredentialScope,
  ): Promise<CredentialValues> {
    assertPrincipal(principal);
    const p = structuredClone(principal);
    const scope = assertScope(rawScope);
    await this.admit(p, 'decrypt', scope);

    const row = await this.options.repository.run(p, (tx) =>
      tx.get<StoredCredentialEnvelope>(recordId(scope)),
    );
    if (
      !row ||
      row.value.status !== 'active' ||
      !row.value.wrappedKey ||
      !row.value.iv ||
      !row.value.tag ||
      !row.value.ciphertext
    ) {
      await this.recordAudit(p, 'decrypt', scope, false);
      throw new PluginError(404, 'Credential not configured');
    }

    if (
      row.value.scopeId !== scope.scopeId ||
      row.value.provider !== scope.provider
    ) {
      await this.recordAudit(p, 'decrypt', scope, false);
      throw new PluginError(403, 'Credential scope mismatch');
    }

    let dek: Buffer | undefined;
    try {
      const unwrapped = await this.options.keyWrapper.unwrapKey(
        row.value.wrappedKey,
      );
      dek = Buffer.from(unwrapped);
      if (dek.length !== 32) {
        throw new PluginError(500, 'Invalid unwrapped credential key');
      }
      const decipher = createDecipheriv(
        'aes-256-gcm',
        dek,
        Buffer.from(row.value.iv, 'base64'),
      );
      decipher.setAAD(toAad(p.tenantId, scope));
      decipher.setAuthTag(Buffer.from(row.value.tag, 'base64'));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(row.value.ciphertext, 'base64')),
        decipher.final(),
      ]).toString('utf8');
      const parsed = assertValues(JSON.parse(plaintext));
      await this.recordAudit(p, 'decrypt', scope, true);
      return parsed;
    } catch (error) {
      await this.recordAudit(p, 'decrypt', scope, false);
      if (error instanceof PluginError) throw error;
      throw new PluginError(403, 'Credential decryption failed');
    } finally {
      dek?.fill(0);
    }
  }
}
