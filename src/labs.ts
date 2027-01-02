import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod/v4';
import { ASKING_FOLDER } from './agentsHome.js';
import { textOf } from './askKeep.js';
import { TOO_OLD, type Leave, type NotSent, type Ready } from './askTries.js';
import { plainLine } from './console.js';
import type { Purse, Wanted } from './dayPurse.js';
import { replaceFile } from './durableFile.js';
import { NotAsked } from './gameInput.js';
import { callsNotMade, type MarketState } from './marketFile.js';
import { callProvider, PROVIDER, type Call, type Came } from './modelCall.js';
import { MODEL_ENTRANTS } from './modelEntrants.js';
import { isHttpError } from './modelTurn.js';
import { parsedJson } from './parsedJson.js';
import { MS_PER_SECOND } from './publicBoard.js';
import { shortEasternTime } from './slateDate.js';

/** A lab whose models are asked: the host that its calls go to, by which the files of this program name it, the variable that holds its key, its entrants and its call. */
export interface Lab {
  host: string;
  keyName: string;
  entrants: readonly string[];
  call: Call;
}

/** Every lab that is called. */
export const LABS: readonly Lab[] = [{ host: PROVIDER.host, keyName: PROVIDER.keyName, entrants: MODEL_ENTRANTS, call: callProvider }];

/** The file of how many calls each lab gets at once, by its host. */
export const CALLS_AT_ONCE_FILE = fileURLToPath(new URL('../operations/calls-at-once.json', import.meta.url));

const atOnceForm = z.record(z.string(), z.int().positive());

/** How many calls a lab gets at once by a file, or why it gets none. */
export function callsAtOnce(path: string, { host }: Lab): number | string {
  let text = '';
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return `${host} is not called: the file ${basename(path)}, which has the number of its calls at once, cannot be read.`;
  }
  return atOnceForm.safeParse(parsedJson(text)).data?.[host] ?? `${host} is not called: the file ${basename(path)} has no number of calls at once for it, a whole one above 0.`;
}

const TOO_MANY_REQUESTS = 429;
const SECONDS = /^\d+$/;

/** The time that a refusal for the rate names for the next call, in milliseconds: so many seconds from now, or a date as HTTP writes one. Null for one that names none. */
function timeNamed({ status, retryAfter }: Came, now: number): number | null {
  if (status !== TOO_MANY_REQUESTS || retryAfter === undefined) return null;
  const date = new Date(SECONDS.test(retryAfter) ? now + Number(retryAfter) * MS_PER_SECOND : Date.parse(retryAfter));
  const isTime = SECONDS.test(retryAfter) ? !Number.isNaN(date.getTime()) : date.toUTCString() === retryAfter;
  return isTime ? date.getTime() : null;
}

const FORM = 'lab-v1';
const timeForm = z.iso.datetime().nullable();
const fileForm = z.strictObject({ version: z.literal(FORM), downSince: timeForm, notBefore: timeForm });

/** What is known of a lab: since when it does not answer, or null while it does, and the time before which no call goes to it, or null. Both are in milliseconds. */
interface Standing {
  downSince: number | null;
  notBefore: number | null;
}

const NOTHING_KNOWN: Standing = { downSince: null, notBefore: null };
const msOf = (time: string | null): number | null => (time === null ? null : Date.parse(time));
const timeOf = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

/** What a lab's file says. One that is not there, or that cannot be read, says nothing. */
function standingIn(path: string): Standing {
  try {
    const { downSince, notBefore } = fileForm.parse(JSON.parse(readFileSync(path, 'utf8')));
    return { downSince: msOf(downSince), notBefore: msOf(notBefore) };
  } catch {
    return NOTHING_KNOWN;
  }
}

/** A place at a lab: how many of its calls the lab had not answered when the place was given. */
type Place = number;

/** An ask whose next call goes out once it has a place at its lab: the start of its game in milliseconds, the calls that are left for its market, and what it does with the place. */
export interface InLine {
  start: number;
  callsLeft: number;
  goes: (place: Place) => void;
}

/** A second call of an ask that is at work, with what ends its wait where it may not go out any more. */
interface Waiting extends InLine {
  ready: Ready;
  ends: (why: NotSent | typeof TOO_OLD) => void;
}

/** The end of an ask whose call has no place at its lab. It leaves nothing behind, and its market stays due. */
export class NoPlace extends NotAsked {}

/** What the gate of a lab gets from outside: the time in milliseconds, and where its lines go. */
export interface GateWorld {
  clock: () => number;
  says: (line: string) => void;
}

/**
 * The one way to a lab. A place at it is a call that is out, or one that is about to go out, and there are no more places
 * than the lab's number. While the lab does not answer there is one place alone, and one call for each look at the board.
 * Before a time that the lab named there is none.
 */
export class LabGate {
  readonly #path: string;
  #standing: Standing;
  #most = 0;
  #taken = 0;
  #unanswered = 0;
  #mayTry = false;
  #due: InLine[] = [];
  #waiting: Waiting[] = [];

  constructor(
    readonly lab: Lab,
    home: string,
    private readonly world: GateWorld,
  ) {
    this.#path = join(home, ASKING_FOLDER, `${lab.host}.json`);
    this.#standing = standingIn(this.#path);
  }

  /** Takes what one look at the board found: how many calls the lab gets at once by now, and the asks that are due, the one that goes first at the front. They take the place of those of the look before. */
  looks(most: number, due: readonly InLine[]): void {
    this.#standing = standingIn(this.#path);
    this.#most = most;
    this.#due = [...due];
    this.#mayTry = true;
    this.#letsGo();
  }

