import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AuditClient } from '@scormflow/sdk';

import { useAuditLog } from './use-audit.js';

// SSR does not run effects, so this asserts the hook's initial (pre-fetch) state
// and that it renders without throwing. The fake client is never called.
const fakeAudit = {} as AuditClient;

function AuditView() {
  const { loading, data } = useAuditLog(fakeAudit, { action: 'course.delete', outcome: 'failure' });
  return <span>{loading ? 'loading' : data ? 'loaded' : 'idle'}</span>;
}

describe('useAuditLog', () => {
  it('starts loading', () => {
    expect(renderToStaticMarkup(<AuditView />)).toContain('loading');
  });
});
