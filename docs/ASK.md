# ask

`yarn -s ask --game <id> --entrant <entrant> [--trial]` asks the model of an entrant about each market of one game, one
market in a call, and keeps what it answers. With `--show` it prints instead what would be sent, writes nothing and calls
no model: the prompt's file, version and SHA-256, the settings of a call, then the input of each market.

**It is started by hand alone,** and no timer may start it yet. An ask that a person starts is a trial, and the pass that
asks the models by itself is alone in keeping an answer as a pick. `--trial` says so in the line that is typed, and changes
nothing. At most two calls ever go out for one entrant and one market, and one cap bounds what the calls of a day cost. Both
are told below, and so is how far that cap holds.

The pass is another command, [`ask-open-games`](ASK_OPEN_GAMES.md), which a timer may start. It asks about every open game,
each market as this page says. What is said here of a run holds there for each look at the board.

| Entrant | Prompt | Web search |
| --- | --- | --- |
| `claude-opus-5-6-search` | [`full-v1.txt`](../prompts/full-v1.txt) | at most 5 in one try |
| `claude-opus-5-6-plain` | [`plain-v1.txt`](../prompts/plain-v1.txt) | off |

**The prompt** is a file in [`prompts/`](../prompts), sent as its bytes stand, before the input. One that a kept answer
names is never changed: a change is a new file with a new version. An answer to a draft is a trial, and no bet. Both
prompts are at version 1, which has the bytes of its draft 3. The two drafts stay in the folder.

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
asked all the same: nothing that goes wrong with one of them holds the other one back. The cap on a day holds back both.

