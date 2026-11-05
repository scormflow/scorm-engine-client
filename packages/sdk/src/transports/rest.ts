import { HttpClient, type HttpClientOptions } from '../http/http-client.js';
import type {
  CommitIssue,
  CommitOptions,
  CommitResult,
  RuntimeState,
  RuntimeSummary,
  ScormEntry,
  ScormLearner,
  ScormTransport,
  ScormVersion,
  TerminateOptions,
} from '../transport.js';

export type RestTransportOptions = HttpClientOptions;

/** Request body for {@link RestTransport.startAttempt}. */
export interface StartAttemptRequest {
  learnerId: string;
  learnerName?: string;
  /**
   * Target SCO by manifest `identifier` (`Course.scos[].identifier`); defaults to
   * the primary entry. Open attempts resume per SCO; an unknown one is a 404.
   */
  scoId?: string;
  mode?: 'normal' | 'browse' | 'review';
  /** Force a new attempt instead of resuming an open one. */
  restart?: boolean;
  /**
   * Launch the course as this lesson of a topic. A paid lesson without an
   * entitlement is refused with a 403 `locked` (see `isLessonLocked`), as are the
   * attempt's later runtime calls if the entitlement is revoked or expires.
   */
  lessonId?: string;
}

/** Response from starting or resuming an attempt. */
export interface StartAttemptResult {
  attemptId: string;
  resumed: boolean;
  version: ScormVersion;
  entry?: ScormEntry;
  launch?: {
    learnerId: string;
    learnerName?: string;
    mode?: string;
    totalTime?: string;
    masteryScore?: number | null;
  };
  /** Previously-committed CMI snapshot to rehydrate the SCO (empty for new attempts). */
  cmi: Record<string, unknown>;
}

/** One queued commit sent to {@link RestTransport.sync}. */
export interface SyncCommit {
  /** Client-assigned, strictly increasing per attempt. */
  seq: number;
  values: Record<string, unknown>;
  terminate?: boolean;
  /** ISO 8601 time the commit was recorded. */
  recordedAt?: string;
}

/** How the engine reconciled one queued commit. */
export type SyncCommitStatus = 'applied' | 'duplicate' | 'conflict';

export interface SyncCommitOutcome {
  seq: number;
  status: SyncCommitStatus;
  terminated: boolean;
  suspended: boolean;
  errors: CommitIssue[];
  warnings: CommitIssue[];
}

/** Response from {@link RestTransport.sync}. */
export interface SyncResult {
  /** The attempt's highest applied `seq` after reconciliation. */
  lastCommitSeq: number | null;
  /** One outcome per submitted commit, in `seq` order. */
  results: SyncCommitOutcome[];
  /** Rollup after the last applied or duplicate commit; null if all conflicted. */
  summary: RuntimeSummary | null;
}

interface RuntimeStateDto {
  attemptId: string;
  version: ScormVersion;
  status?: string;
  cmi: Record<string, unknown>;
  entry?: ScormEntry;
  learner?: { id: string; name?: string | null };
  lastCommitSeq?: number | null;
}

interface CommitResponseDto {
  ok: boolean;
  terminated?: boolean;
  suspended?: boolean;
  duplicate?: boolean;
  errors?: CommitIssue[];
  warnings?: CommitIssue[];
  summary?: RuntimeSummary;
}

/**
 * Talks to a `scorm-engine` backend.
 *
 * Maps the transport verbs onto the engine's REST surface:
 *  - `initialize` → `GET  /attempts/{id}/runtime`   (CMI snapshot for hydration)
 *  - `commit`     → `POST /attempts/{id}/commit`     (batched SetValue replay)
 *  - `terminate`  → `POST /attempts/{id}/commit` with `terminate: true`
 *
 * Starting/resuming an attempt is a separate concern from the runtime loop and
 * lives on {@link RestTransport.startAttempt}. The `HttpClient` is exposed via
 * {@link RestTransport.http} so higher-level resource clients can reuse the same
 * auth + retry configuration.
 */
