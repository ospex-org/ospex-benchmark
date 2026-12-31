# ask

`yarn -s ask --game <id> --entrant <entrant> [--trial]` asks the model of an entrant about each market of one game, one
market in a call, and keeps what it answers. With `--show` it prints instead what would be sent, writes nothing and calls
no model: the prompt's file, version and SHA-256, the settings of a call, then the input of each market.

**It is started by hand alone.** At most two calls ever go out for one entrant and one market, as told below. Nothing
bounds yet what the calls of a day cost, and no timer may start `ask` before something does.

| Entrant | Prompt | Web search |
| --- | --- | --- |
| `claude-opus-5-6-search` | [`full-draft-3.txt`](../prompts/full-draft-3.txt) | at most 5 in one try |
| `claude-opus-5-6-plain` | [`plain-draft-3.txt`](../prompts/plain-draft-3.txt) | off |

**The prompt** is a file in [`prompts/`](../prompts), sent as its bytes stand, before the input. One that a kept answer
names is never changed: a change is a new file with a new version. An answer to a draft is a trial, and no bet.

**The input** (`game-input-v3`) is JSON, and the same for both entrants when they are asked the same market from the
same read of the public board. No number of our own book is in it, and no time in it is of this machine's clock:
- `league`, `away`, `home`: the game's league and its two teams, as the board names them. A team's name holds to the
  form of a name in an answer, below, and is one that [an entry](ENTRIES.md) can hold: a game with one that does not is
  not asked;
- `now`: the time of the block that the board was read at, in US Eastern time;
- `start`, `startsIn`: the game's start on the board, and how long it is from `now`, in whole minutes rounded down;
- `markets`: the one market that is asked, with its number from the board. It is the spread or, in the NHL, the
  moneyline, or the total:
  - `line`: in points, for each side of a spread and once for a total. A moneyline has none;
  - `price`: each side's American odds;
  - `chance`: each price's implied chance less half of the margin: away or over to three places, the other 1 less that.
    The margin is what the two implied chances add up to beyond 1;
  - `lastMoved`: how long before `now` the board says that the number last changed, in whole minutes rounded down;
- `notebook` and `sheet`: two places for later, with the version `none`.

A market is asked when its number is whole, a call is left for it, and it has no kept answer, no entry, and no answer
that waits; in a trial, whenever its number is whole, a call is left and no answer waits. A number that no entry can
hold, such as a price beyond 100,000, is left out too. A number is whole when the board shows both prices, each a whole
number at or beyond 100 either way, when it last changed and when it was last fetched, each a time of at most 40
characters, and the line in whole tenths of a point: for a spread two lines that mirror each other, and for a total one
above 0. No market is asked, in a trial either, at a number that the board last fetched more than 186 seconds ago, by
this machine's clock or by the time of the read's block, whichever is later: it waits for a fresh one. When the number
last changed plays no part, and neither does what our own book holds. A game that has started is not asked. A page of
the board is not read when a block on it is not in the chain's form: a number and a time of at most 40 digits each, and
a hash of `0x` and 64 hex digits in lower case. Whatever is left out is said with its reason. The game's other market is
asked all the same: nothing that goes wrong with one of them holds the other one back.

