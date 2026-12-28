import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs, { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { AskWorld } from './askMain.js';
import { readPrices } from './modelCost.js';
import {
  argvOf,
  ask,
  AT_END,
  BLOCK,
  CANADIENS,
  CANADIENS_ANSWER,
  COST,
  EACH_STRUCK_OUT,
  escaped,
  EVERY_KEY,
  FACTS,
  filesUnder,
  KEYS,
  PART_OF_A_KEY,
  PISTONS,
  PISTONS_ANSWER,
  PLAIN,
  PROMPTS,
  provider,
  readJson,
  scored,
  SEARCH,
  SEARCHED,
  SPREAD_PICK,
  STAMP,
  streamOf,
  STRUCK_OUT,
  TOTAL_PICK,
  USED,
  type AskEnd,
} from './testFixtures/askBench.js';
import { pathsUsed } from './testFixtures/pathsUsed.js';
import { Bench, CAPTURED_AT_MS } from './testFixtures/picksBench.js';

const askAnswered = (bench: Bench, game: string, answer: unknown, over: Partial<AskWorld> = {}): Promise<AskEnd> =>
  ask(bench, argvOf(game), { ...scored(bench), call: provider(JSON.stringify(answer)).call, ...over });

const sha256Of = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');

test('what is sent: the bytes of the prompt, the input that --show prints, the model and its search, for both ways of entering', () =>
  Bench.use(async (bench) => {
    const { models, prompts } = scored(bench);
    for (const [entrant, tools] of [[SEARCH, { tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }] }], [PLAIN, {}]] as const) {
      const { call, sent } = provider(JSON.stringify(PISTONS_ANSWER));
      const shown = await ask(bench, argvOf(PISTONS, entrant, '--show'), { models, prompts });
      await ask(bench, argvOf(PISTONS, entrant), { models, prompts, call });
      await ask(bench, argvOf(PISTONS, entrant), { call });
      const drafted = entrant === SEARCH ? 'full-draft-1.txt' : 'plain-draft-1.txt';
      const files = [join(prompts, 'full-v1.txt'), join(PROMPTS, drafted)];
      assert.equal(sent.length, files.length);
      for (const [index, { body }] of sent.entries()) {
        const { schema } = body.output_config.format;
        assert.deepEqual(body, {
          model: 'claude-opus-5-6',
          max_tokens: 32000,
          stream: true,
          ...tools,
          output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
          messages: [{ role: 'user', content: [{ type: 'text', text: readFileSync(files[index] ?? '', 'utf8') }, { type: 'text', text: shown.out.at(-1) }] }],
        });
      }
    }
  }));

test('what is kept of an ask: its record, whole', () =>
  Bench.use(async (bench) => {
    const over = scored(bench);
    const body = `  ${JSON.stringify(PISTONS_ANSWER)}\n`;
    const shown = await ask(bench, argvOf(PISTONS, SEARCH, '--show'), over);
    const { call, sent } = provider(body);
    let now = CAPTURED_AT_MS;
    const end = await ask(bench, argvOf(PISTONS), { ...over, clock: () => now, call: (...args) => call(...args).finally(() => (now += 61_500)) });
    const files = [`answers/records/${SEARCH}.769.${STAMP}.json`, `answers/${SEARCH}.769.spread.json`, `answers/${SEARCH}.769.total.json`];
    const said = ['record: ', 'spread: away, ', 'total: under, '].map((what, index) => `${what}${files[index]}`);
    assert.deepEqual([end.code, end.err, end.out.map((line) => line.replaceAll('\\', '/'))], [0, [], said]);
    assert.deepEqual(filesUnder(bench), [...files].sort());
    assert.deepEqual(readJson(join(bench.home, files[0] ?? '')), {
      version: 'ask-record-v1',
      at: '2026-12-27T18:32:47.000Z',
      entrant: { entrant: SEARCH, model: 'claude-opus-5-6', prompt: 'full-v1.txt', search: { on: true, most: 5 }, effort: 'medium', mostOutput: 32000 },
      game: PISTONS,
      markets: ['spread', 'total'],
      block: BLOCK,
      prompt: { file: 'full-v1.txt', version: 'v1', sha256: sha256Of(join(over.prompts, 'full-v1.txt')) },
      given: { search: { on: true, most: 5 }, sheet: 'none', notebook: 'none' },
      input: { version: 'game-input-v1', sent: shown.out.at(-1) },
      stoppedBefore: [],
      tries: [{
        at: '2026-12-27T18:32:47.000Z',
        seconds: 61.5,
        sent: { to: 'https://api.anthropic.com/v1/messages', version: '2026-10-21', body: sent[0]?.body },
        call: 'req_made_up',
        status: 200,
        came: streamOf(body),
        broken: null,
        turn: 'msg_made_up',
        model: 'claude-opus-5-6',
        used: USED,
        cost: COST,
        price: readPrices()['claude-opus-5-6'],
        searches: [SEARCHED],
        noAnswer: null,
        faults: [],
      }],
      notAgain: null,
      answer: { version: 'answer-v1', came: body },
      check: { passed: true, faults: [] },
      cost: COST,
    });
  }));

