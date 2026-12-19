# @scormflow/sdk

> Framework-agnostic TypeScript client for SCORM, xAPI, and cmi5. Pluggable transport — works with the [`scorm-engine`](https://github.com/scormflow/scorm-engine) backend, your own backend, or fully client-side via LocalStorage.

```bash
npm install @scormflow/sdk
```

## Quick start

```ts
import { ScormClient } from '@scormflow/sdk';

const client = new ScormClient({
  baseUrl: 'https://your-engine.example.com/v1',
  apiKey: process.env.SCORMFLOW_KEY!,
});

const { attemptId } = await client.attempts.start(courseId, { learnerId: 'u1' });

await client.runtime.initialize(attemptId);
await client.runtime.commit(attemptId, { 'cmi.score.raw': '85' });
await client.runtime.terminate(attemptId);
```

## Facade

`ScormClient` builds one `HttpClient` — base URL, auth, headers, retry policy,
timeouts, `onRequest` / `onResponse` interceptors — and shares it across its
namespaces:

| Namespace | Methods |
|-----------|---------|
| `client.courses` | `list()`, `get(id)`, `upload(file, { title, onProgress })`, `validate(file)` (full validation report, nothing stored), `delete(id)`, `launchUrl(id, { attemptId, scoId?, ttlSeconds? })` (signed iframe URL + attempt token), `versions` |
| `client.attempts` | `start(courseId, { learnerId, scoId, mode, restart })` — `scoId` is the SCO's manifest `identifier` |
| `client.runtime` | `initialize(attemptId)`, `commit(attemptId, values)`, `terminate(attemptId, values?)` |
| `client.analytics` | `overview()`, `course(id)`, `learner(id)` |
| `client.xapi` | the built-in LRS — see [xAPI](#xapi) |
| `client.cmi5` | cmi5 courses, registrations, launch, waive, learner preferences — see [cmi5](#cmi5) |
| `client.tincan` | xAPI (Tin Can) package import, list, delete, launch, registrations, their progress, launches and revocation — see [xAPI (Tin Can) packages](#xapi-tin-can-packages) |
| `client.webhooks` | webhook endpoints, test events, delivery log — see [Webhooks](#webhooks) |
| `client.certificates` | completion certificates, PDFs, revocation, public verification — see [Certificates](#certificates) |
| `client.events` | the live event stream (Server-Sent Events) — see [Live events](#live-events) |
| `client.plugins` | installed engine plugins, live activity, any plugin's routes — see [Plugins](#plugins) |

`client.http` (the shared `HttpClient`), `client.rest` (the `RestTransport`) and
`client.resources` (the `ResourceClient`) stay reachable for endpoints the
facade does not wrap.

Pass `transport` to run the SCORM loop somewhere other than the engine while
courses and analytics keep talking to it over REST:

```ts
import { ScormClient, LocalStorageTransport } from '@scormflow/sdk';

const client = new ScormClient({
  baseUrl: 'https://your-engine.example.com/v1',
  transport: new LocalStorageTransport(),
});
```

To play an engine-hosted course in `@scormflow/player` / `<ScormPlayer/>`, start
the attempt and ask for its launch URL on your server (both need the API key),
then hand the URL and token to the browser:

```ts
const { attemptId } = await client.attempts.start(courseId, { learnerId, scoId: 'ITEM-2' });
const { launchUrl, token } = await client.courses.launchUrl(courseId, { attemptId });
// Browser: launchUrl -> the player's iframe; token -> a RestTransport bearer for the runtime calls.
```

Every namespace is also usable standalone — `RestTransport` and
`ResourceClient` each accept either options or an existing `HttpClient`.

## Transports

| Transport | Use case | Backend required? |
|-----------|----------|-------------------|
| `RestTransport` | Default. Talks to a `scorm-engine` backend. | Yes |
| `LocalStorageTransport` | Browser-only persistence. Demos, offline learning, previews. | No |
| `MemoryTransport` | Tests and ephemeral previews. | No |

Bring your own by implementing the `ScormTransport` interface.

```ts
import type { ScormTransport } from '@scormflow/sdk';

class MyFirebaseTransport implements ScormTransport {
  async initialize(attemptId: string) { /* ... */ }
  async commit(attemptId: string, values: Record<string, unknown>) { /* ... */ }
  async terminate(attemptId: string, values?: Record<string, unknown>) { /* ... */ }
}
```

## xAPI

`client.xapi` (or a standalone `XapiClient`) covers the engine's built-in LRS:
statements, State documents, the Activity and Agent Profile resources, and the
Activity / Person lookups. The `X-Experience-API-Version` header every one of
those calls needs is added for you.

```ts
await client.xapi.storeStatements({
  actor: { mbox: 'mailto:ada@example.com' },
  verb: { id: 'http://adlnet.gov/expapi/verbs/completed' },
  object: { id: 'http://example.com/courses/intro' },
});

const page = await client.xapi.queryStatements({ agent, limit: 50 });
for await (const statements of client.xapi.iterateStatements({ agent })) {
  // `more` links are followed for you, page by page
}
```

Documents — `xapi.state`, `xapi.activityProfile` and `xapi.agentProfile` — share
one shape: `get` / `list` / `put` / `post` / `delete`. A read returns the body
*and* its `ETag`, so a safe read-modify-write is a two-liner:

```ts
const key = { activityId, agent, stateId: 'bookmark' };
const doc = await client.xapi.state.get<{ page: number }>(key);
await client.xapi.state.put(
  key,
  { page: (doc?.content.page ?? 0) + 1 },
  doc?.etag ? { ifMatch: doc.etag } : undefined,
);
```

Reading a document that does not exist returns `null` rather than throwing —
"no bookmark yet" is a normal first state, not an error. `post` merges into an
existing JSON document instead of replacing it.

## cmi5

Two halves, for the two sides of a cmi5 launch.

**LMS side — `client.cmi5`** (or a standalone `Cmi5Client`) drives the engine's
`/cmi5` surface with your API key:

```ts
const course = await client.cmi5.importCourse(zipFile); // ZIP with cmi5.xml, or a bare cmi5.xml
const reg = await client.cmi5.register({ courseId: course.id, learnerId: 'u-42' });

const { url, launchMethod } = await client.cmi5.launch(reg.id, { auId: course.aus[0].publisherId });
window.open(url); // or an <iframe> when launchMethod is 'AnyWindow'

const progress = await client.cmi5.getRegistration(reg.id); // per-AU and per-block satisfied
await client.cmi5.waive(reg.id, { auId, reason: 'Tested Out' });

// cmi5LearnerPreferences — per learner, read by every AU they launch
await client.cmi5.setLearnerPreferences({ learnerId: 'u-42' }, { languagePreference: 'fr-FR,en-US', audioPreference: 'off' });
```

`launch` is never retried — each call opens a new session and abandons the
previous one.

**AU side — `Cmi5AuSession`** runs inside the launched AU. It reads the launch
parameters, redeems the one-time fetch URL, loads `LMS.LaunchData`, and sends
the cmi5 defined statements with the session context, categories and duration
filled in. It talks to whichever LRS the launch URL names.

```ts
import { Cmi5AuSession } from '@scormflow/sdk';

const au = new Cmi5AuSession(); // reads location.href
await au.initialize();
const prefs = await au.learnerPreferences(); // { languagePreference, audioPreference } | null
if (au.launchMode === 'Normal') {
  await au.passed({ scaled: 0.92 });
  await au.completed();
}
await au.send({ verb: { id: 'http://adlnet.gov/expapi/verbs/experienced' } }); // "cmi5 allowed"
await au.terminate();
```

The session refuses, client-side, what the LMS would reject: moveOn verbs
outside Normal mode, a repeated `completed` / `passed`, a `passed` score below
the masteryScore, and anything after `terminate()`.

## xAPI (Tin Can) packages

**`client.tincan`** (or a standalone `TincanClient`) imports ZIPs that carry a
`tincan.xml` instead of an `imsmanifest.xml`:

```ts
const report = await client.courses.validate(zipFile, { accept: 'any' }); // packageType: 'xapi'
const course = await client.tincan.importCourse(zipFile, { title: 'Fire Safety' });
course.launchActivityId; // the activity whose <launch> is the entry point
course.launchUrl; // 'story.html'

await client.tincan.listCourses();
await client.tincan.deleteCourse(course.id);
```

A relative launch URL must name a file in the package, or the import fails
with `422 missing_launch_file`.

`launch()` returns a URL in the Tin Can launch convention (`endpoint`, `auth`,
`actor`, `registration`, `activity_id`), with engine-hosted files served from
`/tincan/content/<token>/…`:

```ts
const { url, registration } = await client.tincan.launch(course.id, { learnerId: 'u-42' });
window.open(url);
// later, resume the same registration
await client.tincan.launch(course.id, { learnerId: 'u-42', registration });
```

The `auth` token only reaches the built-in LRS for that learner and
registration: statements about anyone else, or in another registration, are a
`403`.

`getRegistration()` reads a registration's progress from its statements.
`completed`, `success` (`passed` / `failed`) and `score` come from statements
about the launch activity; a registration with no statements yet is a
`404 registration_not_found`:

```ts
const { completed, success, score } = await client.tincan.getRegistration(course.id, registration);
```

`listRegistrations()` returns the same summary for every registration with
statements, most recently active first (`limit` defaults to 50, at most 100):

```ts
const { data, pagination } = await client.tincan.listRegistrations(course.id, { limit: 20 });
```

Pass `actor` or `learnerId` (as for `launch()`) to list one learner's registrations:

```ts
const mine = await client.tincan.listRegistrations(course.id, { learnerId: 'u-42' });
```

`revokeRegistration()` cuts off every open launch of a registration: the LRS
answers their `auth` tokens with `401 invalid_session` and the engine stops
serving the package at their launch URLs. Statements already sent
are kept, and launching the registration again issues a new token:

```ts
const { revoked } = await client.tincan.revokeRegistration(course.id, registration);
```

`listLaunches()` returns every launch of a registration, newest first, with
`revokedAt` set on revoked ones. Unlike `getRegistration()` it answers before
the content has sent a statement:

```ts
const { data: launches } = await client.tincan.listLaunches(course.id, registration);
```

`listUnstartedRegistrations()` lists the registrations `listRegistrations()`
leaves out: launched, but the content has not sent a statement about the
course yet. Each entry carries the learner's IFI and its launch count, and it
takes the same `actor` / `learnerId` / `limit` filters:

```ts
const { data: unstarted } = await client.tincan.listUnstartedRegistrations(course.id, { learnerId: 'u-42' });
```

`getSummary()` totals a course: how many registrations have statements and
how many are still unstarted, how many completed, passed and failed, and the
mean of their scores (`null` until one reports a score):

```ts
const { registrations, unstartedRegistrations, passed, averageScore } = await client.tincan.getSummary(course.id);
```

Pass `{ learnerId }` or `{ actor }` to total one learner's registrations only:

```ts
const mine = await client.tincan.getSummary(course.id, { learnerId: 'u-42' });
```

## Webhooks

**Manage endpoints — `client.webhooks`** (or a standalone `WebhooksClient`):

```ts
const hook = await client.webhooks.create({
  url: 'https://example.com/hooks/scormflow',
  events: ['course.completed', 'cmi5.course.satisfied'], // or ['*']
});
saveSecret(hook.secret); // shown only here and on rotateSecret()

await client.webhooks.sendTest(hook.id);                     // → the delivery, after its first attempt
const log = await client.webhooks.listDeliveries(hook.id, { status: 'FAILED' });
await client.webhooks.retryDelivery(log.data[0]!.id);        // re-send a dead-lettered delivery
```

`create`, `sendTest`, `rotateSecret` and `retryDelivery` are never retried
client-side — each one has a visible effect.

**Receive them — `constructWebhookEvent`** checks `ScormFlow-Signature` against
the raw body and parses it. It uses Web Crypto, so it runs in Node ≥ 20, Deno,
Bun and edge runtimes:

```ts
import { constructWebhookEvent, WebhookSignatureError } from '@scormflow/sdk';

export async function POST(req: Request) {
  try {
    const event = await constructWebhookEvent(
      await req.text(),                       // the raw body — verify before parsing
      req.headers.get('scormflow-signature'),
      process.env.SCORMFLOW_WEBHOOK_SECRET!,
    );
    if (event.type === 'course.completed') await markComplete(event.data);
    return new Response(null, { status: 204 });
  } catch (err) {
    if (err instanceof WebhookSignatureError) return new Response('bad signature', { status: 400 });
    throw err;
  }
}
```

Delivery is at-least-once; dedupe on `event.id`. `verifyWebhookSignature` is the
boolean-returning building block if you parse the body yourself.

`objective.mastered` and `xapi.statement.stored` have typed payloads — pass
`ObjectiveMasteredEventData` / `XapiStatementStoredEventData` as the type
argument once you've narrowed on `event.type`:

```ts
const event = await constructWebhookEvent<XapiStatementStoredEventData>(raw, header, secret);
if (event.type === 'xapi.statement.stored') await index(event.data.statement);
```

`certificate.issued` / `certificate.revoked` carry `CertificateEventData`.

## Certificates

The engine issues one PDF certificate per attempt, the first time the attempt
is completed and not failed. `client.certificates` (or a standalone
`CertificatesClient`) reads and manages them:

```ts
// Learner-facing — these also work with the attempt's player token
const cert = await client.certificates.forAttempt(attemptId);      // null until issued
const pdf  = await client.certificates.attemptPdf(attemptId);      // Blob
const href = client.certificates.attemptPdfUrl(attemptId, { token, download: true });

// Admin — API key
const page = await client.certificates.list({ learnerId: 'learner-42', status: 'valid' });
await client.certificates.revoke(page.data[0]!.id, 'Issued in error');
const { certificate, created } = await client.certificates.issue(attemptId); // backfill; 409 if not eligible

// Public — anyone holding the printed code
const result = await client.certificates.verify('7KQ2-M9XD-4TPA');  // null if unknown; result.valid is false once revoked
```

## Live events

`client.events.stream()` follows the engine's `GET /events/stream` and calls
`onEvent` with each event as it happens — the same `WebhookPayload`
(`{ id, type, createdAt, data }`) a webhook delivery carries, so one handler can
serve both. It reads the stream with `fetch` (an `EventSource` can't send
`X-API-Key`), so it runs in Node ≥ 20, Deno, Bun, edge runtimes and browsers.

```ts
const stream = client.events.stream({
  types: ['course.completed', 'certificate.issued'],   // omit for every type
  onEvent: (event) => console.log(event.type, event.data),
  onStatus: (status) => console.log(status),           // open → reconnecting → open … → closed
  onError: (err) => console.warn(err),
});
// later
stream.close();
await stream.done;
```

Dropped connections are re-opened with exponential backoff (starting at the
server's `retry:` hint, capped by `retryMaxMs`); a `401` / `400` closes the
stream for good. Events raised while disconnected are **not** replayed — use
webhooks where every event must arrive, and dedupe on `event.id` if you use
both. The stream needs a tenant API key: keep it on your server (or proxy it)
rather than shipping the key to browsers. `parseSse(body)` is exported for
reading any other SSE response.

## Plugins

The engine can be extended with plugins (`buildApp({ plugins: [...] })` or
`PLUGINS=analytics`); each one's routes live under `/plugins/<name>`.

```ts
await client.plugins.list();            // [{ name: 'analytics', version: '1.0.0' }]
await client.plugins.has('analytics');  // true

// Built-in analytics plugin: per-minute event counts over a rolling window
const report = await client.plugins.activity({ minutes: 15 });
report.totals['course.completed'];      // completions in the last 15 minutes
report.timeline;                        // [{ minute, total, counts }], oldest first

// Any plugin's own routes, without writing a client for it
await client.plugins.get('slack', 'status');
await client.plugins.post('slack', 'test', { channel: '#training' });
```

`activity` rejects with a 404 `ScormHttpError` when the engine runs without the
analytics plugin — `isPluginMissing(err)` tells that case apart. Counts are kept
in the engine's memory and restart from zero when it restarts; the
`client.analytics` reports remain the record. Every call needs the API key.

## Session replay

The engine rebuilds an attempt's timeline from its commit log — location,
status, score, interaction, objective and suspend / resume changes — so reading
a replay needs nothing from the player:

```ts
const replay = await client.replay.attempt(attemptId);
replay.entries;      // [{ offsetSeconds, type: 'interaction.recorded', source: 'content', location, data }, …]
replay.visits;       // [{ location, enteredAt, leftAt, activeSeconds }]
replay.engagement;   // { score: 0–100, level, components: { progress, focus, interactivity }, … }

const heatmap = await client.replay.courseHeatmap(courseId, { limit: 100, since: '2026-10-01' });
heatmap.locations;   // per location: attempts reached, avg active time, interactions, dropOffs, pointer cells
```

For what happens between commits, a `ReplayRecorder` buffers capture events
and posts them with the attempt token (in the player, pass it as `replay` to
`mountScormPlayer`, which also records tab visibility, idle time and media):

```ts
const recorder = new ReplayRecorder({ replay: client.replay, attemptId, flushIntervalMs: 5000 });
recorder.navigate('slide-3');                     // only when the location changes
recorder.record('video.watched', { data: { percent: 90 } });
await recorder.flush({ keepalive: true });        // on pagehide
await recorder.stop();
```

Every event gets an id, so a retried batch is stored once. Network and 5xx
failures keep events (up to `maxBuffered`) for the next flush; a batch the
engine rejects as malformed is dropped; if the engine has capture turned off
(`isReplayCaptureDisabled(err)`) the recorder calls `onDisabled` and stops
recording. Reading replays and heatmaps needs the API key.

## Embedding without the SDK

When the learner's page shouldn't load this SDK at all, let the engine serve
the player. Mint an attempt-scoped token on your server (it needs the API key)
and send the browser only the URL:

```ts
const { url, expiresAt } = await client.embed.launch(attemptId, { ttlSeconds: 3600, replay: true });
// <iframe src={url} />  — the engine's /play page: hydrated SCORM API + the SCO

// Or host the SCO in your own page with the drop-in bridge:
const { token } = await client.embed.token(attemptId);
const src = client.embed.runtimeScriptUrl({ attemptId, token, replay: true });
// <script src={src}></script><iframe src="/course/index.html"></iframe>
```

`replay: true` (plus `pointer: true` for click positions) makes the served
bridge capture session-replay events itself; engines with capture turned off
ignore it. `playUrl` / `runtimeScriptUrl` only build URLs — no request.

## Health and readiness

Neither call needs credentials. `getReadiness()` resolves on both `200` and
`503` (the engine's "not ready" answer) and never retries, so it reports the
engine's state at that moment:

```ts
const { version } = await resources.getHealth();

const ready = await resources.getReadiness();
if (ready.status === 'not_ready') {
  console.warn('engine degraded', ready.checks); // { database: 'ok', storage: 'error' }
}
```

## Errors

Typed error hierarchy:

- `ScormError` — base
- `ScormHttpError` — non-2xx response, includes status + body
  - `ScormRateLimitError` — `429`: the tenant used up its request budget; carries `retryAfterMs` and `rateLimit`
- `ScormNetworkError` — fetch / connection failure
- `ScormTimeoutError` — request exceeded timeout
- `ScormAbortError` — caller cancelled the request

Retries with exponential backoff are built in for idempotent operations on retryable HTTP status codes.

### Rate limits

When the engine runs with `RATE_LIMIT_MAX`, every tenant gets a request budget
per window. A `429` request was never processed, so the client retries it
after the server's `Retry-After`, as long as that wait is no longer than
`maxRetryAfterMs` (default 30 s). Longer waits fail fast. When retries run out,
or the wait is too long, the request rejects with a `ScormRateLimitError`:

```ts
import { ScormRateLimitError, parseRateLimit } from '@scormflow/sdk';

try {
  await client.courses.list();
} catch (err) {
  if (err instanceof ScormRateLimitError) {
    console.warn(`throttled; retry in ${err.retryAfterMs} ms`, err.rateLimit);
  }
}

// Watch the remaining budget on every response:
const http = new HttpClient({
  baseUrl, apiKey,
  maxRetryAfterMs: 10_000,
  onResponse: (res) => {
    const budget = parseRateLimit(res.headers); // { limit, remaining, resetSeconds } | null
    if (budget && budget.remaining < 10) console.warn('close to the rate limit', budget);
  },
});
```

## Status

`0.0.1` — pre-1.0, API will churn. See the [roadmap](https://github.com/scormflow/scorm-engine-client#roadmap) for what's shipped and what's planned.

## License

MIT
