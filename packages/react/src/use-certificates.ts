/**
 * React bindings for completion certificates: one attempt's or topic's
 * certificate (what a learner sees) and the tenant's certificate list (what
 * an admin sees).
 * Mutations (`issue`, `revoke`) are plain `CertificatesClient` calls — follow
 * them with `refetch`.
 */
import type { Certificate, CertificateList, CertificateQuery, CertificatesClient } from '@scormflow/sdk';

import { useAsyncResource, type AsyncResource } from './use-resource.js';

/**
 * The attempt's certificate. `data` is `null` until it is issued — the engine
 * issues it on the commit that completes the attempt, so `refetch` after the
 * player reports completion. Idle while `attemptId` is falsy.
 */
export function useCertificate(
  certificates: CertificatesClient,
  attemptId: string | null | undefined,
): AsyncResource<Certificate | null> {
  return useAsyncResource<Certificate | null>(
    `certificate:${attemptId ?? ''}`,
    (signal) => certificates.forAttempt(attemptId as string, { signal }),
    Boolean(attemptId),
  );
}

/**
 * The learner's certificate for a topic. `data` is `null` until the learner
 * completes the topic — `refetch` once `useTopicProgress` reports it completed.
 * Idle until both ids are set.
 */
export function useTopicCertificate(
  certificates: CertificatesClient,
  topicId: string | null | undefined,
  learnerId: string | null | undefined,
): AsyncResource<Certificate | null> {
  return useAsyncResource<Certificate | null>(
    `topic-certificate:${topicId ?? ''}:${learnerId ?? ''}`,
    (signal) => certificates.forTopic(topicId as string, learnerId as string, { signal }),
    Boolean(topicId && learnerId),
  );
}

/** One page of the tenant's certificates; pass `pagination.nextCursor` back as `query.before`. */
export function useCertificates(
  certificates: CertificatesClient,
  query: CertificateQuery = {},
): AsyncResource<CertificateList> {
  const key = `certificates:${query.learnerId ?? ''}:${query.courseId ?? ''}:${query.topicId ?? ''}:${query.status ?? ''}:${query.limit ?? ''}:${query.before ?? ''}`;
  return useAsyncResource<CertificateList>(key, (signal) => certificates.list(query, { signal }));
}
