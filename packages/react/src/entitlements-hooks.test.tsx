import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { EntitlementsClient, TopicsClient } from '@scormflow/sdk';

import { useEntitlements, useTopicOutline } from './use-entitlements.js';

// SSR runs no effects: the hooks are asserted through their initial state.
const neverFetch = async () => {
  throw new Error('not called during SSR');
};
const opts = { baseUrl: 'https://engine.test/api/v1', fetch: neverFetch };
const topics = new TopicsClient(opts);
const entitlements = new EntitlementsClient(opts);

function HookProbe() {
  const outline = useTopicOutline(topics, 'topic_1', 'learner-1');
  const idleOutline = useTopicOutline(topics, null);
  const grants = useEntitlements(entitlements, 'learner-1');
  const idleGrants = useEntitlements(entitlements, '');
  return (
    <span>{`${outline.loading}|${idleOutline.loading}|${grants.loading}:${grants.pending}|${idleGrants.loading}`}</span>
  );
}

describe('useTopicOutline / useEntitlements', () => {
  it('start loading when given an id and idle otherwise', () => {
    expect(renderToStaticMarkup(<HookProbe />)).toContain('true|false|true:null|false');
  });

  it('resolves actions to null without a learner instead of calling the engine', async () => {
    let actions: ReturnType<typeof useEntitlements> | undefined;
    function Capture() {
      actions = useEntitlements(entitlements, null);
      return null;
    }
    renderToStaticMarkup(<Capture />);
    await expect(actions!.grant({ topicId: 'topic_1', source: 'admin' })).resolves.toBeNull();
    await expect(actions!.revoke('ent_1')).resolves.toBeNull();
  });
});