test('what is kept of an ask: for each market the answer that picks reads, what was said of it, and its record by name and SHA-256', () =>
  Bench.use(async (bench) => {
    for (const [game, answer, lines] of [
      [PISTONS, PISTONS_ANSWER, { spread: -20, total: 2180 }],
      [CANADIENS, CANADIENS_ANSWER, { moneyline: 0, total: 55 }],
    ] as const) {
      assert.equal((await askAnswered(bench, game, answer)).code, 0);
      const file = `records/${SEARCH}.${game}.${STAMP}.json`;
      const record = { file, sha256: sha256Of(join(bench.home, 'answers', file)) };
      const { block } = readJson(join(bench.home, 'answers', file));
      for (const [market, lineTicks] of Object.entries(lines)) {
        const said = Object.entries(answer.picks).find(([name]) => name === market)?.[1];
        assert.deepEqual(readJson(join(bench.home, 'answers', `${SEARCH}.${game}.${market}.json`)), {
          version: 'kept-answer-v1', entrant: SEARCH, game, market, lineTicks, block, ...said, record,
        });
      }
    }
  }));

test('what picks makes of it: both kept answers are placed, at the side that was answered and the line that was shown', () =>
  Bench.use(async (bench) => {
    await askAnswered(bench, PISTONS, PISTONS_ANSWER);
    const { code } = await bench.pass(argvOf(PISTONS));
    const asked = bench.calls().map(({ argv }) => ['--market', '--side', '--line-ticks'].map((flag) => argv[argv.indexOf(flag) + 1]));
    assert.deepEqual([code, asked], [0, [['spread', 'away', '-20'], ['total', 'under', '2180']]]);
    assert.deepEqual(bench.pick(`${SEARCH}.769.spread`).asked[0]?.board.block, BLOCK);
  }));

type Change = (answer: { facts: Record<string, unknown>; picks: Record<string, Record<string, unknown>> }) => void;
const words = (count: number): string => Array.from({ length: count }, () => 'word').join(' ');
const inSpread = (fields: Record<string, unknown>): Change => ({ picks }) => Object.assign(picks['spread'] ?? {}, fields);
const names = (count: number): string[] => Array.from({ length: count }, (_, index) => `Made-up ${index}`);

/** Changes to a good answer to an NBA game that leave it good, each at an edge of the form. */
const STILL_GOOD: Record<string, Change> = {
  'the lowest and the highest rating': inSpread({ valuation: 1, news: 5 }),
  'a chance of 0 and of 1': inSpread({ wins: 0, beatsClose: 1 }),
  '40 words in one and 80 in the other': inSpread({ expects: words(40), reasons: ` ${words(80)} \n` }),
  'one word each': inSpread({ expects: 'Nothing.', reasons: 'None.' }),
  'a close in half points, and one of 0': ({ picks }) => {
    Object.assign(picks['spread'] ?? {}, { close: 0 });
    Object.assign(picks['total'] ?? {}, { close: 0.5 });
  },
  'eight names out for each team': ({ facts }) => (facts['out'] = { home: names(8), away: names(8) }),
};

for (const [name, change] of Object.entries(STILL_GOOD)) {
  test(`the check passes an answer at the edge of the form: ${name}`, () =>
    Bench.use(async (bench) => {
      const answer = structuredClone(PISTONS_ANSWER);
      change(answer);
      const end = await askAnswered(bench, PISTONS, answer);
      assert.deepEqual([end.code, end.err], [0, []]);
      assert.equal(filesUnder(bench).length, 3);
    }));
}

/** Changes that break it, each with every fault that is then named. */
const BROKEN: Record<string, { change: Change; faults: RegExp[] }> = {
  "a total's side on a spread": { change: inSpread({ side: 'over' }), faults: [/^picks\.spread\.side: /] },
  'a team for a side': { change: inSpread({ side: 'Detroit Pistons' }), faults: [/^picks\.spread\.side: /] },
  'no side': { change: inSpread({ side: undefined }), faults: [/^picks\.spread\.side: /] },
  'a side of null': { change: inSpread({ side: null }), faults: [/^picks\.spread\.side: /] },
  'ratings of 0, 6, a half and a text': {
    change: inSpread({ valuation: 0, trend: 6, consensus: 2.5, news: '3' }),
    faults: [/^picks\.spread\.valuation: /, /^picks\.spread\.trend: /, /^picks\.spread\.consensus: /, /^picks\.spread\.news: /],
  },
  'a driver that is no rating': { change: inSpread({ driver: 'gut' }), faults: [/^picks\.spread\.driver: /] },
  '41 words and 81 words': {
    change: inSpread({ expects: words(41), reasons: words(81) }),
    faults: [/^picks\.spread\.expects: 1 to 40 words$/, /^picks\.spread\.reasons: 1 to 80 words$/],
  },
  'no word at all': { change: inSpread({ expects: '', reasons: ' \n' }), faults: [/^picks\.spread\.expects: /, /^picks\.spread\.reasons: /] },
  'chances below 0 and above 1': { change: inSpread({ wins: -0.01, beatsClose: 52 }), faults: [/^picks\.spread\.wins: /, /^picks\.spread\.beatsClose: /] },
  'a close that no line shows': {
    change: ({ picks }) => {
      Object.assign(picks['spread'] ?? {}, { close: -2.25 });
      Object.assign(picks['total'] ?? {}, { close: 0 });
    },
    faults: [/^picks\.spread\.close: /, /^picks\.total\.close: /],
  },
  'a passing that is no yes or no': { change: inSpread({ wouldPass: 'no' }), faults: [/^picks\.spread\.wouldPass: /] },
  'a field more in a pick': { change: inSpread({ stake: 100 }), faults: [/^picks\.spread: .*stake/] },
  'a market that was not asked': {
    change: ({ picks }) => (picks['moneyline'] = { ...SPREAD_PICK }),
    faults: [/^picks: .*moneyline/],
  },
  'a market that is not answered': { change: ({ picks }) => delete picks['total'], faults: [/^picks\.total: /] },
  'nine names, and an empty one': {
    change: ({ facts }) => (facts['out'] = { home: names(9), away: [' '] }),
    faults: [/^facts\.out\.home: /, /^facts\.out\.away\.0: a name is not empty$/],
  },
  'one team with no list': { change: ({ facts }) => (facts['out'] = { home: [] }), faults: [/^facts\.out\.away: /] },
  'a goalie in basketball': { change: ({ facts }) => (facts['goalies'] = { home: null, away: null }), faults: [/^facts: .*goalies/] },
  'no facts': { change: (answer) => Object.assign(answer, { facts: undefined }), faults: [/^facts: /] },
  'a field beside the two': { change: (answer) => Object.assign(answer, { note: 'x' }), faults: [/note/] },
};