  /** Takes a place now for an ask. Null says that there is none. */
  takes(): Place | null {
    if (!this.#hasPlace()) return null;
    this.#taken += 1;
    return this.#unanswered;
  }

  /** Waits for a place for the second call of an ask. It gives the place once there is one, and otherwise why the call may not go out any more. */
  waits(ready: Ready, callsLeft: number): Promise<NotSent | typeof TOO_OLD | Place> {
    return new Promise((resolve) => {
      this.#waiting.push({ start: ready.start, callsLeft, ready, goes: resolve, ends: resolve });
      this.#letsGo();
    });
  }

  /** Whether a call may go out by a place that it got: not once the lab has left another call without an answer since. */
  stands(place: Place): boolean {
    return place === this.#unanswered;
  }

  /** Gives a place back, for the next ask in line. */
  givesBack(): void {
    this.#taken -= 1;
    this.#letsGo();
  }

  /** Makes a call, and notes whether the lab answered it. */
  async calls(body: string, key: string): Promise<Came> {
    this.#mayTry = false;
    const came = await this.lab.call(body, key);
    this.#notes(came);
    return came;
  }

  #hasPlace(): boolean {
    const { downSince, notBefore } = this.#standing;
    if (notBefore !== null && this.world.clock() < notBefore) return false;
    return downSince === null ? this.#taken < this.#most : this.#mayTry && this.#most > 0 && this.#taken === 0;
  }

  #letsGo(): void {
    this.#endsOldOnes();
    while (this.#hasPlace()) {
      const next = this.#next();
      if (next === undefined) return;
      this.#due = this.#due.filter((each) => each !== next);
      this.#waiting = this.#waiting.filter((each) => each !== next);
      this.#taken += 1;
      next.goes(this.#unanswered);
    }
  }

  #endsOldOnes(): void {
    const now = this.world.clock();
    for (const each of this.#waiting) {
      const why = each.ready.whyNot(now);
      if (why === null) continue;
      this.#waiting = this.#waiting.filter((other) => other !== each);
      each.ends(why);
    }
  }

  #next(): InLine | undefined {
    const isDown = this.#standing.downSince !== null;
    return [...this.#waiting, ...this.#due].sort((one, other) => (isDown ? other.callsLeft - one.callsLeft : 0) || one.start - other.start)[0];
  }

  #notes(came: Came): void {
    const now = this.world.clock();
    const { downSince, notBefore } = this.#standing;
    if (came.status !== null && !isHttpError(came)) {
      if (downSince === null) return;
      this.world.says(`${this.lab.host} answers again. It did not since ${shortEasternTime(downSince)}.`);
      return this.#keeps({ downSince: null, notBefore });
    }
    this.#mayTry = false;
    this.#unanswered += 1;
    const named = timeNamed(came, now);
    if (downSince === null) this.world.says(`${this.lab.host} does not answer: ${whyDown(came)}. ${whatFollows(named)}`);
    if (downSince === null || named !== null) this.#keeps({ downSince: downSince ?? now, notBefore: named === null ? notBefore : Math.max(named, notBefore ?? named) });
  }

  #keeps(standing: Standing): void {
    this.#standing = standing;
    try {
      replaceFile(this.#path, textOf({ version: FORM, downSince: timeOf(standing.downSince), notBefore: timeOf(standing.notBefore) }));
    } catch (error) {
      this.world.says(`What is known of ${this.lab.host} could not be kept, so the next run does not know it: ${String((error as NodeJS.ErrnoException).code)}.`);
    }
  }
}

const whyDown = ({ status, broken }: Came): string => (status === null ? `no answer of HTTP came (${plainLine(broken ?? 'the call ended')})` : `HTTP ${status}`);

const whatFollows = (named: number | null): string =>
  `${named === null ? '' : `It named ${shortEasternTime(named)} for the next call, and none goes to it before that. `}It gets one call at a time until one reaches its model.`;

/** What one ask that was let go calls its lab through. It has its place already: no call of it goes out without a place, and the place is given back once the call has come back or does not go out. */
export class Passage {
  #place: Place | null;

  constructor(
    private readonly gate: LabGate,
    place: Place,
  ) {
    this.#place = place;
  }

  /**
   * Gives leave to a call as the purse does, once there is a place for it. The second call of an ask, whose market has an
   * answer on the disk by then, waits for its place. The first call of an ask does not. A place that is gone by the time
   * at which the purse counts the call is no place: the call is not counted, and it needs another one.
   *
   * @throws {NoPlace}
   */
  async leave(wanted: Wanted, purse: Pick<Purse, 'leave'>, market: MarketState): Promise<Leave> {
    const place = this.#place ?? (await this.#another(wanted.ready, market));
    if (typeof place !== 'number') return place;
    this.#place = place;
    let isGone = false;
    const whyNot: Ready['whyNot'] = (at) => {
      isGone = !this.gate.stands(place);
      return isGone ? TOO_OLD : wanted.ready.whyNot(at);
    };
    const leave = await purse.leave({ ...wanted, ready: { ...wanted.ready, whyNot } });
    if (leave === TOO_OLD || 'why' in leave) this.ends();
    return isGone ? this.leave(wanted, purse, market) : leave;
  }

  async #another(ready: Ready, { came, calls }: MarketState): Promise<NotSent | typeof TOO_OLD | Place> {
    if (came !== null) return this.gate.waits(ready, callsNotMade(calls));
    const place = this.gate.takes();
    if (place === null) throw new NoPlace(`There is no place for a call to ${this.gate.lab.host}.`);
    return place;
  }

  /** Makes a call that got leave. */
  async call(body: string, key: string): Promise<Came> {
    try {
      return await this.gate.calls(body, key);
    } finally {
      this.ends();
    }
  }

  /** Gives back the place, where the ask still has one. */
  ends(): void {
    if (this.#place === null) return;
    this.#place = null;
    this.gate.givesBack();
  }
}
