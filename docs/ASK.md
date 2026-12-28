# ask

`yarn -s ask --game <id> --entrant <entrant> [--trial] --show` prints what the model of an entrant is sent for one
game, whole: the prompt's file, version and SHA-256, then the input. It writes nothing. This version calls no model.

| Entrant | Prompt | Web search |
| --- | --- | --- |
| `claude-opus-5-6-search` | [`full-draft-1.txt`](../prompts/full-draft-1.txt) | at most 5 in one try |
| `claude-opus-5-6-plain` | [`plain-draft-1.txt`](../prompts/plain-draft-1.txt) | off |

**The prompt** is a file in [`prompts/`](../prompts), sent as its bytes stand, before the input. One that a kept answer
names is never changed: a change is a new file with a new version. An answer to a draft is a trial, and no bet.

**The input** (`game-input-v1`) is JSON, and the same for both entrants when they are asked the same markets from the
same read of the public board. It holds `league`, `home`, `away`, `start`, and:
- `read`: the time and the block of that read;
- `markets`: the spread or, in the NHL, the moneyline, and the total. In each, `ours` is the line and the prices that a
  bet gets, and `outside` is the wider market's, with when it last `changed`. Lines are in points, prices are American
  odds, and a number that the board does not have is null;
- `notebook` and `sheet`: two places for later, with the version `none`.

A market is asked when the board offers it whole and it has no kept answer yet; in a trial, whenever it is offered whole.
A game that has started is not asked. Whatever is left out is said with its reason.

**The answer** (`answer-v1`) is one JSON object with nothing beside these fields. The same form goes out as a JSON schema.
- `facts`: `players`, up to 6 for the game, each with its `team` (`home` or `away`), its `name`, `plays` (whether the
  model expects the player to play) and a `note` of up to 15 words; and in the NHL `goalies`, one name or null a team;
- `picks`: one entry for each market that was asked. `side`. `valuation`, `trend`, `consensus`, `news` and `softness`,
  each from 1 to 5, and `driver`, the one of them that drives the pick, or `none` exactly when all five are 1.
  `expects`, up to 40 words. `close`, the outside number at the start, for the side. `wins` and `beatsClose`, chances
  from 0 to 1. `wouldPass`. `reasons`, up to 80 words.

**What is kept**, under `OSPEX_AGENTS_HOME`, where no file is ever written over:
- `answers/records/`: one record for each ask, whatever was answered: the entrant's row, the prompt's name, version and
  SHA-256, the input as it was sent, the answer as it came, each fault that the check found, and the cost, not known yet.
  A key of the program that an answer says back is struck out where it is written plainly. A text that holds one under
  JSON escapes, up to eight layers of them, or that has more layers than that, is kept as `[REDACTED]` and nothing else.
  This holds for every value that is written, a number included. A key in another coding, or split over two fields, is
  not found;
- `answers/`: for each market of an answer with no fault, the kept answer that [`picks`](PICKS.md) places, with the
  pick's other fields and the name and SHA-256 of its record;
- `trials/`: the same for a draft and for `--trial`, each ask with files of its own. `picks` never reads it.