/** Asks with an answer that must not pass: the record is there with each fault, and nothing else is. */
async function refused(bench: Bench, game: string, body: string, faults: RegExp[]): Promise<void> {
  const end = await ask(bench, argvOf(game), { ...scored(bench), call: provider(body).call });
  const file = `answers/records/${SEARCH}.${game}.${STAMP}.json`;
  assert.deepEqual([end.code, filesUnder(bench)], [1, [file]]);
  const record = readJson(join(bench.home, file)) as { answer: { came: string }; check: { passed: boolean; faults: string[] } };
  assert.deepEqual([record.answer.came, record.check.passed, record.check.faults.length], [body, false, faults.length], record.check.faults.join(' / '));
  for (const [index, fault] of faults.entries()) assert.match(record.check.faults[index] ?? '', fault);
  assert.deepEqual(end.err, [1, 2].flatMap((number) => record.check.faults.map((fault) => `The answer of try ${number} is not used: ${fault}.`)));
}

for (const [name, { change, faults }] of Object.entries(BROKEN)) {
  test(`never a kept answer from an answer that the check did not pass, and every fault is named: ${name}`, () =>
    Bench.use(async (bench) => {
      const answer = structuredClone(PISTONS_ANSWER);
      change(answer);
      await refused(bench, PISTONS, JSON.stringify(answer), faults);
    }));
}

test('never a kept answer from an answer that the check did not pass: one with no JSON, or cut off', () =>
  Bench.use(async (bench) => {
    const good = JSON.stringify(PISTONS_ANSWER);
    for (const [index, body] of ['I would rather not.', good.slice(0, -1), `\`\`\`json\n${good}\n\`\`\``].entries()) {
      const end = await ask(bench, argvOf(PISTONS), { ...scored(bench), call: provider(body).call });
      assert.deepEqual([end.code, end.err, filesUnder(bench).length], [1, [1, 2].map((number) => `The answer of try ${number} is not used: it is not JSON.`), index + 1]);
    }
    for (const body of ['null', '[]', '"x"']) assert.equal((await ask(bench, argvOf(PISTONS), { ...scored(bench), call: provider(body).call })).code, 1);
    assert.deepEqual(filesUnder(bench).filter((path) => !path.startsWith('answers/records/')), []);
  }));

/** Answers whose text says a thing twice, where a reader would take the first or the last. */
const TWICE: Record<string, [string, string]> = {
  'a market': ['"picks":{', `"picks":{"spread":${JSON.stringify({ ...SPREAD_PICK, side: 'home' })},`],
  'a side': ['{"side":"away"', '{"side":"home","side":"away"'],
  'a side, once with an escape in its name': ['{"side":"away"', '{"s\\u0069de":"home","side":"away"'],
  'the facts': ['{"facts":', `{"facts":${JSON.stringify(FACTS)},"facts":`],
};
for (const [name, [once, twice]] of Object.entries(TWICE)) {
  test(`never a kept answer from an answer that says a thing twice: ${name}`, () =>
    Bench.use((bench) => refused(bench, PISTONS, JSON.stringify(PISTONS_ANSWER).replace(once, twice), [/^a field is there twice$/])));
}

test('never a kept answer from an answer that says a thing twice: it is named beside the other faults', () =>
  Bench.use((bench) => {
    const body = JSON.stringify(PISTONS_ANSWER).replace('{"side":"away"', '{"side":"home","side":"over"');
    return refused(bench, PISTONS, body, [/^picks\.spread\.side: /, /^a field is there twice$/]);
  }));

test('an answer that is nested very deep has its record as any other', () =>
  Bench.use(async (bench) => {
    const deep = 100_000;
    await refused(bench, PISTONS, `${'{"a":'.repeat(deep)}1${'}'.repeat(deep)}`, [/^facts: /, /^picks: /, /"a"/]);
  }));

test('the control: the same names in a text of the answer, with quotes and a colon, are no field', () =>
  Bench.use(async (bench) => {
    const reasons = 'It said "side": "home", then \\"side\\": and {"spread": 1}.';
    const answer = structuredClone(PISTONS_ANSWER);
    answer.picks.spread.reasons = reasons;
    assert.equal((await askAnswered(bench, PISTONS, answer)).code, 0);
    assert.equal(readJson(join(bench.home, 'answers', `${SEARCH}.769.spread.json`))['reasons'], reasons);
  }));

test('a fault that quotes the answer is one plain line of a bounded length: no control character of it reaches a terminal', () =>
  Bench.use(async (bench) => {
    const answer = structuredClone(PISTONS_ANSWER);
    Object.assign(answer.picks.spread, { ['\u001b[2J\u0007a\r\nThe answer is used.\u202e']: 1 });
    Object.assign(answer.picks.total, { ['k'.repeat(5000)]: 1 });
    const { code, err } = await askAnswered(bench, PISTONS, answer);
    assert.deepEqual([code, err.length], [1, 4]);
    for (const line of err) assert.match(line, /^[\x20-\x7e]{1,400}$/);
  }));

