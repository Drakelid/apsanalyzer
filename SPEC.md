# APS Analyzer: Project Specification

Status: draft 4, 2026-12-27. Draft 2 was accepted by the project owner. Draft 3 added user-managed connections and changed the app from an Android package (APK) to a web app, because an APK cannot be installed on the phone it is meant for. Draft 4 records what was decided while building version 0.1. Section 11 lists what is built and what still has to be checked. The clinical review of pregnancy mode (section 9) is still open. "APS Analyzer" is a working name.

## 1. Summary

APS Analyzer is a read-only web app for people who use AndroidAPS (AAPS). It collects their glucose, insulin, carb and loop data, finds patterns that repeat, and explains each one in plain language with the evidence behind it.

AAPS already shows time in range, total daily dose and an ambulatory glucose profile (AGP). Charts alone leave the user to work out what matters. This app answers three questions:

1. **What stands out?** For example: "Lows between 02:00 and 05:00 on 5 of the last 14 nights."
2. **What was happening at the time?** Meals, corrections, loop activity, site age, temporary targets.
3. **Did my last change help?** A comparison of the periods before and after a profile change.

It runs in the phone's browser and can be added to the home screen. Nothing needs to be installed from an app store or an APK file.

The app never controls a pump, never writes to AAPS or Nightscout, and never calculates a dose.

## 2. Goals and non-goals

### Goals for version 1

- Let users connect, test and manage their own data sources in the app, without editing files or code (section 4.6).
- Import history from those sources and keep it up to date.
- Calculate standard CGM metrics correctly and show when there is too little data to trust them.
- Show a short, ranked list of insights, each traceable to the exact days and events behind it.
- Compare two periods, including before and after a profile change.
- Export a PDF report for a clinic visit.
- Support pregnancy, with its own targets, rules and safety messages (section 6.6).
- Support slow food absorption, both as an ongoing condition and for single meals (section 6.7).
- Work offline after sync, with all analysis done in the browser on the phone.
- Work in current versions of Chrome on Android and Safari on iPhone, and on a computer.

### Non-goals for version 1

- Real-time alarms or glucose predictions. AAPS and the CGM app own these.
- Numeric setting recommendations, such as "change ISF to 48". See section 9.
- Remote control, treatment entry, or any other write operation.
- App accounts, a central server run by the project, or caregiver access to several people. An optional server run by the user is planned after pregnancy mode (section 4.7).
- Diagnosis. The app does not detect pregnancy, gastroparesis or any other condition.
- An APK or any other native app.
- Background monitoring. The app only syncs and analyses reliably while it is open.

## 3. Users

| User | Needs |
|---|---|
| **AAPS user** (primary) | A weekly answer to "what should I look at?" without reading raw graphs |
| **Settings tuner** | Evidence on basal, ISF and carb ratio, and on whether a change worked |
| **Pregnant AAPS user** | Tighter targets, analysis that keeps up with fast-changing insulin needs, and a clear prompt to call the care team when insulin needs fall |
| **User with slow absorption** | Meal analysis that follows the whole meal, and no timing advice that could cause early lows |
| **Diabetes care team** (reads the PDF) | Familiar metrics and AGP, clear data quality, no app-specific jargon |

## 4. Data sources

### 4.1 Options

| Source | History | Contents | Decision |
|---|---|---|---|
| **Nightscout API v3** | Yes | Glucose, boluses, SMBs, carbs, temp basals, profiles, therapy events, loop status | **Version 1** |
| **Health Connect** | Yes | Sleep, exercise, steps, heart rate | Not available to web apps |
| **AAPS local broadcast** | No | Current glucose, IOB, COB, temp basal, loop suggestion | Not available to web apps |
| **File import** (CSV or JSON) | Yes | Depends on the file | **Version 1** |
| **Tidepool** | Yes | Glucose and treatments | Later, through the connector server |
| **Dexcom** | Yes | Glucose, delayed by 3 hours outside the US | Later, through the connector server |
| **LibreLinkUp** | Limited | Glucose. The interface is unofficial and can break | Later, through the connector server |
| **AAPS database** | n/a | Everything | Private to AAPS |

AAPS keeps its database in private storage. Its documentation says the database is not part of the settings export and recommends Nightscout or Tidepool for long-term review. Nightscout is therefore the main source, and the only one in version 1 that supports every insight. AAPS uploads its glucose data to Nightscout too, so most AAPS users need only this one connection.

### 4.2 Nightscout connection

- The user enters a site URL and an access token with the `readable` role. The app warns if the token has more rights than it needs, and never asks for `API_SECRET`.
- `GET /api/v2/authorization/request/{token}` returns a short-lived JWT, sent as `Authorization: Bearer`. Renew it before its `exp` time.
- **Sites that open without a token**, such as a shared T1Pal guest link: the token is left empty. API v3 always asks for a token, so these are read with API v1. It cannot search by change time, so only the last two days are read again at each sync, and later corrections to older records are not seen.
- **T1Pal relay.** T1Pal does not allow requests from other sites. The app's own web server passes them on under `/relay/`: only to `t1pal.com`, only `GET`, only the paths the app reads, and not for pages of other sites. Access tokens are passed on, and API secrets are refused or removed. It needs no sign-in, because it holds no credentials or addresses and gives nobody more than their own link or token does. It does not limit the number of requests. It stores and logs nothing, and the app says that the data passes through the server.
- HTTPS is required, both for the app and for Nightscout.
- **Browser access (CORS).** The browser blocks requests from the app to Nightscout unless Nightscout allows them. Nightscout has a `cors` feature for this, with `CORS_ALLOW_ORIGIN` listing the allowed sites. Its documents disagree on whether this is on by default, so the connection test must check it.
- Recommend setting `CORS_ALLOW_ORIGIN` to the app's own address rather than `*`.
- A browser does not tell the app why a request was blocked. If the test fails, list the likely causes: wrong address, Nightscout not running, or CORS not enabled, with steps for each.
- If CORS cannot be enabled, the app can be served from the same address as Nightscout through a reverse proxy.
- Supported version: Nightscout 15.0.9 or later, the minimum that AAPS documents for version 4.0.2 and later.

### 4.3 Sync

**First import**

1. Record the server time from `GET /api/v3/lastModified`.
2. Fetch each collection in date windows, newest first, so the app is useful within the first few requests. Defaults: 90 days of `entries`, `treatments` and `profile`; 30 days of `devicestatus`, whose documents are much larger.
3. Save progress after each window so an interrupted import resumes.

**Incremental sync**

1. Call `GET /api/v3/{collection}/history/{lastModified}`, starting from the recorded server time.
2. Upsert by `identifier`. Documents with `isValid: false` are deletions and must be removed from analysis.
3. Move the cursor forward only after the page is committed to the local database.
4. Documents written through the older API have no change time, so read the two days before the last sync again each time, and six hours for `devicestatus`. The profile store is read again once a day.
5. Search treatments by both `date` and `created_at`, because older documents have only the second one.

