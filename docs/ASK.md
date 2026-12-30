# ask

`yarn -s ask --game <id> --entrant <entrant> [--trial]` asks the model of an entrant about one game, and keeps what it
answers. With `--show` it prints instead what would be sent, writes nothing and calls no model: the prompt's file, version
and SHA-256, the settings of the call, then the input.

| Entrant | Prompt | Web search |
| --- | --- | --- |
| `claude-opus-5-6-search` | [`full-draft-2.txt`](../prompts/full-draft-2.txt) | at most 5 in one try |
| `claude-opus-5-6-plain` | [`plain-draft-2.txt`](../prompts/plain-draft-2.txt) | off |

**The prompt** is a file in [`prompts/`](../prompts), sent as its bytes stand, before the input. One that a kept answer
names is never changed: a change is a new file with a new version. An answer to a draft is a trial, and no bet.

**The input** (`game-input-v3`) is JSON, and the same for both entrants when they are asked the same markets from the
same read of the public board. No number of our own book is in it, and no time in it is of this machine's clock:
- `league`, `away`, `home`: the game's league and its two teams, as the board names them. A team's name holds to the
  form of a name in an answer, below, and is one that [an entry](ENTRIES.md) can hold: a game with one that does not is
  not asked;
- `now`: the time of the block that the board was read at, in US Eastern time;
- `start`, `startsIn`: the game's start on the board, and how long it is from `now`, in whole minutes rounded down;
- `markets`: the spread or, in the NHL, the moneyline, and the total, each with the market's number from the board:
  - `line`: in points, for each side of a spread and once for a total. A moneyline has none;
  - `price`: each side's American odds;
  - `chance`: each price's implied chance less half of the margin: away or over to three places, the other 1 less that.
    The margin is what the two implied chances add up to beyond 1;
  - `lastMoved`: how long before `now` the board says that the number last changed, in whole minutes rounded down;
- `notebook` and `sheet`: two places for later, with the version `none`.

A market is asked when its number is whole and it has no kept answer and no entry yet; in a trial, whenever its number
is whole. A number that no entry can hold, such as a price beyond 100,000, is left out too. A number is whole when the
board shows both prices, each a whole number at or beyond 100 either way, when it last changed and when it was last
fetched, each a time of at most 40 characters, and the line in whole tenths of a point: for a spread two lines that
mirror each other, and for a total one above 0. No market is asked, in a trial either, at a number that the board last
fetched more than 186 seconds ago, by this machine's clock or by the time of the read's block, whichever is later: it
waits for a fresh one, and the other market is asked without it. When the number last changed plays no part, and neither
does what our own book holds. A game that has started is not asked. A page of the board is not read when a block on it is
not in the chain's form: a number and a time of at most 40 digits each, and a hash of `0x` and 64 hex digits in lower
case. Whatever is left out is said with its reason.

