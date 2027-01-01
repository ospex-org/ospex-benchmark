# The public record of an ask

[`ask`](ASK.md) keeps two records of each ask that reached a call, and of each that the cap on what a day's asks cost held
back before its first one, until its game had started. Its own record holds what was sent and what came back,
and stays where it was written. The public record, `public-ask-v2`, holds what anyone may read: who was asked about which
market of which game, at which number, with which words, what the model searched, what came of it, whether its number
still stood by then, and what it cost. An entry of a model names it: `asked.record` in [the entry](ENTRIES.md) is the
SHA-256 of this file.

Nothing here publishes one.

## The file

`answers/public/<entrant>.<game>.<SHA-256 of its bytes>.json` under `OSPEX_AGENTS_HOME`, and a trial's in
`trials/public/`. It is JSON as [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785) writes it: one line in UTF-8, with no
byte-order mark and no line end after the last byte. So anyone can make the same bytes again from the fields. RFC 8785
refuses a text with half of a surrogate pair, and so does this program: such a text gets into no public record.

It is written before every entry and kept answer of its ask, and never over. An entry is made from these bytes and from
nothing else. A file is left where it is, named in a line, and used for nothing when its bytes do not have the hash in its
name, are not UTF-8, or are not written as this page says.

Where a file has the name of a new record already, its bytes are read. When they are that record's, the two asks share
it. When they are not, the file stays as it is, and the ask has no public record, no entry and no kept answer. Its own
record says why. The same holds for a record that would have a value of another form than the fields below: the reason
names the field and does not repeat the value.

The whole text is searched for the keys in this program's environment before a byte is written. When one is found there is
no public record, no entry and no kept answer. The ask's own record says why, and the line that says so repeats no value.

## The fields

It has these fields and no other. Null means that a thing is not known, or that there is none. It never means zero. A time
is in whole seconds since 1970, rounded down.

