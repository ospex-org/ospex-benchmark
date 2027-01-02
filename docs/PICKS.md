# Picks: the entries and the bets of the six rules

```bash
yarn -s picks [--bet] --game <id> [--entrant <entrant>]
yarn -s picks [--bet] --every-open-game
```

The command makes one pass, for one game or for every open game. It asks the rules of
[`src/baselineRules.ts`](../src/baselineRules.ts) what each of the six baseline entrants takes.

Without `--bet` it writes each answer as an entry for the recorder, and runs `take` for nothing, a bet that is fixed
included. With `--bet` it places bets with real money, and writes no entry.

| Entrant | What it takes |
| --- | --- |
| `baseline-home`, `baseline-away` | that team |
| `baseline-favorite`, `baseline-underdog` | the team that the first prices or the spread favor, and the other one |
| `baseline-over`, `baseline-under` | that side of the total |

In the NHL the first four pick on the moneyline. In the NBA they pick on the spread.

## The entries

A pass without `--bet` decides from the market's number on the board, whatever our own book offers, and writes
`answers/<entrant>.<game>.<market>.entry` for each pick that has none yet. [`ENTRIES.md`](ENTRIES.md) says what such a file
holds, and which address it is written under. Nothing that is there is written over, and a second pass changes nothing.
Each market is decided alone: one with no whole number is a line with its reason, and holds up no other. So is one whose
number the board last fetched more than 186 seconds ago: nothing is written for it, and the next pass looks at it anew.

For one game it prints each entry that it wrote on stdout, and on stderr each one that was there already and each reason
for none. Over every open game it prints the new entries, and a reason only when the pass before did not have it. The exit
code is 1 only when the pass could not run: the arguments, the home folder, the list of entrants or the board.

It needs `OSPEX_AGENTS_HOME` alone, takes no lock, reads no account, and runs on any system.

[`picks.service`](../operations/picks.service) runs the pass over every open game once, and
[`picks.timer`](../operations/picks.timer) starts it every minute, and while one pass runs no second one starts. Nothing
here installs the two files. Neither names `--bet` or a setting that a bet needs. One start reads each league's listing to
its end, and then the board once more for each game that still lacks an entry of a rule, also when that is for a number
that is old. It looks at the games of the next 48 hours alone, so its cost does not grow with what was written before.

The rest of this page is about the bets.

## The bets

`yarn -s picks --bet --game <id>` reads the public board once and places each answer by running the `take` command of
by-hand once. Each entrant bets from its own account. The stake is 0.01 USDC.

These are real bets with real money. No file here starts a pass with `--bet`: a person does.

## Every open game

`yarn -s picks --bet --every-open-game` makes one pass over the games that the board lists for the next 48 hours and that
have not started: both leagues, soonest start first. It decides and places each game's picks as the pass for one game
does, from a read of the board at that game's turn. A pick or a game that fails is one line with its reason, and holds
up no other. So is a part of a listing that cannot be read: the pass goes on with the games that it has, and does not
say that it saw every game. It asks nothing of a game that has started. A pick that is still fixed at its game's
start stays fixed until a later `yarn -s picks --bet --game <id>`.

## Settings

| Name | What it is |
| --- | --- |
| `OSPEX_AGENTS_HOME` | The full path of the folder that holds the accounts and the picks. It must be there. |
| `OSPEX_TAKE_MAIN` | The full path of by-hand's built `main.js`. |

`OSPEX_API_URL` names another public API than the usual one, as it does for the other commands here. The
command reads the environment only, and no `.env` file.

`take` needs `POLYGON_RPC_URL` and `OSPEX_COURIER_URL`. This command hands them on as they are, and `take`
says so when one is missing. It hands on no other variable of its own environment.

The command does not run while a variable that holds a key of a model's provider is set, such as
`ANTHROPIC_API_KEY`: it names the variable and ends. What places bets holds no such key.

In `OSPEX_AGENTS_HOME`, for an entrant whose label is `ospex-<entrant>`:

| Path | What it holds | Who writes it |
| --- | --- | --- |
| `agents-keystores/` | the accounts' keystores | a person |
| `secrets/<label>.password` | the password of one keystore | a person |
| `take-<label>/` | what `take` knows of that account's bets | `take` |
| `picks/` | one file for each pick, the lock, and what failed in the last pass over every open game | this command |
| `answers/` | the kept answers of the models' entrants, and the entries | `ask-open-games`, `write-entry`, and a pass without `--bet` |

Make the home folder, and each folder here that a person makes, with `mkdir -m 700`. Give a password's file `chmod 600`.

A pass that bets makes none of these folders. Without `picks/` it says so and runs nothing. Without an account's
folder, `take` refuses.

It needs a system with `/usr/bin/flock`, so it runs on Linux. Elsewhere it says so and runs nothing.

## The name of a pick

A pick has one name for good, such as `baseline-home.778.moneyline`: the entrant, the game's number and the
market. `take` places at most one bet under one name, so asking again under the same name cannot make a
second bet.

An entrant has one side market in a game, for good: the moneyline or the spread. Once a file is there for an
entrant and a game under one of the two, whatever its state, no pass decides, writes or asks anything for them
under the other. It says so, as for a person. The total is a market of its own: it stops no side market, and
no side market stops it.

## What a pass does

