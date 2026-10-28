/**
 * Learner attestations against the engine's `/attestations` and
 * `/attempts/:id/attestation` REST surface.
 *
 * Once an attempt is completed and not failed, the learner can sign a
 * statement you show them ("I have read and understood…") by typing their
 * name. `attest` and `forAttempt` work with the attempt's player token, so the
 * learner can sign from the player page; `list`, `get` and `revoke` need the
 * API key. An attempt is attested once and the record is never edited.
 */
import { ScormHttpError } from './errors.js';
import { HttpClient, type HttpClientOptions } from './http/http-client.js';

export type AttestationStatus = 'valid' | 'revoked';

export interface Attestation {
  id: string;
  status: AttestationStatus;
  attemptId: string;
  courseId: string;
  /** The course release the learner took; null for attempts started before versioning. */
  courseVersionId: string | null;
  /** The learner's id in your system. */
  learnerId: string | null;
  /** The exact text the learner agreed to. */
  statement: string;
  /** The name the learner typed to sign. */
  signature: string;
  ip: string | null;
  userAgent: string | null;
  attestedAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
}

export interface AttestInput {
  /** The text shown to the learner, up to 5000 characters. */
  statement: string;
  /** The name the learner typed, up to 200 characters. */
  signature: string;
}

export interface AttestationQuery {
  /** The learner's id in your system. */
  learnerId?: string;
  courseId?: string;
  status?: AttestationStatus;
  /** 1–100, default 25. */
  limit?: number;
  /** The previous page's `pagination.nextCursor`. */
  before?: string;
}

export interface AttestationList {
  data: Attestation[];
  pagination: { nextCursor: string | null; hasMore: boolean };
}

export interface AttestResult {
  attestation: Attestation;
  /** False when the attempt was already attested; the original is returned unchanged. */
  created: boolean;
}

/** `data` of the `attestation.recorded` and `attestation.revoked` webhook events. */
export interface AttestationEventData {
  attestationId: string;
  attemptId: string;
  courseId: string;
  courseVersionId: string | null;
  learnerId: string | null;
  signature: string;
  attestedAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
}

type Signal = { signal?: AbortSignal };

const sig = (o?: Signal) => (o?.signal ? { signal: o.signal } : {});
const enc = encodeURIComponent;

export class AttestationsClient {
  readonly http: HttpClient;

  constructor(opts: HttpClientOptions | HttpClient) {
    this.http = opts instanceof HttpClient ? opts : new HttpClient(opts);
  }

  /** The tenant's attestations, newest first. */
  list(query: AttestationQuery = {}, options?: Signal): Promise<AttestationList> {
    return this.http.get<AttestationList>('attestations', { query: { ...query }, ...sig(options) });
  }

  get(attestationId: string, options?: Signal): Promise<Attestation> {
    return this.http.get<Attestation>(`attestations/${enc(attestationId)}`, sig(options));
  }

  /** Revoke an attestation. Recorded in the audit log. */
  revoke(attestationId: string, reason?: string, options?: Signal): Promise<Attestation> {
    return this.http.post<Attestation>(
      `attestations/${enc(attestationId)}/revoke`,
      reason === undefined ? {} : { reason },
      sig(options),
    );
  }

  /**
   * The attempt's attestation, or `null` if it has not been signed. Works
   * with the attempt's player token.
   */
  async forAttempt(attemptId: string, options?: Signal): Promise<Attestation | null> {
    try {
      return await this.http.get<Attestation>(`attempts/${enc(attemptId)}/attestation`, sig(options));
    } catch (err) {
      if (err instanceof ScormHttpError && err.status === 404 && err.code === 'attestation_not_found') return null;
      throw err;
    }
  }

  /**
   * Sign for the attempt. Works with the attempt's player token. Rejects with
   * a 409 (`attempt_not_eligible`) unless the attempt is completed and not
   * failed. Signing an attested attempt again resolves the original with
   * `created: false`.
   */
  async attest(attemptId: string, input: AttestInput, options?: Signal): Promise<AttestResult> {
    const res = await this.http.raw({
      method: 'POST',
      path: `attempts/${enc(attemptId)}/attestation`,
      json: { statement: input.statement, signature: input.signature },
      ...sig(options),
    });
    return { attestation: (await res.json()) as Attestation, created: res.status === 201 };
  }
}
