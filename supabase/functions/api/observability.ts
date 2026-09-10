/**
 * Where an unexpected failure goes, on top of the project logs.
 *
 * The reporting *decision* lives in `@argaman/server-core`: which failures are
 * worth reporting, what is stripped before they leave, and which request id
 * ties one to a log line. This file is only the transport, and it is here
 * rather than in the shared package for the same reason the database driver
 * is — the package runs under Deno in production and under Node in the
 * integration suite, and neither should carry the other's dependencies.
 *
 * No SDK. Sentry's envelope endpoint is a documented HTTPS POST, and one
 * `fetch` is easier to reason about than a dependency that brings its own
 * global state, its own scrubbing rules and its own idea of what to attach.
 * What is sent is exactly the entry the log received: already redacted, with
 * no request body, no headers and no personal data.
 *
 * With no DSN configured this is a no-op that says so once. That is the state
 * of every environment in this repository: a DSN is a credential, and
 * PRE_IMPLEMENTATION_CHECKLIST.md section 4 keeps credentials out of it.
 */

export type ErrorReporter = (entry: Record<string, unknown>) => void;

interface ParsedDsn {
  envelopeUrl: string;
  publicKey: string;
  projectId: string;
}

/**
 * Splits a DSN into the envelope endpoint and the key.
 *
 * `https://<publicKey>@<host>/<projectId>` becomes
 * `https://<host>/api/<projectId>/envelope/`. Returns null rather than
 * throwing: a malformed DSN must degrade to "no reporting", never to an API
 * that will not start.
 */
export function parseSentryDsn(dsn: string): ParsedDsn | null {
  try {
    const url = new URL(dsn);
    const projectId = url.pathname.replace(/^\//, '');
    if (url.username === '' || projectId === '') return null;
    return {
      envelopeUrl: `${url.protocol}//${url.host}/api/${projectId}/envelope/`,
      publicKey: url.username,
      projectId,
    };
  } catch {
    return null;
  }
}

/** The severity Sentry understands, from the level the router assigned. */
function levelOf(entry: Record<string, unknown>): string {
  return entry['level'] === 'error' ? 'error' : 'warning';
}

function messageOf(entry: Record<string, unknown>): string {
  const code = typeof entry['code'] === 'string' ? entry['code'] : 'INTERNAL_ERROR';
  const path = typeof entry['path'] === 'string' ? entry['path'] : '';
  const method = typeof entry['method'] === 'string' ? entry['method'] : '';
  return `${code} ${method} ${path}`.trim();
}

export interface SentryReporterOptions {
  dsn: string;
  environment: string;
  release: string;
  /** Injected so a test can drive this without a network. */
  fetchImpl?: typeof fetch;
  onTransportError?: (error: unknown) => void;
}

/**
 * A reporter that posts one envelope per failure.
 *
 * Deliberately fire-and-forget. An error report that delays the response, or
 * that fails and takes the request with it, would make the monitoring the
 * outage — so a transport failure is swallowed after being handed to the
 * caller's own logger.
 */
export function sentryReporter(options: SentryReporterOptions): ErrorReporter | null {
  const parsed = parseSentryDsn(options.dsn);
  if (parsed === null) return null;

  const send = options.fetchImpl ?? fetch;

  return (entry) => {
    const eventId = crypto.randomUUID().replace(/-/g, '');
    const sentAt = new Date().toISOString();
    const requestId = typeof entry['request_id'] === 'string' ? entry['request_id'] : undefined;

    const header = JSON.stringify({
      event_id: eventId,
      sent_at: sentAt,
      dsn: options.dsn,
    });
    const itemHeader = JSON.stringify({ type: 'event' });
    const event = JSON.stringify({
      event_id: eventId,
      timestamp: sentAt,
      platform: 'javascript',
      level: levelOf(entry),
      environment: options.environment,
      release: options.release,
      logger: 'argaman.api',
      message: { formatted: messageOf(entry) },
      // The correlation id, promoted to a tag so a support call quoting eight
      // characters can be searched for directly.
      tags: {
        ...(requestId === undefined ? {} : { request_id: requestId }),
        ...(typeof entry['code'] === 'string' ? { code: entry['code'] } : {}),
      },
      extra: entry,
    });

    try {
      void send(parsed.envelopeUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-sentry-envelope',
          'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${parsed.publicKey}, sentry_client=argaman/1.0`,
        },
        body: `${header}\n${itemHeader}\n${event}\n`,
      }).catch((error: unknown) => {
        options.onTransportError?.(error);
      });
    } catch (error) {
      options.onTransportError?.(error);
    }
  };
}
