/**
 * xAPI (Tin Can) package hosting against the engine's `/tincan` REST surface:
 * import, list, delete and launch ZIPs that carry a `tincan.xml` instead of an
 * `imsmanifest.xml`. Check an upload first with
 * `client.courses.validate(file, { accept: 'any' })`.
 */
import type { Cmi5Learner } from './cmi5.js';
import { HttpClient, type HttpClientOptions } from './http/http-client.js';
import type { TincanActivity } from './resources.js';
import type { XapiAgent } from './xapi.js';

export interface TincanCourse {
  id: string;
  title: string;
  description: string | null;
  /** Id (IRI) of the activity whose `<launch>` is the entry point. */
  launchActivityId: string;
  /** Package-relative (or absolute) launch URL, as declared in `tincan.xml`. */
  launchUrl: string;
  activities: TincanActivity[];
  createdAt: string;
  updatedAt: string;
}

export interface TincanCourseList {
  data: TincanCourse[];
  pagination: { nextCursor: string | null; hasMore: boolean };
}

/** Same learner shapes as cmi5; pass `registration` to resume one. */
export type TincanLaunchRequest = { registration?: string } & Cmi5Learner;

export interface TincanLaunchResult {
  /** Open this. It carries `endpoint`, `auth`, `actor`, `registration` and `activity_id`. */
  url: string;
  registration: string;
  /** When the LRS and content tokens in `url` stop working. */
  expiresAt: string;
}

/**
 * A registration's progress, read from its statements. `completed`, `success`
 * and `score` come from statements about the launch activity.
 */
export interface TincanRegistration {
  registration: string;
  courseId: string;
  /** Actor of the registration's first statement. */
  actor: XapiAgent;
  completed: boolean;
  /** `passed` → true, `failed` → false, null until the content reports either. */
  success: boolean | null;
  /** Latest scaled score, -1..1. */
  score: number | null;
  statementCount: number;
  firstStatementAt: string;
  lastStatementAt: string;
}

export interface TincanRegistrationList {
  data: TincanRegistration[];
  pagination: { nextCursor: string | null; hasMore: boolean };
}

/** A registration that was launched but has not sent a statement yet. */
export interface TincanUnstartedRegistration {
  registration: string;
  courseId: string;
  /** Inverse-functional identifier of the latest launch's learner, e.g. `mbox:mailto:ada@example.com`. */
  actorIfi: string;
  launchCount: number;
  firstLaunchedAt: string;
  lastLaunchedAt: string;
}

export interface TincanUnstartedRegistrationList {
  data: TincanUnstartedRegistration[];
  pagination: { nextCursor: string | null; hasMore: boolean };
}

/** Totals over every registration of a course. */
export interface TincanCourseSummary {
  courseId: string;
  /** Registrations with statements, as in `listRegistrations()`. */
  registrations: number;
  /** As in `listUnstartedRegistrations()`. */
  unstartedRegistrations: number;
  completed: number;
  passed: number;
  failed: number;
  /** Mean of the registrations' latest scaled scores; null when none reported one. */
  averageScore: number | null;
  lastStatementAt: string | null;
}

export interface TincanLaunch {
  id: string;
  createdAt: string;
  /** When the launch's `auth` and content tokens expire. */
  expiresAt: string;
  revokedAt: string | null;
}

export interface TincanLaunchList {
  data: TincanLaunch[];
}

export interface TincanRevokeResult {
  registration: string;
  /** Launches revoked by this call; 0 when they already were. */
  revoked: number;
}

type Signal = { signal?: AbortSignal };

const sig = (o?: Signal) => (o?.signal ? { signal: o.signal } : {});
const enc = encodeURIComponent;

export class TincanClient {
  readonly http: HttpClient;

  constructor(opts: HttpClientOptions | HttpClient) {
    this.http = opts instanceof HttpClient ? opts : new HttpClient(opts);
  }

  listCourses(options?: Signal): Promise<TincanCourseList> {
    return this.http.get<TincanCourseList>('tincan/courses', sig(options));
  }

  getCourse(courseId: string, options?: Signal): Promise<TincanCourse> {
    return this.http.get<TincanCourse>(`tincan/courses/${enc(courseId)}`, sig(options));
  }

