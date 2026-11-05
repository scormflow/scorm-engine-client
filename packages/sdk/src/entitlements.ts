/**
 * Freemium gating against the engine's `/entitlements` REST surface. A learner
 * may launch a topic's `paid` lessons while holding an active entitlement for
 * the topic. The engine takes no payments: your checkout grants and revokes
 * entitlements here, and the engine enforces them when an attempt is started
 * with a `lessonId`. All calls need the API key.
 */
import { ScormHttpError } from './errors.js';
import { HttpClient, type HttpClientOptions } from './http/http-client.js';
import type { AccessTier } from './topics.js';

/** An active grant past `expiresAt` is reported as `expired`. */
export type EntitlementStatus = 'active' | 'expired' | 'revoked';

export interface Entitlement {
  id: string;
  learnerId: string;
  topicId: string;
  status: EntitlementStatus;
  /** Where the grant came from, e.g. `stripe`, `admin`, `coupon:SPRING`. */
  source: string;
  grantedAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
}

/** `data` of the `entitlement.granted` and `entitlement.revoked` webhook events. */
export type EntitlementEventData = Entitlement;

export interface GrantEntitlementRequest {
  learnerId: string;
  topicId: string;
  source: string;
  /** Must be in the future; omit or `null` for no expiry. */
  expiresAt?: string | null;
}

export interface EntitlementQuery {
  learnerId: string;
  topicId?: string;
  status?: EntitlementStatus;
}

export interface LessonAccess {
  allowed: boolean;
  reason: 'free' | 'entitled' | 'no_entitlement';
  lessonId: string;
  topicId: string;
  courseId: string;
  accessTier: AccessTier;
  /** The grant that unlocked a paid lesson. */
  entitlementId: string | null;
}

type Signal = { signal?: AbortSignal };

const sig = (o?: Signal) => (o?.signal ? { signal: o.signal } : {});
const enc = encodeURIComponent;

/**
 * A paid lesson was refused: the learner has no entitlement for its topic. Thrown when starting
 * the attempt, and by its runtime, commit and sync calls once the grant is revoked or expires.
 */
export function isLessonLocked(err: unknown): boolean {
  return err instanceof ScormHttpError && err.status === 403 && err.code === 'locked' && !!err.details?.lessonId;
}

export class EntitlementsClient {
  readonly http: HttpClient;

  constructor(opts: HttpClientOptions | HttpClient) {
    this.http = opts instanceof HttpClient ? opts : new HttpClient(opts);
  }

  /** Each call records a new grant. Not retried, so a flaky engine cannot grant twice. */
  grant(body: GrantEntitlementRequest, options?: Signal): Promise<Entitlement> {
    return this.http.post<Entitlement>('entitlements', body, { retries: 0, ...sig(options) });
  }

  /** A learner's grants, newest first. */
  list(query: EntitlementQuery, options?: Signal): Promise<{ data: Entitlement[] }> {
    return this.http.get<{ data: Entitlement[] }>('entitlements', { query: { ...query }, ...sig(options) });
  }

  /** Whether the learner may launch the lesson, without starting anything. */
  check(body: { learnerId: string; lessonId: string }, options?: Signal): Promise<LessonAccess> {
    return this.http.post<LessonAccess>('entitlements/check', body, sig(options));
  }

  /** Marks the grant `revoked`; revoking twice is a no-op. Running attempts are not interrupted. */
  revoke(entitlementId: string, options?: Signal): Promise<Entitlement> {
    return this.http.delete<Entitlement>(`entitlements/${enc(entitlementId)}`, sig(options));
  }
}
