# Spec: dynamic electricity pricing for a local model's energy

**Status: PARTLY BUILT.** Shane decided the direction on 2026-12-08: the spend pricing of a LOCAL model's electricity
follows a dynamic (hourly spot) electricity contract. They answered the four open questions the same day (section 12).
Built: the pure module `src/spend/electricity-price.ts` with the spot parser and the store-side cap (PR 1); the
settings (section 6), the per-call dynamic price, the split at period boundaries and the per-period record (section 3),
and the spot reader's refusal line (PR 2). A design point no answer covers remains the coordinator's recommendation
until ruled.

There is one metered device, the GPU box. The contract is described generically on purpose: this repository is public,
so no supplier, grid operator, contract product or real fee figure appears here. Every number below is an invented
round example.

## 1. The problem, and what exists today

The rule: a local model's energy is priced by the hour it was drawn in, at that hour's contract price. Today the code
knows only two shapes of price, both fixed in advance.

| Shape | Settings | Recorded on a call as | Priced by |
| --- | --- | --- | --- |
| Flat | `electricityPerKwh`, `electricityCurrency` (`src/contract/contract-config.ts`) | `ElectricityPrice { perKwh, currency }` (`src/contract/contract-chat.ts`) | `rateAt` in `src/spend/energy.ts`: `perKwh` |
| Two-rate | the flat pair plus `electricityOffPeakPerKwh`, `electricityOffPeakHours`, `electricityOffPeakWeekends` | the same, with `rate` and the whole `tariff` (`ElectricityTariff`, with the device's IANA `tz`) | `rateAt`: `isOffPeak` (`src/spend/price-book.ts`) picks the half |
| Dynamic (missing) | none | none | none |

What a dynamic contract adds, and the code cannot express:

- the price changes every hour, and is known only a day ahead, from a public day-ahead auction;
- the price can be zero or negative;
- the price is built from parameters (surcharges, VAT, billing granularity) that the supplier can change with notice.

The price is recorded per call by `electricityForCall` (`src/sw/sw-prices.ts`), read live by the worker's stretch
(`src/spend/energy-stretch.ts`, `src/sw/sw-energy.ts`), and read by the bench (`runEnergy` in
`tests/e2e/bench/electricity.mjs`). The design the energy figures follow is `docs/spec/SESSION_SUMMARY.md`, "Energy and
its cost".

## 2. The model

The rule, stated first as mathematics. A session's share is a list of timed energy pieces `(t_i, J_i)`. Its cost is

    cost = sum_i (J_i / J_PER_KWH) * P(t_i)

with `J_PER_KWH = 3.6e6` and `P` piecewise constant over billing periods. For an hourly contract, the period is a clock
hour `h` on the contract's local clock (an IANA zone), and

    P(h) = (1 + vat) * (spot(h) + adders)

- `spot(h)`: the unweighted mean of the four 15-minute day-ahead prices of hour `h`, per kWh.
- `adders`: the sum of the constant per-kWh surcharges, excluding VAT (a supplier fee, an energy tax).
- `vat`: the VAT rate, as a fraction.

So the cost over a day is `sum_h E(h) * P(h)`, `E(h)` the kWh drawn in hour `h`. Example, invented: spot 0.10 per kWh,
adders 0.10, VAT 0.20 gives `P = 1.2 * 0.20 = 0.24` per kWh.

### An energy interval that straddles a period boundary

The rule: split it at the boundary, in proportion to time, and price each part at its own period's `P`.

What the code does today: neither split nor start. `attribute` stamps every piece of an interval with the interval's
MIDPOINT, `t = (iv.from + iv.to) / 2` (`src/spend/energy.ts`, line 289), for running and tail pieces alike, and
`priceShare` prices the piece at `rateAt(price, t)`. An interval is at most `MAX_GAP_MS` = 20 s long (line 65), so a
two-rate boundary misprices at most one interval of up to 20 s, as a whole, at the other rate.

Why split anyway: the error is small but avoidable, and a split costs nothing at period granularity. With two rates that
differ a little it was harmless; with hourly prices that can change sign between adjacent hours it is a wrong sign on
a whole interval's energy. The split happens where pieces are made, so `Share.at` carries pieces that never cross a
period boundary. Splitting by time assumes constant power across the interval, which is what the trapezoid between two
readings already assumes.

### The quarter-to-hour rule

The rule: `spot(h)` is the unweighted mean of exactly the four quarters of `h`. A quarter that is missing makes the hour
UNKNOWN. Never a mean of three, never the neighbouring hour.

Why: the contract bills the mean of four. A mean of three is a different number that looks like the right one. An
unknown hour stays visible as unknown (section 3).

When the granularity parameter is `"15m"` instead of `"1h"`, each quarter is its own period and no mean is taken. NOT
BUILT (Shane, 2026-12-08: the contract does not use it yet). The parameter stays in the record so that building it later
needs no new record shape.

### Days of 23 and 25 hours

The rule: a period is keyed by its absolute start instant (UTC milliseconds), never by a local hour number or a local
date-and-hour string. The local clock is used only to decide where periods start.

Why: on the day the clocks go back, one local hour occurs twice; keyed by instant it is two periods with two prices, as
the auction publishes it. On the day the clocks go forward, a local hour does not exist; keyed by instant there is
simply no period for it. A day then has 23 or 25 periods (92 or 100 quarters), and nothing in the code counts to 24.

For an hourly contract in a zone with whole-hour offsets, a period's start is an instant at which the zone's local
minute is 0. A zone with a fractional offset (30 or 45 minutes) works by the same rule, since the local clock decides.

## 3. The price representation

The rule: a third form of `ElectricityPrice`, beside the flat and two-rate ones:

    dynamic: {
        zone,           // the bidding zone code, a setting (the feed's own code for the zone)
        tz,             // the contract's IANA zone; hours are on its clock
        granularity,    // "1h" (mean of quarters); "15m" is reserved, not built (section 2)
        addersPerKwh,   // sum of per-kWh surcharges, excl. VAT
        vat,            // a fraction
        spot            // the spot series this call is priced from, by content hash, in the manner of PriceRef
    }

`currency` stays where it is. `perKwh` for a dynamic price holds `P` of the call's own hour when known, else null, for
readers that show one rate, and is never used to price energy (`rateAt` answers null for a dynamic price).

Why: the record must say both the PARAMETERS in effect (they change with notice) and the exact spot BYTES it is priced
from, so a later reader can redo the arithmetic and get the same number. `PriceRef` already names a snapshot's sources
by sha256 (`src/contract/contract-chat.ts`); the spot series is one more such source.

### The difficulty: a session outlives a snapshot

Day-ahead prices for the hour a call starts in are published by the time it starts. But a stretch can run past
midnight, past the hours the snapshot covers, and the snapshot a call names is the one current when the call started.
And today the stored record does not keep the timed pieces: `StretchRecord` is
`{ J, aboveJ, basis, ms, cost, currency, open, cut }` (`src/spend/energy-stretch.ts`, line 16), and the pieces live in
worker memory and are dropped at the stretch's close. So "re-price the stored pieces later" has nothing to re-price.

DECIDED (Shane, 2026-12-08: "Your call is fine", on the recommendation below; the archive of past prices on the box,
section 5a, is their addition):

1. The stored record gains its energy BY PERIOD: `{ <period start, UTC ms>: [J, aboveJ] }`. A stretch spans a few
   hours at most, so this is a few entries, not a list of every 20 s piece.
2. Beside each period's energy, the record keeps the `P` it was priced at and the hash of the spot body that price came
   from, or marks the period UNPRICED. So the record is self-describing without the spot body: the body is needed only
   to check the figure, not to show it.
3. A period with no published price is UNPRICED: shown as energy only, never guessed, never priced at a neighbouring
   hour, never counted as zero. The stretch's `cost` is then the sum over priced periods, and the record says how much
   energy was left unpriced.
4. An unpriced period is priced when a later snapshot covers it: the next write of the record (a later `gen.end`, the
   close, or the worker's next look at the session) tries again, and records the newer hash for that period only.

Why not price only at read time from the spot body: `sw-prices.ts` deletes a body no snapshot has named for
`KEEP_MS` = 30 days (line 20). A session read after that would lose its cost. Storing `P` per period costs a few numbers
and keeps the figure.

The parameters can change mid-stretch. Today the stretch keeps ONE price per session, the latest call's
(`setPrice`, `src/spend/energy-stretch.ts`, lines 52 to 55), and prices the whole stretch at it. For dynamic pricing
the stretch keeps each call's price with the time it took effect, and each period is priced with the parameters of the
latest call that started at or before that period's start. Each period's entry names which parameters it used.

## 4. Negative and zero prices

The rule: a dynamic rate may be any finite number, including zero and negative values. ABSENT stays absent. Only a
missing rate makes a share unpriced.

What the code does today: `priceShare` returns "no price" for the whole share when any piece's rate is not above zero:

    if (!(r! > 0)) return none;

(`src/spend/energy.ts`, line 323). `electricityForCall` also records no price unless `electricityPerKwh > 0`
(`src/sw/sw-prices.ts`, line 192). For the flat and two-rate settings, 0 means "unset", and that stays true. For a
dynamic price, the check becomes `Number.isFinite(r)` per period, and a non-finite or missing rate marks that period
unpriced rather than the whole share.

`costAbove` already clamps each piece's energy above rest at zero (`Math.max(0, above!)`, line 325). That clamp is about
energy, not price, and stays.

What the spend view shows: a negative cost is shown as a negative number with its sign, in the same place and currency
as a positive one, with the tip "the contract paid for this energy: its spot price was below zero for these hours".
A sum over sessions adds negative costs as they are. A cost of exactly zero is shown as zero, not as "no price".

## 5. Where the spot prices come from

The rule, DECIDED (Shane, 2026-12-08): the box's existing price service gains one more source, a public day-ahead price
feed for the configured zone, served through the same `/latest` and `/raw/<sha256>` shape. The extension fetches
nothing new: it makes no new kind of request and names no third-party host.

Why: `refresh` in `src/sw/sw-prices.ts` already fetches every source that `/latest` names, checks each body against its
sha256, and stores it once by hash (lines 69 to 103). A new source name needs no new fetch in the extension; the
existing price book reads its sources by name (`priceBook`, `src/spend/price-book.ts`) and ignores one it does not know.
The service refreshes hourly, so the next day's prices arrive within an hour of their publication.

A consequence: dynamic pricing works only with spend tracking on (`priceSnapshotUrl` set). With it off, the extension
fetches nothing here, and a dynamic price is recorded with its parameters and every period unpriced. The settings view
says so.

The alternative, rejected: the extension fetches a public day-ahead API itself.

| Against | Why |
| --- | --- |
| A new privileged fetch target | AGENTS.md: a privileged background fetch must validate its target host; this adds a host to validate and keep validated. |
| A third party learns when the person runs models | the fetch would happen when a call runs, from the person's browser. The box's service fetches on its own schedule. |
| A second copy of the snapshot machinery | hashing, storage and retention already exist for the box's sources. |

### The feed

The feed is `api.energy-charts.info`, its `/price` endpoint, asked with a zone and a date range.

What one test showed, from a laptop on 2026-12-08 (one test on one day, not a survey of the feed):

| Checked | Seen |
| --- | --- |
| Keys of the JSON answer | `license_info`, `unix_seconds`, `price`, `unit` |
| Spacing of `unix_seconds` | 15 minutes |
| `unit` | "EUR / MWh" |
| Key needed | none |
| Licence | CC BY 4.0 (Bundesnetzagentur, SMARD.de), stated in each response |
| Rate limit | none found stated |

Why this feed over an hourly one: it gives the quarters. So the mean of four (section 2) is taken by this repository's
tested parser, as the contract defines it, and not by a third party whose rounding and gap handling are unknown.

### The box's plan

This is the box operator's account of the plan. None of it is built.

- The source is named `energy_charts_dayahead` in `/latest`, with the same entry shape as the other sources.
- The service fetches it hourly, asking for today and tomorrow. Tomorrow's prices appear after the early-afternoon
  auction.
- Identical bodies are deduplicated by hash.
- The body served at `/raw/<sha256>` is the feed's own bytes, unparsed.
- If the feed is down, the source keeps its last good body and records an error.

### The parser

The rule: the parser lives in the extension, in the reader of the body. The box serves the feed's bytes unparsed, so
the stored body is the feed's own and the arithmetic is in code this repository tests.

Units: the feed quotes per MWh. The conversion to per kWh (divide by 1000) happens ONCE, in the parser, and nowhere
else. The quarters are reduced to hours by the rule in section 2 in the same parser. A body whose `unit` is not the
expected one prices nothing; the parser never guesses a unit.

A day's body holds 96 points on a normal day, and 92 or 100 on the two clock-change days. The parser never assumes 96:
periods are keyed by instant (section 2, days of 23 and 25 hours).

The rule: a period being priced that is not inside the body's `unix_seconds` is UNPRICED. It is never extrapolated and
never given the last known value (section 3, point 3).

### Attribution

The rule: the licence asks for attribution, so it is shown wherever a cost with a dynamically priced part is shown, and
only there (`hasDynamicPart`, `src/spend/energy.ts`). The text is `spotAttribution` (`src/spend/electricity-price.ts`):
"Hourly spot prices: " and the body's `license_info`, cut to `MAX_LICENSE_CHARS` (200) characters, or, when the feed
stated none, "Hourly spot prices from the day-ahead feed your box serves; the feed stated no licence."

Where, as built: the bench's status.md (`energyLine`) and its sweep page (the electricity figure's tip, a `data-tip`
the tooltip layer sets as text). No sidebar surface draws a session's energy cost yet; the lane that draws it shows the
line there, through `cursorTipPlain`.

Text from the body is outside text: it is shown as plain text, never as markdown (AGENTS.md's tooltip rule,
`cursorTipPlain`).

### A second feed

Not now. If one is added later as a cross-check, it is a separate source compared in the client, never merged into the
first in the service.

## 5a. The archive of past prices

The rule: past prices are recorded on the box's price service (Shane, 2026-12-08). The extension does not read them.

The box's plan (the box operator's account, not built):