1. It takes the lock. One pass runs at a time under one `OSPEX_AGENTS_HOME`, whatever the game.
2. It runs again each pick of the game that is fixed, with what was asked before.
3. It reads the board once, up to the page that holds the game.
4. It decides the picks that are free, and runs `take` for each bet.

The board has one listing for each league. A listed game is used only where its league is the league that was
asked. A listing that gives the game with another league counts as not read, and the other listings are still
read. So does a page, or a game's entry, with a block that is not in the chain's form: a number and a time of at
most 40 digits each, and a hash of `0x` and 64 hex digits in lower case.

A market is offered only when the board shows it whole: the list of the game's markets is complete, all of
them were read, and exactly one line has a price on both sides. Otherwise there is no bet on that market,
and the reason is kept.

`--entrant` narrows the pass to one entrant. It does nothing for the others.

## A model's entrant

`--entrant claude-opus-5-6-search` and `--entrant claude-opus-5-6-plain` place picks that a model decided. This
command asks no model: it reads that entrant's kept answers, `answers/<entrant>.<game>.<market>.json`, for the
league's side market and the total. A pass that names no model's entrant reads none of them, so a pass over every
open game places the picks of the six alone.

A kept answer holds `version`, which is `kept-answer-v1`, `entrant`, `game`, `market`, `side`, `lineTicks` and
`block`: the line in tenths of a point, 0 for a moneyline, and the board's block, both as the model was shown them.
A `side` of null says that the model gave no pick. Any other field is ignored. [`ask-open-games`](ASK_OPEN_GAMES.md)
keeps answers as `kept-answer-v2`, which this command does not use: for each of those there is no bet. [`ask`](ASK.md)
writes a trial, which this command never reads.

The bet is the answer's side, and only while the board offers the line that the model was shown. With no answer,
one that cannot be used, or another line there is no bet, and the reason is kept. No line holds back a moneyline
whose price has moved. A pick that is fixed is asked again from its own file, whatever became of the answer.

## What the state of a pick means

| Status | What it means | What the next pass does |
| --- | --- | --- |
| `free` | No order was made: `take` refused, or found no quote. Or there was no bet to ask for. | It decides the pick from the board as it then is. |
| `fixed` | An order may exist, or how the run ended is not known. | It asks `take` for the same side and line again, whatever the board says. |
| `final` | The bet is filled, or the game has started. | It does not run it. |
| `for a person` | `take` holds this name with another bet, or could not read what it was asked. | It does not run it, and says so again. |

Once a run has left a pick fixed, it is never free again. It can stay fixed: no rule here ends one that never
becomes final.

A pick's file holds what was asked, the board that it was decided from, and how each run ended. For a model's pick
the block is the one that the model was shown, and the line is as the board offered it to this command. What is asked
goes to the disk before `take` starts. So a pass that is cut off leaves its pick fixed. A file that cannot be
read is for a person: it may hold a bet.

A pick that is asked again for the same side and line keeps one entry for all those asks: the block and the line
of the first one, and the times of the first and the last. So its board is not always what the last ask was
decided from: another answer, or another board, may have been read since.

When a pick is for a person because a file of the other side market stands, look at which league the game is
in. If the file is of that league's side market, there is nothing to do. If it is of the wrong one and its
status is `free`, no order was made under it: a person can take it out of `picks/`, and the next pass decides
the game anew. In any other state leave it where it is. A bet may stand under it, and the entrant gets no
other bet on a side of that game.

## What it prints

Stdout gets one line of JSON for each pick that it ran or decided:

- `pick`, `entrant`, `game` and `market`;
- `done`: `ran take`, `no bet`, `final already` or `for a person`;
- `reason`: why there is no bet, why the answer of `take` cannot be used, or what a person has to look at;
- `status`: the status in the table above, or null for a pick with no bet, for one with no file, and for a file
  that cannot be read;
- `asked`: what `take` was asked last: the side, the line in tenths of a point and the stake;
- `exitCode` and `result`: the exit code of `take`, and its own line as an object.

Stderr gets the words of `take`, and a plain line for each pick. It names an account that is short, and what
the account needs.

The exit code is 0 when the pass ran to its end, whatever became of the bets. It is 1 when the arguments or
settings are wrong, another pass is running, the board was not read, or a pick's file could not be written.
"The board was not read" and "the game is not on the board" are two answers: the second one is given only
after every page was read.

A pass over every open game prints the same line of JSON, but only for a pick whose status changed, whose run of
`take` ended otherwise than its last one, or whose reason for no bet is another than its last one. On stderr it
prints one line for each other new failure. It does not pass on the words of `take`. When nothing changed it prints
nothing. A setting's name stands in the place of its value. The exit code is 1 only when the pass could not run: the
settings, the lock or the board.

## What it never does

- It asks for no bet that neither the rules nor a kept answer gave, and gives no pick a second name.
- It runs no command of by-hand but `take`, and no stake but 0.01.
- It reads no keystore, key or password file. It gives `take` their paths.
- It does not run with a provider's key in its environment.
- It prints and writes neither the node's address nor the courier's, and puts nothing secret in an argument.
- A pass that bets writes nothing outside `picks/`, and one that does not writes nothing outside `answers/`.

## What bounds a fault

Each account's own balance, and what it has approved, bound what can be spent from it. Nothing in this
command raises either. Keep in each account only what it may lose.

Anyone who can write to `OSPEX_AGENTS_HOME`, or who can change the file that `OSPEX_TAKE_MAIN` names, can make
the accounts bet. Keep both writable by their owner only.