**Limits and scheduling**

- The server refuses requests above `API3_MAX_LIMIT` with a `400`. The default is 1000, but a site owner can lower it, so reduce the page size and retry on that error.
- Sync runs when the app is opened, when it returns to the foreground, and on request.
- Do not depend on background sync. Safari on iPhone does not support it, and Chrome on Android decides itself when it runs.
- The first import needs the app to stay open. Show progress and resume if it is interrupted.

### 4.4 AAPS data details that affect results

| Detail | Required handling |
|---|---|
| AAPS uploads SMBs as `Correction Bolus` and all other boluses as `Meal Bolus` | Classify by the `type` field, never by `eventType` alone. Otherwise every SMB looks like a manual correction |
| Percentage temp basals carry a converted absolute value in `rate` | Use `rate` in U/h. `percent` is not kept |
| Open-ended loop disabling is uploaded with a 10-year duration, with `originalDuration: 0` | Treat as open-ended, and end it at the next running mode record |
| Boluses can carry an insulin configuration (`iCfg`), including concentration | Keep the concentration, and warn when it is not U100. Confirm units with a non-U100 fixture before relying on totals |
| A bolus can be flagged `isBasalInsulin` | Count as basal in the basal/bolus split |
| Records carry `utcOffset` | Use it for local time of day, so travel and daylight saving changes do not shift patterns |
| Two uploaders can send the same glucose reading | Keep one reading per time slot. Within a connection, the uploader with the most readings is used and others fill its gaps. Between connections, the user chooses (section 4.6) |

### 4.5 Exercise and sleep (version 1.1)

A web app cannot read Health Connect. Use exercise events already in Nightscout, and let the user add simple dated tags for exercise and poor sleep.

### 4.6 Connections

The **Connections** screen is where users set up everything the app reads from. Nothing about a user's sources is built into the app.

**Adding a connection**

1. Choose a source from a list. Each entry says what data it gives and what the user needs to have ready.
2. Fill in the fields for that source, for example address and token. Each field explains where to find the value.
3. Run the test. It checks the address, access, version, permissions and available data, one line per check, and gives a next step for any failure.
4. Choose how far back to import, see what was found, and save. A connection that fails its test can be kept as a draft but does not sync.

**Managing connections**

- Each connection shows its status, last successful sync, newest record, number of records and skipped records.
- Users can rename, pause, test again, edit, sync now or remove a connection. When removing, they choose whether to keep the imported data.
- Demo data is made up. It is labelled on every screen, never mixed with other data, and removed when the first real data arrives, together with the marks made on it.
- When the address of a connection changes, the app asks whether the same site has moved. If not, the data from the old address is deleted, because doses from two sites in one connection would be added together.
- Users can add several connections, including two Nightscout sites.
- Saved tokens and passwords are never shown again, only replaced.

**Using several sources**

- For each data type (glucose, insulin, carbs, profiles, loop status) the user picks one main source. The app suggests the oldest connection that is still updated, meaning that its newest record is at most 2 days older than the newest one from any source. Profiles follow the insulin source unless the user chooses otherwise.
- Other sources only fill gaps in glucose. Insulin and carbs are never merged from two sources, because a duplicated dose would make totals and insights wrong.
- Every record keeps its source. With more than one connection, the day view names the main source of each data type.

**What the user gets**

| Data available | Works | Does not work |
|---|---|---|
| Glucose only | Time in range, AGP, statistics, daily profiles, heatmap, L1, H1 | Insulin, meals and settings insights |
| Glucose, insulin and carbs | Also meals, total daily dose, L2, L3, H2–H4, M1, M2 | Loop insights (B1, O1) |
| Full AAPS data through Nightscout | Everything | None |

Reports and insights without enough data say which data type is missing and link to Connections.

**File import**

- Read CSV or JSON from the phone. Show a preview, let the user confirm columns, unit, date format and time zone, then import.
- Importing the same file twice must not create duplicates.
- Start with exports from Nightscout, Tidepool, Dexcom Clarity and LibreView. The app recognises their columns from public descriptions, but no real export has been tried, so the user always confirms the columns. Collect anonymised samples to check each format.

**Connector design**

Each source is a connector with the same interface. Adding one must not require changes to analysis or to other connectors.

```ts
interface Connector {
  readonly id: ConnectorId
  readonly fields: readonly ConnectionField[]   // drives the setup form
  readonly provides: readonly DataType[]
  test(settings: ConnectionSettings, now: number): Promise<TestReport>
  fetchChanges(request: SyncRequest): AsyncIterable<SyncStep>
}
```

A `SyncRequest` holds the settings, the saved sync state, how many days to import and the current time. Each `SyncStep` holds a batch of records, the new state and the progress. The records and the state are stored in one transaction, so an interrupted sync continues where it stopped.

Connectors have no method for writing data.

### 4.7 Optional connector server (after pregnancy mode)

Some sources cannot safely be called from a browser, because they need a secret key, block browser requests, or both. For these, the user can run a small server themselves, as a Docker container. The app works without it.

