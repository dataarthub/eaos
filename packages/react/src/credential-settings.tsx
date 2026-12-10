import { Button, Input } from '@alneas/appkit-react/tools/ui';
import * as React from 'react';

/**
 * Defines one input for a provider credential payload.
 * @see CredentialSettingsWorkspace
 */
export interface CredentialProviderField {
  /** Field name sent to the server. */
  key: string;
  /** Visible label. */
  label: string;
  /** Render as a password input and omit from display field requests. Defaults to false. */
  secret?: boolean;
  /** Whether saving requires a nonempty value. Defaults to false. */
  required?: boolean;
  /** Optional non-sensitive input hint. */
  placeholder?: string;
}

/**
 * Describes the fields and presentation for one configured provider.
 * @see CredentialSettingsWorkspace
 */
export interface CredentialProviderDefinition {
  /** Provider identifier used in requests. */
  id: string;
  /** Visible provider name. */
  label: string;
  /** Optional setup guidance shown next to the provider name. */
  description?: string;
  /** Editable provider field definitions. */
  fields: readonly CredentialProviderField[];
}

/**
 * Represents the server status metadata used in the credential workspace.
 * @see CredentialSettingsWorkspace
 */
export interface CredentialSummary {
  /** Resource to which this status belongs. */
  scopeId: string;
  /** Provider identifier. */
  provider: string;
  /** Whether an active payload exists. */
  configured: boolean;
  /** Identifier of the wrapping key, or null after clearing. */
  keyId: string | null;
  /** Server-approved masked fields. */
  maskedValues: Record<string, string>;
  /** Timestamp of the most recent write or clear. */
  updatedAt: string;
  /** Verified principal that made the change. */
  updatedBy: string;
  /** Revision sent back for optimistic updates and clears. */
  revision: number;
}

/**
 * Defines status and write operations for credential administration.
 * @see createHttpCredentialClient
 */
export interface CredentialSettingsClient {
  /**
   * Read summaries for a single resource.
   * @param scopeId - Host resource identifier.
   * @returns The resource summaries, possibly empty.
   * @throws Host authentication, validation, authorization, conflict or network failures.
   * @example
   * import type { CredentialSettingsClient } from "@alneas/eaos-react/credential-settings"
   * export async function invoke(client: CredentialSettingsClient) { return client.listSummaries("scope-a") }
   */
  listSummaries(scopeId: string): Promise<CredentialSummary[]>;
  /**
   * Replace a whole encrypted provider payload.
   * @param input - Resource/provider, replacement values, requested non-secret display fields, and optional expected revision.
   * @returns The new summary.
   * @throws Host authentication, validation, authorization, conflict or network failures.
   * @example
   * import type { CredentialSettingsClient } from "@alneas/eaos-react/credential-settings"
   * export async function invoke(client: CredentialSettingsClient, token: string) { return client.saveEntry({ scopeId: "scope-a", provider: "provider-a", values: { token }, displayFields: [], expectedRevision: 0 }) }
   */
  saveEntry(input: {
    /** Host resource identifier. */
    scopeId: string;
    /** Host provider identifier. */
    provider: string;
    /** Complete replacement payload. */
    values: Record<string, string>;
    /** Non-secret fields requested for masked display, subject to the server allowlist. */
    displayFields: string[];
    /** Optional expected revision from the last read. */
    expectedRevision?: number;
  }): Promise<CredentialSummary>;
  /**
   * Clear an active credential payload.
   * @param input - Resource/provider and optional expected revision.
   * @returns The cleared summary, or null if no active record was cleared.
   * @throws Host authentication, validation, authorization, conflict or network failures.
   * @example
   * import type { CredentialSettingsClient } from "@alneas/eaos-react/credential-settings"
   * export async function invoke(client: CredentialSettingsClient, revision: number) { return client.deleteEntry({ scopeId: "scope-a", provider: "provider-a", expectedRevision: revision }) }
   */
  deleteEntry(input: {
    /** Host resource identifier. */
    scopeId: string;
    /** Host provider identifier. */
    provider: string;
    /** Optional expected revision from the last read. */
    expectedRevision?: number;
  }): Promise<CredentialSummary | null>;
}

