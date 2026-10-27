/**
 * React binding for the compliance audit log: one page of who changed what,
 * for an admin screen. Needs an API-key client, so use it from a trusted
 * back-office app, never a learner-facing page.
 */
import type { AuditClient, AuditList, AuditQuery } from '@scormflow/sdk';

import { useAsyncResource, type AsyncResource } from './use-resource.js';

/** One page of the audit log, newest first; pass `pagination.nextCursor` back as `query.before`. */
export function useAuditLog(audit: AuditClient, query: AuditQuery = {}): AsyncResource<AuditList> {
  const key = `audit:${query.action ?? ''}:${query.resourceId ?? ''}:${query.apiKeyId ?? ''}:${query.actor ?? ''}:${query.outcome ?? ''}:${query.since ?? ''}:${query.before ?? ''}:${query.limit ?? ''}`;
  return useAsyncResource<AuditList>(key, (signal) => audit.list(query, { signal }));
}
