/**
 * React bindings for learner attestations: one attempt's attestation (what a
 * learner sees) and the tenant's attestation list (what an admin sees).
 * Mutations (`attest`, `revoke`) are plain `AttestationsClient` calls — follow
 * them with `refetch`.
 */
import type { Attestation, AttestationList, AttestationQuery, AttestationsClient } from '@scormflow/sdk';

import { useAsyncResource, type AsyncResource } from './use-resource.js';

/** The attempt's attestation. `data` is `null` until the learner signs. Idle while `attemptId` is falsy. */
export function useAttestation(
  attestations: AttestationsClient,
  attemptId: string | null | undefined,
): AsyncResource<Attestation | null> {
  return useAsyncResource<Attestation | null>(
    `attestation:${attemptId ?? ''}`,
    (signal) => attestations.forAttempt(attemptId as string, { signal }),
    Boolean(attemptId),
  );
}

/** One page of the tenant's attestations; pass `pagination.nextCursor` back as `query.before`. */
export function useAttestations(
  attestations: AttestationsClient,
  query: AttestationQuery = {},
): AsyncResource<AttestationList> {
  const key = `attestations:${query.learnerId ?? ''}:${query.courseId ?? ''}:${query.status ?? ''}:${query.limit ?? ''}:${query.before ?? ''}`;
  return useAsyncResource<AttestationList>(key, (signal) => attestations.list(query, { signal }));
}