| Field | What it holds |
| --- | --- |
| `version` | `public-ask-v2` |
| `at` | when the ask was made |
| `author` | the address that the ask's entries stand under, or null for a trial, which has none |
| `game` | `id`, `league`, `away` and `home`, as the board names them |
| `read` | `block`, `hash` and `time` of the block that the board was read at. The hash is `0x` and 64 small hex digits |
| `markets` | one row, for the market that was asked: `market`; `line`, each team's for a spread and one for a total; `price` of both sides; `taken`, when the number was last fetched; `changed`, when it last moved |
| `after` | the SHA-256 of the public record of the ask before this one for the same market, when the read after its last call ended in `moved`, or when its `notAgain` is `cap`. So a record names the voided answer or the held call that it follows, also where a stop or the end of a run lies between the two. Null when there was no ask before this one, when that one ended in another way, and when it has no public record |
| `prompt` | `file`, `version` and `sha256` of the prompt |
| `settings` | `model`, `effort`, `mostOutput` and `mostSearches`: the model that was asked, and how |
| `input` | `version`, and the whole `text` that stood after the prompt |
| `tries` | one row for each call, one or two. None, with `cap` in `notAgain` and with it alone, for an ask that was held back until its game had started |
| `notAgain` | why no second call was made where one was due: `started` for a game that had started, `secret` for a request that would have held a key, `failed` for a request that could not be made, `cap` where [the cap on what a day's asks cost](ASK.md) held the call back. Otherwise null, also where the one call did not reach the model: the second one is then left for a later run, and also where the number had become too old by the time that the call could go out: the market is then asked anew |
| `stoppedBefore` | the time of each earlier call for this market that was stopped before its end. It may have been paid for |
| `answer` | `version`, and `said`: the whole answer that passed the check, its facts with its pick, or null |
| `cost` | `usd`: the sum of every try, or null when the cost of one is not known |

Each row of `tries` has:

| Field | What it holds |
| --- | --- |
| `at`, `seconds` | when the call was made, and how long the answer took |
| `sent` | `first` for the first request, also when it goes out once more, or `correction` |
| `model` | the provider's own name for the model that answered: at most 64 small letters and digits, in parts with one `.` or `-` between them. For any other name it says `another model` |
| `end` | `kept`, `faults` for an answer that was not used, or `no answer` |
| `why` | with no answer one of `http error`, `provider error`, `broke off`, `cut off`, `not finished`, `no text`, `not read` for a body that this program failed to read, and `not checked` for an answer that it failed to check, and otherwise null |
| `faults` | each fault of the answer: its `place`, and a `message` of this program. A field that the form does not have is not named |
| `tokens` | `input`, `output`, `cacheWritten` and `cacheRead`, as the provider counted them |
| `searches` | how many searches the provider counted |
| `usd` | what the call cost |
| `price` | the price that `usd` is worked out at, with its page and the day on which it was read |
| `searched` | one row for each search, in their order, as [below](#what-the-model-searched) |
| `again` | the read of the board after the call, as [below](#the-read-after-a-call) |

**`cap` says what was so when the record was written.** A call that was held back can still go out later, once there is
room and while the game has not started. The record of that ask then names this one in `after`. A record with no try is the
last one of its market: its game had started by then. Its `said` is null and its `usd` is 0.

**The dollars are our own sum.** `usd` is worked out here, from the counts and the published price beside it. It is not
the provider's bill.

## The read after a call

**An answer is a pick only where `again.end` of the last try is `stood`.** With any other end, or with no try, `answer.said` is no pick,
whoever reads it, and no entry can be made of it.

| Field | What it holds |
| --- | --- |
| `end` | `stood` where the board still had the league, the teams, the line and both prices of the input; `moved` where it had another; `started` where the game had started; `not settled` where the read could not tell |
| `why` | for `not settled` one of `not read` for a board that gave no read of the game, `no number` for a market with no whole number, and `too old` for a number that was last fetched more than 186 seconds before. Otherwise null |
| `late` | true for a read that a later run made, when none before it had settled the answer. For such a read `stood` also says that `changed` was the same as before the call |
| `read` | `block`, `hash` and `time` of the block of that read, or null where there was none |
| `line`, `price`, `taken`, `changed` | the number that the board had then, as in `markets`. They are there where `end` is `stood` or `moved`, and `line` is not there for a moneyline |

A number on the board can be up to 186 seconds old at the read. So a move of that last while before the answer can be
missing here.

## What the model searched

A row of `searched` has `query`, the words of the search; `found`, the `url` and the `title` of each result, in their
order; and `failed`, why a search gave none, in a plain word, or null.

These words are not ours. They come from the model and from the pages that it found, as the provider gives them:
- a `url` begins with `http` or `https` and has at most 2,048 characters. A `query` and a `title` have at most 300. None
  has a character that cannot be seen, and none holds a key of this program. What does not fit is null, and so is a title
  that the provider did not give;
- **markup stays in them as text.** A page that shows a record has to escape every one of them, and must not make a link
  of a `url` with any other beginning;
- nobody here has read the pages, and a title can say anything. They tell what the model was given, and not what is true.

The text of a page is not in the record, and neither is what the provider gives of it beside the address and the title.

The provider's terms, as they stood on December 30, 2026:
- its [commercial terms](https://www.anthropic.com/legal/commercial-terms) say that the customer "owns its Outputs", which
  are "responses generated by the Services to Inputs";
- they also say that a customer "must notify its Users, that factual assertions in Outputs should not be relied upon
  without independently checking their accuracy". A page that shows a record has to say that too;
- its [page on web search](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool) says: "When
  displaying API outputs directly to end users, citations must be included to the original source." The addresses here are
  what there is of them: with an answer in a fixed form the provider gives no citations.

## The first form

A record with the version `public-ask-v1` is of every market of its ask, with a row for each in `markets`. It has no
`after`, and its tries have no `searched` and no `again`: the board was not read after an answer then. Its `notAgain` can
also be `old`, for a number that was last fetched more than 186 seconds before. All its other fields are as above. It is
read as it always was, and each pick of its answer counts as one. Neither form can be read as the other.

## What is not in it

No text of the provider's own stands in it: no message of an error, no id of a call, no thinking. Neither does the text
of a page that a search found. These stay in the ask's own record, as far as the provider gives them.

## What it cannot show

That the model said what `said` holds, or searched what `searched` holds. The record is this program's word for it, and
nobody signs it but the entrant, through the entry that names it. A record of an answer that was no pick is named by no
entry, so nobody signs it at all. Nor does an entry's hash show that this file can still be had.

That these are all the calls. An entrant is called at most twice for a market, and a call that was stopped is named by the
next record. When both were stopped, there is no next record.
