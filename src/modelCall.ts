import type { ClientRequest, IncomingMessage } from 'node:http';
import { request as openHttps, type RequestOptions } from 'node:https';

/** Where a model is asked: its provider's own host, the version of its API, and the variable that holds the key. */
export const PROVIDER = { host: 'api.anthropic.com', path: '/v1/messages', version: '2026-10-21', keyName: 'ANTHROPIC_API_KEY' } as const;

const MS_PER_MINUTE = 60_000;

/** How long nothing may come before a call counts as dead. While a model works, its provider sends a sign of life about every 30 seconds. */
const SILENCE_MS = 10 * MS_PER_MINUTE;

/** What came back of one call. */
export interface Came {
  status: number | null;
  /** The provider's own id for the call. */
  id: string | null;
  /** The body as it came, up to where the call broke off when it did. */
  body: string;
  /** Why the call broke off, or null when it came to its end. */
  broken: string | null;
}

/** Sends the body of a request to a model's provider with its key, and gives what came back, also of a call that failed. */
export type Call = (body: string, key: string) => Promise<Came>;

type Open = (options: RequestOptions, answered: (response: IncomingMessage) => void) => ClientRequest;

/**
 * A call that opens its connection with `open`. No limit of time ends it while anything comes, and it follows no
 * redirect, so its key goes to that one host.
 */
export const callThrough =
  (open: Open, to: { host: string; port?: number }, silenceMs: number): Call =>
  (body, key) =>
    new Promise<Came>((resolve) => {
      const came: Omit<Came, 'body' | 'broken'> = { status: null, id: null };
      const parts: Buffer[] = [];
      const end = (broken: string | null): void => {
        clearTimeout(silence);
        resolve({ ...came, body: Buffer.concat(parts).toString('utf8'), broken });
      };
      const call = open({ ...to, path: PROVIDER.path, method: 'POST', agent: false, headers: headersOf(body, key) }, (response) => {
        silence.refresh();
        came.status = response.statusCode ?? null;
        came.id = [response.headers['request-id'] ?? []].flat()[0] ?? null;
        response.on('data', (part: Buffer) => {
          silence.refresh();
          parts.push(part);
        });
        response.on('end', () => end(null));
        response.on('error', (error) => end(whyOf(error)));
      });
      const silence = setTimeout(() => {
        end(`nothing came for ${silenceMs / MS_PER_MINUTE} minutes`);
        call.destroy();
      }, silenceMs);
      call.on('error', (error) => end(whyOf(error)));
      call.end(body);
    }).catch((error: Error) => ({ status: null, id: null, body: '', broken: whyOf(error) }));

const headersOf = (body: string, key: string) => ({
  'content-type': 'application/json',
  'content-length': Buffer.byteLength(body),
  'anthropic-version': PROVIDER.version,
  'x-api-key': key,
});

const whyOf = (error: NodeJS.ErrnoException): string => error.message || (error.code ?? error.name);

/** The call to the provider itself. */
export const callProvider: Call = callThrough(openHttps, { host: PROVIDER.host }, SILENCE_MS);