/**
 * Supplies request bindings for the standard credential client.
 * @see createHttpCredentialClient
 */
export interface HttpCredentialClientOptions {
  /** Optional fetch implementation. Defaults to the browser global. */
  fetch?: typeof fetch;
  /** Optional host authentication or CSRF headers. Do not place provider values here. */
  headers?: Record<string, string>;
}

/**
 * Create a client for the EAOS credential administration routes.
 * @param baseUrl - Trusted credential router location, typically a same-origin path.
 * @param options - Optional host fetch adapter and headers.
 * @returns A client for listing status, replacing credentials, and clearing them.
 * @remarks Requests include browser session credentials. Use the host's authenticated routes and CSRF policy.
 * @example
 * import { createHttpCredentialClient } from "@alneas/eaos-react/credential-settings"
 * const client = createHttpCredentialClient("/credentials")
 */
export function createHttpCredentialClient(
  baseUrl: string,
  options: HttpCredentialClientOptions = {},
): CredentialSettingsClient {
  const fetcher = options.fetch ?? fetch;
  const base = baseUrl.replace(/\/+$/, '');

  async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetcher(`${base}${path}`, {
      credentials: 'include',
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers ?? {}),
        ...(init?.headers ?? {}),
      },
    });
    const body = (await response.json().catch(() => ({}))) as {
      error?: string;
    } & T;
    if (!response.ok) {
      throw new Error(body?.error || `Request failed (${response.status})`);
    }
    return body;
  }

  return {
    async listSummaries(scopeId: string) {
      const data = await requestJson<{ summaries: CredentialSummary[] }>(
        `/summaries?scopeId=${encodeURIComponent(scopeId)}`,
        { method: 'GET' },
      );
      return data.summaries ?? [];
    },
    async saveEntry(input) {
      const data = await requestJson<{ summary: CredentialSummary }>('/entry', {
        method: 'POST',
        body: JSON.stringify(input),
      });
      return data.summary;
    },
    async deleteEntry(input) {
      const data = await requestJson<{ summary: CredentialSummary | null }>(
        '/delete',
        {
          method: 'POST',
          body: JSON.stringify(input),
        },
      );
      return data.summary ?? null;
    },
  };
}

/**
 * Configures the scope, fields and authenticated client for the credential workspace.
 * @see CredentialSettingsWorkspace
 */
export interface CredentialSettingsWorkspaceProps {
  /** Host resource identifier. Changing it resets form state. */
  scopeId: string;
  /** Optional heading. Defaults to the scope identifier. */
  scopeLabel?: string;
  /** Providers and field definitions exposed by this host. */
  providers: readonly CredentialProviderDefinition[];
  /** Client bound to the current authenticated host connection. Replace it on session changes to discard old form state. */
  client: CredentialSettingsClient;
}

/**
 * Render a provider settings form that accepts replacement credentials and displays masked status.
 * @param props - Host scope, provider fields, and authenticated status/write client.
 * @returns A workspace for listing, replacing and clearing provider credentials.
 * @remarks Use a supported React/Appkit host with its stylesheet and theme provider.
 * Save replaces all fields. The workspace never prepopulates stored values.
 * @example
 * import { CredentialSettingsWorkspace, type CredentialSettingsWorkspaceProps } from "@alneas/eaos-react/credential-settings"
 * export function Settings(props: CredentialSettingsWorkspaceProps) {
 *   return <CredentialSettingsWorkspace {...props} />
 * }
 */
export function CredentialSettingsWorkspace(
  props: CredentialSettingsWorkspaceProps,
) {
  const [connection, setConnection] = React.useState({
    client: props.client,
    generation: 0,
  });
  if (connection.client !== props.client) {
    setConnection({
      client: props.client,
      generation: connection.generation + 1,
    });
  }
  return (
    <ScopedCredentialSettings
      key={JSON.stringify([props.scopeId, connection.generation])}
      {...props}
    />
  );
}

