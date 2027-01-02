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
  A record of an answer whose number did not stand gives none.
- Neither the node's address nor any key of this program's environment is in it.
- Neither the file, nor `answers/`, nor `OSPEX_AGENTS_HOME` can be written by the group or by others. Windows has no such
  modes, and nothing is checked there.

An entry that fails one of these has a line with the reason, and stays as it is. The others go on: no entry waits for
another one's fault. An entry that held a secret is not signed by a later pass either.

The file is read again after the signing. When its bytes are not the ones that were checked, the signature is not kept.

## The signature

The line of `sign-entry` is kept beside the entry, as `answers/<entrant>.<game>.<market>.signed`. It is there whole or not
at all.

It is made again in three cases: when `send-entries` says `ATTEMPT_OVER`, when it says `SignatureExpired` and nothing was
sent with that signature, and when the signature is not the entry's. In the first two the older one stays in its place until
a newer one with a later end is there.

A signature is not the entry's when the last that `send-entries` said of the entry is `NOT_SIGNED`, or when an end names
another commitment than the signature does, which is the reason `OTHER_COMMITMENT`. Each pass then has the entry signed
again, as far as [it is asked again](#what-is-asked-again), until `send-entries` says anything else. What it said last is kept
as `lastOfSending` in the entry's file in `recording/`, also in a pass whose line says why the entry could not be signed. A run
of `send-entries` that gave no line for the entry that can be used says nothing of it. A signature that differs from the one in
the file takes its place, also with the same end, and there is then no new line for `signed`. The entry is given to
`send-entries` all the while.

Before a newer signature takes its place, the older one is kept in `recording/<entrant>.<game>.<market>.json`. None that is
kept there is used again.

A `.signed` file that cannot be read as a signature, or that names another author, game or format than its entry, is never
replaced. A line says so, and a person takes it away.

## What it says

Each event is one line of JSON on stdout, and it is also kept in `recording/<entrant>.<game>.<market>.json`. A pass has no
line of its own, and an entry has no new line while it stands as it did.

| `event` | What it means |
| --- | --- |
| `signed` | A signature is beside the entry. |
| `sent` | A transaction for it is signed and has not failed. No final block proves the entry yet. |
| `recorded` | `send-entries` read it as recorded at a final block. |
| `not recorded` | `send-entries` proved at a final block that it is not recorded and cannot be any more. |
| `waiting`, `refused`, `not known` | It is not further, and `reason` says why. A later pass tries it again, but for [a reason that is about its own bytes](#what-is-asked-again). |

`recorded` and `not recorded` are the two ends. They come from `send-entries` alone: from a run that read its own folder and
whose exit code fits what its result says, and from a line that names the entry's author, game, format and commitment, and
the block that proves the end. What else such a line must fit goes by how the entry stands here:

| The entry | What a line of its end must fit |
| --- | --- |
| It was given to `send-entries` in this pass. | Its name, or its place among those that were given. The author, the game and the format that were checked, and the commitment of its signature. |
| It is here and was not given. | Its name, or a place. The commitment, the author, the game and the format of the signature beside it. |
| It has no file here. | Nothing else. Its end is kept under its name. It is kept under its commitment where the name is one of an entry that is here, where it ended with another commitment, and where only a place stands for it. |

The commitment is not compared for an entry that was given after `send-entries` said `NOT_SIGNED`, while `sign-entry` does
not sign it again. An entry that was not given is known by its signature: where its bytes changed after the signing, its end
is the one of the bytes that were signed. Two entries with one name and no file here are told under that name until one of
them has its end.

An entry can stay open for good. It is never signed again once `sign-entry` refused its bytes, or once it held a secret. Where
the signature beside it is then not its own, an end has another commitment than that signature, and it is taken only when the
last that `send-entries` said was `NOT_SIGNED`. Without that the entry waits with `OTHER_COMMITMENT`, or keeps the line of its
refusal. To let it go on, a person moves its file out of `recording/`. The next pass takes it as a new entry, and the one after
that has it signed again. Where `sign-entry` refuses its bytes again, it stays open.

A line that does not fit ends nothing, and the next pass asks again. After a line that fits, the file in `recording/` moves
to `recording/ended/`, and no later pass works on the entry. `commitment` is the one that `send-entries` named: the last
event of an ended file has the one of the proof.

`reason` is a name. The names that this command gives have a sentence beside them, in `says`. The others are by-hand's, and
its README explains them. An entry that is recorded in the pass that sent it has no line for `sent`.

An entry that was given to `send-entries` is followed to its end, also when it fails a check since, or when its file is
gone. `send-entries` keeps it in its own folder from before the first transaction until its end, and each pass runs
`send-entries` while an entry is there. Such an entry is not signed or given again.

`send-entries` says the end of an entry in two runs, and this command prints it once. So one stop loses no end, of
`send-entries` or of this command: the next pass has it, also for an entry that fails its check by then, or whose file is
gone. An end is missing here only where two passes in turn did not keep it, and the entry is not given again. So these
lines are still no proof of what is recorded: by-hand's `read-entries` is.

Where `send-entry-sender/open/` does not empty, `send-entries` has work that it cannot finish, such as a file that the disk
does not let it move. Each pass then runs it again, and the lines here do not always say why. Run `send-entries` by hand,
with no file: it says on stderr what to do.

`times` holds each time that is known: when the board was read (`read`), when the entry's file was written (`written`), when
its signature was made (`signed`) and when it ends (`signatureEnds`), when `send-entries` started and ended (`sendStarted`,
`sendEnded`), and the time of the block that proves the end (`block`). `noted` is when the line was made. One that cannot
be read is null. However early or late one is, this command refuses, halts and skips nothing for it. Two of them tell it
something else: with a `sendStarted`, a reason is one of `send-entries` and not of the signing, and another
`signatureEnds` means a new signature.

An entry that is written within about twenty minutes of its game's start may not be recorded. The recorder takes nothing
once a game has started, and such an entry ends as `not recorded`.

An event that cannot be written to the disk is still printed. A later pass that finds the same prints it again.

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
| `answers/` | the entries, and the signature of each beside it | `picks`, `ask-open-games` and `write-entry`, and this command for the signatures |
| `agents-keystores/` | the accounts' keystores: `ospex-<entrant>` for an entrant, and `entry-sender` for the wallet that sends | a person |
| `secrets/<label>.password` | the password of one keystore | a person |
| `send-entry-sender/` | what `send-entries` knows of its transactions | a person makes the folder, `send-entries` fills it |
| `recording/` | one file for each entry that has no proved end, the lock, and the others in `ended/` | this command |

Make the home folder, and each folder here that a person makes, with `mkdir -m 700`. Give a password's file `chmod 600`.

It needs a system with `/usr/bin/flock`, so it runs on Linux. Elsewhere it says so and runs nothing.

## Every minute

[`record-entries.service`](../operations/record-entries.service) runs one pass, and
[`record-entries.timer`](../operations/record-entries.timer) starts it every minute. Nothing here installs the two files.

A pass with nothing open starts one program and reads the names in `answers/`, in `recording/ended/` and in
`send-entry-sender/open/`, where `send-entries` keeps what it still has work with. It asks the node nothing and writes
nothing. Only the first two lists grow with what was written before.

A new entry costs one run of `sign-entry`, one after the other. What a pass costs does not grow with the entries that an
earlier pass did not get signed, as the next part says. While an entry that has its signature and passes its check has no
end, or `send-entries` has a file in `open/`, each pass runs `send-entries` once for all of them, and that asks the node.
Each entry has its file there for one run more after its end was said. An entry whose signature is not its own costs one run
of `sign-entry` in each pass until it has another one.

A run of `sign-entry` is stopped after 5 minutes and one of `send-entries` after 20. That is a stop of a run that hangs, and
marks no entry as failed: the next pass goes on with the same entries. One that hangs while it signs holds up the rest of
its pass until then.

## What is asked again

A reason for which `sign-entry` does not sign can be about more than one entry. It is then asked once in a pass, and every
other entry without a signature that shares it has the same reason in that pass, with no run of its own:

| `reason` | What it is about | How often it is asked |
| --- | --- | --- |
| `SETTINGS`, `NO_RECORDER`, `WRONG_CHAIN`, `SIGN_NOT_STARTED` | the settings, or by-hand as a whole | once in a pass |
| `UNKNOWN_FORMAT` | a format that this by-hand does not know | once in a pass for that format |
| `NO_WRITTEN_START` | a game whose start is not on the chain | once in a pass for that game |
| `ARGUMENTS`, `PASSWORD_FILE`, `WRONG_PASSWORD`, `KEYSTORE` | the entrant's account: its name, its password file or its keystore | once in a pass for that entrant |
| `NOT_ITS_AUTHOR` | the entrant's account, whose address is not the author of the entry | once in a pass for that entrant and that author |
| `ENTRY_SIZE`, `ENTRY_TEXT`, `ENTRY_FORM`, `ENTRY_HOLDS_SECRET` | the entry's own bytes | once, and in no later pass |

The first three of the last row are also names of this command's own check, with a sentence in `says`. That check is made
again in each pass.

Any other reason, such as `NODE_SILENT` or `SIGN_STOPPED`, may be gone in the next pass, and may be one entry's alone. So
a new entry has a run of its own whatever became of the others. An entry that an earlier pass did not get signed is asked
again until one of the same entrant fails in that way: the rest of that entrant's wait for the next pass, and keep the line
that they have. Those that failed in that way come last, in an order that is drawn by lot, so one that fails each time does
not always stand before the same others. A new entry that fails in that way counts too: while new ones of an entrant keep
failing, no number of passes bounds how long an older one waits.

Where the disk takes nothing more, no reason can be kept, and each entry without a signature counts as new in each pass.

## What it does not guard against

The checks hold back a fault of our own programs, and other accounts of the same system. They do not hold back whoever can
write as the owner of `OSPEX_AGENTS_HOME`.
