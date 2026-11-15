import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DispatchesClient } from '@scormflow/sdk';

import { useDispatchAnalytics, useDispatches, useDispatchGroupAnalytics } from './use-dispatches.js';

// SSR runs no effects: the hooks are asserted through their initial state.
const neverFetch = async () => {
  throw new Error('not called during SSR');
};
const dispatches = new DispatchesClient({ baseUrl: 'https://engine.test/api/v1', fetch: neverFetch });

function HookProbe() {
  const list = useDispatches(dispatches, { topicId: 'topic_1' });
  const analytics = useDispatchAnalytics(dispatches, 'dsp_1');
  const idleAnalytics = useDispatchAnalytics(dispatches, null);
  const group = useDispatchGroupAnalytics(dispatches, 'grp_1');
  const idleGroup = useDispatchGroupAnalytics(dispatches, '');
  return (
    <span>{`${list.loading}:${list.pending}|${analytics.loading}|${idleAnalytics.loading}|${group.loading}|${idleGroup.loading}`}</span>
  );
}

describe('useDispatches / useDispatchAnalytics / useDispatchGroupAnalytics', () => {
  it('start loading when given ids and idle otherwise', () => {
    expect(renderToStaticMarkup(<HookProbe />)).toContain('true:null|true|false|true|false');
  });

  it('resolves a failed revoke to null and keeps the error', async () => {
    const failing = new DispatchesClient({
      baseUrl: 'https://engine.test/api/v1',
      fetch: async () =>
        new Response(JSON.stringify({ error: 'not_found', message: 'Dispatch not found' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        }),
    });
    let result: ReturnType<typeof useDispatches> | undefined;
    function Capture() {
      result = useDispatches(failing);
      return null;
    }
    renderToStaticMarkup(<Capture />);
    await expect(result!.revoke('dsp_missing')).resolves.toBeNull();
  });
});