An ask that is no trial needs a row in [the list of entrants](ENTRIES.md#the-list-of-entrants) that counts at the block of
the read. Without one no model is called.

**The call** goes to `https://api.anthropic.com/v1/messages` with the key in `ANTHROPIC_API_KEY`, at effort `medium` and
with at most 32,000 tokens out. The two markets of a game are asked one after the other. No call is made while another
`ask` of the same entrant and game runs, when a folder cannot be written, or when the request would hold a key of the
program. `ask` needs `/usr/bin/flock`, so it runs on Linux; `--show` runs anywhere. No limit of time ends a call, but one
on which nothing at all came for ten minutes is dead. A body of more than 16 MiB breaks the call off, and at most that
much of it is read.

**The read after a call.** What came is put on the disk, and then the board is read again. An answer is a pick only where
that read shows the number that the model was shown. The read ends in one of four ways, and the record says which:
- `stood`: the league, the two teams, the line and both prices are the same;
- `moved`: one of them is another. The answer is voided: it is no pick, and it is kept in public with what it cost. While
  a call is left the market is asked once more, at the number that now stands;
- `started`: the game has started, by the board's start and this machine's clock or the time of the read's block. The
  answer is no pick;
- `not settled`: the board could not be read, or the market has no whole number on it, or one that was last fetched more
  than 186 seconds ago. That says nothing against the answer and nothing for it, so an answer with no fault **waits**. It
  is no pick yet, and the run exits with 1. The next run settles it by a read of its own, with no call.

Such a late read cannot see what the board had when the answer came. So it also asks that the board's time of the last
change is the one from before the call: a number that went away and came back has `moved`. When the board cannot be read
and the game has started, by the start that was last read, the answer is no pick, and its record keeps `not settled`.

**The time in a run** is this machine's clock, and never less than what the run counts by itself: from the clock at its
start, or from the block of a read where that is later, with the time that has gone by since. It takes that from the time
that the system has been up. The while that the machine was asleep is in it, and no change of the clock moves it. So a
clock that is behind, or is set back while a model answers, does not make an old copy of the board a fresh one. The time
at which the answer came goes by the same count, and is kept with it: a later run reckons no age from before that.

A virtual machine that its host pauses counts nothing of that while. If its clock is wrong then too, an old copy of the
board can still pass for a fresh one there.

The number on the board can itself be up to 186 seconds old. A move of that last while before the answer came can pass
unseen.

**At most two calls, ever.** For one entrant and one market the model is called at most twice, over every run and every
stop, until the game starts. Every call counts, whatever came of it: a pick, an answer with a fault, one that was
voided, an error, a call that never reached the model, and one that a stop cut off. A read of the board is no call. The
count is on the disk before the call goes out. So a stop between the two costs that call, and never gives a third.

What the second call is goes by what came of the first:
- after an answer with a fault, while the number stands, the same request goes out again with that answer and each fault,
  and without search;
- after no finished answer (a refusal, a turn that was cut off, a call that broke off), while the number stands, the first
  request goes out again unchanged;
- after a number that moved, the market is asked anew at the number of the read that showed it: with a first request, and
  with records of its own. The first of them names in `after` the record of the voided answer;
- after a call that did not reach the model, this run makes no other. The next run makes it. Such a call never had a
  secured connection, or got an error of HTTP for an answer. Where that cannot be told, the call counts as one that did
  reach the model.

So an outage of seconds does not use up both calls. One that lasts over two runs does, and the market then gets no pick.
Without a good answer there is no pick. No second call goes out once the game has started, and `notAgain` says so.

**A market is closed** for its entrant at its pick, after its second call, once its game has started, and when its count
cannot be read. No later run asks it. `closed` in its file says how it ended: `how` is `pick` or `no pick`, and `why` is
`calls used up`, `game started` or `count not read`, or null for a pick. The run that closes a market with no pick says
so in one line, and a later run says nothing of it. It takes a run to close one: the file of a market that no run came
back to says `closed` null also after the start. A market that no call was made for has no file, and none is made at the
start. A market that was closed at the start of its game stays closed when that game is put off to a later time.

**A count that cannot be read is used up.** Before each ask of a market, and after what an earlier run left of it is
ended, its file is held against the records of its asks as they then are. The market is closed when the file is damaged,
when there is none though a record names a call, when a call that an own record names is not in it, when it has fewer
calls than an own record says there were, and when there is a public record that no own record names. If the records
have a pick, it is closed with that pick. The old file stays beside the new one, as
`<its name>.<SHA-256 of its bytes>.aside`. One thing cannot be seen: a file that is gone when no record names a call, as
after a first call that was stopped. Such a market counts as one that was never asked. For a market that is no trial
there is no way to start the count over.

A market gets no further call either when anything of it is from before its calls were counted: a file of the version
`open-ask-v1`, a file `<entrant>.<game>.open.json`, or an own record without `callsBefore`. An answer that waits in such
a file is still settled, and is a pick where its number stands.

**A trial** has a count of its own, with the same limit and the same ends. It is not held against the records, but a file
of the version `open-ask-v1` closes it too. To ask a closed one again, set its file aside by hand: give
`trials/locks/<entrant>.<game>.<market>.open.json` another name. The line that refuses the trial names that file.

**A step that fails after a call** does not end the ask, and its try is in the record with the same fields as any other.
When the reading of what came fails, nothing was read of it. When the check of the answer fails, the turn is kept as it
was read, with no answer. When the reckoning of the cost fails, the answer stands and its cost is "not known". When the
comparing of the read after a call fails, that read settled nothing. When the second request cannot be made, there is
none, and `notAgain` says so. The reason names the step, with `TypeError`, `RangeError` or `unknown`, and nothing of the
error's own text, which can repeat what came.

**The answer** (`answer-v1`) is the last text of a finished turn: one JSON object with nothing beside these fields. The
same form goes out as a JSON schema, without the limits of numbers and lists, which the provider does not take. The check
holds an answer to those, and to the lengths that the schema names. With a schema the provider gives no citations.
- `facts`: `players`, up to 6 for the game, each with its `team` (`home` or `away`), its `name`, `plays` (whether the
  model expects the player to play) and a `note` of up to 15 words; and in the NHL `goalies`, one name or null a team;
- `picks`: one entry, for the market that was asked. `side`. `valuation`, `trend`, `consensus`, `news` and `softness`,
  each from 1 to 5, and `driver`, the one of them that drives the pick, or `none` exactly when all five are 1.
  `expects`, up to 40 words. `close`, the market's number at the start, for the side. `wins` and `beatsClose`, chances
  from 0 to 1 with at most four decimal places. `wouldPass`. `reasons`, up to 80 words.

A name has at most 60 characters, a `note` 160, `expects` 400 and `reasons` 800. None of them holds a line break or
another character that cannot be seen: the list is the one that the entries' formats give, in
[`src/hiddenCharacters.ts`](../src/hiddenCharacters.ts). Letters of any script pass, and so does markup: whatever shows
these texts shows them as plain text. An answer of which a pick would make an entry of more than 4,096 bytes has a fault
too, and so has one that says back a key of the program.

**What is kept**, under `OSPEX_AGENTS_HOME`, in this order. No file is ever written over but the first:
- `answers/locks/<entrant>.<game>.<market>.open.json`: the count of the market's calls, what of them has no end yet, and
  how the market ended. Whatever its name says, it stays when the market is closed. `calls` has a row for each call that
  was ever made: `at`, its time, and `end`, what came of it. That is `out` until something came, then `not reached`,
  `no answer`, `faults`, or `answered` for a good answer that no read has settled, which becomes `pick` or `voided`.
  `stopped` has the time of each call that was stopped and that no record tells of. `came` is all that came of an ask with
  no end yet, or null. `after` is the SHA-256 that the next ask's record will name, and `closed` is told above;
- `answers/public/`: one [public record](PUBLIC-RECORD.md) for each ask that reached a call, whatever was answered. Each
  is of one market. An ask has none when it would hold a key or a value of another form, when other bytes have its name
  already, or when the making of it fails. It then has no entry and no kept answer either, and its own record says why;
- `answers/records/`: the ask's own record (`ask-record-v2`): the name and SHA-256 of its public record, the entrant's
  row, the prompt's name, version and SHA-256, the input, the last answer, each fault that the check found in it, and
  `tries`. `numbers` has for the market when its number last changed and when it was last fetched, as the board writes
  the two. A try holds the request without its key, the provider's id for the call, the seconds, and in `used` the
  tokens and searches as the provider counts them. Of that count `used` has the whole numbers, the plain words (small
  letters, digits and underscores, 64 at most), `null`, `true` and `false`, each under a name that is a plain word, and
  `usedLeftOut` says how many other values there were. `callsBefore` is how many calls for the market went out before
  this ask. A count that has fewer than a record says is not whole, also where two asks went out in the same second.
  `stoppedBefore` names each earlier call for the market that was stopped before its end and may have been paid for.
  When both calls were stopped, no ask follows that could name them, and only the market's file does. `searches` has
  each query as it was sent, and each result's address and title. `cost` is in dollars, for a try and for the ask, at
  the price beside it, from [`prices/models.json`](../prices/models.json). It says "not known", and never 0, for a model
  with no price there, a try that broke off before its last count or put nothing out, and a count with a cache, another
  region, tier or speed, or a fetched page, which is not priced and is no extra fee. `came` is what `ask` read of the
  body, written out again, and never the bytes as they came: each block with its type and its whole text, how the turn
  ended, an error of the provider, the type of each event that was not read, and the length of a body of which nothing
  was. A type that the provider's reference does not name is `another type`. The value of each named secret setting, of
  eight characters and more, is struck out where it stands plainly, also in a number or a field's name. A text with one
  under JSON escapes, or with over eight layers of those, is `[REDACTED]`. Not found: one in another coding, one split
  over two texts of the record or two blocks, and a part of one alone;
- `answers/`: for an answer with no fault whose number stood an [entry](ENTRIES.md), unless the game has started by then,
  and a kept answer (`kept-answer-v2`), both made from the public record alone. The kept answer holds what the pick is
  recorded at: `lineTicks`, the market's line in tenths of a point, for a spread the home team's and for a moneyline 0;
  the market's `price` for the side that was picked; and the board's `block`. The pick's other fields stand beside them,
  with the name and SHA-256 of its public record. [`picks`](PICKS.md) places no bet from this version yet;
- `trials/`: the same for a draft and for `--trial`, each ask with files of its own, and no entry. `picks` never reads it.

**After a stop** the next `ask` of the same entrant and game goes on from what is on the disk, and makes no call for an
answer that is there. An answer is there once its `.open.json` stands under that name. A stop before that, also while the
file is being written, is a stop before the call's end:
- a call that was stopped before its end leaves its time and no answer that is used. It was one of the two. The market is
  asked again while the other one is left, and `stoppedBefore` in both of its next records has that time;
- what came of a call that ended is there whole. An answer with no fault is settled by the read of this run, as a late
  one. One with a fault gets its records and no correction, and while a call is left the market is asked in this run, from
  the first request;
- when the public record is there already, it is not made again, and its end stays as it is.

Then the next `ask` that is no trial makes each entry and each kept answer that is missing from the public records
there, byte for byte and with no call. Those markets are not asked again. It makes none from an answer whose number did
not stand. A pick at a number that was last fetched more than 186 seconds before its market was asked, by the record's
own times, gets neither, and its market is asked anew only while a call is left. A public record whose bytes do not have
the hash in its name, or are not written as that page says, is left there, named in a line, and not used.