# Recording the entries

```bash
yarn -s record-entries
```

The command makes one pass over the [entries](ENTRIES.md) that have no proved end yet. It has the account of each entry's
author sign it with by-hand's `sign-entry`, and hands all that are signed to by-hand's `send-entries`, which sends them to
the recorder contract from one wallet and proves what became of each.

It writes no entry, asks no model, decides no pick and places no bet. It never changes, moves or deletes an entry's file.
It takes no arguments.

## What it signs

An entry is signed only when it is what the programs of this repo write, as far as that can be told:

- Its file is named `<entrant>.<game>.<market>.entry`. Its bytes say that game and that market, and their `author` is the
  entrant's address in the [list of entrants](ENTRIES.md#the-list-of-entrants) at the block of the entry's read.
- Its bytes fit the format of the entrant's kind, and are written as RFC 8785 says.
- A rule's entry has the side that the rule takes at the number in the entry. The rule is asked again.
- A model's entry has exactly the bytes that its [public record](PUBLIC-RECORD.md) gives. The hash in the entry names it.
- Neither the node's address nor any key of this program's environment is in it.
- Neither the file, nor `answers/`, nor `OSPEX_AGENTS_HOME` can be written by the group or by others. Windows has no such
  modes, and nothing is checked there.

An entry that fails one of these has a line with the reason, and stays as it is. The others go on: no entry waits for
another one's fault. An entry that held a secret is not signed by a later pass either.

The file is read again after the signing. When its bytes are not the ones that were checked, the signature is not kept.

## The signature

The line of `sign-entry` is kept beside the entry, as `answers/<entrant>.<game>.<market>.signed`. It is there whole or not
at all.

It is made again in two cases: when `send-entries` says `ATTEMPT_OVER`, and when it says `SignatureExpired` and nothing was
sent with that signature. The older one stays in its place until a newer one with a later end is there, and is then kept in
`recording/<entrant>.<game>.<market>.json`.

A `.signed` file that holds no signature of its entry is never replaced. A line says so, and a person takes it away.

## What it says

Each event is one line of JSON on stdout, and it is also kept in `recording/<entrant>.<game>.<market>.json`. A pass has no
line of its own, and an entry has no new line while it stands as it did.

| `event` | What it means |
| --- | --- |
| `signed` | A signature is beside the entry. |
| `sent` | A transaction for it is signed and has not failed. No final block proves the entry yet. |
| `recorded` | `send-entries` read it as recorded at a final block. |
| `not recorded` | `send-entries` proved at a final block that it is not recorded and cannot be any more. |
| `waiting`, `refused`, `not known` | It is not further, and `reason` says why. The next pass tries it again. |

`recorded` and `not recorded` are the two ends. They come from `send-entries` alone: from a run whose exit code fits what
its result says, and from a line that is about that entry and names the block that proves it. The file in `recording/` then
moves to `recording/ended/`, and no later pass works on the entry.

`reason` is a name. The names that this command gives have a sentence beside them, in `says`. The others are by-hand's, and
its README explains them. An entry that is recorded in the pass that sent it has no line for `sent`.

`times` holds each time that is known: when the board was read (`read`), when the entry's file was written (`written`), when
its signature was made (`signed`) and when it ends (`signatureEnds`), when `send-entries` started and ended (`sendStarted`,
`sendEnded`), and the time of the block that proves the end (`block`). `noted` is when the line was made. None of these
times makes this command refuse, halt or skip anything.

An entry that is written within about twenty minutes of its game's start may not be recorded. The recorder takes nothing
once a game has started, and such an entry ends as `not recorded`.

An event that cannot be written to the disk is still printed, and the next pass prints it again.

The exit code is 0 when the pass ran to its end, whatever became of each entry. It is 0 too when another pass is running:
the second one says so in a line and ends. It is 1 when the pass could not run.

## Settings

| Name | What it is |
| --- | --- |
| `OSPEX_AGENTS_HOME` | The full path of the folder that holds the accounts and the entries. It must be there. |
| `OSPEX_TAKE_MAIN` | The full path of by-hand's built `main.js`. |
| `POLYGON_RPC_URL` | The node that `sign-entry` and `send-entries` ask. |
| `OSPEX_ENTRY_COST_CAP` | The most POL that one entry may cost, as `send-entries` counts it. |

The name `OSPEX_TAKE_MAIN` is older than this command, which never runs `take`.

The first two are for this command. It hands on the other two as they are, and `sign-entry` gets the node alone. Where one
is missing, by-hand says so, and that is the entry's reason. It hands on nothing else of its environment, and sets no limit
on cost of its own. The command reads the environment only, and no `.env` file. It does not run while a variable that holds
a key of a model's provider is set: it names the variable and ends.

In `OSPEX_AGENTS_HOME`:

| Path | What it holds | Who writes it |
| --- | --- | --- |
| `answers/` | the entries, and the signature of each beside it | `picks`, `ask` and `write-entry`, and this command for the signatures |
| `agents-keystores/` | the accounts' keystores: `ospex-<entrant>` for an entrant, and `entry-sender` for the wallet that sends | a person |
| `secrets/<label>.password` | the password of one keystore | a person |
| `send-entry-sender/` | what `send-entries` knows of its transactions | a person makes the folder, `send-entries` fills it |
| `recording/` | one file for each entry that has no proved end, the lock, and the others in `ended/` | this command |

It needs a system with `/usr/bin/flock`, so it runs on Linux. Elsewhere it says so and runs nothing.

## Every minute

[`record-entries.service`](../operations/record-entries.service) runs one pass, and
[`record-entries.timer`](../operations/record-entries.timer) starts it every minute. Nothing here installs the two files.

A pass with nothing open starts one program and reads the names in `answers/` and in `recording/ended/`. It asks the node
nothing and writes nothing. Only those two lists grow with what was written before.

An entry without a signature costs one run of `sign-entry`, one after the other. One whose signing is refused each time,
such as for an account that is not there, costs that run in every pass, until a person puts it right or takes the entry's
file away. While an entry that was signed or given to `send-entries` has no end, each pass runs `send-entries` once for all
of them, and that asks the node.

A run of `sign-entry` is stopped after 5 minutes and one of `send-entries` after 20. That is a stop of a run that hangs, and
marks no entry as failed: the next pass goes on with the same entries. One that hangs while it signs holds up the rest of
its pass until then.

## What it does not guard against

The checks hold back a fault of our own programs, and other accounts of the same system. They do not hold back whoever can
write as the owner of `OSPEX_AGENTS_HOME`.
