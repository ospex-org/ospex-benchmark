# ask

```bash
yarn -s ask --game <id> --entrant <entrant> [--trial] --show
```

Prints what the model of an entrant is sent for one game, whole: the prompt's file, version and SHA-256, then the
input. It writes nothing, and it needs no setting for a prompt that is a draft. This version calls no model.

| Entrant | Prompt | Web search |
| --- | --- | --- |
| `claude-opus-5-6-search` | [`full-draft-1.txt`](../prompts/full-draft-1.txt) | at most 5 in one try |
| `claude-opus-5-6-plain` | [`plain-draft-1.txt`](../prompts/plain-draft-1.txt) | off |

**The prompt** is a file in [`prompts/`](../prompts), sent as its bytes stand, before the input. A prompt that a kept
answer names is never changed: a change is a new file with a new version. An answer to a draft is a trial, and no bet.

**The input** (`game-input-v1`) is JSON, and the same for both entrants when they are asked the same markets from
the same read of the public board:

- `league`, `home`, `away` and `start`, and `read`: the time and the block of that read;
- `markets`: the spread or, in the NHL, the moneyline, and the total. In each, `ours` is the line and the prices that
  a bet gets, and `outside` is the wider market's, with when it last `changed`. Lines are in points, and prices are
  American odds. A number that the board does not have is null;
- `notebook` and `sheet`: two places for later, with the version `none`.

A market is asked when the board offers it whole. Once it has a kept answer it is not asked again, except in a trial.
A game that has started is not asked. Whatever is left out is said with its reason.

**The folders** that it opens under `OSPEX_AGENTS_HOME`: `answers/`, to see which markets have a kept answer. For a
draft or with `--trial` it opens none.
