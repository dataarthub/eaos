import { Database } from 'bun:sqlite';
import { randomBytes } from 'node:crypto';
import { expect, test } from 'bun:test';
import {
  createAtomicRepository,
  createSqliteAtomicDriver,
} from '../plugin-data';
import { createCredentialRouter } from './http';
import {
  createLocalKeyWrapper,
  EncryptedCredentialStore,
  type CredentialAuditEntry,
} from './index';

function setupStore(options?: {
  allow?: (op: string, scope: { scopeId: string; provider: string }) => boolean;
  audit?: CredentialAuditEntry[];
}) {
  const db = new Database(':memory:');
  db.exec(
    'CREATE TABLE creds (tenant_id TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision > 0), payload TEXT NOT NULL, PRIMARY KEY(tenant_id, id))',
  );
  const repository = createAtomicRepository(
    'creds',
    createSqliteAtomicDriver(db),
  );
  const keyWrapper = createLocalKeyWrapper(randomBytes(32), 'test-kms-v1');
  const store = new EncryptedCredentialStore({
    repository,
    keyWrapper,
    authorize: async (_p, op, scope) =>
      options?.allow ? options.allow(op, scope) : true,
    audit: (entry) => {
      options?.audit?.push(entry);
    },
  });
  return { db, repository, store };
}

const principal = {
  tenantId: 'tenant-a',
  userId: 'u-admin',
  roles: ['tenant_admin'],
};

test('encrypts credentials with masked summaries, CAS rotation, soft-delete and audit trail', async () => {
  const audit: CredentialAuditEntry[] = [];
  const { db, store } = setupStore({ audit });
  try {
    const scope = { scopeId: 'scope-a', provider: 'provider-a' };
    const created = await store.put(
      principal,
      scope,
      {
        contractCode: 'C12345',
        loginId: 'admin01',
        password: 'super-secret-password',
      },
      { displayFields: ['contractCode', 'loginId'] },
    );
    expect(created.configured).toBe(true);
    expect(created.revision).toBe(1);
    expect(created.keyId).toBe('test-kms-v1');
    expect(created.maskedValues).toEqual({
      contractCode: 'C1***',
      loginId: 'ad***',
    });
    expect(JSON.stringify(created)).not.toContain('super-secret-password');

    const list = await store.listSummaries(principal, 'scope-a');
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain('super-secret-password');

    const decrypted = await store.decrypt(principal, scope);
    expect(decrypted).toEqual({
      contractCode: 'C12345',
      loginId: 'admin01',
      password: 'super-secret-password',
    });

    // CAS mismatch fails
    await expect(
      store.put(
        principal,
        scope,
        { loginId: 'admin02', password: 'pw2' },
        { expectedRevision: 0 },
      ),
    ).rejects.toThrow();

    // CAS update succeeds
    const updated = await store.put(
      principal,
      scope,
      { contractCode: 'C12345', loginId: 'admin02', password: 'pw2' },
      { displayFields: ['loginId'], expectedRevision: 1 },
    );
    expect(updated.revision).toBe(2);
    expect(updated.maskedValues).toEqual({ loginId: 'ad***' });
    expect((await store.decrypt(principal, scope)).password).toBe('pw2');

    // Soft-delete clears secrets
    const deleted = await store.delete(principal, scope, 2);
    expect(deleted?.configured).toBe(false);
    expect(deleted?.revision).toBe(3);
    await expect(store.decrypt(principal, scope)).rejects.toThrow(
      'not configured',
    );
    expect(audit.map((a) => `${a.operation}:${a.success}`)).toEqual([
      'write:true',
      'decrypt:true',
      'write:false',
      'write:true',
      'decrypt:true',
      'delete:true',
      'decrypt:false',
    ]);
  } finally {
    db.close();
  }
});

test('enforces tenant isolation and rejects AAD/scope tampering', async () => {
  const { db, store } = setupStore();
  try {
    await store.put(
      principal,
      { scopeId: 'scope-a', provider: 'provider-b' },
      { loginId: 'Y24819', password: 'provider-b-secret' },
      { displayFields: ['loginId'] },
    );

    // Different tenant cannot see or decrypt
    const otherTenant = {
      tenantId: 'other',
      userId: 'u2',
      roles: ['tenant_admin'],
    };
    expect(await store.listSummaries(otherTenant)).toEqual([]);
    await expect(
      store.decrypt(otherTenant, {
        scopeId: 'scope-a',
        provider: 'provider-b',
      }),
    ).rejects.toThrow('not configured');

    // Simulate tampering: copy ciphertext row to another tenantId in SQLite
    const rows = db.query('SELECT id, revision, payload FROM creds').all() as {
      id: string;
      revision: number;
      payload: string;
    }[];
    db.run(
      'INSERT INTO creds(tenant_id, id, revision, payload) VALUES (?, ?, ?, ?)',
      ['other', rows[0].id, 1, rows[0].payload],
    );
    await expect(
      store.decrypt(otherTenant, {
        scopeId: 'scope-a',
        provider: 'provider-b',
      }),
    ).rejects.toThrow('decryption failed');
  } finally {
    db.close();
  }
});

test('credential routes bound display fields and keep runner decrypt opt-in and authorized', async () => {
  const { db, store } = setupStore({
    allow: (op) => op !== 'decrypt',
  });
  try {
    const app = createCredentialRouter({
      store,
      resolvePrincipal: async () => principal,
      displayFields: () => ['applicationId'],
    });

    const saveRes = await app.fetch(
      new Request('http://local/entry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scopeId: 'scope-a',
          provider: 'provider-c',
          values: { applicationId: 'app-123', accessKey: 'secret-key-999' },
          displayFields: ['applicationId', 'accessKey'],
        }),
      }),
    );
    expect(saveRes.status).toBe(200);
    const saveJson = await saveRes.json();
    expect(saveJson.summary.maskedValues).toEqual({ applicationId: 'ap***' });
    expect(JSON.stringify(saveJson)).not.toContain('secret-key-999');

    const listRes = await app.fetch(
      new Request('http://local/summaries?scopeId=scope-a'),
    );
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.summaries).toHaveLength(1);
    expect(JSON.stringify(listJson)).not.toContain('secret-key-999');

    // Runner decrypt route is disabled by default
    const runnerDisabled = await app.fetch(
      new Request('http://local/runner/decrypt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scopeId: 'scope-a', provider: 'provider-c' }),
      }),
    );
    expect(runnerDisabled.status).toBe(404);

    // When opted in, authorize('decrypt') still guards access
    const appWithRunner = createCredentialRouter({
      store,
      resolvePrincipal: async () => principal,
      allowRunnerDecryptRoute: true,
    });
    const runnerDenied = await appWithRunner.fetch(
      new Request('http://local/runner/decrypt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scopeId: 'scope-a', provider: 'provider-c' }),
      }),
    );
    expect(runnerDenied.status).toBe(403);
  } finally {
    db.close();
  }
});
