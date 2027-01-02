import type { ClientRequest, IncomingMessage } from 'node:http';
import { request as openHttps, type RequestOptions } from 'node:https';
import { TLSSocket } from 'node:tls';

/** Where a model is asked: its provider's own host, the version of its API, and the variable that holds the key. */
export const PROVIDER = { host: 'api.anthropic.com', path: '/v1/messages', version: '2026-10-21', keyName: 'ANTHROPIC_API_KEY' } as const;

const MS_PER_MINUTE = 60_000;

/** How long nothing may come before a call counts as dead. While a model works, its provider sends a sign of life about every 30 seconds. */
const SILENCE_MS = 10 * MS_PER_MINUTE;

/**
 * The most bytes of a body that are taken. The most tokens that a request asks for come to about 4 MB with an event for
 * each of them, so this is several times the longest turn. A body of this length can be read and kept in 2 GB of memory,
 * and one without a bound could end the program before its record is written.
 */
const MOST_BYTES = 16 * 1024 * 1024;

/** What came back of one call. */
export interface Came {
  status: number | null;
  /** The provider's own id for the call. */
  id: string | null;
  /** The body as it came, up to where the call broke off when it did. */
  body: string;
  /** Why the call broke off, or null when it came to its end. */
  broken: string | null;
  /** Whether its connection ever stood, by https the secured one. Where that cannot be told it is true. */
  isConnected: boolean;
  /** The time that the provider named for the next call, as its header has it. It is there only where the header is. */
  retryAfter?: string;
}

/** Sends the body of a request to a model's provider with its key, and gives what came back, also of a call that failed. */
export type Call = (body: string, key: string) => Promise<Came>;

type Open = (options: RequestOptions, answered: (response: IncomingMessage) => void) => ClientRequest;

/**
 * A call that opens its connection with `open`. No limit of time ends it while anything comes, but a body of more than
 * `mostBytes` does. It follows no redirect, so its key goes to that one host.
 */
export const callThrough =
  (open: Open, to: { host: string; port?: number }, silenceMs: number, mostBytes: number): Call =>
  (body, key) =>
    new Promise<Came>((resolve) => {
      const came: Omit<Came, 'body' | 'broken'> = { status: null, id: null, isConnected: false };
      const parts: Buffer[] = [];
      let bytes = 0;
      const end = (broken: string | null): void => {
        clearTimeout(silence);
        resolve({ ...came, body: Buffer.concat(parts).toString('utf8'), broken });
      };
      const breakOff = (why: string): void => {
        end(why);
        call.destroy();
      };
      const call = open({ ...to, path: PROVIDER.path, method: 'POST', agent: false, headers: headersOf(body, key) }, (response) => {
        silence.refresh();
        came.isConnected = true;
        came.status = response.statusCode ?? null;
        came.id = [response.headers['request-id'] ?? []].flat()[0] ?? null;
        const named = response.headers['retry-after'];
        if (named !== undefined) came.retryAfter = named;
        response.on('data', (part: Buffer) => {
          bytes += part.length;
          if (bytes > mostBytes) return breakOff(`its body is longer than ${mostBytes} bytes`);
          silence.refresh();
          parts.push(part);
        });
        response.on('end', () => end(null));
        response.on('error', (error) => end(whyOf(error)));
      });
      const silence = setTimeout(() => breakOff(`nothing came for ${silenceMs / MS_PER_MINUTE} minutes`), silenceMs);
      call.on('socket', (socket) => socket.once(socket instanceof TLSSocket ? 'secureConnect' : 'connect', () => (came.isConnected = true)));
      call.on('error', (error) => end(whyOf(error)));
      call.end(body);
    }).catch((error: Error) => ({ status: null, id: null, body: '', broken: whyOf(error), isConnected: false }));

const headersOf = (body: string, key: string) => ({
  'content-type': 'application/json',
  'content-length': Buffer.byteLength(body),
  'anthropic-version': PROVIDER.version,
  'x-api-key': key,
});

const whyOf = (error: NodeJS.ErrnoException): string => error.message || (error.code ?? error.name);

/** The call to the provider itself. */
export const callProvider: Call = callThrough(openHttps, { host: PROVIDER.host }, SILENCE_MS, MOST_BYTES);
