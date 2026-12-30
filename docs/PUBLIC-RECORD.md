# The public record of an ask

[`ask`](ASK.md) keeps two records of each ask that reached a call. Its own record holds what was sent and what came back,
and stays where it was written. The public record, `public-ask-v1`, holds what anyone may read: who was asked about which
game, at which number, with which words, what came of it, and what it cost. An entry of a model names it: `asked.record`
in [the entry](ENTRIES.md) is the SHA-256 of this file.

Nothing here publishes one.

## The file

`answers/public/<entrant>.<game>.<SHA-256 of its bytes>.json` under `OSPEX_AGENTS_HOME`, and a trial's in
`trials/public/`. It is JSON as [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785) writes it: one line in UTF-8, with no
byte-order mark and no line end after the last byte. So anyone can make the same bytes again from the fields. RFC 8785
refuses a text with half of a surrogate pair, and so does this program: such a text gets into no public record.

It is written before every other file of its ask, and never over. An entry is made from these bytes and from nothing
else. A file is left where it is, named in a line, and used for nothing when its bytes do not have the hash in its name,
are not UTF-8, or are not written as this page says.

Where a file has the name of a new record already, its bytes are read. When they are that record's, the two asks share
it. When they are not, the file stays as it is, and the ask has no public record, no entry and no kept answer. Its own
record says why. The same holds for a record that would have a value of another form than the fields below: the reason
names the field and does not repeat the value.

The whole text is searched for the keys in this program's environment before a byte is written. When one is found there is
no public record, no entry and no kept answer. The ask's own record says why, and the line that says so repeats no value.

## The fields

It has these fields and no other. Null means that a thing is not known. It never means zero. A time is in whole seconds
since 1970, rounded down.

| Field | What it holds |
| --- | --- |
| `version` | `public-ask-v1` |
| `at` | when the ask was made |
| `author` | the address that the ask's entries stand under, or null for a trial, which has none |
| `game` | `id`, `league`, `away` and `home`, as the board names them |
| `read` | `block`, `hash` and `time` of the block that the board was read at. The hash is `0x` and 64 small hex digits |
| `markets` | one row for each market that was asked: `market`; `line`, each team's for a spread and one for a total; `price` of both sides; `taken`, when the number was last fetched; `changed`, when it last moved |
| `prompt` | `file`, `version` and `sha256` of the prompt |
| `settings` | `model`, `effort`, `mostOutput` and `mostSearches`: the model that was asked, and how |
| `input` | `version`, and the whole `text` that stood after the prompt |
| `tries` | one row for each call, one or two |
| `notAgain` | why no second call was made where one was due: `started` for a game that had started, `old` for a number that was last fetched more than 186 seconds before, `secret` for a request that would have held a key, `failed` for a request that could not be made, or null |
| `stoppedBefore` | the time of each earlier ask that was stopped with no record. It may have been paid for |
| `answer` | `version`, and `said`: the whole answer that was kept, its facts with its picks, or null |
| `cost` | `usd`: the sum of every try, or null when the cost of one is not known |

Each row of `tries` has:

| Field | What it holds |
| --- | --- |
| `at`, `seconds` | when the call was made, and how long it took |
| `sent` | `first` for the first request, also when it goes out once more, or `correction` |
| `model` | the provider's own name for the model that answered: at most 64 small letters and digits, in parts with one `.` or `-` between them. For any other name it says `another model` |
| `end` | `kept`, `faults` for an answer that was not used, or `no answer` |
| `why` | with no answer one of `http error`, `provider error`, `broke off`, `cut off`, `not finished`, `no text`, `not read` for a body that this program failed to read, and `not checked` for an answer that it failed to check, and otherwise null |
| `faults` | each fault of the answer: its `place`, and a `message` of this program. A field that the form does not have is not named |
| `tokens` | `input`, `output`, `cacheWritten` and `cacheRead`, as the provider counted them |
| `searches` | how many searches the provider counted |
| `usd` | what the call cost |
| `price` | the price that `usd` is worked out at, with its page and the day on which it was read |

**The dollars are our own sum.** `usd` is worked out here, from the counts and the published price beside it. It is not
the provider's bill.

## What is not in it

No text of the provider's own stands in it: no message of an error, no id of a call, no thinking. The words of a search
are not in it, and no page that a search found. All of these stay in the ask's own record.

## What it cannot show

That the model said what `said` holds. The record is this program's word for it, and nobody signs it but the entrant,
through the entry that names it. Nor does an entry's hash show that this file can still be had.