An ask that is no trial needs a row in [the list of entrants](ENTRIES.md#the-list-of-entrants) that counts at the block of
the read. Without one no model is called.

**The call** goes to `https://api.anthropic.com/v1/messages` with the key in `ANTHROPIC_API_KEY`, at effort `medium` and
with at most 32,000 tokens out. `ask` asks the two markets of a game one after the other. No call is made while another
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
  reach the model;
- where the cap on the day holds it back, it is left for a later run, with the first request.

So an outage of seconds does not use up both calls. One that lasts over two runs does, and the market then gets no pick.
Without a good answer there is no pick. No second call goes out once the game has started, and `notAgain` says so.

**One cap on a day.** What the calls of one day in US Eastern time cost is held under one cap: $200, as
[`operations/day-cap.json`](../operations/day-cap.json) says. Every entrant, every trial and every ask by hand is under
it together, and nothing has a limit in dollars of its own. A change of that file is a commit.

Right before each call one step is taken, under one lock, which is on the folder `days` itself. The time is read there. It
names the call's day, it stands in the call's row, and no later time moves the call to another day. The sum of the day has
every call that went out on it: at its cost where that is known, and at its reserve where it is not, or not yet. The call
goes out only where that sum and its own reserve are within the cap, and by then both its row and its reserve are on the
disk. So two runs never both take the last room, and a stop gives none back: after one the reserve can count for a call
that never went out, and no call goes uncounted.

A run takes its locks always in the same order: the one of its entrant and game, then, only while it tells the operator
something of the cap, `days/tells.lock`, and last the one of the day. It gives the last one back before a call goes out,
and before a word is written, so no call waits for a slow screen. While another run holds a lock of the days it waits,
however long that is. It says so once after ten seconds, and says how long it was when it is over. The kernel takes the
lock from a run that ends. Where the wait has made a number too old, the board is read again, and the market is asked at
the number that then stands.

**The reserve** is worked out from the request that goes out, at the price in
[`prices/models.json`](../prices/models.json): every token out that it allows, a token for each byte of its text, and every
search that it allows with 25,000 tokens of what the search finds. The provider has no setting that bounds that last part.
The number rests on two asks alone, both of Monday, December 28, 2026. It is set again from the measured costs after the
first week, and so is the cap. A model with no price there gets no call.

**What a failed call counts as.** One that never had a connection counts nothing. One that broke off, got an error of HTTP
for an answer, or came back with a count that is not priced keeps its reserve for the whole day. It may have been paid
for. So an outage of one lab puts reserves into the sum that nobody may have spent, and enough of them reach the cap for
every other lab too. The sum is therefore always given in two parts: what is known as a cost, and what is a reserve, with
the number of those calls.

**A cost above its reserve** is written in the file of the day first, and then in the one of the market. So a stop between
the two does not take it back, and neither does the loss of the market's file after both. Where the first of these writes
fails, the market's file alone has the cost until the day is reckoned for the next call.

**At the cap** no further call goes out on that day, to any model, not even a smaller one that would still fit. That stays
so until the cap of the day is raised or the next day begins, also where a call that is out comes to less than its
reserve. Nothing else stops: an answer that came is settled and kept, entries are written, and the baselines and the
recording go on. The run that reaches the cap says at its end what the day stood at then and where it stands now, which
asks wait, when the first of their games starts, and the line that raises the cap. Where another cap has taken its place by
then, or the day is over, it says that instead, and no such line. A later run says one line for each ask that it newly
holds.

All of this is said once. It counts as said only when the whole of it is written, so after a stop it can be said twice. What
a run could not write, or was stopped before, is left to a later run. On the same day that is the next one that the cap
holds back, and for the line of one ask the next one that holds that ask. After that day it is the next run that gets the
lock of its entrant and game, whatever it asks and also when it stops early, and it says it as past.

An ask that is held back is none of the market's two calls. `held` in its market's file says that it waits. Once the cap of
the day is raised or the next day has begun, the next run asks it, while its game has not started and the rest of this page
lets it. Where the second call of an ask is held back, the record of the first ends with `cap` in `notAgain`, and the
market is asked from the first request. When the game starts first there is no pick. The run that closes the market says
that the cap held the ask, and an ask that never reached a call then gets a public record with no try.

**To raise the cap** of this day alone a person types `yarn -s raise-day-cap --day <YYYY-MM-DD> --usd <dollars>`, and then
the word that it asks for. It shows the sum, the cap that holds now and the new one first. It takes no other day than this
one, no sum below the standing cap, and no word that does not come from a terminal. The new cap takes the place of the
one that the day had. At the end the command says whether the day has reached the new cap already. If not, the next run asks
what waits, as far as that cap has room and the rest of this page lets it. From midnight Eastern the standing cap holds
again. No run and no timer raises it.

`yarn -s day-cost` shows the day at any time: the sum in its two parts, the cap, how many calls are out, and the asks that
wait. It calls nothing and writes nothing.

**What the cap is held to.** The cap is built to stay right through any one fault on a day: one of its files lost or
damaged while no run is going, one write that fails, or the program stopped at any step. After such a fault it still has
the right sum, or it holds the day's asks until the operator raises the cap or, where one of its files cannot be used, puts
that file right. It is not built for two or more such faults on the same day, and not for a person or another program that
removes, renames or changes one of its files while a run is going. The day's sum can then come out too low, by at most what
the lost records held, and calls can go out that the cap would have held. The cases of that kind that are known are listed
under this paragraph.
- When the whole folder `days` is removed while a run is in its step on the day's sum, a second run can lock the new
  folder, and on a day with no call yet the calls of the two can then count as one.

The cap does not see a file that was changed and still reads as its form: a number changed by hand, or a file put back from
an older copy.

Where the file of a day is damaged or gone, it is made anew from the files of all markets. A raise that was in it is
lost, and the standing cap holds. The file can have said that the day had reached its cap. The day is taken to have
reached it where the file is damaged, and where it is gone while the file of a market that can be read has a call of
that day with a reserve. Then no call goes out on that day until a person raises its cap or the next day begins, and the
operator is told so once.

Where the file of a market is damaged or gone, its calls count at the most that they stood at in the day's file. When
neither can be read, the market counts as two calls, each at the most that any entrant's call is taken to cost. So does a
call whose cost is not known in a day that was made anew. Where one call ever stood above that, they count at what it stood
at, as long as `days/most.json` is there. That file keeps a reserve from before its call goes out, and a cost from when it
came. A damaged file stays beside the new one, as `<its name>.<SHA-256 of its bytes>.aside`.

Where the sum cannot be bounded at all, no call goes out, the ask is held, and the run says what cannot be read. That is so
when `days/` cannot be used, when the file of the cap has another form, and when `days/most.json` is needed and damaged. A
raise does not help there: the file has to be put right.

**How hard the cap is.** It is checked before a call, and no setting ends one at a price. A call that is out can cost more
than its reserve, when its searches find more text than the room for it. A day can pass the cap by that much for each call
that was out. The cap does not see:
- another machine, or another folder in `OSPEX_AGENTS_HOME`;
- a clock that is set ahead over midnight;
- calls whose market has lost its file while the day's file is gone too;
- a bill of the provider that differs from its published price.

**A market is closed** for its entrant at its pick, after its second call, once its game has started, and when its count
cannot be read. No later run asks it. `closed` in its file says how it ended: `how` is `pick` or `no pick`, and `why` is
`calls used up`, `game started` or `count not read`, or null for a pick. The run that closes a market with no pick says
so in one line, and a later run says nothing of it. It takes a run to close one: the file of a market that no run came
back to says `closed` null also after the start. A market that no call was made for, and none was held
back, has no file, and none is made at the start. A market that was closed at the start of its game stays closed when that
game is put off to a later time.

**A count that cannot be read is used up.** Before each ask of a market, and after what an earlier run left of it is
ended, its file is held against the records of its asks as they then are. The market is closed when the file is damaged,
when there is none though a record names a call, when a call that an own record names is not in it, when it has fewer
calls than an own record says there were, and when there is a public record of a call that no own record names. If the records
have a pick, it is closed with that pick. The old file stays beside the new one, as
`<its name>.<SHA-256 of its bytes>.aside`. One thing cannot be seen: a file that is gone when no record names a call, as
after a first call that was stopped. Such a market counts as one that was never asked. For a market that is no trial
there is no way to start the count over.

A market gets no further call either when anything of it is from before its calls were counted: a file of the version
`open-ask-v1`, a file `<entrant>.<game>.open.json`, or an own record without `callsBefore`. An answer that waits in such
a file is still settled, and is a pick where its number stands.

**A trial** has a count of its own, with the same limit and the same ends. It is not held against the records, but a file
of the version `open-ask-v1` closes it too. To ask a closed one again, set its file
`trials/locks/<entrant>.<game>.<market>.open.json` aside by hand: add `.closed` to the end of its name. Where a file of that
name is there already, add `.closed` once more. The line that refuses the trial names the file. Leave it in that folder: its
calls are looked for there when the file of their day is lost.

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

**What is kept**, under `OSPEX_AGENTS_HOME`, in this order. No file is ever written over but the first three:
- `days/most.json`: the most that a call ever stood at (`ask-most-v1`), in millionths of a dollar. It is there only once a
  call stood above what any entrant's call is taken to cost;
- `days/<YYYY-MM-DD>.json`: a day of the cap (`ask-day-v1`), with sums in millionths of a dollar. `calls` names each call of
  the day by its market's file and its time, with `most`, the most that it ever stood at. A call that is only taken to have
  been made has no time. `waits` names the market of each ask that was held back, and `isTold` says whether that was said.
  `raises` has each cap that took the place of the standing one, and the last one holds. `stop` says why no further call
  goes out, or is null. Its `why` is `reached`, with the time, the cap, the sum and the reserve that had no room, or
  `file lost`, and its `isTold` says whether the operator was told;
- `answers/locks/<entrant>.<game>.<market>.open.json`: the count of the market's calls, what of them has no end yet, and
  how the market ended. Whatever its name says, it stays when the market is closed. `calls` has a row for each call that
  was ever made: `at`, its time, and `end`, what came of it. That is `out` until something came, then `not reached`,
  `no answer`, `faults`, or `answered` for a good answer that no read has settled, which becomes `pick` or `voided`.
  `reserve` and `cost` are in millionths of a dollar, and `cost` is null while it is not known. Both are null for a call
  from before the days had a cap. `held` is the ask that the cap holds back, with the start of its game, or null.
  `stopped` has the time of each call that was stopped and that no record tells of. `came` is all that came of an ask with
  no end yet, or null. `after` is the SHA-256 that the next ask's record will name, and `closed` is told above;
- `answers/public/`: one [public record](PUBLIC-RECORD.md) for each ask that reached a call, whatever was answered, and for
  each that the cap held back until its game started. Each is of one market. An ask has none when it would hold a key or a value of another form, when other bytes have its name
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
- `trials/`: the same for a trial, each ask with files of its own, and no entry. `picks` never reads it.

**After a stop** the next `ask` of the same entrant and game goes on from what is on the disk, and makes no call for an
answer that is there. An answer is there once its `.open.json` stands under that name. A stop before that, also while the
file is being written, is a stop before the call's end:
- a call that was stopped before its end leaves its time and no answer that is used. It was one of the two. The market is
  asked again while the other one is left, and `stoppedBefore` in both of its next records has that time;
- what came of a call that ended is there whole. An answer with no fault is settled by the read of this run, as a late
  one. One with a fault gets its records and no correction, and while a call is left the market is asked in this run, from
  the first request;
- when the public record is there already, it is not made again, and its end stays as it is.

Then the next ask that is no trial makes each entry and each kept answer that is missing from the public records
there, byte for byte and with no call. Those markets are not asked again. It makes none from an answer whose number did
not stand. A pick at a number that was last fetched more than 186 seconds before its market was asked, by the record's
own times, gets neither, and its market is asked anew only while a call is left. A public record whose bytes do not have
the hash in its name, or are not written as that page says, is left there, named in a line, and not used.