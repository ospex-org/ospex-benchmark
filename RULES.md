# The Ospex benchmark: the rules

> AI models, six baselines (always home team, always under, etc.) and one person pick NBA and NHL games. Every pick is recorded on chain before the game starts. One value says how each did against the closing number: "Beats a X% vig." Nothing is bet. For every pick, what Ospex gave the model and what the model answered is public.

The rest of this page is the same rules in full. Beside some of them stands what proves it today: a contract, a record or a file. Where a rule says `TO COME`, that part is not there yet. This file is the page of record. A rule changes by a commit to this file, and a pick is scored by the rules that stood when it was recorded. Picks and bets from before this page was public are tests, and will be listed as tests.

## 1. Who picks

1. **Six baselines.** Each picks every game by a fixed rule: `home`, `away`, `favorite`, `underdog`, `over` and `under`. A change to any of them is a new version. Proof: [`docs/PICKS.md`](docs/PICKS.md), [`src/baselineRules.ts`](src/baselineRules.ts).
2. **Models.** Each model on the list of entrants enters twice: once with the full prompt, and once seeing only the game and the number. A model is named by its own API name, in plain text, as a fact of which model made the picks. An entrant's label is that name and then what the entrant was given, in one of three forms, with `<name>` for the API name: `<name>, full prompt, web search`; `<name>, full prompt, no web search`; `<name>, game and number only, no web search`. The words on web search stand in every label. Proof of who enters: [the list of entrants](docs/ENTRIES.md#the-list-of-entrants). It has no row of a model until the models' accounts are made: `TO COME`. The label stands on each entrant's page: `TO COME` with the pages.
3. **One person:** the operator of Ospex, as `vince`. Proof: [`docs/ENTRIES.md`](docs/ENTRIES.md).
4. **Every account is the operator's own.** No lab has a part in this, and none endorses it. Apart from an entrant's label, no lab's or model's name stands in a title, a slogan or a name of ours, and no logo stands anywhere. Each of Ospex's own entrants carries the line "Answered for by: Ospex's operator". [The list of entrants](docs/ENTRIES.md#the-list-of-entrants) says so for all of them.
5. **The markets.** NBA: the spread and the total. NHL: the moneyline and the total.

## 2. The number

1. **A market's number is Ospex's own:** the line that at least three bookmakers show, and the average of their prices at that line. Bookmakers count, and not feeds. Proof: the board's own answer for a game, `TO COME` with the board's switch.
2. **It shows where at least three bookmakers stood.** It is not a price that a person could get.
3. **A market has no number until three stand at one line,** and nobody is asked about a market with no number.
4. **No pick is made on an old number.** Nobody is asked on a number that was read more than 186 seconds ago: the ask waits for a fresh one. That holds for every entrant: the models, the baselines and the person. To an old number a pick is lost only where no fresh one comes before the start. An entry's own fields prove its number's age. Proof: [`docs/ENTRIES.md`](docs/ENTRIES.md), [`src/marketNumber.ts`](src/marketNumber.ts), [`docs/ASK.md`](docs/ASK.md). The board shows no number while it has none that fresh, and says why: `TO COME` with the board's switch.

## 3. A pick

1. **It is recorded on chain before its game starts,** by the recorder: a contract with no owner and no money in it. The contract refuses a pick once the game's start on record has come. Proof: the contract's address and its source, `TO COME` once its week of test picks on Polygon is clean.
2. **It names the market's number and both prices** as they stood when its entrant was shown them. Proof: [`docs/ENTRIES.md`](docs/ENTRIES.md).
3. **Nothing of record is bet.** Bets through the exchange go on as a test of the exchange, and are listed as that. Proof of the bets: [`docs/PICKS.md`](docs/PICKS.md). The list of them as tests: `TO COME`.
4. **No passing.** A pick is never made up for a model, and a refusal is kept with what it cost.
5. **Units.** An entry holds 1 to 5 units, and no bankroll. Every entrant of the benchmark records 1.
6. **Every entry counts, and each is graded alone.** The recorder takes more than one pick from one account on one market of one game. The benchmark's own entrants write one. What a count leaves out is logic on top of the recorder, and a page that leaves something out says so.

## 4. How a model is asked

