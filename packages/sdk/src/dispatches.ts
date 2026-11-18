/**
 * SCORM dispatch against the engine's `/dispatches` REST surface: re-export a
 * lesson, a chapter or a whole topic, as a thin SCORM package for a third-party LMS. The package holds no
 * content; its loader launches back into the engine with the dispatch key, so
 * every attempt is tracked here and stops when the dispatch is disabled,
 * expires or is revoked. All calls but `launch` need the API key.
 */
import { ScormHttpError } from './errors.js';
import { HttpClient, type HttpClientOptions } from './http/http-client.js';
import type { ScormVersion } from './transport.js';

/** An enabled dispatch past `expiresAt` is reported as `expired`. */
export type DispatchStatus = 'active' | 'disabled' | 'expired' | 'revoked';

export interface Dispatch {
  id: string;
  /** Exactly one of `lessonId`, `chapterId` and `topicId` is set. */
  lessonId: string | null;
  chapterId: string | null;
  topicId: string | null;
  groupId: string | null;
  /** Embedded in the downloaded package; launches must present it. */
  key: string;
  status: DispatchStatus;
  enabled: boolean;
  /** Hostnames (and their subdomains) the package may be launched from; empty for any. */
  allowedDomains: string[];
  /** Distinct learners allowed to launch; `null` for unlimited. */
  maxRegistrations: number | null;
  /** Distinct learners who have launched through the dispatch. */
  registrations: number;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Send `lessonId`, `chapterId` or `topicId` (a chapter or topic dispatch has
 * one SCO per lesson), `groupId`, or both: a dispatch in a group is of the
 * group's lesson, chapter or topic.
 */
export interface CreateDispatchRequest {
  lessonId?: string;
  groupId?: string;
  chapterId?: string;
  topicId?: string;
  allowedDomains?: string[];
  maxRegistrations?: number | null;
  /** Must be in the future; omit or `null` for no expiry. */
  expiresAt?: string | null;
}

export interface UpdateDispatchRequest {
  enabled?: boolean;
  allowedDomains?: string[];
  maxRegistrations?: number | null;
  expiresAt?: string | null;
  /** Issue a new key; packages downloaded before stop launching. */
  rotateKey?: boolean;
}

export interface DispatchLaunchRequest {
  key: string;
  /** The learner's id in the external LMS. */
  learnerId: string;
  learnerName?: string;
  /** The lesson to launch; required for a topic or chapter dispatch, ignored otherwise. */
  lessonId?: string;
}

export interface DispatchLaunch {
  attemptId: string;
  resumed: boolean;
  version: ScormVersion;
  /** Attempt JWT. */
  token: string;
  expiresAt: string;
  /** The engine's `/play` page for the attempt, mirroring commits to its parent window. */
  playUrl: string;
}

/** The dispatches of one lesson, chapter or topic to many portals, governed and reported on together. */
export interface DispatchGroup {
  id: string;
  /** Exactly one of `lessonId`, `chapterId` and `topicId` is set. */
  lessonId: string | null;
  chapterId: string | null;
  topicId: string | null;
  name: string;
  /** Dispatches in the group, revoked ones included. */
  dispatches: number;
  /** Dispatches in the group that can currently be launched. */
  active: number;
  createdAt: string;
  updatedAt: string;
}

export type CreateDispatchGroupRequest =
  | { lessonId: string; chapterId?: never; topicId?: never; name: string }
  | { chapterId: string; lessonId?: never; topicId?: never; name: string }
  | { topicId: string; lessonId?: never; chapterId?: never; name: string };

/** `enabled` and `rotateKeys` apply to every dispatch in the group that isn't revoked. */
export interface UpdateDispatchGroupRequest {
  name?: string;
  enabled?: boolean;
  rotateKeys?: boolean;
}

/** One portal's numbers. */
export interface DispatchMetrics {
  dispatchId: string;
  /** The hostname most launches came from; `null` until a launch reports one. */
  portal: string | null;
  /** Distinct learners who launched through the dispatch. */
  users: number;
  /**
   * Mean of each learner's best attempt: 100 once completed, else `progress_measure` (0–100, one decimal).
   * In a topic or chapter dispatch a learner's best attempts are averaged over its courses.
   */
  avgCompletionPct: number;
  /** Learners holding a certificate that isn't revoked. */
  certificatesIssued: number;
}

/** What `GET /analytics/dispatches/:id` returns. */
export interface DispatchAnalytics extends DispatchMetrics {
  lessonId: string | null;
  chapterId: string | null;
  topicId: string | null;
  groupId: string | null;
}

/** What `GET /analytics/dispatch-groups/:id` returns. */
export interface DispatchGroupAnalytics {
  groupId: string;
  lessonId: string | null;
  chapterId: string | null;
  topicId: string | null;
  /** `avgCompletionPct` is over every learner of every portal, not the mean of the portal means. */
  totals: { portals: number; users: number; avgCompletionPct: number; certificatesIssued: number };
  /** One entry per dispatch, most users first. */
  portals: DispatchMetrics[];
}

/** `data` of the `dispatch.created` and `dispatch.revoked` webhook events. */
export interface DispatchEventData {
  dispatchId: string;
  /** Exactly one of `lessonId`, `chapterId` and `topicId` is set. */
  lessonId: string | null;
  chapterId: string | null;
  topicId: string | null;
}

/** `data` of the `dispatch.launched` webhook event. */
export interface DispatchLaunchedEventData extends DispatchEventData {
  /** The lesson launched, also for a topic or chapter dispatch. */
  lessonId: string;
  attemptId: string;
  /** The learner's id in the external LMS. */
  learnerId: string;
  /** Hostname the package was launched from, if the browser said. */
  portal: string | null;
  resumed: boolean;
}

/** `data` of the `dispatch.completed` webhook event: a dispatched attempt first completes without failing. */
export interface DispatchCompletedEventData {
  dispatchId: string;
  attemptId: string;
  courseId: string;
  /** The learner's id in the external LMS. */
  learnerId: string | null;
  portal: string | null;
  successStatus: 'PASSED' | 'UNKNOWN';
}

type Signal = { signal?: AbortSignal };

const sig = (o?: Signal) => (o?.signal ? { signal: o.signal } : {});
const enc = encodeURIComponent;

/**
 * The dispatch an attempt was launched through is disabled, expired or revoked. Thrown by
 * `launch` and by the attempt's runtime, commit and sync calls.
 */
export function isDispatchInactive(err: unknown): boolean {
  return err instanceof ScormHttpError && err.status === 403 && err.code === 'dispatch_inactive';
}

export class DispatchesClient {
  readonly http: HttpClient;

