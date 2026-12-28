# ask

`yarn -s ask --game <id> --entrant <entrant> [--trial] --show` prints what the model of an entrant is sent for one
game, whole: the prompt's file, version and SHA-256, then the input. It writes nothing. This version calls no model.

| Entrant | Prompt | Web search |
| --- | --- | --- |
| `claude-opus-5-6-search` | [`full-draft-2.txt`](../prompts/full-draft-2.txt) | at most 5 in one try |
| `claude-opus-5-6-plain` | [`plain-draft-2.txt`](../prompts/plain-draft-2.txt) | off |

**The prompt** is a file in [`prompts/`](../prompts), sent as its bytes stand, before the input. One that a kept answer
names is never changed: a change is a new file with a new version. An answer to a draft is a trial, and no bet.

**The input** (`game-input-v2`) is JSON, and the same for both entrants when they are asked the same markets from the
same read of the public board. No number of our own book is in it, and no time in it is of this machine's clock:
- `league`, `away`, `home`: the game's league and its two teams, as the board names them;
- `now`: the time of the block that the board was read at, in US Eastern time;
- `start`, `startsIn`: the game's start on the board, and how long it is from `now`, in whole minutes rounded down;
- `markets`: the spread or, in the NHL, the moneyline, and the total, each with the market's number from the board:
  - `line`: in points, for each side of a spread and once for a total. A moneyline has none;
  - `price`: each side's American odds;
  - `chance`: each price's implied chance over the sum of the two: away or over to three places, the other 1 less that;
  - `lastMoved`: how long before `now` the board says that the number last changed, in whole minutes rounded down;
- `notebook` and `sheet`: two places for later, with the version `none`.

A market is asked when its number is whole and it has no kept answer yet; in a trial, whenever its number is whole. It is
whole when the board shows both prices, each a whole number at or beyond 100 either way, when it last changed, and the
line in whole tenths of a point: for a spread two lines that mirror each other, and for a total one above 0. What our own
book holds plays no part. A game that has started is not asked. Whatever is left out is said with its reason.

**The answer** (`answer-v1`) is one JSON object with nothing beside these fields. The same form goes out as a JSON schema.
- `facts`: `players`, up to 6 for the game, each with its `team` (`home` or `away`), its `name`, `plays` (whether the
  model expects the player to play) and a `note` of up to 15 words; and in the NHL `goalies`, one name or null a team;
- `picks`: one entry for each market that was asked. `side`. `valuation`, `trend`, `consensus`, `news` and `softness`,
  each from 1 to 5, and `driver`, the one of them that drives the pick, or `none` exactly when all five are 1.
  `expects`, up to 40 words. `close`, the market's number at the start, for the side. `wins` and `beatsClose`, chances
  from 0 to 1. `wouldPass`. `reasons`, up to 80 words.

A name has at most 60 characters, a `note` 160, `expects` 400 and `reasons` 800. None of them holds a line break or
another control or format character, such as a mark that turns the reading direction. Letters of any script pass, and
so does markup: whatever shows these texts shows them as plain text.

**What is kept**, under `OSPEX_AGENTS_HOME`, where no file is ever written over:
- `answers/records/`: one record for each ask, whatever was answered: the entrant's row, the prompt's name, version and
  SHA-256, the input as it was sent, the answer as it came, each fault that the check found, and the cost, not known yet.
  A key of the program that an answer says back is struck out where it is written plainly. A text that holds one under
  JSON escapes, up to eight layers of them, or that has more layers than that, is kept as `[REDACTED]` and nothing else.
  This holds for every value that is written, a number included. A key in another coding, or split over two fields, is
  not found;
- `answers/`: for each market of an answer with no fault, a kept answer (`kept-answer-v2`). It holds what the pick is
  recorded at: `lineTicks`, the market's line in tenths of a point, for a spread the home team's and for a moneyline 0;
  the market's `price` for the side that was picked; and the board's `block`. The pick's other fields stand beside them,
  with the name and SHA-256 of its record. [`picks`](PICKS.md) places no bet from this version yet;
- `trials/`: the same for a draft and for `--trial`, each ask with files of its own. `picks` never reads it.