function ScopedCredentialSettings({
  scopeId,
  scopeLabel,
  providers,
  client,
}: CredentialSettingsWorkspaceProps) {
  const [summaries, setSummaries] = React.useState<
    Record<string, CredentialSummary>
  >({});
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [editingProviderId, setEditingProviderId] = React.useState<
    string | null
  >(null);
  const [draftValues, setDraftValues] = React.useState<Record<string, string>>(
    {},
  );
  const [saving, setSaving] = React.useState(false);
  const pendingMutation = React.useRef(false);
  const latestLoad = React.useRef(0);

  const reload = React.useCallback(async () => {
    const load = ++latestLoad.current;
    setLoading(true);
    setError(null);
    try {
      const list = await client.listSummaries(scopeId);
      if (latestLoad.current === load) {
        setSummaries(
          Object.fromEntries(
            list
              .filter((item) => item.scopeId === scopeId)
              .map((item) => [item.provider, item]),
          ),
        );
      }
    } catch {
      if (latestLoad.current === load)
        setError('Failed to load credential status');
    } finally {
      if (latestLoad.current === load) setLoading(false);
    }
  }, [client, scopeId]);

  React.useEffect(() => {
    void reload();
  }, [reload]);

  const startEdit = (provider: CredentialProviderDefinition) => {
    const initial: Record<string, string> = {};
    for (const field of provider.fields) {
      initial[field.key] = '';
    }
    setDraftValues(initial);
    setEditingProviderId(provider.id);
    setError(null);
  };

  const cancelEdit = () => {
    setDraftValues({});
    setEditingProviderId(null);
  };

  const handleSave = async (provider: CredentialProviderDefinition) => {
    if (loading || pendingMutation.current) return;
    pendingMutation.current = true;
    setSaving(true);
    setError(null);
    try {
      const existing = summaries[provider.id];
      const values: Record<string, string> = {};
      for (const field of provider.fields) {
        const val = draftValues[field.key] ?? '';
        if (field.required && !val) {
          throw new Error(`${field.label} is required`);
        }
        if (val) {
          values[field.key] = val;
        }
      }
      const displayFields = provider.fields
        .filter((f) => !f.secret)
        .map((f) => f.key);
      const saved = await client.saveEntry({
        scopeId,
        provider: provider.id,
        values,
        displayFields,
        expectedRevision: existing?.revision ?? 0,
      });
      setSummaries((prev) => ({ ...prev, [provider.id]: saved }));
      setDraftValues({});
      setEditingProviderId(null);
    } catch {
      setError('Failed to save credentials');
    } finally {
      pendingMutation.current = false;
      setSaving(false);
    }
  };

  const handleDelete = async (provider: CredentialProviderDefinition) => {
    const existing = summaries[provider.id];
    if (!existing?.configured) return;
    if (loading || pendingMutation.current) return;
    pendingMutation.current = true;
    setSaving(true);
    setError(null);
    try {
      const deleted = await client.deleteEntry({
        scopeId,
        provider: provider.id,
        expectedRevision: existing.revision,
      });
      setSummaries((prev) => {
        const next = { ...prev };
        if (deleted) next[provider.id] = deleted;
        else delete next[provider.id];
        return next;
      });
      if (editingProviderId === provider.id) {
        cancelEdit();
      }
    } catch {
      setError('Failed to delete credentials');
    } finally {
      pendingMutation.current = false;
      setSaving(false);
    }
  };

  return (
    <section style={{ display: 'grid', gap: '16px' }}>
      <header
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
        }}
      >
        <div>
          <h2 style={{ margin: 0 }}>{scopeLabel ?? scopeId}</h2>
          <p style={{ margin: '4px 0 0', fontSize: '0.875rem', opacity: 0.75 }}>
            Encrypted credentials (write-only; secrets are never displayed after
            saving)
          </p>
        </div>
        <Button
          type="button"
          onClick={() => void reload()}
          disabled={loading || saving}
        >
          Refresh
        </Button>
      </header>

      {error ? (
        <div role="alert" style={{ color: '#b91c1c', fontSize: '0.875rem' }}>
          {error}
        </div>
      ) : null}

      {loading ? <p>Loading...</p> : null}

      <div style={{ display: 'grid', gap: '12px' }}>
        {providers.map((provider) => {
          const summary = summaries[provider.id];
          const configured = summary?.configured === true;
          const isEditing = editingProviderId === provider.id;
          const maskedEntries = provider.fields
            .filter(
              (field) =>
                !field.secret &&
                Object.hasOwn(summary?.maskedValues ?? {}, field.key),
            )
            .map((field) => [field.label, summary!.maskedValues[field.key]]);

          return (
            <div
              key={provider.id}
              style={{
                border: '1px solid #d4d4d8',
                borderRadius: '8px',
                padding: '12px 16px',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '12px',
                }}
              >
                <div>
                  <strong>{provider.label}</strong>
                  <span
                    style={{
                      marginLeft: '8px',
                      fontSize: '0.8rem',
                      opacity: 0.8,
                    }}
                  >
                    {configured ? 'Configured' : 'Not configured'}
                  </span>
                  {provider.description ? (
                    <p
                      style={{
                        margin: '4px 0 0',
                        fontSize: '0.85rem',
                        opacity: 0.75,
                      }}
                    >
                      {provider.description}
                    </p>
                  ) : null}
                  {configured && maskedEntries.length ? (
                    <p
                      style={{
                        margin: '4px 0 0',
                        fontSize: '0.8rem',
                        opacity: 0.8,
                      }}
                    >
                      {maskedEntries.map(([k, v]) => `${k}: ${v}`).join(' / ')}
                    </p>
                  ) : null}
                  {configured && summary?.updatedAt ? (
                    <p
                      style={{
                        margin: '2px 0 0',
                        fontSize: '0.75rem',
                        opacity: 0.65,
                      }}
                    >
                      Updated: {summary.updatedAt} (rev {summary.revision})
                    </p>
                  ) : null}
                </div>
                <div style={{ display: 'flex', gap: '8px' }}>
                  {!isEditing ? (
                    <Button
                      type="button"
                      onClick={() => startEdit(provider)}
                      disabled={loading || saving}
                    >
                      {configured ? 'Update' : 'Configure'}
                    </Button>
                  ) : null}
                  {configured && !isEditing ? (
                    <Button
                      type="button"
                      onClick={() => void handleDelete(provider)}
                      disabled={loading || saving}
                    >
                      Clear
                    </Button>
                  ) : null}
                </div>
              </div>

              {isEditing ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleSave(provider);
                  }}
                  style={{ display: 'grid', gap: '10px', marginTop: '12px' }}
                >
                  {provider.fields.map((field) => (
                    <label key={field.key} style={{ display: 'block' }}>
                      <span
                        style={{
                          display: 'block',
                          fontSize: '0.85rem',
                          marginBottom: '4px',
                        }}
                      >
                        {field.label}
                        {field.required ? ' *' : ''}
                      </span>
                      <Input
                        aria-label={`${provider.label} ${field.label}`}
                        type={field.secret ? 'password' : 'text'}
                        required={field.required}
                        disabled={loading || saving}
                        placeholder={field.placeholder}
                        autoComplete="off"
                        value={draftValues[field.key] ?? ''}
                        onChange={(event) =>
                          setDraftValues((prev) => ({
                            ...prev,
                            [field.key]: event.target.value,
                          }))
                        }
                      />
                    </label>
                  ))}
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <Button type="submit" disabled={loading || saving}>
                      {saving ? 'Saving...' : 'Save'}
                    </Button>
                    <Button
                      type="button"
                      onClick={cancelEdit}
                      disabled={loading || saving}
                    >
                      Cancel
                    </Button>
                  </div>
                </form>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