  constructor(opts: HttpClientOptions | HttpClient) {
    this.http = opts instanceof HttpClient ? opts : new HttpClient(opts);
  }

  /** Not retried, so a flaky engine cannot create two dispatches. */
  create(body: CreateDispatchRequest, options?: Signal): Promise<Dispatch> {
    return this.http.post<Dispatch>('dispatches', body, { retries: 0, ...sig(options) });
  }

  /** The tenant's dispatches, newest first. */
  list(
    query: { lessonId?: string; chapterId?: string; topicId?: string; groupId?: string } = {},
    options?: Signal,
  ): Promise<{ data: Dispatch[] }> {
    return this.http.get<{ data: Dispatch[] }>('dispatches', { query: { ...query }, ...sig(options) });
  }

  get(dispatchId: string, options?: Signal): Promise<Dispatch> {
    return this.http.get<Dispatch>(`dispatches/${enc(dispatchId)}`, sig(options));
  }

  /** Only the fields sent change. A revoked dispatch answers `409 dispatch_revoked`. */
  update(dispatchId: string, body: UpdateDispatchRequest, options?: Signal): Promise<Dispatch> {
    return this.http.patch<Dispatch>(`dispatches/${enc(dispatchId)}`, body, sig(options));
  }

  /** Permanent; revoking twice is a no-op. Running attempts stop at their next runtime call. */
  revoke(dispatchId: string, options?: Signal): Promise<Dispatch> {
    return this.http.delete<Dispatch>(`dispatches/${enc(dispatchId)}`, sig(options));
  }

  /**
   * The SCORM package to upload to the external LMS. Its loader calls back to
   * this client's `baseUrl`, so use the engine's public URL.
   *
   * With `embed` the package carries the lessons' course content (each
   * course's current release) instead of streaming it from the engine; it
   * answers `409 content_not_embeddable` or `409 package_too_large` when that
   * isn't possible.
   */
  async download(dispatchId: string, options?: Signal & { embed?: boolean }): Promise<Blob> {
    const res = await this.http.raw({
      method: 'GET',
      path: `dispatches/${enc(dispatchId)}/download`,
      headers: { accept: 'application/zip' },
      ...(options?.embed ? { query: { embed: 1 } } : {}),
      ...sig(options),
    });
    return res.blob();
  }

  /**
   * What the package's loader does: start or resume the external learner's
   * attempt. Authenticated by the dispatch key, not the API key.
   */
  launch(dispatchId: string, body: DispatchLaunchRequest, options?: Signal): Promise<DispatchLaunch> {
    return this.http.post<DispatchLaunch>(`dispatches/${enc(dispatchId)}/launch`, body, sig(options));
  }

  /** Users, completion and certificates for one dispatch (one portal). */
  analytics(dispatchId: string, options?: Signal): Promise<DispatchAnalytics> {
    return this.http.get<DispatchAnalytics>(`analytics/dispatches/${enc(dispatchId)}`, sig(options));
  }

  /** Not retried, so a flaky engine cannot create two groups. */
  createGroup(body: CreateDispatchGroupRequest, options?: Signal): Promise<DispatchGroup> {
    return this.http.post<DispatchGroup>('dispatch-groups', body, { retries: 0, ...sig(options) });
  }

  /** The tenant's dispatch groups, newest first. */
  listGroups(
    query: { lessonId?: string; chapterId?: string; topicId?: string } = {},
    options?: Signal,
  ): Promise<{ data: DispatchGroup[] }> {
    return this.http.get<{ data: DispatchGroup[] }>('dispatch-groups', { query: { ...query }, ...sig(options) });
  }

  getGroup(groupId: string, options?: Signal): Promise<DispatchGroup> {
    return this.http.get<DispatchGroup>(`dispatch-groups/${enc(groupId)}`, sig(options));
  }

  /** Re-keyed packages must be downloaded again. */
  updateGroup(groupId: string, body: UpdateDispatchGroupRequest, options?: Signal): Promise<DispatchGroup> {
    return this.http.patch<DispatchGroup>(`dispatch-groups/${enc(groupId)}`, body, sig(options));
  }

  /** Revokes every dispatch in the group; the group stays and can take new dispatches. */
  revokeGroup(groupId: string, options?: Signal): Promise<DispatchGroup> {
    return this.http.delete<DispatchGroup>(`dispatch-groups/${enc(groupId)}`, sig(options));
  }

  /** Totals across the group plus a per-portal leaderboard. */
  groupAnalytics(groupId: string, options?: Signal): Promise<DispatchGroupAnalytics> {
    return this.http.get<DispatchGroupAnalytics>(`analytics/dispatch-groups/${enc(groupId)}`, sig(options));
  }
}
