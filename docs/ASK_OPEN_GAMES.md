# Asking about every open game

```bash
yarn -s ask-open-games
```

The command looks at the public board once and asks the model of each entrant about each market that is due. Each market
is asked as [`ask`](ASK.md) asks it: what goes out, what an answer must be, the two calls at most and the cap on a day are
told there. This command alone keeps an answer as a pick and writes its [entry](ENTRIES.md).

It takes no arguments. It places no bet, signs nothing and sends nothing but its requests to the labs. A lab is a provider
whose models are asked, and is named by the host that its calls go to.

## What is due

Nothing is planned ahead, and no list of work is kept. Each look reads anew, from the board and from the files, what is due.
So a stop loses nothing: what was not asked is due at the next look.

A market is due for an entrant when all of this is so:
- the board lists its game, and the game has not started;
- its number is whole and fresh, as [`ask`](ASK.md) has it, and an entry can hold it;
- the entrant has no entry for it, no kept answer, and no answer that waits;
- a call is left for it;
- the cap of the day did not hold it back, or has room by now;
- the prompt of the entrant is no draft, and the entrant has a row in
  [the list of entrants](ENTRIES.md#the-list-of-entrants) that counts.

So a market is asked once for each entrant, at the first look after its first number stands. It waits for no other market of
its game, no other game and no other entrant.

## What is owed without a call

Each look first does what needs no call, also for a game with nothing due:
- an answer that waits is settled by this read of the board;
- a pick whose entry or kept answer is not there gets it from its public record, while the game has not started and its
  entrant has a row that counts;
- a market whose game has started, or whose calls are used up, is closed. One with no pick then has its public record.

Two closed markets have no public record: one whose every call was stopped before its end, and one whose count could not be
read and that no record tells of. Their file in `answers/locks/` says how they ended.

The files of the markets on the board are read at each look. Those of other games are read once after they changed:
`asking/markets-read.json` has the time up to which that is done. It goes on only after a look that read the whole board,
and never past a file in which an answer waits. Where it is not there, cannot be read or is later than the clock, all files
are read once.

## Which call goes first

The soonest start goes first. Of markets that start at the same time the entrants of a lab take turns at being first, by the
game's number and by market.

A lab gets no more calls at once than [`operations/calls-at-once.json`](../operations/calls-at-once.json) says for its host.
A host with no number there gets no call. A place is a call that is out, or one that is about to go out: an ask has it while
it reads the board before its call, and gives it back once the call has come back or does not go out. An ask that reads the
board after its call, or waits for a second one, holds none. A call that takes long holds back only calls to its own lab, and
only while every place there is taken.

**The number for `api.anthropic.com` is 4.** An ask with search of Monday, December 28, 2026 had 70,337 tokens in and took 13
seconds. One place that is always taken so sends about 325,000 tokens a minute, and four send about 1.3 million. Before the
number is raised, that sum is held against what the account at the lab allows in a minute. Two entrants and 20 games are 80
asks, and four places get through them in about ten minutes. Another lab gets its number with its caller.

Two calls for one entrant and one market are never out at once. The lock `asking/pass.lock` lets one pass run at a time, and
the lock of an entrant and a game, which `ask` has too, keeps any other ask of them out. Both markets of a game can be out at
once under that one lock.

## A lab that does not answer

A lab did not answer a call when the call got no connection, no HTTP answer at all, or an error of HTTP. An error that
comes inside an answer of HTTP 200 is no such case. From then on the lab gets one call at a time, until it answers one:
- each look sends one where none is out to that lab. It goes to a due market with the most calls left, and among those to
  the soonest start;
- calls that were out already go on, and none of them is ended;
- the second call of an ask waits too. When its number gets too old meanwhile, the market is asked anew with the call that
  is left, at the number that then stands, once there is a place.

After a refusal for the rate (HTTP 429) that names a time in `retry-after`, in seconds or as a date, no call goes to that lab
before that time, whatever else comes back meanwhile. No time of this program holds a lab back.

The other labs go on as before.

`asking/<host>.json` keeps what is known of a lab, so a restart does not forget it. **To take a hold away,** for example after
a refusal that named a far time, delete that file. The next look then calls the lab as one that answers. A file that cannot
be read holds nothing back.

**What an outage costs.** A call that did not reach the model is one of the two for its market, and where it had a connection
its reserve counts in the sum of the day. The reserve of a call with search is about $1.23, so 162 such calls fill a day of
$200. At one call a minute that takes less than three hours, and then no lab is called on that day until its cap is raised.

## How long a pass lives

A pass with nothing to ask ends after one look. One that has an ask at work goes on until none is, and looks at the board
again each minute meanwhile. So one call that takes hours holds back nothing: what becomes due is asked beside it. A look that
comes late is one look, and none is made up for.

While a pass runs, its clock goes on from its start and from the newest block that it has read, also where this machine's clock
is set back meanwhile. So no later look of that pass takes a game for open whose start its clock has reached, or a number for
fresh that its clock has made too old. A new pass starts a new clock, from this machine's clock and from the blocks that it
reads: nothing of the pass before is kept.

No time of this program ends, skips or refuses an ask. A call ends by its own limits alone: ten minutes in which nothing came,
and its most tokens, searches and bytes. An answer that comes after the start of its game is no pick.

**A stop** is safe at any time. A call that is out by then is one of the two for its market, and may have been paid for. The
next pass asks that market again with the other one.

## What it says

It writes a line for an event, and none for a look. A pass that finds nothing due and nothing owed writes nothing, on the
screen or on the disk.

- A market that was asked, and one that was closed, settled or mended without a call:
  `game 769, total, claude-opus-5-6-search: under, with its entry, after 1 call.` What was wrong with an answer follows in
  the same line.
- An answer that waits for a read of the board: once.
- A lab that does not answer: once when that begins, with the status of HTTP and the time that it named, and once when it
  answers again.
- The cap of the day, as [`ask`](ASK.md) has it. It is told by the next look, or at the end of the pass.
- What keeps the whole of something from being asked, once while it lasts: a board that is not read, a prompt that is a draft,
  an entrant with no row, a key that is not set, a lab with no number of calls.

What is said once stands in `asking/pass.failures`. When it is gone, it is said once more.

The exit code is 0 when each look ran to its end, whatever became of each ask. It is 0 too when another pass is running: the
second one says so in a line and ends. It is 1 when the pass could not run, or a look broke off.

## Settings

| Name | What it is |
| --- | --- |
| `OSPEX_AGENTS_HOME` | The full path of the folder that holds the answers. It must be there. |
| `OSPEX_API_URL` | The address of the public board. It may be left out. |
| `ANTHROPIC_API_KEY` | The key for the calls to `api.anthropic.com`. Without it that lab is not called. |

The command reads the environment only, and no `.env` file. It does not run while `POLYGON_RPC_URL`, `OSPEX_COURIER_URL`,
`OSPEX_TAKE_MAIN` or `OSPEX_ENTRY_COST_CAP` is set: what holds the keys of labs gets nothing of the chain. `picks` and
`record-entries` do not run with a key of a lab.

In `OSPEX_AGENTS_HOME` it writes `answers/` and `days/` as [`ask`](ASK.md) does, and the folder `asking/` for itself.

Make the home folder, and each folder here that a person makes, with `mkdir -m 700`.

It needs a system with `/usr/bin/flock`, so it runs on Linux. Elsewhere it says so and asks nothing.

## Every minute

[`ask-open-games.service`](../operations/ask-open-games.service) runs one pass, and
[`ask-open-games.timer`](../operations/ask-open-games.timer) starts it every minute. While one runs no second one is started.
Nothing here installs the two files.

The labs' keys come from a private file that this unit alone gets. The units of `picks` and `record-entries` do not get it.

A look with nothing due reads each page of the board once, and the files of the markets of the games on it. It also asks the
disk for the time of every other market's file. That part grows with what was asked before: with 10,000 files it took 0.3
seconds on one machine. To read all of those once, where the time up to which they are read is lost, took 7 seconds there.