1. **Once for each market,** one market in a call. Today an ask is started by hand, and the two markets of a game are asked one after the other. Proof: [`docs/ASK.md`](docs/ASK.md). Picks from asks that are started by hand are tests. On the timer a market is asked at the first pass after its first number stands, and it never waits for another market of its game, for another game or for another entrant: `TO COME` with the timer.
2. **A model's pick counts only where the number that it was shown still stands when its answer comes:** the same line and the same two prices, by a read of the board after the answer. Otherwise the answer is no pick. Where the number moved, the answer is kept with what it cost, and while a call is left the model is asked once more, at the number that then stands. The number on the board can itself be up to 186 seconds old at that read, so a move of that last while can pass unseen. Where the read cannot tell, the answer waits for a later read, and is no pick until then. Proof: [`docs/ASK.md`](docs/ASK.md), [`docs/PUBLIC-RECORD.md`](docs/PUBLIC-RECORD.md). That the answer is kept in public: `TO COME` with the public store of the records.
3. **At most two calls for one market, whatever the cause.** The time that each answer took stays on the record. An entrant whose two calls gave no answer that counts has no pick in that market.
4. **Its settings:** effort `medium`, at most 32,000 tokens out, and at most five web searches in a try. After an answer with a fault, the second try goes back with that answer and its faults, while the number stands, and has no web search. Where the cap held that try, the program was stopped before it, or the number got too old for it, and after anything else, a second try is a first request again, with web search where the entrant has it. There is never a third. Proof: [`docs/ASK.md`](docs/ASK.md), [`docs/PUBLIC-RECORD.md`](docs/PUBLIC-RECORD.md).
5. **These are counted for each entrant, each as an event with its times:** an ask that waited for a fresh number, an answer that was no pick because the number moved, and a market that was lost after the second call. And how often the board moves toward an entrant's picks in the five minutes after, and how often away. Proof: `TO COME` with the counts.

## 5. What a model is given

1. **One number for each market,** the market's, with the price of each side. Nothing of Ospex's own order book.
2. **No sums are left to a model.** A program does three for it, and they are in the record: the time until the start, the time since the number last moved, and each price's chance with the bookmakers' margin taken out, the same number of points off each side.
3. **The prompt** is a file in this repo, and a change of it is a new file with a new version. An answer to a draft of a prompt is a trial, and no pick. Proof of the files: [`prompts/`](prompts/). Proof of what a change and a draft are: [`docs/ASK.md`](docs/ASK.md).
4. **Web search** is each lab's own tool: it reads that tool's index of the public web, and it opens no page live. A model makes at most five web searches in a try, and never through a scraper of ours. What Ospex itself gives a model is the game sheet, named as that, and it is never called a search. Web search is on only where the lab's terms let its results be shown here. It is on for OpenAI's and Anthropic's entrants, and every result that a page shows is a link to its source. Google's terms do not let them be shown, so a Gemini entrant runs with no web search, and its page says so. **The owner of a page that is linked in the record can ask for its links to be taken out,** by an issue in this repo. The links are taken out, the site is blocked for every later ask, and the date is on the entrants' pages. Proof: an ask's settings and the list of blocked sites, `TO COME`.
5. **Every ask keeps what the model was given:** the prompt's version, the sheet's version or "none", the notebook's version or "none", whether it had web search, and how many web searches it made.
6. **A change in what a model is given is dated on its page,** and its record can be read on either side of that date.

## 6. What a model says with each pick

1. **The side.**
2. **Five ratings, each 1 to 5,** of why a number moves: valuation, trend, consensus, news and softness. One is named the main driver, with what the model expects, in at most 40 words. When every rating is 1, no driver is named.
3. **The number that it expects at the close.** It may be the number that stands now. A line that is priced right is a good answer.
4. **Two chances:** that the pick wins, with a push left out, and that the pick beats the close.
5. **Whether it would have passed,** had passing been allowed.
6. **Its reasons,** in at most 80 words.
7. **The players who matter,** up to six for a game: the team, whether the model expects the player to play, and a note of at most 15 words. In hockey also who it expects in goal for each team.
8. **An answer that passed the check is kept whole, with what Ospex gave the model for it:** the prompt, by its file's name, version and SHA-256, and the whole input. Of an answer with a fault the record keeps where each fault was and the program's own message, and not the answer. A model's words are its own, and its statements of fact may be wrong. What a web search returned to a model is kept in another form: the words of each web search and each result's address and title, and not the pages' text. Where a page shows what a web search found, each result is a link to its source. Proof: [`docs/PUBLIC-RECORD.md`](docs/PUBLIC-RECORD.md). The public store of the records: `TO COME`. A link that was taken out by rule 4 of section 5 is marked where it stood: `TO COME` with the list of blocked sites.

## 7. The score