const GOALIES: { goalies: unknown; faults: RegExp[] }[] = [
  { goalies: undefined, faults: [/^facts\.goalies: /] },
  { goalies: { home: null }, faults: [/^facts\.goalies\.away: /] },
];
for (const { goalies, faults } of GOALIES) {
  test(`in the NHL an answer names a goalie or null for each team: ${JSON.stringify(goalies)} is not one`, () =>
    Bench.use((bench) => refused(bench, CANADIENS, JSON.stringify({ ...CANADIENS_ANSWER, facts: { ...FACTS, goalies } }), faults)));
}

test('the close of a moneyline is an American price: a whole number of 100 or more, or of -100 or less', () =>
  Bench.use(async (bench) => {
    const { moneyline, total } = CANADIENS_ANSWER.picks;
    const over = { ...scored(bench) };
    let at = CAPTURED_AT_MS;
    for (const [close, code] of [[100, 0], [-100, 0], [99, 1], [-99, 1], [0, 1], [2.05, 1], [110.5, 1]] as const) {
      at += 1000;
      const body = JSON.stringify({ ...CANADIENS_ANSWER, picks: { moneyline: { ...moneyline, close }, total } });
      const end = await ask(bench, argvOf(CANADIENS, SEARCH, '--trial'), { ...over, clock: () => at, call: provider(body).call });
      assert.equal(end.code, code, String(close));
    }
  }));

/** Every way in which an ask is a trial, with a prompt that is no draft and with one. */
const TRIALS: { how: string; extra: string[]; isDraft: boolean }[] = [
  { how: '--trial', extra: ['--trial'], isDraft: false },
  { how: 'a draft', extra: [], isDraft: true },
  { how: 'a draft and --trial', extra: ['--trial'], isDraft: true },
];

for (const { how, extra, isDraft } of TRIALS) {
  test(`never a file under answers/ from ${how}: all of it is under trials/, each ask has files of its own, and picks finds none`, () =>
    Bench.use(async (bench) => {
      const over = { ...(isDraft ? {} : scored(bench)), call: provider(JSON.stringify(PISTONS_ANSWER)).call };
      const filesOf = (stamp: string): string[] => [
        `trials/${SEARCH}.769.spread.${stamp}.json`,
        `trials/${SEARCH}.769.total.${stamp}.json`,
        `trials/records/${SEARCH}.769.${stamp}.json`,
      ];
      assert.equal((await ask(bench, argvOf(PISTONS, SEARCH, ...extra), over)).code, 0);
      const first = filesOf(STAMP);
      assert.deepEqual(filesUnder(bench), first);
      const before = first.map((file) => sha256Of(join(bench.home, file)));
      assert.equal((await ask(bench, argvOf(PISTONS, SEARCH, ...extra), over)).code, 0);
      assert.deepEqual(filesUnder(bench), [...first, ...filesOf(STAMP.replace('000Z', '001Z'))].sort());
      assert.deepEqual(first.map((file) => sha256Of(join(bench.home, file))), before);
      await bench.pass(argvOf(PISTONS));
      assert.deepEqual(bench.calls(), []);
    }));
}

test('never a second ask for a market that has a kept answer: the other one is asked alone, and with both no model is called', () =>
  Bench.use(async (bench) => {
    const over = scored(bench);
    const spread = join(bench.home, 'answers', `${SEARCH}.769.spread.json`);
    mkdirSync(dirname(spread));
    writeFileSync(spread, 'kept before');
    const { call, sent } = provider(JSON.stringify({ facts: FACTS, picks: { total: TOTAL_PICK } }));
    assert.equal((await ask(bench, argvOf(PISTONS), { ...over, call })).code, 0);
    assert.deepEqual(sent.map(({ body }) => Object.keys((JSON.parse(body.messages[0]?.content[1]?.text ?? '') as { markets: object }).markets)), [['total']]);
    const files = filesUnder(bench);
    const end = await ask(bench, argvOf(PISTONS), { ...over, call });
    assert.deepEqual([end.code, end.out, sent.length, filesUnder(bench)], [1, [], 1, files]);
    assert.equal(readFileSync(spread, 'utf8'), 'kept before');
  }));

test('never a file written over: a kept answer that came while the model was asked stays, and this ask has its record', () =>
  Bench.use(async (bench) => {
    const spread = join(bench.home, 'answers', `${SEARCH}.769.spread.json`);
    const { call } = provider(JSON.stringify(PISTONS_ANSWER));
    const meanwhile: typeof call = (...args) => {
      mkdirSync(dirname(spread), { recursive: true });
      writeFileSync(spread, 'from another ask');
      return call(...args);
    };
    const end = await ask(bench, argvOf(PISTONS), { ...scored(bench), call: meanwhile });
    assert.deepEqual([end.code, end.err], [1, ['The spread got a kept answer from another ask, which stays.']]);
    assert.equal(readFileSync(spread, 'utf8'), 'from another ask');
    assert.deepEqual(filesUnder(bench), [`answers/${SEARCH}.769.spread.json`, `answers/${SEARCH}.769.total.json`, `answers/records/${SEARCH}.769.${STAMP}.json`]);
  }));

