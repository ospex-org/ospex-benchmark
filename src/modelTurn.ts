import { z } from 'zod/v4';
import { plainLine } from './console.js';
import type { Came } from './modelCall.js';

const HTTP_OK = 200;

/** How a turn ends that its model finished. Any other end is one that was cut off, paused or refused. */
const FINISHED = 'end_turn';

const TEXT = 'text';
const SEARCH = { type: 'server_tool_use', name: 'web_search' } as const;
const NO_RESULT = 'no result that can be read';
const DATA = 'data:';
const NAME = 'event:';
const BYTE_ORDER_MARK = /^\uFEFF/;
const LINE_END = /\r\n|\n|\r/;
const EVENT_END = /((?:\r\n|\n|\r(?!\n)){2})/;

const usageForm = z.record(z.string(), z.unknown());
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

/** A search that a model ran: its query as it was sent, each result's address and title as the provider gives them, and why there are none. */
export interface Search {
  query: string;
  found: { url: string; title: string | null }[];
  failed: string | null;
}

/** What one call to a model gave. */
export interface Turn {
  /** The provider's id of the turn, and the model that it names. */
  id: string | null;
  model: string | null;
  /** The provider's own count of what the turn used, or null when the turn had no end. */
  usage: Record<string, unknown> | null;
  searches: Search[];
  /** The last text of a finished turn, or null. */
  answer: string | null;
  /** Why there is no finished answer, or null. */
  why: string | null;
}

/** Reads what came back of a call. Only a turn that the model finished gives an answer. */
export function readTurn(came: Came): Turn {
  const stream = readStream(came.body);
  const { id, model, usage } = stream;
  const blocks = [...stream.blocks.values()];
  const answer = blocks.filter(({ type }) => type === TEXT).at(-1)?.text ?? '';
  const why = whyUnfinished(came, stream, answer);
  return { id, model, usage, searches: searchesIn(blocks), answer: why === null ? answer : null, why: why === null ? null : plainLine(why) };
}

function searchesIn(blocks: readonly Block[]): Search[] {
  const calls = blocks.filter(({ type, name }) => type === SEARCH.type && name === SEARCH.name);
  return calls.map(({ id, text }) => {
    const { data } = foundForm.safeParse(blocks.find((block) => block.tool_use_id === id)?.content);
    const query = queryForm.safeParse(jsonOf(text)).data?.query ?? text;
    return Array.isArray(data) ? { query, found: data, failed: null } : { query, found: [], failed: data?.error_code ?? NO_RESULT };
  });
}

/** A block of a turn with its text whole, and the rest of it as the provider gave it. */
interface Block {
  type: string;
  text: string;
  id?: unknown;
  name?: unknown;
  tool_use_id?: unknown;
  content?: unknown;
}

interface Stream {
  id: string | null;
  model: string | null;
  usage: Record<string, unknown> | null;
  blocks: Map<number, Block>;
  stop: string | null;
  error: string | null;
  hasEnd: boolean;
  isWhole: boolean;
}

function whyUnfinished({ status, broken }: Came, { hasEnd, isWhole, stop, error }: Stream, answer: string): string | null {
  if (status !== null && status !== HTTP_OK) return `the provider answered with HTTP ${status}${error === null ? '' : `, ${error}`}`;
  if (error !== null) return `the provider ended the turn with ${error}`;
  if (!hasEnd || !isWhole) return broken === null ? 'the answer stopped before the turn ended' : `the call broke off: ${broken}`;
  if (stop !== FINISHED) return `the turn was not finished: ${stop}`;
  return answer.trim() === '' ? 'the turn has no text' : null;
}

function readStream(body: string): Stream {
  const stream: Stream = { id: null, model: null, usage: null, blocks: new Map(), stop: null, error: null, hasEnd: false, isWhole: true };
  let started = {};
  for (const { data } of partsOf(body)) {
    const event = readEvent(data);
    if (event === undefined) continue;
    if (event === null) {
      stream.isWhole = false;
    } else if (event.type === 'message_start') {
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
      stream.error = said(event.error);
    }
  }
  return stream;
}

const pieceOf = ({ text, partial_json: json, thinking }: z.infer<typeof pieceForm>): string => text ?? json ?? thinking ?? '';

/** A part of a body: an event of a stream, the line ends between two events, or a body that is no stream. */
export interface Part {
  /** The value that it gives, null where it gives none, and undefined where that cannot be read. */
  data: unknown;
  /** The part written out again from what was read of it, or null where not all of it was read. */
  written: string | null;
}

/** Reads a body in its parts. One that is JSON as a whole is one part. */
export function partsOf(body: string): Part[] {
  const text = body.replace(BYTE_ORDER_MARK, '');
  const data = jsonOf(text);
  return data === undefined ? text.split(EVENT_END).map(partOf) : [{ data, written: JSON.stringify(data) }];
}

function partOf(came: string): Part {
  const lines = came.split(LINE_END).filter((line) => line !== '');
  const given = lines.filter((line) => line.startsWith(DATA)).map((line) => line.slice(DATA.length));
  if (given.length === 0) return { data: null, written: lines.length === 0 ? came : null };
  const data = jsonOf(given.join('\n'));
  const isRead = data !== undefined && lines.every((line) => line.startsWith(DATA) || line.startsWith(NAME));
  return { data, written: isRead ? eventText(data) : null };
}

/** An event as a stream has it, with the type in its data as its name. */
function eventText(data: unknown): string {
  const { type } = (data ?? {}) as { type?: unknown };
  return `${typeof type === 'string' ? `${NAME} ${type}\n` : ''}${DATA} ${JSON.stringify(data)}`;
}

/** An event as it is read here, null for one that is cut off or has another form, and undefined for one that is passed over. */
function readEvent(data: unknown): StreamEvent | null | undefined {
  const { type } = (data ?? {}) as { type?: unknown };
  return data === undefined || READ_TYPES.has(type) ? (eventForm.safeParse(data).data ?? null) : undefined;
}

/** A text read as JSON, or undefined when it is none. */
function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const said = ({ type, message }: { type: string; message: string }): string => `${type}: ${message}`;
