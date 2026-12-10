import type { Context } from 'hono';
import {
  createPluginRouter,
  exactKeys,
  jsonBody,
  PluginError,
  type PluginPrincipal,
} from '../plugin-data';
import type { CredentialScope, EncryptedCredentialStore } from './index';

/**
 * Binds credential routes to the host identity and field policies.
 * @see createCredentialRouter
 */
export interface CredentialRouterOptions {
  /** Encrypted store with live authorization for every operation. */
  store: EncryptedCredentialStore;
  /**
   * Resolve an authenticated current principal independently for each request.
   * @param c - Hono context for the authenticated request.
   * @returns A verified tenant principal or null for unauthenticated requests.
   * @example
   * import type { CredentialRouterOptions } from "@alneas/eaos-server/credentials/http"
   * export const anonymous: CredentialRouterOptions["resolvePrincipal"] = async () => null
   */
  resolvePrincipal(c: Context): Promise<PluginPrincipal | null>;
  /**
   * Optional opt-in for trusted internal runner endpoints.
   * @defaultValue false
   */
  allowRunnerDecryptRoute?: boolean;
  /** Lists the host-approved non-secret summary fields for the authenticated scope. */
  displayFields?: (
    principal: PluginPrincipal,
    scope: CredentialScope,
  ) => readonly string[];
}

/**
 * Creates a write-only HTTP router for encrypted credentials.
 * @param options - Host store, identity resolver and optional summary field/runner configuration.
 * @returns A Hono router with relative status, write and clear routes.
 * @throws Invalid or missing store or identity resolver at construction.
 * @remarks Apply the host's browser-origin/CSRF policy before mounting. Enable
 * runner decrypt only on a trusted internal route with live runner authorization
 * and durable audit. HTTP summaries omit display values unless the host allows the field.
 * @example
 * import { Hono } from "hono"
 * import { createCredentialRouter, type CredentialRouterOptions } from "@alneas/eaos-server/credentials/http"
 * export function mountCredentials(host: CredentialRouterOptions) {
 *   return new Hono().route("/credentials", createCredentialRouter(host))
 * }
 */
export function createCredentialRouter(options: CredentialRouterOptions) {
  if (!options?.store || typeof options.resolvePrincipal !== 'function') {
    throw new Error('Credential store and resolvePrincipal required');
  }
  const routes = createPluginRouter(options.resolvePrincipal);

  routes.get('/summaries', async (c) => {
    const scopeId = c.req.query('scopeId');
    const summaries = await options.store.listSummaries(
      c.get('principal'),
      scopeId || undefined,
    );
    c.header('Cache-Control', 'no-store');
    return c.json({ summaries });
  });

  routes.get('/summary', async (c) => {
    const scopeId = c.req.query('scopeId') ?? '';
    const provider = c.req.query('provider') ?? '';
    const summary = await options.store.getSummary(c.get('principal'), {
      scopeId,
      provider,
    });
    c.header('Cache-Control', 'no-store');
    return c.json({ summary });
  });

  routes.post('/entry', async (c) => {
    const body = await jsonBody(c);
    exactKeys(body, [
      'scopeId',
      'provider',
      'values',
      'displayFields',
      'expectedRevision',
    ]);
    if (
      body.displayFields !== undefined &&
      (!Array.isArray(body.displayFields) ||
        body.displayFields.some((f: unknown) => typeof f !== 'string'))
    ) {
      throw new PluginError(400, 'Invalid displayFields');
    }
    if (
      body.expectedRevision !== undefined &&
      (!Number.isSafeInteger(body.expectedRevision) ||
        body.expectedRevision < 0)
    ) {
      throw new PluginError(400, 'Invalid expectedRevision');
    }
    const principal = c.get('principal');
    const scope = { scopeId: body.scopeId, provider: body.provider };
    const displayFields = (body.displayFields as string[] | undefined) ?? [];
    const allowedFields = options.displayFields?.(principal, scope) ?? [];
    const summary = await options.store.put(principal, scope, body.values, {
      displayFields: displayFields.filter((field) =>
        allowedFields.includes(field),
      ),
      expectedRevision: body.expectedRevision,
    });
    c.header('Cache-Control', 'no-store');
    return c.json({ summary });
  });

  routes.post('/delete', async (c) => {
    const body = await jsonBody(c);
    exactKeys(body, ['scopeId', 'provider', 'expectedRevision']);
    if (
      body.expectedRevision !== undefined &&
      (!Number.isSafeInteger(body.expectedRevision) ||
        body.expectedRevision < 0)
    ) {
      throw new PluginError(400, 'Invalid expectedRevision');
    }
    const summary = await options.store.delete(
      c.get('principal'),
      { scopeId: body.scopeId, provider: body.provider },
      body.expectedRevision,
    );
    c.header('Cache-Control', 'no-store');
    return c.json({ summary });
  });

  if (options.allowRunnerDecryptRoute === true) {
    routes.post('/runner/decrypt', async (c) => {
      const body = await jsonBody(c);
      exactKeys(body, ['scopeId', 'provider']);
      const values = await options.store.decrypt(c.get('principal'), {
        scopeId: body.scopeId,
        provider: body.provider,
      });
      c.header('Cache-Control', 'no-store');
      return c.json({ values });
    });
  }

  return routes;
}