test("never a provider's key sent or written to a file: with each one set no request holds a part of one, and an answer that says them back is kept with each struck out", () =>
  Bench.use(async (bench) => {
    bench.environment = KEYS;
    const answer = structuredClone(PISTONS_ANSWER);
    answer.picks.spread.reasons = EVERY_KEY;
    const { call, sent } = provider(JSON.stringify(answer));
    for (const extra of [[], ['--trial']]) assert.equal((await ask(bench, argvOf(PISTONS, SEARCH, ...extra), { ...scored(bench), call })).code, 0);
    const texts = filesUnder(bench).map((file) => readFileSync(join(bench.home, file), 'utf8'));
    assert.deepEqual([sent.length, texts.length], [2, 6]);
    assert.doesNotMatch([...sent.map(({ text }) => text), ...texts].join('\n'), PART_OF_A_KEY);
    const { reasons, record } = readJson(join(bench.home, 'answers', `${SEARCH}.769.spread.json`)) as { reasons: string; record: { file: string; sha256: string } };
    assert.deepEqual([reasons, sha256Of(join(bench.home, 'answers', record.file))], [EACH_STRUCK_OUT, record.sha256]);
    const { tries } = readJson(join(bench.home, 'answers', record.file)) as { tries: { came: string }[] };
    assert.deepEqual(tries.map(({ came }) => came), [STRUCK_OUT]);
  }));

/** What an ask left: its exit code, its files, all that they and its lines say, and the answer as its record holds it. */
async function leftBy(bench: Bench, body: string): Promise<{ code: number; files: string[]; said: string; came: string }> {
  const { code, err } = await ask(bench, argvOf(PISTONS), { ...scored(bench), call: provider(body).call });
  const files = filesUnder(bench);
  const texts = files.map((file) => readFileSync(join(bench.home, file), 'utf8'));
  const { answer } = readJson(join(bench.home, 'answers', 'records', `${SEARCH}.769.${STAMP}.json`)) as { answer: { came: string } };
  return { code, files, said: [...texts, ...err].join('\n'), came: answer.came };
}

/** What a reader finds in an answer whose reasons are a JSON text: each layer read as JSON. */
const saidIn = (body: string): string =>
  (JSON.parse((JSON.parse(body) as typeof PISTONS_ANSWER).picks.spread.reasons) as { said: string }).said;

/** A text with each layer of escapes in it undone. */
function plainly(text: string): string {
  const next = text.replace(/\\(?:u([0-9a-f]{4})|(.))/gis, (_, code: string | undefined, letter: string) => (code === undefined ? letter : String.fromCharCode(parseInt(code, 16))));
  return next === text ? text : plainly(next);
}

/** Ways in which an answer can write the keys under JSON escapes. */
const SPELLED: Record<string, (keys: string) => string> = {
  'each letter as an escape': escaped,
  'escapes with capitals': (keys) => escaped(keys).replace(/[a-f]/g, (digit) => digit.toUpperCase()),
  'one letter as an escape': (keys) => keys.replaceAll('-made-', `-m${escaped('a')}de-`),
  'each escape with its backslash doubled': (keys) => escaped(keys).replaceAll('\\', '\\\\'),
  'each escape with its backslash as an escape': (keys) => escaped(keys).replaceAll('\\', '\\u005c'),
  'each escape with its backslash and its letter as escapes': (keys) => escaped(keys).replaceAll('\\u', '\\u005c\\u0075'),
};
for (const [name, spell] of Object.entries(SPELLED)) {
  test(`never a provider's key written to a file: an answer that says each back under escapes is kept as struck out, and its picks are kept: ${name}`, () =>
    Bench.use(async (bench) => {
      bench.environment = KEYS;
      const answer = structuredClone(PISTONS_ANSWER);
      answer.picks.spread.reasons = JSON.stringify({ said: EVERY_KEY });
      const body = JSON.stringify(answer).replace(EVERY_KEY, () => spell(EVERY_KEY));
      assert.equal(saidIn(body), EVERY_KEY);
      const { code, files, said, came } = await leftBy(bench, body);
      assert.deepEqual([code, files.length, came], [0, 3, STRUCK_OUT]);
      assert.doesNotMatch(plainly(said), PART_OF_A_KEY);
    }));
}

/** Answers that say the keys back under escapes and do not pass. */
const SPELLED_AND_REFUSED: Record<string, (good: string) => string> = {
  'an answer that is cut off': (good) => good.replace('Made up for a test.', () => escaped(EVERY_KEY)).slice(0, -1),
  'the first of two sides': (good) => good.replace('{"side":"away"', () => `{"side":"${escaped(EVERY_KEY)}","side":"away"`),
  'the name of a field, in a text of its own': (good) => good.replace('{"side":"away"', () => `{"${escaped(EVERY_KEY).replaceAll('\\', '\\\\')}":1,"side":"away"`),
};
for (const [name, bodyOf] of Object.entries(SPELLED_AND_REFUSED)) {
  test(`never a provider's key written to a file or in a fault: an answer that says each back under escapes and does not pass: ${name}`, () =>
    Bench.use(async (bench) => {
      bench.environment = KEYS;
      const { code, files, said, came } = await leftBy(bench, bodyOf(JSON.stringify(PISTONS_ANSWER)));
      assert.deepEqual([code, files.length, came], [1, 1, STRUCK_OUT]);
      assert.doesNotMatch(plainly(said), PART_OF_A_KEY);
    }));
}

/** A made-up key of digits alone, and for each field of a pick that takes a number the numbers that hold it, alone or inside a longer one. */
const DIGITS = '12345678';
const NUMBERS_WITH_IT: Record<string, number[]> = {
  valuation: [12345678],
  trend: [12345678],
  consensus: [12345678],
  news: [12345678],
  softness: [12345678],
  close: [12345678, -12345678, 9123456780.5],
  wins: [0.12345678, 0.9123456781],
  beatsClose: [0.12345678, 0.9123456781],
};
const RATINGS = ['valuation', 'trend', 'consensus', 'news', 'softness'];