An ask that is no trial needs a row in [the list of entrants](ENTRIES.md#the-list-of-entrants) that counts at the block of
the read. Without one no model is called.

**The call** goes to `https://api.anthropic.com/v1/messages` with the key in `ANTHROPIC_API_KEY`, at effort `medium` and
with at most 32,000 tokens out. No call is made while another `ask` of the same entrant and game runs, when a folder
cannot be written, or when the request would hold a key of the program. `ask` needs `/usr/bin/flock`, so it runs on
Linux; `--show` runs anywhere. No limit of time ends a call, but one on which nothing at all came for ten minutes is dead.
A body of more than 16 MiB breaks the call off, and at most that much of it is read.

**One more try**, and never a third call. After an answer with a fault, the same request goes out again with that answer
and each fault, and without search. After no finished answer (a refusal, a turn that was cut off, a call that failed), the
first request goes out again unchanged. Without a good answer there is no pick. There is no second call once a number that
it would ask about was last fetched more than 186 seconds ago, and `notAgain` says so.

**A step that fails after a call** does not end the ask, and its try is in the record with the same fields as any other.
When the reading of what came fails, nothing was read of it. When the check of the answer fails, the turn is kept as it
was read, with no answer. When the reckoning of the cost fails, the answer stands and its cost is "not known". When the
second request cannot be made, there is none, and `notAgain` says so. The reason names the step, with `TypeError`,
`RangeError` or `unknown`, and nothing of the error's own text, which can repeat what came. An `ask` that is ended from
outside, or whose records the disk does not take, leaves none; the next one of that entrant and game names it in
`stoppedBefore`.

**The answer** (`answer-v1`) is the last text of a finished turn: one JSON object with nothing beside these fields. The
same form goes out as a JSON schema, without the limits of numbers and lists, which the provider does not take. The check
holds an answer to those, and to the lengths that the schema names. With a schema the provider gives no citations.
- `facts`: `players`, up to 6 for the game, each with its `team` (`home` or `away`), its `name`, `plays` (whether the
  model expects the player to play) and a `note` of up to 15 words; and in the NHL `goalies`, one name or null a team;
- `picks`: one entry for each market that was asked. `side`. `valuation`, `trend`, `consensus`, `news` and `softness`,
  each from 1 to 5, and `driver`, the one of them that drives the pick, or `none` exactly when all five are 1.
  `expects`, up to 40 words. `close`, the market's number at the start, for the side. `wins` and `beatsClose`, chances
  from 0 to 1 with at most four decimal places. `wouldPass`. `reasons`, up to 80 words.

A name has at most 60 characters, a `note` 160, `expects` 400 and `reasons` 800. None of them holds a line break or
another character that cannot be seen: the list is the one that the entries' formats give, in
[`src/hiddenCharacters.ts`](../src/hiddenCharacters.ts). Letters of any script pass, and so does markup: whatever shows
these texts shows them as plain text. An answer of which a pick would make an entry of more than 4,096 bytes has a fault
too, and so has one that says back a key of the program.

**What is kept**, under `OSPEX_AGENTS_HOME`, in this order, where no file is ever written over:
- `answers/public/`: one [public record](PUBLIC-RECORD.md) for each ask that reached a call, whatever was answered. An
  ask has none when it would hold a key or a value of another form, when other bytes have its name already, or when the
  making of it fails. It then has no entry and no kept answer either, and its own record says why;
- `answers/records/`: the ask's own record (`ask-record-v2`): the name and SHA-256 of its public record, the entrant's
  row, the prompt's name, version and SHA-256, the input, the last answer, each fault that the check found in it, and
  `tries`. `numbers` has for each market that was asked when its number last changed and when it was last fetched, as
  the board writes the two. A try holds the request without its key, the provider's id for the call, the seconds, and in
  `used` the tokens and searches as the provider counts them. Of that count `used` has the whole numbers, the plain
  words (small letters, digits and underscores, 64 at most), `null`, `true` and `false`, each under a name that is a
  plain word, and `usedLeftOut` says how many other values there were. `stoppedBefore` names each earlier ask that was
  stopped with no record and may have been paid for. `searches` has each query as it was sent, and each result's address
  and title. `cost` is in dollars, for a try and for the ask, at the price beside it, from
  [`prices/models.json`](../prices/models.json). It says "not known", and never 0, for a model with no price there, a
  try that broke off before its last count or put nothing out, and a count with a cache, another region, tier or speed,
  or a fetched page, which is not priced and is no extra fee. `came` is what `ask` read of the body, written out again,
  and never the bytes as they came: each block with its type and its whole text, how the turn ended, an error of the
  provider, the type of each event that was not read, and the length of a body of which nothing was. A type that the
  provider's reference does not name is `another type`. The value of each named secret setting, of eight characters and
  more, is struck out where it stands plainly, also in a number or a field's name. A text with one under JSON escapes,
  or with over eight layers of those, is `[REDACTED]`. Not found: one in another coding, one split over two texts of the
  record or two blocks, and a part of one alone;
- `answers/`: for each market of an answer with no fault an [entry](ENTRIES.md), unless the game has started by then,
  and a kept answer (`kept-answer-v2`), both made from the public record alone. The kept answer holds what the pick is
  recorded at: `lineTicks`, the market's line in tenths of a point, for a spread the home team's and for a moneyline 0;
  the market's `price` for the side that was picked; and the board's `block`. The pick's other fields stand beside them,
  with the name and SHA-256 of its public record. [`picks`](PICKS.md) places no bet from this version yet;
- `trials/`: the same for a draft and for `--trial`, each ask with files of its own, and no entry. `picks` never reads it.

**After a stop** of an ask that is no trial, the next one of the same entrant and game first makes each entry and each
kept answer that is missing from the public records there, byte for byte and with no call. Those markets are not asked
again. A pick at a number that was last fetched more than 186 seconds before its market was asked, by the record's own
times, gets neither, and its market is asked anew. A public record whose bytes do not have the hash in its name, or are
not written as that page says, is left there, named in a line, and not used.
