/**
 * React bindings for paid-lesson gating: the learner-facing topic outline
 * (lessons with `locked`, for paywalls) and a learner's entitlements with
 * grant / revoke actions. Need a client with the API key.
 */
import { useCallback, useState } from 'react';
import type {
  Entitlement,
  EntitlementsClient,
  GrantEntitlementRequest,
  TopicOutline,
  TopicsClient,
} from '@scormflow/sdk';

import { useAsyncResource, type AsyncResource } from './use-resource.js';

/** A topic as `learnerId` sees it, with per-lesson `locked`. Idle while `topicId` is falsy. */
export function useTopicOutline(
  topics: TopicsClient,
  topicId: string | null | undefined,
  learnerId?: string | null,
): AsyncResource<TopicOutline> {
  return useAsyncResource<TopicOutline>(
    `topic-outline:${topicId ?? ''}:${learnerId ?? ''}`,
    (signal) => topics.outline(topicId as string, learnerId ? { learnerId } : {}, { signal }),
    Boolean(topicId),
  );
}

export interface UseEntitlementsResult extends AsyncResource<{ data: Entitlement[] }> {
  /** The action in flight, if any. */
  pending: 'grant' | 'revoke' | null;
  /** The last failed action's error; cleared when the next one starts. */
  actionError: unknown;
  /** Grants the learner a topic; refetches on success, resolves null on failure. */
  grant: (body: Omit<GrantEntitlementRequest, 'learnerId'>) => Promise<Entitlement | null>;
  revoke: (entitlementId: string) => Promise<Entitlement | null>;
}

/** A learner's entitlements, newest first, with grant / revoke. Idle while `learnerId` is falsy. */
export function useEntitlements(
  entitlements: EntitlementsClient,
  learnerId: string | null | undefined,
): UseEntitlementsResult {
  const list = useAsyncResource<{ data: Entitlement[] }>(
    `entitlements:${learnerId ?? ''}`,
    (signal) => entitlements.list({ learnerId: learnerId as string }, { signal }),
    Boolean(learnerId),
  );
  const [pending, setPending] = useState<'grant' | 'revoke' | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const { refetch } = list;

  const run = useCallback(
    async (action: 'grant' | 'revoke', call: () => Promise<Entitlement>): Promise<Entitlement | null> => {
      if (!learnerId) return null;
      setPending(action);
      setActionError(null);
      try {
        const result = await call();
        refetch();
        return result;
      } catch (err) {
        setActionError(err);
        return null;
      } finally {
        setPending(null);
      }
    },
    [learnerId, refetch],
  );

  const grant = useCallback(
    (body: Omit<GrantEntitlementRequest, 'learnerId'>) =>
      run('grant', () => entitlements.grant({ ...body, learnerId: learnerId as string })),
    [run, entitlements, learnerId],
  );
  const revoke = useCallback(
    (entitlementId: string) => run('revoke', () => entitlements.revoke(entitlementId)),
    [run, entitlements],
  );

  return { ...list, pending, actionError, grant, revoke };
}