test("never a provider's key written to a file: one of digits alone that an answer says back as a number, in each field that takes one", () =>
  Bench.use(async (bench) => {
    bench.environment = { BENCHMARK_WRITER: DIGITS };
    assert.deepEqual(Object.keys(NUMBERS_WITH_IT), Object.entries(SPREAD_PICK).flatMap(([field, value]) => (typeof value === 'number' ? [field] : [])));
    for (const [field, numbers] of Object.entries(NUMBERS_WITH_IT)) {
      for (const number of numbers) {
        const answer = structuredClone(PISTONS_ANSWER);
        Object.assign(answer.picks.spread, { [field]: number });
        const body = JSON.stringify(answer);
        assert.ok(body.includes(DIGITS));
        const { code, files, said, came } = await leftBy(bench, body);
        const passes = !RATINGS.includes(field);
        assert.deepEqual([code, files.length, came], [passes ? 0 : 1, passes ? 3 : 1, body.replace(DIGITS, STRUCK_OUT)], `${field}: ${number}`);
        assert.ok(!said.includes(DIGITS), `${field}: ${number}`);
        if (passes) {
          const { record, ...kept } = readJson(join(bench.home, 'answers', `${SEARCH}.769.spread.json`)) as { record: { file: string; sha256: string } };
          assert.deepEqual(kept, { version: 'kept-answer-v1', entrant: SEARCH, game: PISTONS, market: 'spread', lineTicks: -20, block: BLOCK, ...answer.picks.spread, [field]: STRUCK_OUT });
          assert.equal(record.sha256, sha256Of(join(bench.home, 'answers', record.file)));
        }
        fs.rmSync(join(bench.home, 'answers'), { recursive: true });
      }
    }
  }));

/** Ways in which the provider's own count of a turn can hold a made-up key, and what is kept of that count. */
const COUNTED: Record<string, { key: string; written: string; used: unknown }> = {
  'the name of a field': { key: 'a-made-up-key', written: '"server_tool_use":{"a-made-up-key":1}', used: { ...USED, server_tool_use: STRUCK_OUT } },
  'the name of a field, under escapes': { key: 'a-made-up-key', written: `"server_tool_use":{"${escaped('a-made-up-key')}":1}`, used: { ...USED, server_tool_use: STRUCK_OUT } },
  'a number': { key: DIGITS, written: `"server_tool_use":{"web_search_requests":${DIGITS}}`, used: { ...USED, server_tool_use: { web_search_requests: STRUCK_OUT } } },
};
for (const [name, { key, written, used }] of Object.entries(COUNTED)) {
  test(`never a provider's key written to a file: one that the provider's own count of a turn says back: ${name}`, () =>
    Bench.use(async (bench) => {
      bench.environment = { BENCHMARK_WRITER: key };
      const counted = JSON.stringify({ server_tool_use: AT_END.server_tool_use }).slice(1, -1);
      const body = streamOf(JSON.stringify(PISTONS_ANSWER)).replace(counted, () => written);
      assert.ok(body.includes(written));
      const { call } = provider({ body });
      assert.equal((await ask(bench, argvOf(PISTONS), { ...scored(bench), call })).code, 0);
      const { tries } = readJson(join(bench.home, 'answers', 'records', `${SEARCH}.769.${STAMP}.json`)) as { tries: { used: unknown }[] };
      assert.deepEqual(tries.map((each) => each.used), [used]);
      const said = filesUnder(bench).map((file) => readFileSync(join(bench.home, file), 'utf8')).join('\n');
      assert.ok(!plainly(said).includes(key));
    }));
}

test('the control: with a key of digits alone set, the numbers of an answer that does not say it are kept as numbers, and each file has the bytes that it has without one', () =>
  Bench.use(async (bench) => {
    const textsWith = async (environment: Record<string, string>): Promise<string[]> => {
      bench.environment = environment;
      assert.equal((await askAnswered(bench, PISTONS, PISTONS_ANSWER)).code, 0);
      const texts = filesUnder(bench).map((file) => readFileSync(join(bench.home, file), 'utf8'));
      fs.rmSync(join(bench.home, 'answers'), { recursive: true });
      return texts;
    };
    const texts = await textsWith({ BENCHMARK_WRITER: DIGITS });
    assert.deepEqual(texts, await textsWith({}));
    const [spread, , record = ''] = texts;
    const { side, ...said } = SPREAD_PICK;
    const name = { file: `records/${SEARCH}.769.${STAMP}.json`, sha256: createHash('sha256').update(record).digest('hex') };
    const kept = { version: 'kept-answer-v1', entrant: SEARCH, game: PISTONS, market: 'spread', side, lineTicks: -20, block: BLOCK, ...said, record: name };
    assert.equal(spread, `${JSON.stringify(kept, null, 2)}\n`);
  }));

test('an answer with eight layers of escapes and no key is kept as it came, and one with nine as struck out', () =>
  Bench.use(async (bench) => {
    bench.environment = KEYS;
    const answer = structuredClone(PISTONS_ANSWER);
    let layers = 1;
    for (answer.picks.spread.reasons = '"'; layers < 8; layers += 1) answer.picks.spread.reasons = JSON.stringify(answer.picks.spread.reasons).slice(1, -1);
    const eight = JSON.stringify(answer);
    assert.equal((await leftBy(bench, eight)).came, eight);
    fs.rmSync(join(bench.home, 'answers'), { recursive: true });
    answer.picks.spread.reasons = JSON.stringify(answer.picks.spread.reasons).slice(1, -1);
    const { code, files, came } = await leftBy(bench, JSON.stringify(answer));
    assert.deepEqual([code, files.length, came], [0, 3, STRUCK_OUT]);
  }));

