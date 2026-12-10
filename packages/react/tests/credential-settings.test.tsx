import { dom } from './dom-environment';
import { expect, test } from 'bun:test';
import { ThemeProvider } from '@alneas/appkit-react/tools/core';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import {
  CredentialSettingsWorkspace,
  type CredentialSettingsClient,
  type CredentialSummary,
} from '../src/credential-settings';

const providers = [
  {
    id: 'provider-a',
    label: 'Integration',
    fields: [{ key: 'token', label: 'Token', secret: true, required: true }],
  },
];

function summary(scopeId: string): CredentialSummary {
  return {
    scopeId,
    provider: 'provider-a',
    configured: true,
    keyId: 'test-key',
    maskedValues: { token: 'masked-test-value' },
    updatedAt: '2026-01-01T00:00:00Z',
    updatedBy: 'actor-a',
    revision: 1,
  };
}

test('switching scope or connection drops drafts and ignores previous summaries', async () => {
  const container = dom.document.createElement(
    'div',
  ) as unknown as HTMLDivElement;
  document.body.appendChild(container);
  const root = createRoot(container);
  let resolvePrevious!: (summaries: CredentialSummary[]) => void;
  const previous = new Promise<CredentialSummary[]>((resolve) => {
    resolvePrevious = resolve;
  });
  const client: CredentialSettingsClient = {
    listSummaries: (scopeId) =>
      scopeId === 'scope-a' ? previous : Promise.resolve([summary(scopeId)]),
    saveEntry: async ({ scopeId }) => summary(scopeId),
    deleteEntry: async () => null,
  };
  const render = async (scopeId: string, connection = client) => {
    await act(async () =>
      root.render(
        <ThemeProvider>
          <CredentialSettingsWorkspace
            scopeId={scopeId}
            providers={providers}
            client={connection}
          />
        </ThemeProvider>,
      ),
    );
  };
  try {
    await render('scope-a');
    await render('scope-b');
    await act(async () => resolvePrevious([summary('scope-a')]));
    expect(container.textContent).toContain('scope-b');
    expect(container.textContent).not.toContain('masked-test-value');
    const update = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Update',
    );
    expect(update).toBeDefined();
    await act(async () => update?.click());
    expect(container.querySelector('input[type="password"]')).toBeTruthy();
    await render('scope-b', { ...client, listSummaries: async () => [] });
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(container.textContent).toContain('Not configured');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
