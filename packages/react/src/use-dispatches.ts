/**
 * React bindings for SCORM dispatch: a lesson's, chapter's or topic's
 * dispatches with create / update / revoke actions, and the per-portal
 * analytics of one dispatch or a dispatch group. Need a client with the API key.
 */
import { useCallback, useState } from 'react';
import type {
  CreateDispatchRequest,
  Dispatch,
  DispatchAnalytics,
  DispatchesClient,
  DispatchGroupAnalytics,
  UpdateDispatchRequest,
} from '@scormflow/sdk';

import { useAsyncResource, type AsyncResource } from './use-resource.js';

export type DispatchQuery = { lessonId?: string; chapterId?: string; topicId?: string; groupId?: string };

export interface UseDispatchesResult extends AsyncResource<{ data: Dispatch[] }> {
  /** The action in flight, if any. */
  pending: 'create' | 'update' | 'revoke' | null;
  /** The last failed action's error; cleared when the next one starts. */
  actionError: unknown;
  /** Each action refetches on success and resolves null on failure. */
  create: (body: CreateDispatchRequest) => Promise<Dispatch | null>;
  update: (dispatchId: string, body: UpdateDispatchRequest) => Promise<Dispatch | null>;
  revoke: (dispatchId: string) => Promise<Dispatch | null>;
}

/** The tenant's dispatches, newest first, optionally narrowed to one lesson, chapter, topic or group. */
export function useDispatches(dispatches: DispatchesClient, query: DispatchQuery = {}): UseDispatchesResult {
  const key = `dispatches:${query.lessonId ?? ''}:${query.chapterId ?? ''}:${query.topicId ?? ''}:${query.groupId ?? ''}`;
  const list = useAsyncResource<{ data: Dispatch[] }>(key, (signal) => dispatches.list(query, { signal }));
  const [pending, setPending] = useState<'create' | 'update' | 'revoke' | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const { refetch } = list;

  const run = useCallback(
    async (action: 'create' | 'update' | 'revoke', call: () => Promise<Dispatch>): Promise<Dispatch | null> => {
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
    [refetch],
  );

  const create = useCallback(
    (body: CreateDispatchRequest) => run('create', () => dispatches.create(body)),
    [run, dispatches],
  );
  const update = useCallback(
    (dispatchId: string, body: UpdateDispatchRequest) => run('update', () => dispatches.update(dispatchId, body)),
    [run, dispatches],
  );
  const revoke = useCallback(
    (dispatchId: string) => run('revoke', () => dispatches.revoke(dispatchId)),
    [run, dispatches],
  );

  return { ...list, pending, actionError, create, update, revoke };
}

/** One dispatch's users, average completion and certificates. Idle while `dispatchId` is falsy. */
export function useDispatchAnalytics(
  dispatches: DispatchesClient,
  dispatchId: string | null | undefined,
): AsyncResource<DispatchAnalytics> {
  return useAsyncResource<DispatchAnalytics>(
    `dispatch-analytics:${dispatchId ?? ''}`,
    (signal) => dispatches.analytics(dispatchId as string, { signal }),
    Boolean(dispatchId),
  );
}

/** A dispatch group's totals and per-portal breakdown. Idle while `groupId` is falsy. */
export function useDispatchGroupAnalytics(
  dispatches: DispatchesClient,
  groupId: string | null | undefined,
): AsyncResource<DispatchGroupAnalytics> {
  return useAsyncResource<DispatchGroupAnalytics>(
    `dispatch-group-analytics:${groupId ?? ''}`,
    (signal) => dispatches.groupAnalytics(groupId as string, { signal }),
    Boolean(groupId),
  );
}
