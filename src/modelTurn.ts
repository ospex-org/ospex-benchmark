import { z } from 'zod/v4';
import { plainLine } from './console.js';
import type { Came } from './modelCall.js';

const HTTP_OK = 200;

/** How a turn ends that its model finished. Any other end is one that was cut off, paused or refused. */
const FINISHED = 'end_turn';

const TEXT = 'text';
const SEARCH = { type: 'server_tool_use', name: 'web_search' } as const;
/** What is said of a search whose results cannot be read. */
export const NO_RESULT = 'no result that can be read';

/** The provider's plain words: the texts that a record keeps of its count, the names of its fields, and its word for a search that failed. */
export const PLAIN_WORD = /^[a-z0-9_]{1,64}$/;
const DATA = 'data:';
const BYTE_ORDER_MARK = /^\uFEFF/;
const LINE_END = /\r\n|\n|\r/;
const EVENT_END = /(?:\r\n|\n|\r(?!\n)){2}/;

/** How deep the provider's count may be nested. One that is nested without a bound could not be written to a file. */
const MOST_NESTED = 20;

/** The provider's count: an object with fields of any name. The library's form of a record throws over one named `constructor`. */
const usageForm = z.looseObject({}).refine((usage) => isNestedWithin(MOST_NESTED, usage));
const errorForm = z.object({ type: z.literal('error'), error: z.object({ type: z.string(), message: z.string() }) });
const pieceForm = z.object({ text: z.string().optional(), partial_json: z.string().optional(), thinking: z.string().optional() });
const blockForm = pieceForm.extend({ type: z.string(), id: z.unknown(), name: z.unknown(), tool_use_id: z.unknown(), content: z.unknown() });
const queryForm = z.object({ query: z.string() });
const foundForm = z.union([z.array(z.object({ url: z.string(), title: z.string().nullable().default(null) })), z.object({ error_code: z.string() })]);

/** What is read of a stream. Each event of another type is passed over, as the provider asks. */
const eventForm = z.discriminatedUnion('type', [
  z.object({ type: z.literal('message_start'), message: z.object({ id: z.string(), model: z.string(), usage: usageForm }) }),
  z.object({ type: z.literal('content_block_start'), index: z.int(), content_block: blockForm }),
  z.object({ type: z.literal('content_block_delta'), index: z.int(), delta: pieceForm }),
  z.object({ type: z.literal('message_delta'), delta: z.object({ stop_reason: z.string().nullable() }), usage: usageForm }),
  z.object({ type: z.literal('message_stop') }),
  errorForm,
]);
type StreamEvent = z.infer<typeof eventForm>;

const READ_TYPES: ReadonlySet<unknown> = new Set(eventForm.options.map(({ shape }) => shape.type.value));

/** Each type of an event and of a block that the provider's reference names for this call. A record has no other type by its name. */
const NAMED_TYPES: ReadonlySet<unknown> = new Set([
  ...READ_TYPES,
  'content_block_stop',
  'ping',
  TEXT,
  'thinking',
  'redacted_thinking',
  'tool_use',
  SEARCH.type,
  'web_search_tool_result',
  'web_fetch_tool_result',
  'code_execution_tool_result',
  'bash_code_execution_tool_result',
  'text_editor_code_execution_tool_result',
  'tool_search_tool_result',
  'container_upload',
]);
const ANOTHER_TYPE = 'another type';

/** A search that a model ran: its query as it was sent, each result's address and title as the provider gives them, and why there are none. */
export interface Search {
  query: string;
  found: { url: string; title: string | null }[];
  failed: string | null;
}

/** A block of a turn, with its text put together from every piece of it, and the rest of it as the provider gave it. */
interface Block {
  type: string;
  text: string;
  id?: unknown;
  name?: unknown;
  tool_use_id?: unknown;
  content?: unknown;
}

/** What was read of a body, as a record keeps it: no text of it is in pieces, and no part that was not read is in it. */
export interface BodyRead {
  blocks: Pick<Block, 'type' | 'text'>[];
  /** How the turn ended, as the provider names it, or null when that did not come. */
  stop: string | null;
  /** The error that the provider gave, or null. */
  error: { type: string; message: string } | null;
  /** The events that were not read, by their type alone. */
  passedOver: { type: string; count: number }[];
  /** The length of a body of which nothing was read, in bytes of UTF-8, and null for any other. */
  bytes: number | null;
}

/** Why a turn gave no answer, in words of ours alone. */
export const NO_ANSWER = ['http error', 'provider error', 'broke off', 'cut off', 'not finished', 'no text', 'not read', 'not checked'] as const;

/** What one call to a model gave. */
export interface Turn {
  /** The provider's id of the turn, and the model that it names. */
  id: string | null;
  model: string | null;
  /** The provider's own count of what the turn used, or null when the turn had no end. */
  usage: Record<string, unknown> | null;
  read: BodyRead;
  searches: Search[];
  /** The last text of a finished turn, or null. */
  answer: string | null;
  /** Why there is no finished answer, or null: with what the provider said, and as one word of ours. */
  why: string | null;
  noAnswer: (typeof NO_ANSWER)[number] | null;
}

/** Whether the provider answered a call with an error of HTTP, before any model did. */
export const isHttpError = ({ status }: Came): boolean => status !== null && status !== HTTP_OK;

/** Reads what came back of a call. Only a turn that the model finished gives an answer. */
export function readTurn(came: Came): Turn {
  const stream = readStream(came.body);
  const { id, model, usage, stop, error } = stream;
  const blocks = [...stream.blocks.values()];
  const answer = blocks.filter(({ type }) => type === TEXT).at(-1)?.text ?? '';
  const { why, noAnswer } = whyUnfinished(came, stream, answer);
  const read = {
    blocks: blocks.map(({ type, text }) => ({ type: namedType(type), text })),
    stop,
    error,
    passedOver: [...stream.passedOver].map(([type, count]) => ({ type, count })),
    bytes: stream.isRead ? null : Buffer.byteLength(came.body),
  };
  return { id, model, usage, read, searches: searchesIn(blocks), answer: why === null ? answer : null, why: why === null ? null : plainLine(why), noAnswer };
}