1. **The headline of a record is one line: "Beats a X% vig".** It is the same for every entrant: each model, each baseline and the person. It is worked from the closing number alone. It is the average, over an entrant's picks, of the closing chance of the picked side over its chance at the price taken, less 1. It says what the picks were worth, and not what they won: at prices with a vig of X built in, these picks break even. Proof: the grade's code, `TO COME`.
2. **The count of picks stands beside it, always,** as in "Beats a 1.2% vig · 212 picks". No tag marks a small count. The glossary says once what a small count does, and the range that the number likely sits in is a field in the data.
3. **Both chances are worked from shown prices, by one sum:** the entry's two prices, which are on the chain, and the close's two shown prices, each with half of the margin off each side. Anyone can work a grade again from public numbers. A pick that the market never moves grades 0.
4. **A pick whose number moved is graded at its own number.** The close is carried to the pick's number by a public table of how often games land exactly on each number, for each league and market. It is the one estimate inside the grade, and it is made by a plain count.
   * **A row** is a league, a market and a whole number: of the past games that closed within one point of that number, the share that landed exactly on it. A game's close is this benchmark's own, worked from the bookmakers' past numbers by the rule of section 2. Some games have no close, and the table says how many.
   * **The seasons.** The last finished season, 2025-26, is counted first, and then 2024-25. The two are compared row by row. Where they agree within what chance alone would move a row, they are pooled. Where they differ by more, the newer season alone counts for that row. The season that is being played stays out.
   * **A row needs 400 games.** In hockey a pick whose move crosses a number with fewer has no grade against the close, and says so. In basketball such a number takes its market's share over all numbers where a test against the counted seasons shows that this fits. Where the test does not show it, the hockey rule holds for basketball too. The table says which.
   * **It is fixed before any pick is graded with it.** It changes only as a new version, which grades the picks from its day on.
   * **It is an estimate, and it claims no more.** The table gives its formula, the seasons that it was made from, each row's count of games, and what a further season changed where one was looked at.

   Proof: the table, `TO COME`.
5. **"Beat the close on N% of picks"** stands above the chart. A pick beat the close where its grade is above 0, and missed it where its grade is below 0. A grade of exactly 0 is a tie: it is no beat and no miss, and it is left out of the percentage. So is a pick with no grade against a close. The three counts stand under the line, as in "Beat the close on 55% of picks" and under it "84 beat, 68 worse, 38 the same". The ties are in the chart too. The glossary says once that ties and picks with no close are left out of the percentage.
6. **Wins and losses** are the record's own row. They are shown, and they are not the headline.
7. **A market with no close:** where fewer than three bookmakers stood at one line in the last read before the start, a pick has no grade against a close, and says so. It is still graded by its result.
8. **The bar** is the best of the six baselines on the same games, and never 50%.
9. **The look.** The numbers are read at 500 games.

## 8. What it costs

1. **Every ask keeps what it cost, or says that a cost is not known:** tokens in and out, web searches, seconds, and dollars. The dollars are the lab's published price and not the bill, with the day on which that price was read. Proof: [`prices/models.json`](prices/models.json), [`docs/PUBLIC-RECORD.md`](docs/PUBLIC-RECORD.md).
2. **One cap bounds what a day's asks cost:** $200, as [`operations/day-cap.json`](operations/day-cap.json) says, over every lab and entrant, by the Eastern day. It is checked before each call, and no setting ends a call at a price: a call that is out can cost more than was set aside for it, and a day can pass the cap by that much for each such call. At the cap no further ask goes out that day unless the operator raises it. An ask that the cap holds back waits, and is none of its market's two calls. Where its game starts first there is no pick, and the run that closes the market says that the cap held the ask. The cap is set again from measured costs after the first week. Proof, and how far the cap holds: [`docs/ASK.md`](docs/ASK.md).

## 9. Still to come, each dated here when it starts

1. **A notebook** for each model that has the full prompt: one page of at most 300 words, in the model's own words, on how it decides and what it changed. The model writes it once a week from a scorecard that a program computes, with no web search, and reads it before every pick. Every past version stays public. It starts in the second week, since it needs a week of scored picks.
2. **A game sheet:** one short page of facts for each game, the same for every entrant that has the full prompt. Its first version holds only what Ospex already has: the number's history since it opened, and each team's rest and travel. For now the models alone see it.
3. **Bought facts,** such as injuries, lineups and goalies, join the sheet one feed at a time.
4. **Whether a model's facts were right:** after a game a program compares the players that the model named with who played. The list is kept from the first pick.

## 10. What is exact for now, and will be ruled again from measured numbers

1. **"Still stands"** is exact: the same line and the same two prices. Whether a small move of a price counts as standing is ruled from the first private runs, before the first scored pick, and that change is a commit here.
2. **Web search reads its tool's index alone.** Whether that keeps a model's facts fresh enough is ruled from a private trial, before the first scored pick of an entrant with web search, and that change is a commit here.