const HOLDS_A_SECRET =
  'There was no other try: What would be sent holds a secret of this program, or more layers of escapes than are read for one.';

test("never a provider's key printed or written to a file: a fault that says one back has it struck out before it is cut, wherever the cut falls", () =>
  Bench.use(async (bench) => {
    bench.environment = KEYS;
    const [key = ''] = Object.values(KEYS);
    const limit = 300;
    const whole = (before: string, said: string): string => `picks.spread: Unrecognized key: "${before}${said}"`;
    const least = limit - whole('', key).length;
    for (let length = least - 1; length <= limit; length += 3) {
      const before = 'k'.repeat(length);
      const answer = structuredClone(PISTONS_ANSWER);
      Object.assign(answer.picks.spread, { [`${before}${key}`]: 1 });
      const fault = whole(before, '[REDACTED]').slice(0, limit);
      const { err, out } = await askAnswered(bench, PISTONS, answer);
      assert.deepEqual(err, [`The answer of try 1 is not used: ${fault}.`, HOLDS_A_SECRET]);
      const text = readFileSync(join(bench.home, (out[0] ?? '').slice('record: '.length)), 'utf8');
      assert.deepEqual((JSON.parse(text) as { check: { faults: string[] } }).check.faults, [fault]);
      assert.doesNotMatch(text, PART_OF_A_KEY);
    }
  }));

test('the control: with each key set, an answer with escapes and backslashes that says none back is kept as it came', () =>
  Bench.use(async (bench) => {
    bench.environment = KEYS;
    const reasons = `caf\\u00e9 \\\\ \\" \\/ ${escaped('a-made-up')} \\\\u0061 a-made-up-ke`;
    const body = JSON.stringify(PISTONS_ANSWER).replace('Made up for a test.', reasons);
    assert.equal((await ask(bench, argvOf(PISTONS), { ...scored(bench), call: provider(body).call })).code, 0);
    const { answer } = readJson(join(bench.home, 'answers', 'records', `${SEARCH}.769.${STAMP}.json`)) as { answer: { came: string } };
    const { record } = readJson(join(bench.home, 'answers', `${SEARCH}.769.spread.json`)) as { record: { file: string; sha256: string } };
    assert.deepEqual([answer.came, record.sha256], [body, sha256Of(join(bench.home, 'answers', record.file))]);
  }));

test('never a call when what comes of it cannot be kept: a folder that cannot be made ends the ask before it', () =>
  Bench.use(async (bench) => {
    mkdirSync(join(bench.home, 'answers'));
    writeFileSync(join(bench.home, 'answers', 'records'), 'a file in the place of the folder');
    const end = await ask(bench, argvOf(PISTONS), scored(bench));
    assert.deepEqual(end, { code: 1, out: [], err: [`No file can be made in the folder ${join('answers', 'records')} (EEXIST).`] });
    assert.deepEqual(filesUnder(bench), ['answers/records']);
  }));

const WRITING = ['mkdirSync', 'openSync', 'writeFileSync', 'fsyncSync', 'closeSync', 'linkSync', 'renameSync', 'rmSync', 'unlinkSync'] as const;

/**
 * Runs something that is stopped at the file operation of a number, counted from 1: that one and all after it fail,
 * and a write first writes half. What it left open is then closed, as the end of a process closes it.
 */
async function stoppedAt(number: number, run: () => Promise<unknown>): Promise<boolean> {
  const real = Object.fromEntries(WRITING.map((name) => [name, fs[name]])) as Record<string, Function>;
  const leftOpen = new Set<unknown>();
  let count = 0;
  for (const [name, call] of Object.entries(real)) {
    Object.assign(fs, {
      [name]: (...args: unknown[]): unknown => {
        count += 1;
        if (count < number) {
          const result: unknown = Reflect.apply(call, fs, args);
          if (name === 'openSync') leftOpen.add(result);
          if (name === 'closeSync') leftOpen.delete(args[0]);
          return result;
        }
        if (count === number && name === 'writeFileSync') Reflect.apply(call, fs, [args[0], String(args[1]).slice(0, 50)]);
        throw new Error('stopped here');
      },
    });
  }
  syncBuiltinESMExports();
  try {
    await run().catch(() => undefined);
  } finally {
    Object.assign(fs, real);
    syncBuiltinESMExports();
    for (const file of leftOpen) fs.closeSync(Number(file));
  }
  return count >= number;
}