- The user enters the server's address in Connections. The extra sources then appear in the list.
- It signs in to Tidepool, Dexcom or LibreLinkUp and passes the data to the app. It stores credentials encrypted and does not store health data.
- It requires sign-in and HTTPS, only answers requests from the app's own address, and only contacts a fixed list of services. It must not work as an open proxy.
- It is read-only towards every service.
- Before building each connector, check the service's terms and access rules. Dexcom and Tidepool may require registration or approval. LibreLinkUp has no official interface, so mark it "unofficial, may stop working".
- Access rules, checked on the services' public pages on 2026-12-27:

  | Service | What is needed | Consequence |
  |---|---|---|
  | Dexcom | Registration gives test data only. Real data needs an application for [Limited Access](https://developer.dexcom.com/docs/dexcom/scopes-access), which individuals can send and Dexcom may refuse. At most 5 users, and a client secret | The person who runs the server must apply first. Glucose arrives [3 hours late](https://developer.dexcom.com/docs/dexcomv3/endpoint-overview) outside the United States, 1 hour inside |
  | Tidepool | OAuth. The [public pages](https://dev-docs.tidepool.org/docs/partner-integration) describe agreements with partners, and no way for a person to register | Ask Tidepool before building anything |
  | LibreLinkUp | No official interface. The licence terms linked from its site have not been read | Read the terms first. Do not build it if they forbid other apps |

  None of these can be used without an answer from the service. AAPS already sends its glucose data to Nightscout, so they mainly help people without Nightscout.
- Background sync and notifications could be added here later. That would mean storing health data on the server, so it needs its own privacy decision.

## 5. Metrics

Glucose is stored in mg/dL and shown in the user's unit (mmol/L = mg/dL ÷ 18.0182).

| Metric | Definition | General adult target |
|---|---|---|
| Time in range (TIR) | 70–180 mg/dL (3.9–10.0 mmol/L) | > 70% |
| Time below range | < 70 mg/dL (3.9), including level 2 | < 4% |
| Time below range, level 2 | < 54 mg/dL (3.0) | < 1% |
| Time above range | > 180 mg/dL (10.0), including level 2 | < 25% |
| Time above range, level 2 | > 250 mg/dL (13.9) | < 5% |
| Time in tight range | 70–140 mg/dL (3.9–7.8) | Shown without a target |
| Mean glucose and SD | Time-weighted | None |
| Coefficient of variation (CV) | SD ÷ mean × 100 | ≤ 36% |
| Glucose management indicator (GMI) | 3.31 + 0.02392 × mean mg/dL | None. Label it "not a lab HbA1c" |
| Glycemia Risk Index (GRI) | 3.0 × %<54 + 2.4 × %54–69 + 1.6 × %>250 + 0.8 × %181–250, capped at 100 | Lower is better |
| Insulin | Total daily dose; basal, manual bolus and SMB shares | None |
| Loop uptime | Share of time in closed loop with recent status records | None |

**Target profiles**

| Profile | In range | Below | Level 2 low | Above |
|---|---|---|---|---|
| **General adult** | 70–180 mg/dL, > 70% | < 70 mg/dL, < 4% | < 54 mg/dL, < 1% | > 180 mg/dL, < 25% |
| **Pregnancy, type 1** | 63–140 mg/dL (3.5–7.8 mmol/L), > 70% | < 63 mg/dL (3.5), < 4% | < 54 mg/dL (3.0), < 1% | > 140 mg/dL (7.8), < 25% |
| **Pregnancy, type 2 or gestational** | 63–140 mg/dL | Same limits | Same limits | Same limits, with no percentage goals because the consensus set none |
| **Older or high-risk adult** | 70–180 mg/dL, > 50% | < 70 mg/dL, < 1% | No separate goal | > 250 mg/dL, < 10% |
| **Own targets** | The user enters where the range starts (54–120 mg/dL) and ends (100–300 mg/dL), and any goals | Below the start of the range | < 54 mg/dL, always | Above the end of the range, with an optional limit for very high (140–400 mg/dL) |

Targets apply to all data by default, and then replace earlier ones. The user can also let them apply from a start date until the next one starts. When a range starts below 70 mg/dL, the form says that patterns of lows above that limit are not looked for. Low treatment is always recognised by the general limit of 70 mg/dL, not by a range of the user's own. Each day is judged by the profile active on that day. A pregnancy overrides it for as long as the pregnancy lasts. A period that crosses a change is split and never merged into one percentage.

In this document, *lower limit* and *upper limit* mean the in-range limits of the active profile. The 54 mg/dL limit is the same in all profiles.

**In pregnancy,** hide GRI, because its bands are built around 70–180 mg/dL. Also hide GMI, because pregnancy itself lowers HbA1c and the standard formula has not been confirmed for it here. Show mean glucose, and glucose 1 and 2 hours after meals. Goals for those values come from the care team, not from the app.

**Calculation rules**

- Weight each reading by the time it covers. CGMs report at different intervals, so counting readings gives wrong percentages when sources are mixed. The maximum is 10 minutes, or 16 minutes where readings come about every 15 minutes, so that slower sensors also reach full coverage. This is judged from the typical interval of the data, and from the intervals just before and after a reading, because a period can hold data from two kinds of sensor.
- Do not fill longer gaps. They count as missing data.
- Coverage is covered time ÷ total time. Mark period metrics as unreliable below 70% coverage or 14 days, but still show them.
- A low episode starts after 15 minutes below the lower limit and ends after 15 minutes at or above it.
- AGP shows the median with 25–75% and 5–95% bands by local time of day. Section 7.1 defines the calculation.
- Exclude days with less than 70% coverage from daily comparisons.
- Round each reading to a whole mg/dL before placing it in a range, so that 10.0 mmol/L counts as in range.
- Insulin totals use complete days only. A day is not complete if it holds more than an hour of a gap of 5 hours or more without any treatment record, even if loop status keeps arriving. An extended bolus (AAPS uploads it as a Combo Bolus) is spread over its duration.
- Scheduled basal counts as delivered only while insulin records arrive. In a gap of 30 hours or more without any bolus or temporary basal, basal is unknown: it is not shown, and lows, rises and nights in the gap are not judged as if nothing had been given or eaten. When glucose continues that long after the last insulin record, the app says when it was, and loop uptime is only judged up to the last record.
- An episode belongs to the time it starts, also when it crosses midnight or the start of the period.

## 6. Insight engine

### 6.1 Principles

1. **Closed-loop data can hide wrong settings.** Flat overnight glucose does not prove the basal rate is right, because the loop may be adding or withholding insulin to keep it flat. Every insight about settings must compare *delivered* insulin with the *scheduled* profile, not look at glucose alone.
2. **Count days, not readings.** Neighbouring readings are strongly related, so 288 readings are not 288 independent observations.
3. **Describe context, do not claim cause.** Write "often followed a correction bolus", not "caused by".
4. **Prefer silence to noise.** Show at most five insights at once. If nothing qualifies, say so.
5. **Same input, same output.** Rules are deterministic, versioned and testable.

### 6.2 Catalogue

These thresholds are starting points chosen for this spec, not clinical standards. The thresholds in this table are kept in one configuration file, to be tuned on real data in milestone 3. Limits that belong to a definition, such as what counts as a meal, stay beside the code that uses them. The default window is the last 14 days.

| ID | Insight | Trigger |
|---|---|---|
| L1 | Recurring lows at a time of day | Low episodes start in the same 3-hour block on at least 3 days. Lows on both sides of a block edge, midnight included, count from 4 days |
| L2 | Lows after meals | A low from 30 minutes after the meal to 1 hour past the absorption window, after at least 20% of clean meals and at least 3 times. Each low counts only for the latest meal before it |
| L3 | High after a low | Above the upper limit within 2 hours of at least 30% of lows, and at least 3 times. Does not count when a meal came between them |
| H1 | Recurring highs at a time of day | Block median above the upper limit, or above 250 mg/dL if the user's own limit is higher, on at least 50% of 7 or more days with data. Neighbouring blocks are joined only if the joined block meets this as well |
| H2 | Meal period with a large rise | Median rise above 80 mg/dL (50 in pregnancy) across at least 7 clean meals in that period |
| H3 | Bolus timing | Median rise at least 20 mg/dL smaller when bolusing at least 10 minutes before eating, with at least 8 meals in each group. Suppressed when lows within 3 hours were more frequent after early boluses, and often for the reasons in section 6.7 |
| H4 | Possible unannounced meals | Rise of at least 54 mg/dL in 60 minutes, at least 5 times, with no carbs within 60 minutes and no earlier meal still inside its absorption window. Rises out of a low do not count, because people often treat lows without logging the carbs |
| M1 | Meals seem to absorb slowly | Peak more than 2 hours after eating, or a second rise after 3 hours, in at least 50% of 7 or more clean meals |
| M2 | Early low, then late high | A low within 2 hours of a meal bolus, then above the upper limit 3–8 hours after the meal, at least 3 times |
| N1 | Insulin needs falling in pregnancy | See section 6.6. Always judged for today, whatever period is on screen |
| B1 | Loop consistently compensating | In a fasting block, delivered insulin differs from scheduled basal by at least 20%, in the same direction, on at least 60% of 7 or more eligible days |
| B2 | Overnight drift | Consistent rise or fall of at least 30 mg/dL from 00:00 to 06:00 on at least 60% of 7 or more eligible nights |
| T1 | Total daily dose has shifted | 7-day mean differs by at least 20% from the previous 28 days |
| S1 | Glucose rises with site age | Mean on day 3 onward at least 15 mg/dL above days 1–2, across at least 5 site changes |
| C1 | Effect of a profile change | At least 7 usable days on each side of the change |
| O1 | Loop running less than expected | Closed loop below 90% of the time, or at least 7 status gaps of 30 minutes or more, or a time that calls for ketone advice (section 6.5). A stopped pump is reported even when there is too little loop status to judge the uptime, and stops that follow each other within 5 minutes count as one. Time after the newest synced record does not count |
| E1 | Lows after exercise | A low within 12 hours of at least 30% of recorded exercise sessions, and at least 3 times. A low belongs only to the session just before it |
| P1 | Improvement | Time in range at least 3 percentage points higher than in the 14 days before, with at least 10 usable days in each period. Not shown when time below range, time below 54 mg/dL or the number of lows went up, or when the goals for lows are not met |

**Definitions**

- **Absorption window:** the time a meal is assumed to affect glucose. 4 hours by default, 6 hours with slow absorption, or a custom value from 3 to 10 hours. For extended carbs, it runs from the first entry to 2 hours after the last one, if that is longer.
- **Clean meal:** at least 10 g of carbs, no other carbs inside the absorption window, and at least 80% glucose coverage from 30 minutes before the meal to the end of the window. Extended carbs belonging to the same meal do not count as other carbs. Neither does anything eaten because of a low, but the curve after that is left out of rules about the size and timing of the rise.
- **Fasting block:** every earlier meal is past its absorption window, no manual bolus in the previous 4 hours, no temporary target, closed loop active, and COB is zero where the loop reports it. A block with no carb entry in the 24 hours before its end is not used, because food may simply not have been recorded.
- **Night in B2:** must also start inside the target range. From outside it, the change is mostly the loop bringing glucose back.
- **Days with illness:** left out of every rule except N1 and O1. If they fill most of the window, the rules give illness as the reason why they could not judge. While an illness has no end date, the overview says so.
- **Delivered insulin in a fasting block:** temp or scheduled basal actually delivered, plus SMBs.

Comparisons (H3, S1, C1, P1) use a bootstrap that resamples whole days, meals or site periods. Show the result only when the 95% interval excludes zero. For C1, if the interval includes zero, say "no clear difference yet". Time below range before and after is always stated, also when the difference is not clear. The days before end at the previous profile change.

### 6.3 Confidence and ranking

- **High:** the trigger is met, the pattern appears in both halves of the window, and coverage is at least 85%.
- **Medium:** the trigger is met, with coverage of at least 70%.
- **Below that:** not shown.

Four rules do not rest on a pattern in the 14-day window, so they are judged in their own way. T1 needs 85% coverage for High. S1 needs twice the minimum number of sites. C1 needs 10 usable days on each side, and is never above Medium in pregnancy. N1 is always High, because it is only shown when the insulin records are complete.

Rank safety first: N1, then lows (including M2), loop operation, highs, settings evidence, and improvements. Within a group, sort by time affected. If a low insight covers the whole block of a high insight, show them as one insight about variability. Insights beyond the first five can be opened from the overview, and lows are always included in the PDF, even when dismissed on screen. A dismissed insight stays hidden for 14 days unless it gets clearly worse: 50% more time affected, a lowest value at least 10 mg/dL deeper, or a first value below 54 mg/dL. It also returns when it gains a safety text or a pattern of highs that it did not have.

### 6.4 Insight content

Each insight contains a title, a one-sentence finding, the evidence, possible contributing factors, areas to review, confidence and limitations.

> **Lows between 02:00 and 05:00**
> You went below 3.9 mmol/L on 5 of the last 14 nights, for 35 minutes on average.
>
> **What was happening:** On 4 of the 5 nights, a manual correction was given after 22:00. The loop had already reduced basal before each low.
> **Worth reviewing with your care team:** late-evening corrections, ISF in the evening, and overnight basal.
> **Confidence:** High. 94% glucose coverage.
> [See the 5 nights]

The app may name the setting to review. It must not state a direction or an amount.

Insights about lows always state the lowest value, and on how many days glucose went below 54 mg/dL.

A check that finds nothing names the hours it could not judge, so that missing data does not look like good news.

### 6.5 Data caveats to surface

- **Possible compression low:** a low of at most 60 minutes that starts between 22:00 and 07:00, falls and recovers by at least 30 mg/dL within 20 minutes, and has at most 0.5 U of active insulin. When in doubt, do not flag it: not when active insulin is unknown, when carbs were recorded around it, or when basal was already reduced before it. Say that it can also be real. The user can exclude it, but it is never removed automatically, and the overview and the PDF state how many lows were left out.
- **Loop correcting:** if glucose was above range in a B1 block with more insulin, or below range in one with less, say that this alone could explain the difference.
- **Unknown loop mode:** AAPS uploads the mode only when it changes. The last lasting mode is used, however old. If there is none, the loop is taken to be closed, and O1, B1 and B2 say so.
- **New sensor:** say so when a low came in the first 24 hours after a sensor change.
- **Missing carb entries:** if H4 triggers, L2, H2, H3, M1, M2, B1 and B2 are never above Medium, and say why.
- **Mixed settings:** if the profile changed during the window, say so on the insights. C1, N1, O1, S1 and P1 are left out, because they do not judge the settings of the window as a whole.
- **Changes the app cannot see:** some AAPS settings may not reach Nightscout. C1 always lists what the app could not check.

**Fixed safety texts.** These are shown with the finding itself, not among the limitations, on screen and in the PDF. They are drafts, and a clinician must approve them before the app is used by others.

| Text | Shown when |
|---|---|
| Follow the plan for sick days and ketones, check the infusion site and pump, and when to get urgent help | H1 with a median above 250 mg/dL, or with 3 hours in a row above it, where a gap of more than 20 minutes in the data ends the stretch. O1 when the pump was recorded as disconnected or suspended for 2 hours or more, or when a gap that long came with glucose above 250 mg/dL |
| Contact the care team about these lows | Glucose below 54 mg/dL on at least 2 days behind an insight about lows |
| Follow the plan for sick days and ketones | In Health context, and on the overview while an illness is marked |

### 6.6 Pregnancy mode

Insulin needs often fall in the first trimester, rise strongly from around week 18, may level off near the end, and drop sharply after birth. Rules that assume a stable person give wrong answers here.

**Turning it on and off**

- Only the user turns it on. The app never infers or suggests pregnancy from data.
- The user enters a start date and, optionally, a due date and diabetes type. These stay in the browser on the phone.
- It can be ended at any time without giving a reason. The wording is neutral, with no congratulations or follow-up questions, because a pregnancy may end in loss.
- If a birth is recorded, an "after birth" phase starts. Otherwise the previous target profile returns.

**Changes to analysis**

| Area | Behaviour in pregnancy mode |
|---|---|
| Targets | Pregnancy profile from section 5 |
| Default view | Last 7 days, with 14 days available. Label 7-day figures as less certain |
| Pattern rules | Keep the 14-day window, but the pattern must also be present in the last 7 days |
| T1, total daily dose | Replaced by a weekly insulin trend. A gradual rise is shown as information, not as a problem |
| C1, profile changes | At least 5 usable days on each side. Confidence is never above Medium, and the text says that pregnancy itself may explain the difference |
| Compare | Warn when comparing with a period before pregnancy or in a much earlier stage |
| B1 and B2 | Use only days since the last profile change |

**N1: insulin needs falling**

- **Trigger:** the 3-day mean total daily dose is at least 15% below the highest 7-day mean of the previous 21 days. This threshold is a starting point and needs clinical review.
- **Data check:** require complete insulin records for those days. If records are missing, say that the trend cannot be assessed. Never treat missing uploads as a fall in insulin.
- **From week 20, or if the week is unknown:** "Your insulin use has dropped. Contact your pregnancy care team today, even if you feel well." A marked fall late in pregnancy needs prompt medical assessment.
- **Before week 20:** say that needs often fall early in pregnancy, that the risk of lows is higher, and that the care team should know.
- **Display:** pinned at the top of the overview until acknowledged. There is no notification, because the app cannot check data while it is closed. Pregnancy mode asks the user to open the app daily and says so plainly.
- **Limit:** pregnancy mode states clearly that this is not monitoring, that nothing is checked while the app is closed, and that no message does not mean that all is well.

**After birth**

- Insulin needs can fall by half or more. Show a one-time reminder to follow the care team's plan for insulin settings after birth.
- Do not use data from before birth in settings insights, T1 or C1. Start new baselines.
- Return to the previous target profile unless the user chooses another.

### 6.7 Slow absorption

Slow stomach emptying (gastroparesis), some medicines such as GLP-1 drugs, illness, and meals high in fat or protein can delay the glucose rise. Insulin may then act before the food does, giving an early low and a late high.

**How the app knows**

| Source | Applies to |
|---|---|
| User setting "My food is often absorbed slowly", with optional dates | All meals in that period |
| Extended carbs entered in AAPS | That meal |
| A "slow meal" tag added by the user in this app, stored locally | That meal |
| M1 triggered | Nothing automatically. The app shows the evidence and asks whether to use the longer window |

**Changes to analysis**

- **Longer windows.** Meal, low and fasting rules use the absorption window. A late dinner may therefore remove much of the night from B1 and B2. That is intended, since food still being absorbed looks like a wrong basal rate.
- **Meals that overlap.** With a 6-hour window, few daytime meals are clean. For the rest, show results only up to the next meal, labelled "until next meal", and do not use them in rules.
- **Late rises.** A rise inside an earlier meal's window never counts as an unannounced meal. If such rises are common, M1 describes them as possible slow absorption.
- **Separate groups.** Slow and ordinary meals are never averaged together. H2 reports time to peak and the late rise as well as peak height.
- **Loop activity.** Show COB as reported by the loop beside the glucose curve. If COB reaches zero and glucose then rises by at least 20 mg/dL more, in at least 3 meals, M1 and H2 point it out. AAPS uses a minimum assumed absorption when it cannot see absorption in the glucose data, so its COB can be wrong in these cases.

**Safety**

- Suppress H3 when slow absorption is active for the meals concerned, or when M1 or M2 has triggered. Bolusing earlier could make early lows worse.
- M2 ranks with the lows. It lists meal bolus timing, meal type and carb entry as topics for the care team, without saying which way to change them.
- M1 and M2 may say "slow absorption is one possible explanation". They must not name a diagnosis. If M2 repeats, suggest raising it with the care team.

**Combined with pregnancy.** Both can be active. Pregnancy sets the targets and slow absorption sets the windows. The user can also tag nausea or vomiting. Meals within 4 hours before such a tag are left out of meal rules, because the logged carbs may not have been absorbed.

## 7. App screens

| Screen | Contents |
|---|---|
| **Onboarding** | What the app does and does not do, unit, targets, first connection, import progress. A demo mode with synthetic data needs no account |
| **Connections** | Add, test and manage data sources, choose the main source per data type. See section 4.6 |
| **Overview** | TIR bar, data quality, top insights, typical day, time in each range, key metrics with change from the previous period |
| **Insight detail** | Finding, evidence chart, list of matching days or meals, limitations, dismiss, "not useful" feedback stored locally |
| **Day view** | Glucose, IOB, COB, basal delivered against scheduled, boluses, SMBs, carbs, events |
| **Reports** | Time in range, AGP, daily profiles, heatmap, calendar, trends, lows and highs, insulin, meals. See section 7.1 |
| **Compare** | Two periods side by side. Profile changes are offered as ready-made split points |
| **Health context** | Pregnancy mode, slow absorption, other dated periods such as illness, and tags for single meals |
| **Settings** | Unit, targets, meal periods, backup and restore, delete all data. The PDF report has its own screen under More |

- Periods are 7, 14, 30 and 90 days, or custom. The default is 14.
- Overview, Reports, Day, Compare and More are always one tap away: at the bottom on phones, at the top on wide screens. Every other screen has a link back at its top, because an app on the home screen of an iPhone has no back button. Going back returns to the same place on the page.
- There are no notifications in version 1. A weekly summary is shown the first time the app is opened each week.
- The app name, icon and browser tab title contain no health information and never mention pregnancy.
- Design for phones first, from 360 px wide, and also support computers.
- Support screen readers (TalkBack and VoiceOver), large text and dark mode, and meet WCAG 2.2 level AA. Never use colour alone to show a glucose range. In the heatmap, triangles point down for lows and up for highs. Every chart has a text summary.
- English first. Insight texts, names and explanations are kept in `src/app/text`. Headings and labels are still written in the screens, and must be moved out before the app is translated.
- The PDF is made with the browser's own print function and a print layout, so no data is sent to a server. It has one summary page (time in range, statistics, data quality, AGP), then insights and daily graphs. It states when the newest glucose value was recorded, and that changes should be discussed with the care team. Name and date of birth are optional and never stored. Before export, the user chooses whether to include pregnancy and other health context. If it is left out, the PDF still states which target ranges were used, and leaves out patterns that would reveal the context (N1, M1 and slow meals in H2). Patterns of lows are never left out for this reason; their text just does not mention the context. The PDF says how many patterns and lows the user left out, and how many less important ones are not shown. It lists the checks that could not be made, or only for some hours. When most checks could not be made, the overview and the PDF say so, instead of saying that nothing stands out. The PDF always prints in light colours.

### 7.1 Standard reports

All reports share one period selector, use the active target profile, show data coverage, and open the day view when the user taps a day.

| Report | What it shows | Milestone |
|---|---|---|
| **Time in range** | See below | 2 |
| **Ambulatory glucose profile** | See below | 2 |
| **Summary statistics** | Mean, GMI, CV, SD, GRI, time in tight range, coverage, days included | 2 |
| **Daily profiles** | One small glucose graph per day in a calendar grid, with that day's TIR | 2 |
| **Day overlay** | Up to 14 days drawn on the same 24-hour axis. Filter by weekday, weekend or chosen days | 2 |
| **Hourly heatmap** | Hour of day by date, coloured by mean glucose, to show when patterns start or stop | 2 |
| **Trends** | TIR, time below range, mean, CV and total daily dose per week, with profile changes marked | 2 |
| **Lows and highs** | Number of episodes, duration, lowest or highest value, time of day, time to recover | 3 |
| **Insulin** | Total daily dose, share of basal, manual bolus and SMB, delivered against scheduled basal by hour | 3 |
| **Meals** | Median glucose curve by meal period, peak, time to peak, 1- and 2-hour values, late rise. Based on clean meals when there are at least 3, otherwise on all meals up to the next one, and labelled so | 4 |

**Time in range**

- A stacked bar with five bands: very low, low, in range, high and very high. Each band shows percentage and average time per day, for example "72%, 17 h 17 min".
- With the pregnancy profile, the bar has four bands: below 54, 54–62, 63–140 and above 140 mg/dL.
- Goals are marked next to the bar. Whether a goal is met is shown with text or an icon as well as colour.
- Change from the previous period of equal length is shown in percentage points.
- Breakdowns by day, weekday, and time of day: night 00–06, morning 06–12, afternoon 12–18, evening 18–24. The user can change these blocks.
- A band above zero but below 1% is shown as "<1%", never as "0%" or "1%". The other bands are whole numbers that add up to their own rounded total.

**Ambulatory glucose profile**

1. Take all days in the period, 14 by default, and place readings on one 24-hour axis by local time.
2. Group them into 15-minute slots. Within a slot, give each day equal weight so a 1-minute CGM does not count more than a 5-minute one.
3. Calculate the 5th, 25th, 50th, 75th and 95th percentiles for each slot.
4. Smooth lightly for display only. Keep the unsmoothed values for calculations and tooltips.

- The chart shows the median line, the 25–75% band, the 5–95% band and the target range.
- Below 5 days of data, show daily profiles instead. From 5 to 13 days, label the chart "preliminary". Show the 5–95% band only for slots with at least 10 days of data. These limits are starting points.
- Leave a gap where a slot has too little data. Do not draw a line across it.
- Touching the chart shows the time, median and ranges. Insights can be marked on the chart at the time of day they concern.
- Two profiles can be overlaid in Compare, for example before and after a profile change. Only medians and 25–75% bands are drawn in that view.
- If targets changed during the period, draw a separate AGP for each part.

**PDF:** time-in-range bar, statistics and AGP on the first page, then patterns and daily profiles, similar to the standard AGP report that care teams know.

## 8. Architecture

### 8.1 Stack

A static progressive web app (PWA) in TypeScript, built with React and Vite. It uses IndexedDB for storage, a service worker for offline use, and a web worker for analysis. Version 1 has no backend: the web host only delivers the app's files, and passes on requests to T1Pal (section 4.2). Pick library versions at project setup.

### 8.2 Structure

```
src/analysis   Pure TypeScript, no browser APIs. Domain types, metrics, event detection, insight rules
src/data       Connectors, IndexedDB, sync, mapping to domain types
src/app        React screens, charts, print layout, service worker
```

A lint rule stops `src/analysis` from importing the other two.

Data flow: connector, schema validation, IndexedDB, immutable domain types, `src/analysis` in a web worker, UI.

`src/analysis` takes a complete input object and returns a result, with no clock, network or database access. This makes every insight reproducible in a unit test.

```ts
interface AnalysisInput {
  readonly period: Period
  readonly asOf: number                       // the time the analysis describes
  readonly offsets: readonly OffsetSegment[]  // local time, also on journeys
  readonly glucose: readonly GlucoseReading[]
  readonly boluses: readonly Bolus[]          // type: manual, smb, priming
  readonly carbs: readonly CarbEntry[]
  readonly tempBasals: readonly TempBasal[]
  readonly profiles: readonly ProfileSegment[]
  readonly loopModes: readonly LoopModeSegment[]
  readonly loopStatus: readonly LoopStatus[]
  readonly events: readonly TherapyEvent[]
  readonly tempTargets: readonly TempTarget[]
  readonly targets: readonly TargetSegment[]  // dated, so each day uses its own targets
  readonly context: readonly HealthContext[]  // pregnancy, after birth, slow absorption, illness
  readonly tags: readonly UserTag[]           // slow meal, nausea, exercise, poor sleep, ignored low
  readonly absorptionHours: number
  readonly mealStarts: MealStarts
  readonly blockStarts: BlockStarts
}

type RuleOutcome =
  | { readonly kind: 'found'; readonly insights: readonly Insight[] }
  | { readonly kind: 'noPattern' }
  | { readonly kind: 'notEnoughData'; readonly reason: DataType | 'coverage' | 'events' | 'days' }
  | { readonly kind: 'suppressed'; readonly reason: 'slowAbsorption' | 'pregnancy' }

interface Rule {
  readonly id: RuleId
  readonly category: InsightCategory
  evaluate(context: RuleContext): RuleOutcome
}
```

`RuleContext` is worked out once from the input and holds what several rules need, such as episodes, meals and delivered basal. A rule can return several insights, for example one for each time of day.

`notEnoughData` is separate from `noPattern` so the app never presents missing data as good news. `suppressed` means that a rule was left out on purpose, and the app says why.

### 8.3 Local storage

IndexedDB stores: `connections`, `syncStates`, `glucose`, `treatments`, `status`, `profiles`, `targets`, `contexts`, `tags`, `dismissals`, `preferences`, `secrets`, `keys`. Records that fail validation are skipped, counted and shown in sync status.

`glucose`, `treatments` and `status` hold one row for each connection and UTC day, with all records of that day inside. With one row for each reading, 90 days took 9 seconds to open on the development computer, because the browser charges for every row it reads. Inside a row, a record is identified by the connection and the source's own identifier, so importing it twice changes nothing.

**The browser can delete this data,** for example when storage is low, when the user clears browsing data, or after a period without use in Safari.

- Ask for persistent storage with `navigator.storage.persist()`, and recommend adding the app to the home screen. On an iPhone this should be done before the first connection, because an app on the home screen does not share its data with Safari.
- Data from Nightscout can be imported again. Connections, targets, health context, tags and dismissed insights exist only in the browser and cannot.
- Offer a backup file with that local information, protected by a password, and remind the user when it is out of date. Tokens are included only if the user chooses it.
- If the database is found empty after earlier use, explain what happened and offer restore and import.

### 8.4 Hosting

- Any static web host with HTTPS works, including the user's own server. The app's files contain no personal data.
- The repository has one compose file for hosts with their own proxy, such as Coolify, where the app answers over plain HTTP, and one for a server without a proxy.
- GitHub Pages does not support private repositories on the free plan, so it needs a paid plan, a public repository or another host.
- Use a dedicated domain or subdomain, because browser storage is shared by everything on the same address.
- Never put a Nightscout address or token in the build or the repository.
- When a new version is available, ask before reloading.

### 8.5 Performance targets

Measured on a mid-range phone:

- Overview opens from local data in under 1 second.
- Full analysis of 90 days finishes in under 5 seconds, in a web worker so the screen stays responsive.
- The database stays under 200 MB for a year of data.

## 9. Safety, privacy and regulation

### Safety rules

1. The app sends no write requests to any connected source. The only non-data request is the token exchange. An automated test enforces this.
2. No doses, setting values, or directions of change appear anywhere, including the PDF.
3. Insights about lows always rank above insights about highs.
4. The age of the latest data is always visible. The app never presents old glucose as current.
5. Onboarding and the PDF state that the app is not for treatment decisions, and that changes should be discussed with a care team.
6. If severe lows are frequent (below 54 mg/dL for more than 1% of the time), the overview and the PDF recommend contacting the care team. This is judged for the period and for its last 14 days, and the worse of the two is shown.
7. Pregnancy mode is not released until a clinician with diabetes-in-pregnancy experience has reviewed its rules and texts, including fixed advice on ketones and on when to seek urgent help.
8. Pregnancy mode asks the user to confirm that their pregnancy care team knows they use AAPS.

### Privacy

- Health data goes only from the user's own sources to the browser on the phone, or through a server that the user runs: the relay for T1Pal, or a connector server. No analytics, advertising, crash reporting, or scripts, fonts and other files from third parties.
- Use only a `readable` token, since anything stored in a browser can be read by someone with access to the unlocked phone or by malicious code in the page. Encrypt it with a non-exportable Web Crypto key, and offer the choice not to save it. This reduces the risk but does not remove it.
- Set a strict Content Security Policy: scripts only from the app itself, no inline scripts. Treat all Nightscout text, such as notes, as untrusted and never insert it as HTML.
- A shared link without a token gives access by itself, so treat its address like a token. Unlike a token, it is not encrypted in the browser.
- The token appears in the URL of the authorization request, so never log URLs or headers. The service worker must not cache Nightscout responses.
- Pregnancy data is especially sensitive. It is never written to Nightscout, logs or file names, and it can be deleted separately from other data.
- "Delete all data" removes the database, credentials, keys and cached files.
- Export happens only when the user starts it.

### Regulation: resolve before public release

Under EU MDR Rule 11, software that provides information used for diagnostic or therapeutic decisions is generally class IIa or higher. Insights that point to insulin settings may fall within this, and a disclaimer does not by itself change the classification. The classification has not been assessed for this project. Private use carries different obligations from public distribution, so get qualified advice before publishing. A web app that anyone can open may count as public distribution, so restrict access while the project is private.

### Licensing

AAPS is licensed under AGPL-3.0. Reading its code to understand data formats is fine. Copying code from it would require this project to use a compatible licence.

## 10. Testing

| Area | Approach |
|---|---|
| Metrics | Hand-calculated fixtures and property tests, for example that range percentages add up to 100 |
| Reports | AGP percentiles against hand-calculated values, mixed 1-minute and 5-minute data, sparse slots, "<1%" display, pregnancy bands, a target change inside the period |
| Insight rules | For each rule: a clear match, a near miss, too little data, and a confounded case |
| Closed-loop masking | Flat glucose with 30% extra delivered insulin must trigger B1 |
| Pregnancy | Periods crossing the start, birth or end date; gradual rise gives no warning; a real 15% fall triggers N1; the same fall caused by missing uploads does not; ending the mode restores targets |
| Slow absorption | Late peak triggers M1 but not H4; early low with late high triggers M2 and suppresses H3; a late slow dinner does not trigger B1 or B2; extended carbs stay with their meal |
| Time | Daylight saving changes, travel, midnight boundaries, 1-minute and 5-minute CGMs |
| Connections | Each connector against a mock server: success, wrong address, wrong token, too few permissions, CORS blocked. Two overlapping sources give no duplicate insulin, carbs or glucose. Removing a connection removes its credentials |
| File import | Units, date formats, time zones, broken rows, the same file twice |
| Sync | Mock server: paging, deletions, expired JWT, interruption, lower server limit, malformed documents |
| Real-data check | Compare TIR, mean and total daily dose with AAPS Statistics and Nightscout reports for the same period, and explain every difference |
| False positives | Run all rules on synthetic data with no built-in pattern. Fewer than 1 in 20 fourteen-day windows may produce an insight |
| Browser | CORS blocked, offline start, storage deleted, backup and restore, app update, no write requests, no requests to third parties |
| UI | Onboarding, overview, insight detail and PDF export end to end, in Chromium and WebKit at phone size, plus a manual check on the actual phone |

Coverage: at least 90% for `src/analysis` and 80% overall. Never commit real health data. Fixtures are synthetic or irreversibly anonymised.

## 11. Milestones

| Milestone | Scope | Done when |
|---|---|---|
| **1. Data** | Web project setup, home screen and offline support, Connections screen, connector interface, Nightscout connector with CORS check, import, sync, day view | The app opens on the actual phone, 90 days import, survive interruption, and match Nightscout for five checked days, including SMB classification |
| **2. Metrics** | All metrics, the milestone 2 reports in section 7.1, overview, data quality, demo mode, dated target profiles including pregnancy, health context, file import and main source per data type | TIR is within 1 percentage point of AAPS Statistics, or the difference is explained |
| **3. Insights** | L1–L3, H1, B1, B2, M1, M2, O1, P1, absorption windows, insight detail, lows and highs report, insulin report | Tests pass, false positive limit met, and thresholds reviewed on at least 30 days of real data |
| **4. Compare and report** | H2–H4, T1, S1, C1, meals report, compare screen, PDF, weekly summary | A real clinic report has been reviewed by a user and, if possible, a clinician |
| **5. Pregnancy mode** | N1, pregnancy rule changes, after-birth phase. Hidden in the app until this milestone is done | Pregnancy tests pass and the clinical review in section 9 is complete |
| **6. Connector server** | Server from section 4.7, with one connector at a time, starting with the one users need most | Security review passed, and the app still works without the server |
| **7. Version 1.1** | Exercise and sleep tags, exercise insights | App works fully without any tags |

**Status of version 0.1, 2026-12-27**

| Milestone | Built | Still to check or build |
|---|---|---|
| 1 | Yes | Open on the actual phone, import from a real Nightscout, compare five days |
| 2 | Yes | Compare time in range with AAPS Statistics. Try real export files |
| 3 | Yes | Review thresholds on at least 30 days of real data |
| 4 | Yes | Review of a real clinic report |
| 5 | Yes, turned off | Clinical review. Until then the mode is left out of the app |
| 6 | No | Waits for a choice of source and access from that service, see section 4.7 |
| 7 | Yes | Try with real exercise records |

Speed on a mid-range phone and use with TalkBack and VoiceOver have not been tested either.

After version 1, consider background sync and notifications through the connector server, and an optional natural-language question feature. The last one would need explicit consent for any data leaving the phone, and must explain results from `src/analysis` rather than generate its own.

## 12. Success criteria

- At least 70% of insights shown are not marked "not useful".
- A user can go from opening the app to understanding the top insight in under 60 seconds.
- Every number in an insight can be traced to visible records.
- No dose or setting recommendation appears in any output.

## 13. Risks

| Risk | Response |
|---|---|
| A user changes settings too aggressively after an insight | No amounts or directions, visible limitations, before/after comparison |
| Poor carb logging produces wrong conclusions | H4 lowers the confidence of affected insights |
| A pregnant user relies on the app to notice a problem | Clear statement that it is not monitoring, data completeness check, clinical review before release |
| Slow absorption is mistaken for wrong basal or missing carbs | Longer windows, stricter fasting blocks, H3 and H4 limits |
| AAPS or Nightscout changes its data format | Tolerant parsing, skipped-record counts, contract tests with fixtures per AAPS version |
| Loop status documents make sync slow | Shorter history, field selection, store only the fields needed |
| Some users do not have Nightscout | File import in version 1, connector server later |
| Two sources record the same dose | One main source for insulin and carbs, never merged |
| The connector server is exposed to the internet | Sign-in, fixed list of services, security review |
| Nightscout blocks the app (CORS) | Clear connection test, setup guide, same-address hosting as a fallback |
| The browser deletes local data | Persistent storage request, backup file, new import from Nightscout |
| N1 is seen late because the app is closed | Say so in pregnancy mode, daily opening, optional server after version 1 |

## 14. Open decisions

| # | Question | Assumed in this draft |
|---|---|---|
| 1 | Private use, open source or public website? | Private first. This affects section 9 most |
| 2 | Which sources are needed besides Nightscout? | File import first, then Tidepool, Dexcom or LibreLinkUp by need |
| 3 | Should the app ever suggest setting values? | No |
| 4 | Is any cloud or AI processing acceptable? | No, everything in the browser on the phone |
| 5 | Which licence? | Undecided |
| 6 | Who will do the clinical review of pregnancy mode? | Undecided. Pregnancy mode cannot be released without it |
| 7 | Where will the app be hosted? | Any static HTTPS host. Needed by the end of milestone 1 |
| 8 | Which phone and browser will be used? | Current Chrome on Android or Safari on iPhone |

## 15. Related projects

- **AAPS Statistics:** built in, with total daily dose, TIR, AGP and cycle patterns. Use it as the reference for metrics.
- **[nightscout-reporter-angular](https://github.com/zreptil/nightscout-reporter-angular)** (MIT): web-based reports. Useful for PDF layout.
- **[loop-cr-review](https://github.com/peisenh/loop-cr-review)** (AGPL-3.0): carb ratio analysis that accounts for loop activity. Relevant to H2 and B1.
- **[scout](https://github.com/jwoglom/scout)** (GPL-3.0): CGM analysis for Nightscout.
- **AAPS Autotune:** produces setting suggestions from history. This app does not repeat that function.

## 16. References

- [AAPS: Reviewing your data](https://androidaps.readthedocs.io/en/latest/Maintenance/Reviewing.html)
- [AAPS: Nightscout setup](https://androidaps.readthedocs.io/en/latest/SettingUpAaps/Nightscout.html)
- [AAPS: Autotune](https://androidaps.readthedocs.io/en/latest/AdvancedOptions/Autotune.html)
- [AAPS source: Nightscout v3 mapping](https://github.com/nightscout/AndroidAPS/tree/master/plugins/sync/src/commonMain/kotlin/app/aaps/plugins/sync/nsclientV3/extensions)
- [Nightscout API v3 tutorial](https://github.com/nightscout/cgm-remote-monitor/blob/master/lib/api3/doc/tutorial.md)
- [International consensus on time in range, 2019](https://pmc.ncbi.nlm.nih.gov/articles/PMC6973648)
- [Glucose management indicator, 2018](https://pmc.ncbi.nlm.nih.gov/articles/PMC6196826/)
- [Glycemia Risk Index](https://pmc.ncbi.nlm.nih.gov/articles/PMC10563532)
- [CGM targets in type 1 diabetes pregnancy](https://pmc.ncbi.nlm.nih.gov/articles/PMC6560014/)
- [Insulin changes during pregnancy, NDSS Australia](https://www.ndss.com.au/about-diabetes/pregnancy/type-1-diabetes/diabetes-during-pregnancy/insulin-changes/)
- [Insulin requirements across gestation](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC9633005/)
- [Delayed gastric emptying and glucose after meals](https://pmc.ncbi.nlm.nih.gov/articles/PMC6683017)
- [Closed loop with gastroparesis, case series](https://pmc.ncbi.nlm.nih.gov/articles/PMC8564229)
- [AAPS: COB calculation](https://androidaps.readthedocs.io/en/latest/DailyLifeWithAaps/CobCalculation.html)
- [AAPS: Extended carbs](https://androidaps.readthedocs.io/en/latest/DailyLifeWithAaps/ExtendedCarbs.html)
- [Nightscout settings, including CORS](https://github.com/nightscout/cgm-remote-monitor/blob/master/README.md)
- [Dexcom API overview](https://developer.dexcom.com/docs/dexcomv3/endpoint-overview)
- [Tidepool authentication](https://dev-docs.tidepool.org/docs/authentication)
- [Browser storage limits and deletion](https://developer.mozilla.org/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)
- [Support for periodic background sync](https://caniuse.com/wf-periodic-background-sync)
- [MDCG 2019-11 rev. 1, software classification](https://health.ec.europa.eu/latest-updates/update-mdcg-2019-11-rev1-qualification-and-classification-software-regulation-eu-2017745-and-2025-06-17_en)