  /**
   * Import a ZIP with `tincan.xml` at its root. A relative launch URL must name
   * a file in the package, or the engine answers `422 missing_launch_file`.
   */
  importCourse(file: Blob, options: { title?: string } & Signal = {}): Promise<TincanCourse> {
    const form = new FormData();
    form.append('file', file);
    if (options.title) form.append('title', options.title);
    return this.http.request<TincanCourse>({ path: 'tincan/courses', method: 'POST', body: form, ...sig(options) });
  }

  deleteCourse(courseId: string): Promise<void> {
    return this.http.delete<void>(`tincan/courses/${enc(courseId)}`);
  }

  /**
   * Launch a course for a learner. The URL's `auth` token only reaches the
   * LRS for this learner and registration; anything else is a `403`.
   */
  launch(courseId: string, body: TincanLaunchRequest, options?: Signal): Promise<TincanLaunchResult> {
    return this.http.post<TincanLaunchResult>(`tincan/courses/${enc(courseId)}/launch`, body, sig(options));
  }

  /**
   * Registration counts, completed / passed / failed totals and the mean score.
   * `actor` or `learnerId` narrows it to one learner's statements and launches.
   */
  getSummary(
    courseId: string,
    query: { actor?: XapiAgent; learnerId?: string } = {},
    options?: Signal,
  ): Promise<TincanCourseSummary> {
    return this.http.get<TincanCourseSummary>(`tincan/courses/${enc(courseId)}/summary`, {
      query: { agent: query.actor ? JSON.stringify(query.actor) : undefined, learnerId: query.learnerId },
      ...sig(options),
    });
  }

  /**
   * Registrations that have statements, most recently active first (default 50,
   * at most 100). A launch the content never reported to is not listed.
   * `actor` or `learnerId` narrows it to one learner.
   */
  listRegistrations(
    courseId: string,
    query: { actor?: XapiAgent; learnerId?: string; limit?: number } = {},
    options?: Signal,
  ): Promise<TincanRegistrationList> {
    return this.http.get<TincanRegistrationList>(`tincan/courses/${enc(courseId)}/registrations`, {
      query: {
        agent: query.actor ? JSON.stringify(query.actor) : undefined,
        learnerId: query.learnerId,
        limit: query.limit,
      },
      ...sig(options),
    });
  }

  /**
   * Registrations that were launched but never reported to, most recently
   * launched first (default 50, at most 100) — the ones `listRegistrations()`
   * leaves out. `actor` or `learnerId` narrows it to one learner's launches.
   */
  listUnstartedRegistrations(
    courseId: string,
    query: { actor?: XapiAgent; learnerId?: string; limit?: number } = {},
    options?: Signal,
  ): Promise<TincanUnstartedRegistrationList> {
    return this.http.get<TincanUnstartedRegistrationList>(`tincan/courses/${enc(courseId)}/unstarted-registrations`, {
      query: {
        agent: query.actor ? JSON.stringify(query.actor) : undefined,
        learnerId: query.learnerId,
        limit: query.limit,
      },
      ...sig(options),
    });
  }

  /** `404 registration_not_found` until the content has sent a statement. */
  getRegistration(courseId: string, registration: string, options?: Signal): Promise<TincanRegistration> {
    return this.http.get<TincanRegistration>(
      `tincan/courses/${enc(courseId)}/registrations/${enc(registration)}`,
      sig(options),
    );
  }

  /**
   * Every launch of a registration, newest first, revoked ones included.
   * Answers as soon as it is launched, before the content sends a statement.
   * `404 registration_not_found` if it was never launched.
   */
  listLaunches(courseId: string, registration: string, options?: Signal): Promise<TincanLaunchList> {
    return this.http.get<TincanLaunchList>(
      `tincan/courses/${enc(courseId)}/registrations/${enc(registration)}/launches`,
      sig(options),
    );
  }

  /**
   * Revoke every open launch of a registration: the LRS answers their `auth`
   * tokens with `401 invalid_session` and its content URLs stop loading.
   * Launching it again issues a new token.
   * `404 registration_not_found` if it was never launched.
   */
  revokeRegistration(courseId: string, registration: string, options?: Signal): Promise<TincanRevokeResult> {
    return this.http.post<TincanRevokeResult>(
      `tincan/courses/${enc(courseId)}/registrations/${enc(registration)}/revoke`,
      {},
      sig(options),
    );
  }
}