/** The turn of a call whose body could not be read, with why. */
export const turnNotRead = ({ body }: Came, why: string): Turn => ({
  id: null,
  model: null,
  usage: null,
  read: { blocks: [], stop: null, error: null, passedOver: [], bytes: Buffer.byteLength(body) },
  searches: [],
  answer: null,
  why,
  noAnswer: 'not read',
});

function searchesIn(blocks: readonly Block[]): Search[] {
  const calls = blocks.filter(({ type, name }) => type === SEARCH.type && name === SEARCH.name);
  return calls.map(({ id, text }) => {
    const { data } = foundForm.safeParse(blocks.find((block) => block.tool_use_id === id)?.content);
    const query = queryForm.safeParse(jsonOf(text)).data?.query ?? text;
    return Array.isArray(data) ? { query, found: data, failed: null } : { query, found: [], failed: data?.error_code ?? NO_RESULT };
  });
}

interface Stream {
  id: string | null;
  model: string | null;
  usage: Record<string, unknown> | null;
  blocks: Map<number, Block>;
  stop: string | null;
  error: BodyRead['error'];
  passedOver: Map<string, number>;
  isRead: boolean;
  hasEnd: boolean;
  isWhole: boolean;
}

function whyUnfinished(came: Came, { hasEnd, isWhole, stop, error }: Stream, answer: string): { why: string | null; noAnswer: Turn['noAnswer'] } {
  const { status, broken } = came;
  const said = error === null ? null : `${error.type}: ${error.message}`;
  if (isHttpError(came)) return { why: `the provider answered with HTTP ${status}${said === null ? '' : `, ${said}`}`, noAnswer: 'http error' };
  if (said !== null) return { why: `the provider ended the turn with ${said}`, noAnswer: 'provider error' };
  const isEnded = hasEnd && isWhole;
  if (!isEnded && broken === null) return { why: 'the answer stopped before the turn ended', noAnswer: 'cut off' };
  if (!isEnded) return { why: `the call broke off: ${broken}`, noAnswer: 'broke off' };
  if (stop !== FINISHED) return { why: `the turn was not finished: ${stop}`, noAnswer: 'not finished' };
  return answer.trim() === '' ? { why: 'the turn has no text', noAnswer: 'no text' } : { why: null, noAnswer: null };
}

function readStream(body: string): Stream {
  const none = { id: null, model: null, usage: null, stop: null, error: null };
  const stream: Stream = { ...none, blocks: new Map(), passedOver: new Map(), isRead: false, hasEnd: false, isWhole: true };
  let started = {};
  for (const data of eventsIn(body)) {
    const event = readEvent(data);
    if (event === null || event === undefined) {
      const type = namedType(typeOf(data));
      stream.passedOver.set(type, (stream.passedOver.get(type) ?? 0) + 1);
      stream.isWhole &&= event === undefined;
      continue;
    }
    stream.isRead = true;
    if (event.type === 'message_start') {
      ({ id: stream.id, model: stream.model, usage: started } = event.message);
    } else if (event.type === 'content_block_start') {
      stream.blocks.set(event.index, { ...event.content_block, text: pieceOf(event.content_block) });
    } else if (event.type === 'content_block_delta') {
      const block = stream.blocks.get(event.index) ?? { type: '', text: '' };
      stream.blocks.set(event.index, { ...block, text: `${block.text}${pieceOf(event.delta)}` });
    } else if (event.type === 'message_delta') {
      stream.stop = event.delta.stop_reason;
      stream.usage = { ...started, ...event.usage };
    } else if (event.type === 'message_stop') {
      stream.hasEnd = true;
    } else {
      stream.error = event.error;
    }
  }
  return stream;
}

const pieceOf = ({ text, partial_json: json, thinking }: z.infer<typeof pieceForm>): string => text ?? json ?? thinking ?? '';

const namedType = (type: unknown): string => (typeof type === 'string' && NAMED_TYPES.has(type) ? type : ANOTHER_TYPE);

const typeOf = (data: unknown): unknown => ((data ?? {}) as { type?: unknown }).type;

const isNestedWithin = (levels: number, value: unknown): boolean =>
  typeof value !== 'object' || value === null || (levels > 0 && Object.values(value).every((each) => isNestedWithin(levels - 1, each)));

/** The data of each event of a body, undefined for one whose data is no JSON. A body that is JSON as a whole is one event. */
function eventsIn(body: string): unknown[] {
  const text = body.replace(BYTE_ORDER_MARK, '');
  const whole = jsonOf(text);
  return whole === undefined ? text.split(EVENT_END).flatMap(dataOf) : [whole];
}

/** The data of a part of a stream, in a list. A part with no line of data is no event, and its list is empty. */
function dataOf(part: string): unknown[] {
  const lines = part.split(LINE_END).filter((line) => line.startsWith(DATA));
  return lines.length === 0 ? [] : [jsonOf(lines.map((line) => line.slice(DATA.length)).join('\n'))];
}

/** An event as it is read here, null for one that is cut off or has another form, and undefined for one that is passed over. */
function readEvent(data: unknown): StreamEvent | null | undefined {
  return data === undefined || READ_TYPES.has(typeOf(data)) ? (eventForm.safeParse(data).data ?? null) : undefined;
}

/** A text read as JSON, or undefined when it is none. */
function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
