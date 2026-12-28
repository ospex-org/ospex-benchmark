# ask

`yarn -s ask --game <id> --entrant <entrant> [--trial]` asks the model of an entrant about one game, and keeps what it
answers. With `--show` it prints instead what would be sent, writes nothing and calls no model: the prompt's file, version
and SHA-256, the settings of the call, then the input.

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

**The call** goes to `https://api.anthropic.com/v1/messages` with the key in `ANTHROPIC_API_KEY`, at effort `medium` and
with at most 32,000 tokens out. No call is made while another `ask` of the same entrant and game runs, when a folder
cannot be written, or when the request would hold a key of the program. `ask` needs `/usr/bin/flock`, so it runs on
Linux; `--show` runs anywhere. No limit of time ends a call, but one on which nothing at all came for ten minutes is dead.

**One more try**, and never a third call. After an answer with a fault, the same request goes out again with that answer
and each fault, and without search. After no finished answer (a refusal, a turn that was cut off, a call that failed), the
first request goes out again unchanged. Without a good answer there is no pick.

**The answer** (`answer-v1`) is the last text of a finished turn: one JSON object with nothing beside these fields. The
same form goes out as a JSON schema, without the limits of numbers and lists, which the provider does not take. The check
holds an answer to those. With a schema the provider gives no citations.
- `facts`: `players`, up to 6 for the game, each with its `team` (`home` or `away`), its `name`, `plays` (whether the
  model expects the player to play) and a `note` of up to 15 words; and in the NHL `goalies`, one name or null a team;
- `picks`: one entry for each market that was asked. `side`. `valuation`, `trend`, `consensus`, `news` and `softness`,
  each from 1 to 5, and `driver`, the one of them that drives the pick, or `none` exactly when all five are 1.
  `expects`, up to 40 words. `close`, the outside number at the start, for the side. `wins` and `beatsClose`, chances
  from 0 to 1. `wouldPass`. `reasons`, up to 80 words.

**What is kept**, under `OSPEX_AGENTS_HOME`, where no record and no answer is ever written over:
- `answers/records/`: one record for each ask, whatever was answered: the entrant's row, the prompt's name, version and
  SHA-256, the input, the last answer, each fault that the check found in it, and `tries`. A try holds the request without
  its key, the body as it came, the provider's id for the call, the seconds, and the tokens and searches as the provider
  counts them. `stoppedBefore` names each earlier ask that was stopped before it had a record and may have been paid for.
  `searches` holds each query as it was sent, and each result's address and title as the provider gives them. `cost` is
  in dollars, for a try and for the ask, at the published price beside it: [`prices/models.json`](../prices/models.json)
  has it, with its page and the day it was read. It says "not known", and never 0, for a model with no price there, a
  try that broke off or put nothing out, and a count with a cache, a fetched page, another region, tier or speed in it.
  A key of the program that an answer says back is struck out where it is written plainly. A text that holds one under
  JSON escapes, up to eight layers of them, or that has more layers than that, is kept as `[REDACTED]` and nothing else,
  as is a body that gives one in pieces, and each event that was cut off. This holds for every value, numbers too, and
  every field's name. A key in another coding, one split over two fields, and a part that stands alone are not found;
- `answers/`: for each market of an answer with no fault, the kept answer that [`picks`](PICKS.md) places, with the
  pick's other fields and the name and SHA-256 of its record;
- `trials/`: the same for a draft and for `--trial`, each ask with files of its own. `picks` never reads it.