export class RestTransport implements ScormTransport {
  readonly http: HttpClient;

  constructor(opts: RestTransportOptions | HttpClient) {
    this.http = opts instanceof HttpClient ? opts : new HttpClient(opts);
  }

  /** Start or resume an attempt for a learner against a course. */
  async startAttempt(
    courseId: string,
    body: StartAttemptRequest,
    options?: { signal?: AbortSignal },
  ): Promise<StartAttemptResult> {
    const dto = await this.http.post<StartAttemptResult & { cmi?: Record<string, unknown> }>(
      `courses/${encodeURIComponent(courseId)}/attempts`,
      body,
      options?.signal ? { signal: options.signal } : {},
    );
    return { ...dto, cmi: dto.cmi ?? {} };
  }

  async initialize(attemptId: string, options?: { signal?: AbortSignal }): Promise<RuntimeState> {
    const dto = await this.http.get<RuntimeStateDto>(
      `attempts/${encodeURIComponent(attemptId)}/runtime`,
      options?.signal ? { signal: options.signal } : {},
    );
    const result: RuntimeState = {
      attemptId: dto.attemptId,
      version: dto.version,
      cmi: dto.cmi ?? {},
    };
    if (dto.status !== undefined) result.status = dto.status;
    if (dto.entry !== undefined) result.entry = dto.entry;
    if (dto.lastCommitSeq !== undefined) result.lastCommitSeq = dto.lastCommitSeq;
    if (dto.learner) {
      const learner: ScormLearner = { id: dto.learner.id };
      if (dto.learner.name != null) learner.name = dto.learner.name;
      result.learner = learner;
    }
    return result;
  }

  async commit(
    attemptId: string,
    values: Record<string, unknown>,
    options?: CommitOptions,
  ): Promise<CommitResult> {
    return this.postCommit(attemptId, values, false, options);
  }

  async terminate(
    attemptId: string,
    values?: Record<string, unknown>,
    options?: TerminateOptions,
  ): Promise<void> {
    await this.postCommit(attemptId, values ?? {}, true, options);
  }

  /**
   * Reconcile an offline commit queue (`POST /attempts/{id}/sync`). The engine
   * replays the commits in `seq` order and reports each as `applied`,
   * `duplicate` (already applied — drop it) or `conflict` (the attempt was
   * already finished — it can never apply).
   */
  async sync(
    attemptId: string,
    commits: SyncCommit[],
    options?: { signal?: AbortSignal },
  ): Promise<SyncResult> {
    return this.http.post<SyncResult>(
      `attempts/${encodeURIComponent(attemptId)}/sync`,
      { commits },
      options?.signal ? { signal: options.signal } : {},
    );
  }

  private async postCommit(
    attemptId: string,
    values: Record<string, unknown>,
    terminate: boolean,
    options?: CommitOptions | TerminateOptions,
  ): Promise<CommitResult> {
    const body: Record<string, unknown> = { values, terminate };
    if (options && 'seq' in options && options.seq !== undefined) body.seq = options.seq;
    if (options && 'recordedAt' in options && options.recordedAt !== undefined) {
      body.recordedAt = options.recordedAt;
    }
    const dto = await this.http.post<CommitResponseDto>(
      `attempts/${encodeURIComponent(attemptId)}/commit`,
      body,
      options?.signal ? { signal: options.signal } : {},
    );
    const result: CommitResult = { ok: dto.ok };
    if (dto.terminated !== undefined) result.terminated = dto.terminated;
    if (dto.suspended !== undefined) result.suspended = dto.suspended;
    if (dto.duplicate) result.duplicate = true;
    if (dto.errors && dto.errors.length > 0) result.errors = dto.errors;
    if (dto.warnings && dto.warnings.length > 0) result.warnings = dto.warnings;
    if (dto.summary) result.summary = dto.summary;
    return result;
  }
}