- One body per delivery day, written once, and only when the whole day is covered.
- Never pruned, and included in the box's nightly backup. About 3 to 4 KB a day.
- A 7-day lookback refills days missed while the feed was down.
- Routes to read a past day by date, and to list the dates.

The division of roles:

- The EXTENSION still freezes each period's price in the session's record at write time (section 3), and still asks
  the box only for `/latest` and `/raw/<sha256>`.
- The ARCHIVE is for checking a figure later: the bench, a notebook, a person. The extension does not fetch the archive
  routes.

Why: the record already holds what is needed to show a cost (section 3), so the extension has no use for the archive.
The archive outlives the extension's own copies of the bodies, which are swept after 30 days. If a later change wants
the extension to read the archive, that is a change to what the extension fetches, and it is the owner's to decide.

## 6. Settings

The rule: the Spend section gains a mode and the dynamic parameters. Each goes in the DevTools Settings panel (AGENTS.md:
a new settings flag goes there, always; `SETTING_PLACES` in `src/contract/contract-config.ts` places the existing ones at
`{ tab: "appearance", section: "spend" }`). The popup does not show the electricity settings today and need not.

| Setting | Type | Default | Meaning |
| --- | --- | --- | --- |
| electricityMode | "auto" \| "flat" \| "two-rate" \| "dynamic" | "auto" | which shape a call records |
| electricityZone | string | "" (unset) | the bidding zone, a label the extension cannot check |
| electricityTz | string | "" (the device's IANA zone) | the contract's clock |
| electricityAddersPerKwh | number | 0 | per-kWh surcharges, excl. VAT; any finite number |
| electricityVat | number | 0 | VAT as a fraction; the Settings field shows a percent |

There is no granularity setting for now: `"15m"` is not built (section 2), so every dynamic price records `"1h"`.

"auto" is the stored default, and a config without the key reads as "auto". It derives the shape from the existing
settings, so nothing changes for anyone: two-rate when `electricityOffPeakPerKwh > 0`, else flat. The flat and two-rate
settings keep working unchanged, and `electricityCurrency` serves all three modes.

The box decides which zone its price service serves; `electricityZone` names it on the record of each call. There is
no table from zone to time zone in the repository: `electricityTz` empty means the device's zone. A zone this runtime
does not know prices nothing (the parser's `bad-zone`), never on the device's clock.

A stored `electricityVat` outside `0 <= vat < 1` is refused: a percent stored as 21 would otherwise price at 2,100 %. It
prices nothing, is recorded as stored, and writes one housekeeping line (`bad-vat`) per value per worker.

Two readers test "a price is set" by `electricityPerKwh > 0` today and must learn the dynamic mode: the spend chip's
warning (`src/sidebar/transcript/spend.tsx`, `noPower`) and the inbox's "spend-no-electricity-price" item
(`src/sw/sw-attention.ts`). In dynamic mode a price is set when the zone is set; adders and VAT of 0 are valid values.
Both now ask `electricityPriceSet` (`src/spend/electricity-price.ts`).

Where the new state lives: the settings in `chrome.storage.sync` beside the other `electricity*` keys
(`DEFAULT_CONFIG`); the spot bodies in the existing `ml-prices` store; the per-period figures inside the existing
`session.energy` record (`ml_energy_<session>` in `chrome.storage.local`, `docs/dev/state.md`). No new store.

## 7. Upgrade

The rule: stored usage carrying a flat or two-rate `electricity` keeps pricing exactly as before. A price is never
re-derived from today's settings.

Why: a contract that changed on a date means calls before that date ran under the old price. Each call already records
its own (`electricityPerKwh`'s JSDoc: "changing it later does not reprice old runs"), and that holds across the mode
change too.

What the upgrade must cover:

- An old `TokenUsage.electricity` of either shape, read by the new `rateAt`/`priceShare`, gives the same cost as before,
  to the last bit.
- An old `StretchRecord` with no per-period energy is shown by its stored `cost`, as today, and is never re-priced.
- A session with calls before and after the switch to dynamic sums both kinds.

The fixture this needs: usage records and a `session.energy` record as the flat and two-rate code writes them today
(a new file under tests/fixtures/, written from the current code before it changes), read by the new code, asserting the
cost a person sees.

## 8. The bench

`runEnergy` (`tests/e2e/bench/electricity.mjs`) reads each run's recorded price (`usage.electricity`) and prices the
merged share with `priceShare`. It needs the same per-period pricing, and a way to read the spot body a dynamic price
names: the bench already reads stored price bodies through the worker (`priceBody` in `src/sw/sw-prices.ts`).
`energyByModel` counts a run with no cost as unpriced; a run with some hours unpriced has its own count (`partly`, with
the Wh in those hours), so a partly priced figure is never read as whole. `runEnergy` takes a `spotFor` reader; until
the runner passes one, a dynamic run shows energy only.

The forecast (`energyForecast`, `tests/e2e/bench/spend-predict.mjs`) prices a two-rate or dynamic price by period, on
a PROVISIONAL time model that is Shane's to change and lives in one function, `forecastClock`: the pace is the median
gap between consecutive starts of the sweep's finished runs, the remaining runs go in order from now one per gap, and
each run's Wh is spread evenly over its slot. With fewer than two finished runs it gives Wh only ("no pace yet"). An
hour the spot body does not cover is left unpriced and said apart. A flat price is unchanged.

The notebook `notebooks/bench/make-secrets-section.py` hard-codes `EUR_PER_KWH = 0.0781 / 0.29793` (line 1316): one
pilot sweep's bench cost divided by its energy, an effective rate of about 0.262 per kWh, applied to every projected run.
Its prose says so and says the runs' saved events carry no price. Under a dynamic contract a single effective rate is a
summary of one sweep's hours, not a price. A later change to the notebook should read the recorded prices, or state the
rate as an assumption with its source. This spec does not change the notebook.

## 9. What is not attributed, and what window.ml does not claim

The rule, DECIDED (Shane, 2026-12-08: no separate "household" line): only per-kWh components are attributed. Fixed
daily fees (supply, grid), fixed daily tax credits and lump-sum contract discounts are not attributed to any session.

Why: they are paid whether the box runs or not. Spreading them over sessions would make a session's cost depend on how
many other sessions ran that day.

What window.ml does not claim: it prices a session's SHARE of the box's draw, attributed as `src/spend/energy.ts` does.
It is not a bill reconciliation. The box's draw at rest, other devices on the meter, and the fixed components are
outside it, so the session costs never add up to a bill.

## 10. Security and privacy

- The spot body is public data, but it arrives from the box, so it is parsed as untrusted. Bounds, each with a row
  (section 11): a body of at most 256 KiB, measured before it is parsed; at most 1,000 points in one body (about ten
  days of quarters); every price a finite number; every point on a whole quarter of the contract's clock; no duplicate
  point. The two figures are `MAX_SPOT_BODY_BYTES` and `MAX_SPOT_POINTS` in `src/spend/electricity-price.ts`, whose
  parser checks all five. A body that breaks a bound prices nothing: the parser returns the refusal, and the reader of
  the spot source writes it as a housekeeping line, as a hash mismatch is written. The size cap is also checked where
  the body is stored: `refresh` (`src/sw/sw-prices.ts`) stops reading a spot body once more than the cap has arrived,
  whatever its stated length, stores none of it, keeps the previous body, and writes a housekeeping line; a spot body
  over the cap stored before the cap existed is evicted on the next refresh. Every other source's body is stored as
  before, with no cap.
- Nothing about the person's usage leaves the machine. The extension asks the box's price service for the same two
  paths it asks today; the box fetches the feed on its own schedule.
- No new host in the extension, and no new message type: the figures reach the page through the existing
  `session.energy` record.
- The spot parameters are not secrets, but the zone and the adders together describe the person's contract; they stay
  in settings and in the records of their own calls, as the flat price does today.
- The extension sends the zone setting to nobody. The box's price service is configured with the zone on the box.
- The feed's `license_info` string and every number in the body are outside data. The string is shown only as plain
  text (section 5, attribution); each number passes the bounds above before it prices anything.

## 11. Rows to write when built

| Property | Where |
| --- | --- |
| `spot(h)` is the unweighted mean of the hour's four quarters | the spot parser's tests (new file) |
| A missing quarter makes the hour unknown, never a mean of three | the spot parser's tests |
| A 23-hour day has 23 periods; a 25-hour day has 25, the repeated hour as two keys | the spot parser's tests, with tz fixtures |
| An interval straddling a period boundary is split by time, each part at its own `P` | `src/spend/energy.ts`'s tests (`tests/bench-electricity.test.mjs` today) |
| A negative and a zero `P` price as such; a share is not "no price" because of them | the same |
| An hour with no published price is unpriced: energy only, not zero, not a neighbour's price | the same, and `tests/sw-energy.test.mjs` for the stored record |
| Per-MWh feed values are divided by 1000 once, at the parser | the spot parser's tests |
| A body over the size or period cap, or with a non-finite price, prices nothing and leaves a housekeeping line | `tests/sw-prices.test.mjs` |
| Upgrade: flat and two-rate usage and records from the old code price as before | the fixture in section 7, read in `tests/bench-electricity.test.mjs` and `tests/sw-energy.test.mjs` |
| Parameters changing mid-session: each period is priced by the parameters of the call in effect, and names them | `tests/sw-energy.test.mjs` |
| A period priced later by a newer snapshot records that snapshot's hash, and no other period changes | `tests/sw-energy.test.mjs` |
| Dynamic mode with a zone counts as "a price is set" for the spend chip and the inbox | the tests of `spend.tsx` and `sw-attention.ts` (found with `node scripts/test-cover.mjs`) |
| A 92-point body parses to 23 hourly periods, a 100-point body to 25 | the spot parser's tests, with tz fixtures |
| A period outside the body's `unix_seconds` is unpriced, never extrapolated, never the last known value | the spot parser's tests, and `tests/sw-energy.test.mjs` |
| The attribution is shown as plain text; a body with markdown or markup in `license_info` draws it inert | the spend view's tests (found with `node scripts/test-cover.mjs`), beside `tests/tooltip-text.test.mjs` |
| A body whose `unit` is not the expected one prices nothing; the unit is never guessed | the spot parser's tests |
| A config without `electricityMode` reads as "auto" and prices as before | `tests/electricity-dynamic.test.mjs`, `tests/sw-prices.test.mjs` |
| A stored VAT of 1, 21, a negative or NaN prices nothing and writes one housekeeping line; 0 and 0.99 price | the same |
| An unknown contract zone prices nothing (`bad-zone`), never on the device's clock; a 23- and a 25-hour day on a zone that is not the device's | `tests/electricity-dynamic.test.mjs` |
| The licence string is cut at 200 characters; markup in it draws inert | `tests/electricity-dynamic.test.mjs`, `tests/bench-electricity.test.mjs` |
| The forecast's pace is the median gap; fewer than two finished runs give Wh only | `tests/bench-spend-predict.test.mjs` |

## 12. Decided by the owner, 2026-12-08

Shane answered the four questions on 2026-12-08.

| Question | Answer | Where it lands |
| --- | --- | --- |
| Which public day-ahead feed does the box use, and does the extension fetch anything new? | The box's price service adds the feed as a source; the extension fetches nothing new. | Section 5 |
| Is a cost frozen at write time or re-priced at read time? | "Your call is fine": frozen per period at write time. Added: past prices are recorded on the box. | Sections 3 and 5a |
| Is `"15m"` granularity built now, or only kept as a parameter? | Not built now: the contract does not use it yet. It stays a parameter of the record. | Sections 2, 3 and 6 |
| Do fixed daily fees get a separate optional "household" line? | No. | Section 9 |

Still open:

- The forecast's time model (section 8): provisional, in `forecastClock`.
- Who builds the extension half.
- The box's deploy: the owner's go on the box.