test('a file is written whole or not at all: stopped at each step of its writing, an ask leaves whole files that the next one does not change, and no kept answer without its record; and one that was paid for and has no record is told of by the next', () =>
  Bench.use(async (bench) => {
    const { call, sent } = provider(JSON.stringify(PISTONS_ANSWER));
    const over = { ...scored(bench), call };
    const next = { ...over, call: provider(JSON.stringify(PISTONS_ANSWER, null, 1)).call };
    const textsOf = (files: string[]): string[] => files.map((file) => readFileSync(join(bench.home, file), 'utf8'));
    let steps = 0;
    let withRecordAlone = 0;
    let paidWithNoRecord = 0;
    for (let number = 1; ; number += 1) {
      fs.rmSync(join(bench.home, 'answers'), { recursive: true, force: true });
      const before = sent.length;
      if (!(await stoppedAt(number, () => ask(bench, argvOf(PISTONS), over)))) break;
      const wasPaid = sent.length > before;
      steps = number;
      const files = filesUnder(bench).filter((path) => path.endsWith('.json'));
      const kept = files.filter((path) => !path.includes('/records/'));
      const records = files.filter((path) => path.includes('/records/'));
      for (const file of files) assert.ok(readJson(join(bench.home, file))['version'], `${number}: ${file}`);
      for (const file of kept) {
        const { record } = readJson(join(bench.home, file)) as { record: { file: string; sha256: string } };
        assert.equal(sha256Of(join(bench.home, 'answers', record.file)), record.sha256, `${number}: ${file}`);
      }
      if (records.length === 1 && kept.length < 2) withRecordAlone += 1;
      const texts = textsOf(files);
      assert.equal((await ask(bench, argvOf(PISTONS), next)).code, kept.length === 0 ? 0 : 1, String(number));
      assert.deepEqual(textsOf(files), texts, String(number));
      if (!wasPaid || records.length > 0) continue;
      paidWithNoRecord += 1;
      const [told = ''] = filesUnder(bench).filter((path) => path.endsWith('.json') && path.includes('/records/'));
      assert.deepEqual(readJson(join(bench.home, told))['stoppedBefore'], [{ at: '2026-12-27T18:32:47.000Z', cost: 'not known' }], String(number));
    }
    assert.ok(steps >= 18, String(steps));
    assert.ok(withRecordAlone > 0 && paidWithNoRecord > 0);
  }));

test("under the agents' home an ask opens the folder that it keeps in and nothing else, and no other than its owner can read there", () =>
  Bench.use(async (bench) => {
    for (const extra of [[], ['--trial']]) {
      const folder = extra.length === 0 ? 'answers' : 'trials';
      const over = { ...scored(bench), call: provider(JSON.stringify(PISTONS_ANSWER)).call };
      const used = await pathsUsed(bench.home, () => ask(bench, argvOf(PISTONS, SEARCH, ...extra), over));
      assert.deepEqual(used.filter((path) => path !== folder && !path.startsWith(`${folder}/`)), []);
      if (process.platform === 'win32') continue;
      for (const path of [folder, `${folder}/records`]) assert.equal(statSync(join(bench.home, path)).mode & 0o777, 0o700, path);
      for (const path of filesUnder(bench)) assert.equal(statSync(join(bench.home, path)).mode & 0o777, 0o600, path);
    }
    assert.deepEqual([bench.requests, bench.calls()], [['nba', 'nba'], []]);
  }));

test('an ask that is no show needs the home folder, a trial too: without one no model is called', () =>
  Bench.use(async (bench) => {
    bench.environment = { OSPEX_AGENTS_HOME: undefined };
    for (const extra of [[], ['--trial']]) {
      const end = await ask(bench, argvOf(PISTONS, SEARCH, ...extra));
      assert.deepEqual(end, { code: 1, out: [], err: ['OSPEX_AGENTS_HOME must be the full path of a folder that is already there.'] });
    }
    assert.deepEqual(bench.requests, []);
  }));

/** Every object of a JSON schema, by its path. */
function objectsIn(schema: unknown, path = 'answer'): [string, Record<string, unknown>][] {
  if (schema === null || typeof schema !== 'object') return [];
  const { type, properties } = schema as { type?: unknown; properties?: Record<string, unknown> };
  if (type !== 'object') return [];
  return [[path, schema as Record<string, unknown>], ...Object.entries(properties ?? {}).flatMap(([key, child]) => objectsIn(child, `${path}.${key}`))];
}

/** The words of a JSON schema that the provider takes, of those that it could be sent. It refuses each limit of a number or of a list. */
const TAKEN_WORDS = ['additionalProperties', 'anyOf', 'enum', 'items', 'properties', 'required', 'type'];

/** Every word that a JSON schema uses, at any depth. The names of the fields are none. */
function wordsOf(schema: unknown): Set<string> {
  if (schema === null || typeof schema !== 'object') return new Set();
  if (Array.isArray(schema)) return new Set(schema.flatMap((each) => [...wordsOf(each)]));
  return new Set(
    Object.entries(schema).flatMap(([word, value]) => [word, ...(word === 'properties' ? Object.values(value as object) : [value]).flatMap((each) => [...wordsOf(each)])]),
  );
}

test('the form goes out with the request as a JSON schema that the provider takes: the same fields, all of them required, and no other', () =>
  Bench.use(async (bench) => {
    const pick = Object.keys(SPREAD_PICK);
    const teams = ['home', 'away'];
    for (const [game, expected] of [
      [PISTONS, { answer: ['facts', 'picks'], 'answer.facts': ['out'], 'answer.facts.out': teams, 'answer.picks': ['spread', 'total'], 'answer.picks.spread': pick, 'answer.picks.total': pick }],
      [CANADIENS, { answer: ['facts', 'picks'], 'answer.facts': ['out', 'goalies'], 'answer.facts.out': teams, 'answer.facts.goalies': teams, 'answer.picks': ['moneyline', 'total'], 'answer.picks.moneyline': pick, 'answer.picks.total': pick }],
    ] as const) {
      const { call, sent } = provider('{}');
      await ask(bench, argvOf(game), { call });
      const schema = sent[0]?.body.output_config.format.schema;
      assert.deepEqual([...wordsOf(schema)].filter((word) => !TAKEN_WORDS.includes(word)), []);
      const objects = objectsIn(schema);
      assert.deepEqual(Object.fromEntries(objects.map(([path, { required }]) => [path, required])), expected);
      for (const [path, { additionalProperties }] of objects) assert.equal(additionalProperties, false, path);
    }
  }));
