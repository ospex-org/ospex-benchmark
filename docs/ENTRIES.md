# Entries: the text of a pick for the recorder

An entry is one pick on one market of one game, as the exact text that goes to the recorder contract. The three formats,
with examples and a check that anyone can run, are in
[`formats/` of ospex-recorder](https://github.com/ospex-org/ospex-recorder/tree/main/formats). This repo writes all of
them: `ospex.model-pick.v1` for a model, `ospex.rule-pick.v1` for the six rules, and `ospex.person-pick.v1` for a person.

[`yarn -s record-entries`](RECORD_ENTRIES.md) has the entries signed and sent to the recorder.

## The file

`answers/<entrant>.<game>.<market>.entry` under `OSPEX_AGENTS_HOME`, such as `baseline-home.778.moneyline.entry`. It holds
the entry's bytes and nothing else: UTF-8 with no byte-order mark, and no line end after the last byte.

It is written once and never over. An entrant has one entry for a market of a game, and a second one stops. The text is
held to its format before the file is made. A text that does not fit, or that holds a key of this program's environment,
is refused whole, and a line says why without the key.

Every entry holds the market's number as the public board gave it: both prices, the line, and under `read` the block and
the time of the read and the time when the number was last taken. No entry is made on a number that was last taken more
than 186 seconds before the board was read, so `read.time` less `read.taken` is at most 186. Where this machine's clock is
later than the time of the read, the 186 seconds end at the clock. No entry is made for a game that has started, by the
clock or by the time of the read. The clock is read once more for each entry, when its file is whole and has no name yet.

## The list of entrants

[`entrants/addresses.json`](../entrants/addresses.json) says which address is whose. It is a list of rows:

| Field | What it holds |
| --- | --- |
| `entrant` | the entrant's name: small letters, digits and single hyphens, at most 64 |
| `address` | the address that signs its entries, in small letters |
| `first` | the first block at which the row counts |
| `last` | the last one, or null while the address is in use |

A row counts at a block from `first` to `last`, both included. An entry belongs to the row that counted at the block of its
read, which the entry holds under `read`. It stays that row's entry where the row has ended before the entry is written or
recorded. An entrant with a new address gets a second row, and a row that has ended stays. Two rows of one entrant, or of
one address, never count at one block: such a list is refused whole, and nothing is written.

An entry's `author` is the address of the row that counts at the block of its read. An entrant with no such row gets no
entry.

Every entrant that this list can name is Ospex's own: the six baselines, each model's two entrants, and `vince`, who is the
operator of Ospex. Which of them has a row, and from which block, is what the list itself says. This line holds for each of
them: "Answered for by: Ospex's operator".

## The rules

`yarn -s picks --game <id>` and `yarn -s picks --every-open-game` write the entries of the six rules: [`PICKS.md`](PICKS.md).
A rule picks from the market's number and not from what our own book offers. Each market is decided alone, so one with no
number, or with an old one, holds back no other: its entries are written by the first pass that reads its number whole
and fresh.

## A model

[`yarn -s ask-open-games`](ASK_OPEN_GAMES.md) writes an entry for each answer that it keeps, where the number that the
model was shown still stood when the answer came. The entry is made from the [public record](PUBLIC-RECORD.md) of its ask and
from nothing else, and `asked.record` is that file's SHA-256. [`yarn -s ask`](ASK.md) writes a trial, and a trial has no
entry.

## A person

```bash
yarn -s write-entry --game <id>
```

The person is the one entrant in the list whose row counts and who is neither a rule nor a model. The command shows the
game and each side that has a price, and asks for a side, for 1 to 5 units, and for words or none, at most 800 characters
in one line. A character that cannot be seen is named with its place, and the words are asked again. A market whose number
is more than 186 seconds old is left out, with its age: the next one comes within about a minute.

Then it shows the entry's exact text. Only the word `write` keeps it. After that word the board is read once more, and the
entry holds that read, so its block and its two times are newer than those on the screen. When the line or a price has
moved, it says so and shows the entry again. It shows it again under a new address of the person too. When the person's
row does not count any more, it ends and writes nothing. At the end it prints the text that it wrote.

The exit code is 0 when an entry was written, and 1 when none was.
