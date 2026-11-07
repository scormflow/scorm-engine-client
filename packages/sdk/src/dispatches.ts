/**
 * SCORM dispatch against the engine's `/dispatches` REST surface: re-export a
 * lesson as a thin SCORM package for a third-party LMS. The package holds no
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
  lessonId: string;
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

export interface CreateDispatchRequest {
  lessonId: string;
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

/** `data` of the `dispatch.created` and `dispatch.revoked` webhook events. */
export interface DispatchEventData {
  dispatchId: string;
  lessonId: string;
}

/** `data` of the `dispatch.launched` webhook event. */
export interface DispatchLaunchedEventData extends DispatchEventData {
  attemptId: string;
  /** The learner's id in the external LMS. */
  learnerId: string;
  /** Hostname the package was launched from, if the browser said. */
  portal: string | null;
  resumed: boolean;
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
  list(query: { lessonId?: string } = {}, options?: Signal): Promise<{ data: Dispatch[] }> {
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
   */
  async download(dispatchId: string, options?: Signal): Promise<Blob> {
    const res = await this.http.raw({
      method: 'GET',
      path: `dispatches/${enc(dispatchId)}/download`,
      headers: { accept: 'application/zip' },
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
}
