# APS Analyzer: Project Specification

Status: draft 2, reviewed and accepted by the project owner on 2026-12-27. The clinical review of pregnancy mode (section 9) is still open. "APS Analyzer" is a working name.

## 1. Summary

APS Analyzer is a read-only Android app for people who use AndroidAPS (AAPS). It collects their glucose, insulin, carb and loop data, finds patterns that repeat, and explains each one in plain language with the evidence behind it.

AAPS already shows time in range, total daily dose and an ambulatory glucose profile (AGP). Charts alone leave the user to work out what matters. This app answers three questions:

1. **What stands out?** For example: "Lows between 02:00 and 05:00 on 5 of the last 14 nights."
2. **What was happening at the time?** Meals, corrections, loop activity, site age, temporary targets.
3. **Did my last change help?** A comparison of the periods before and after a profile change.

The app never controls a pump, never writes to AAPS or Nightscout, and never calculates a dose.

## 2. Goals and non-goals

### Goals for version 1

- Import history from Nightscout and keep it up to date.
- Calculate standard CGM metrics correctly and show when there is too little data to trust them.
- Show a short, ranked list of insights, each traceable to the exact days and events behind it.
- Compare two periods, including before and after a profile change.
- Export a PDF report for a clinic visit.
- Support pregnancy, with its own targets, rules and safety messages (section 6.6).
- Support slow food absorption, both as an ongoing condition and for single meals (section 6.7).
- Work offline after sync, with all analysis done on the phone.

### Non-goals for version 1

- Real-time alarms or glucose predictions. AAPS and the CGM app own these.
- Numeric setting recommendations, such as "change ISF to 48". See section 9.
- Remote control, treatment entry, or any other write operation.
- Accounts, a backend, or caregiver access to several people.
- Diagnosis. The app does not detect pregnancy, gastroparesis or any other condition.
- iOS.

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
| **Health Connect** | Yes, with permission | Sleep, exercise, steps, heart rate | Version 1.1, as context |
| **AAPS local broadcast** | No, only from install onward | Current glucose, IOB, COB, temp basal, loop suggestion | Later, for users without Nightscout |
| **Tidepool** | Yes | Glucose and treatments | Later, if there is demand |
| **AAPS database** | n/a | Everything | Not available to other apps |

AAPS keeps its database in private storage. Its documentation says the database is not part of the settings export and recommends Nightscout or Tidepool for long-term review. Version 1 therefore requires Nightscout.

### 4.2 Nightscout connection

- The user enters a site URL and an access token with the `readable` role. The app warns if the token has more rights than it needs, and never asks for `API_SECRET`.
- `GET /api/v2/authorization/request/{token}` returns a short-lived JWT, sent as `Authorization: Bearer`. Renew it before its `exp` time.
- HTTPS is required.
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

**Limits and scheduling**

- The server refuses requests above `API3_MAX_LIMIT` with a `400`. The default is 1000, but a site owner can lower it, so reduce the page size and retry on that error.
- Sync runs on app open, on pull to refresh, and in the background about every 6 hours.

### 4.4 AAPS data details that affect results

| Detail | Required handling |
|---|---|
| AAPS uploads SMBs as `Correction Bolus` and all other boluses as `Meal Bolus` | Classify by the `type` field, never by `eventType` alone. Otherwise every SMB looks like a manual correction |
| Percentage temp basals carry a converted absolute value in `rate` | Use `rate` in U/h and keep `percent` for display |
| Open-ended loop disabling is uploaded with a 10-year duration, with `originalDuration: 0` | Treat as open-ended, and end it at the next running mode record |
| Boluses can carry an insulin configuration (`iCfg`), including concentration | Store it. Confirm units with a non-U100 fixture before relying on totals |
| A bolus can be flagged `isBasalInsulin` | Count as basal in the basal/bolus split |
| Records carry `utcOffset` | Use it for local time of day, so travel and daylight saving changes do not shift patterns |
| Two uploaders can send the same glucose reading | Keep one source per time slot and let the user choose the preferred one |

### 4.5 Health Connect (version 1.1)

Request only the types in use. Reading data more than 30 days before the first permission grant needs `READ_HEALTH_DATA_HISTORY`, and background reads need a separate permission. Check feature availability first and keep the app fully usable if permission is denied.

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
| **Custom** | Agreed with the care team | | | |

Target profiles have start and end dates. Each day is judged by the profile active on that day. A period that crosses a change is split and never merged into one percentage.

In this document, *lower limit* and *upper limit* mean the in-range limits of the active profile. The 54 mg/dL limit is the same in all profiles.

**In pregnancy,** hide GRI, because its bands are built around 70–180 mg/dL. Also hide GMI, because pregnancy itself lowers HbA1c and the standard formula has not been confirmed for it here. Show mean glucose, and glucose 1 and 2 hours after meals. Goals for those values come from the care team, not from the app.

**Calculation rules**

- Weight each reading by the time it covers, up to a maximum of 10 minutes. CGMs report at different intervals, so counting readings gives wrong percentages when sources are mixed.
- Do not interpolate gaps longer than 15 minutes.
- Coverage is covered time ÷ total time. Mark period metrics as unreliable below 70% coverage or 14 days, but still show them.
- A low episode starts after 15 minutes below the lower limit and ends after 15 minutes at or above it.
- AGP shows the median with 25–75% and 5–95% bands by local time of day. Section 7.1 defines the calculation.
- Exclude days with less than 70% coverage from daily comparisons.

## 6. Insight engine

### 6.1 Principles

1. **Closed-loop data can hide wrong settings.** Flat overnight glucose does not prove the basal rate is right, because the loop may be adding or withholding insulin to keep it flat. Every insight about settings must compare *delivered* insulin with the *scheduled* profile, not look at glucose alone.
2. **Count days, not readings.** Neighbouring readings are strongly related, so 288 readings are not 288 independent observations.
3. **Describe context, do not claim cause.** Write "often followed a correction bolus", not "caused by".
4. **Prefer silence to noise.** Show at most five insights at once. If nothing qualifies, say so.
5. **Same input, same output.** Rules are deterministic, versioned and testable.

### 6.2 Catalogue

These thresholds are starting points chosen for this spec, not clinical standards. Keep them in one configuration file and tune them on real data in milestone 3. The default window is the last 14 days.

| ID | Insight | Trigger |
|---|---|---|
| L1 | Recurring lows at a time of day | Low episodes start in the same 3-hour block on at least 3 days |
| L2 | Lows after meals | A low from 2 hours after the meal to 1 hour past the absorption window, after at least 20% of clean meals and at least 3 times |
| L3 | High after treating a low | Above the upper limit within 2 hours of at least 30% of lows, and at least 3 times |
| H1 | Recurring highs at a time of day | Block median above the upper limit on at least 50% of days |
| H2 | Meal period with a large rise | Median rise above 80 mg/dL (50 in pregnancy) across at least 7 clean meals in that period |
| H3 | Bolus timing | Lower median peak when bolusing at least 10 minutes before eating, with at least 8 meals in each group. Often suppressed, see section 6.7 |
| H4 | Possible unannounced meals | Rise of at least 54 mg/dL in 60 minutes, at least 5 times, with no carbs within 60 minutes and no earlier meal still inside its absorption window |
| M1 | Meals seem to absorb slowly | Peak more than 2 hours after eating, or a second rise after 3 hours, in at least 50% of 7 or more clean meals |
| M2 | Early low, then late high | A low within 2 hours of a meal bolus, then above the upper limit 3–8 hours after the meal, at least 3 times |
| N1 | Insulin needs falling in pregnancy | See section 6.6 |
| B1 | Loop consistently compensating | In a fasting block, delivered insulin differs from scheduled basal by at least 20%, in the same direction, on at least 60% of 7 or more eligible days |
| B2 | Overnight drift | Consistent rise or fall of at least 30 mg/dL from 00:00 to 06:00 on at least 60% of 7 or more eligible nights |
| T1 | Total daily dose has shifted | 7-day mean differs by at least 20% from the previous 28 days |
| S1 | Glucose rises with site age | Mean on day 3 onward at least 15 mg/dL above days 1–2, across at least 5 site changes |
| C1 | Effect of a profile change | At least 7 usable days on each side of the change |
| O1 | Loop running less than expected | Closed loop below 90% of the time, or repeated status gaps |
| P1 | Improvement | A main metric improved against the previous period, with no increase in lows |

**Definitions**

- **Absorption window:** the time a meal is assumed to affect glucose. 4 hours by default, 6 hours with slow absorption, or a custom value from 3 to 10 hours. For extended carbs, it runs from the first entry to 2 hours after the last one, if that is longer.
- **Clean meal:** at least 10 g of carbs, no other carbs inside the absorption window, and at least 80% glucose coverage from 30 minutes before the meal to the end of the window. Extended carbs belonging to the same meal do not count as other carbs.
- **Fasting block:** every earlier meal is past its absorption window, no manual bolus in the previous 4 hours, no temporary target, closed loop active, and COB is zero where the loop reports it.
- **Delivered insulin in a fasting block:** temp or scheduled basal actually delivered, plus SMBs.

Comparisons (H3, S1, C1, P1) use a bootstrap that resamples whole days, meals or site periods. Show the result only when the 95% interval excludes zero. For C1, if the interval includes zero, say "no clear difference yet".

### 6.3 Confidence and ranking

- **High:** the trigger is met, the pattern appears in both halves of the window, and coverage is at least 85%.
- **Medium:** the trigger is met, with coverage of at least 70%.
- **Below that:** not shown.

Rank safety first: N1, then lows (including M2), loop operation, highs, settings evidence, and improvements. Within a group, sort by time affected. If a low and a high insight cover the same block, show them as one insight about variability. A dismissed insight stays hidden for 14 days unless it gets clearly worse.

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

### 6.5 Data caveats to surface

- **Possible compression low:** a sharp overnight fall and recovery within about 60 minutes, with little active insulin. Flag it and let the user exclude it, but do not remove it automatically.
- **Missing carb entries:** if H4 triggers, lower the confidence of meal and settings insights.
- **Mixed settings:** if the profile changed during the window, say so on affected insights.
- **Changes the app cannot see:** some AAPS settings may not reach Nightscout. C1 always lists what the app could not check.

### 6.6 Pregnancy mode

Insulin needs often fall in the first trimester, rise strongly from around week 18, may level off near the end, and drop sharply after birth. Rules that assume a stable person give wrong answers here.

**Turning it on and off**

- Only the user turns it on. The app never infers or suggests pregnancy from data.
- The user enters a start date and, optionally, a due date and diabetes type. These stay on the phone.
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
- **Display:** pinned at the top of the overview until acknowledged. A notification is offered when pregnancy mode is turned on. Its lock screen text only says "Open APS Analyzer".
- **Limit:** pregnancy mode states clearly that this is not monitoring, and that no message does not mean that all is well.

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
- **Late rises.** A rise inside an earlier meal's window is described as possible late absorption, not as an unannounced meal.
- **Separate groups.** Slow and ordinary meals are never averaged together. H2 reports time to peak and the late rise as well as peak height.
- **Loop activity.** Show COB as reported by the loop beside the glucose curve. If COB reaches zero while glucose is still rising in several meals, point it out. AAPS uses a minimum assumed absorption when it cannot see absorption in the glucose data, so its COB can be wrong in these cases.

**Safety**

- Suppress H3 when slow absorption is active for the meals concerned, or when M1 or M2 has triggered. Bolusing earlier could make early lows worse.
- M2 ranks with the lows. It lists meal bolus timing, meal type and carb entry as topics for the care team, without saying which way to change them.
- M1 and M2 may say "slow absorption is one possible explanation". They must not name a diagnosis. If M2 repeats, suggest raising it with the care team.

**Combined with pregnancy.** Both can be active. Pregnancy sets the targets and slow absorption sets the windows. The user can also tag nausea or vomiting. Meals within 4 hours before such a tag are left out of meal rules, because the logged carbs may not have been absorbed.

## 7. App screens

| Screen | Contents |
|---|---|
| **Onboarding** | What the app does and does not do, unit, targets, Nightscout connection test, import progress. A demo mode with synthetic data needs no account |
| **Overview** | TIR bar, key metrics with change from the previous period, data quality, top insights |
| **Insight detail** | Finding, evidence chart, list of matching days or meals, limitations, dismiss, "not useful" feedback stored locally |
| **Day view** | Glucose, IOB, COB, basal delivered against scheduled, boluses, SMBs, carbs, events |
| **Reports** | Time in range, AGP, daily profiles, heatmap, calendar, trends, lows and highs, insulin, meals. See section 7.1 |
| **Compare** | Two periods side by side. Profile changes are offered as ready-made split points |
| **Health context** | Pregnancy mode, slow absorption, other dated periods such as illness, and tags for single meals |
| **Settings** | Source, sync status, unit, targets, meal periods, notifications, export, delete all data |

- Periods are 7, 14, 30 and 90 days, or custom. The default is 14.
- The only notifications are an optional weekly summary and, in pregnancy mode, an optional N1 notice. Lock screen text contains no health information and never mentions pregnancy.
- Support TalkBack, large text and dark mode. Never use colour alone to show a glucose range. Every chart has a text summary.
- English first, with all text in resource files for translation.
- The PDF has one summary page (metrics, AGP, data quality), then insights and daily graphs. Name and date of birth are optional and never stored. Before export, the user chooses whether to include pregnancy and other health context. If it is left out, the PDF still states which target ranges were used.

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
| **Meals** | Median glucose curve by meal period, peak, time to peak, 1- and 2-hour values, late rise | 4 |

**Time in range**

- A stacked bar with five bands: very low, low, in range, high and very high. Each band shows percentage and average time per day, for example "72%, 17 h 17 min".
- With the pregnancy profile, the bar has four bands: below 54, 54–62, 63–140 and above 140 mg/dL.
- Goals are marked next to the bar. Whether a goal is met is shown with text or an icon as well as colour.
- Change from the previous period of equal length is shown in percentage points.
- Breakdowns by day, weekday, and time of day: night 00–06, morning 06–12, afternoon 12–18, evening 18–24. The user can change these blocks.
- Rounded percentages must add up to 100. A band that is above zero but rounds to zero is shown as "<1%", never as "0%".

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

**PDF summary page:** statistics, time-in-range bar, AGP and daily profiles, in that order, similar to the standard AGP report that care teams know.

## 8. Architecture

### 8.1 Stack

Kotlin, Jetpack Compose with Material 3, coroutines and Flow, Room, WorkManager, Hilt, and Ktor client with kotlinx.serialization. Proposed minimum is Android 12 (API 31). Confirm it against the AAPS 4 minimum, and pick library versions at project setup.

### 8.2 Modules

```
:analysis   Pure Kotlin, no Android dependencies. Domain models, metrics, event detection, insight rules
:data       Nightscout client, Room database, sync, mapping to domain models
:app        Compose UI, view models, background work, PDF export
```

Data flow: Nightscout, raw DTO, validation, Room, immutable domain models, `:analysis`, view models, UI.

`:analysis` takes a complete input object and returns a result, with no clock, network or database access. This makes every insight reproducible in a unit test.

```kotlin
data class AnalysisInput(
    val period: Period,
    val glucose: List<GlucoseReading>,
    val boluses: List<Bolus>,            // type: MANUAL, SMB, PRIMING
    val carbs: List<CarbEntry>,
    val basal: List<BasalSegment>,       // delivered and scheduled rate
    val profiles: List<ProfileSegment>,
    val loopModes: List<LoopModeSegment>,
    val events: List<TherapyEvent>,
    val targets: List<TargetSegment>,    // dated, so each day uses its own targets
    val context: List<HealthContext>,    // pregnancy, after birth, slow absorption, illness
    val mealTags: List<MealTag>,         // slow meal, nausea or vomiting
)

interface InsightRule {
    val id: String
    val version: Int
    fun evaluate(input: AnalysisInput, config: RuleConfig): RuleOutcome
}

sealed interface RuleOutcome {
    data class Found(val insight: Insight) : RuleOutcome
    data object NoPattern : RuleOutcome
    data class NotEnoughData(val reason: String) : RuleOutcome
}
```

`NotEnoughData` is separate from `NoPattern` so the app never presents missing data as good news.

### 8.3 Local storage

Tables: `glucose`, `bolus`, `carbs`, `temp_basal`, `profile_switch`, `profile_store`, `loop_mode`, `therapy_event`, `temp_target`, `loop_status`, `sync_cursor`, `insight_state`, `target_segment`, `health_context`, `meal_tag`. The last three exist only on the phone. Index by timestamp, with a unique Nightscout `identifier`. Records that fail validation are skipped, counted and shown in sync status.

### 8.4 Performance targets

Measured on a mid-range phone:

- Overview opens from local data in under 1 second.
- Full analysis of 90 days finishes in under 5 seconds, off the main thread.
- The database stays under 200 MB for a year of data.

## 9. Safety, privacy and regulation

### Safety rules

1. The app sends no write requests to Nightscout or AAPS. The only non-data request is the token exchange. An automated test enforces this.
2. No doses, setting values, or directions of change appear anywhere, including the PDF.
3. Insights about lows always rank above insights about highs.
4. The age of the latest data is always visible. The app never presents old glucose as current.
5. Onboarding and the PDF state that the app is not for treatment decisions, and that changes should be discussed with a care team.
6. If severe lows are frequent (below 54 mg/dL for more than 1% of the time), the overview recommends contacting the care team.
7. Pregnancy mode is not released until a clinician with diabetes-in-pregnancy experience has reviewed its rules and texts, including fixed advice on ketones and on when to seek urgent help.
8. Pregnancy mode asks the user to confirm that their pregnancy care team knows they use AAPS.

### Privacy

- Health data stays on the phone. No analytics, advertising or third-party crash reporting.
- Encrypt the Nightscout token with an Android Keystore key. The token appears in the URL of the authorization request, so never log URLs or headers.
- Pregnancy data is especially sensitive. It is never written to Nightscout, logs or file names, and it can be deleted separately from other data.
- Turn off Android cloud backup for the database and credentials.
- "Delete all data" removes the database, credentials and exported cache files.
- Export happens only when the user starts it, through the Android share sheet.

### Regulation: resolve before public release

Under EU MDR Rule 11, software that provides information used for diagnostic or therapeutic decisions is generally class IIa or higher. Insights that point to insulin settings may fall within this, and a disclaimer does not by itself change the classification. The classification has not been assessed for this project. Private use carries different obligations from public distribution, so get qualified advice before publishing, and check Google Play's health app requirements.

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
| Sync | Mock server: paging, deletions, expired JWT, interruption, lower server limit, malformed documents |
| Real-data check | Compare TIR, mean and total daily dose with AAPS Statistics and Nightscout reports for the same period, and explain every difference |
| False positives | Run all rules on synthetic data with no built-in pattern. Fewer than 1 in 20 fourteen-day windows may produce an insight |
| UI | Onboarding, overview, insight detail and PDF export end to end |

Coverage: at least 90% for `:analysis` and 80% overall. Never commit real health data. Fixtures are synthetic or irreversibly anonymised.

## 11. Milestones

| Milestone | Scope | Done when |
|---|---|---|
| **1. Data** | Project setup, Nightscout connection, import, sync, day view | 90 days import, survive interruption, and match Nightscout for five checked days, including SMB classification |
| **2. Metrics** | All metrics, the milestone 2 reports in section 7.1, overview, data quality, demo mode, dated target profiles including pregnancy, health context | TIR is within 1 percentage point of AAPS Statistics, or the difference is explained |
| **3. Insights** | L1–L3, H1, B1, B2, M1, M2, O1, P1, absorption windows, insight detail, lows and highs report, insulin report | Tests pass, false positive limit met, and thresholds reviewed on at least 30 days of real data |
| **4. Compare and report** | H2–H4, T1, S1, C1, meals report, compare screen, PDF, weekly summary | A real clinic report has been reviewed by a user and, if possible, a clinician |
| **5. Pregnancy mode** | N1, pregnancy rule changes, after-birth phase. Hidden in the app until this milestone is done | Pregnancy tests pass and the clinical review in section 9 is complete |
| **6. Version 1.1** | Health Connect context, exercise insights | App works fully with permission denied |

After version 1, consider the AAPS local broadcast, Tidepool import, and an optional natural-language question feature. The last one would need explicit consent for any data leaving the phone, and must explain results from `:analysis` rather than generate its own.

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
| Requiring Nightscout excludes some users | Local broadcast support after version 1 |

## 14. Open decisions

| # | Question | Assumed in this draft |
|---|---|---|
| 1 | Private use, open source or Google Play? | Private first. This affects section 9 most |
| 2 | Is Nightscout available for all target users? | Yes |
| 3 | Should the app ever suggest setting values? | No |
| 4 | Is any cloud or AI processing acceptable? | No, everything on the phone |
| 5 | Which licence? | Undecided |
| 6 | Who will do the clinical review of pregnancy mode? | Undecided. Pregnancy mode cannot be released without it |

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
- [Health Connect: read data](https://developer.android.com/guide/health-and-fitness/health-connect/develop/read-data)
- [MDCG 2019-11 rev. 1, software classification](https://health.ec.europa.eu/latest-updates/update-mdcg-2019-11-rev1-qualification-and-classification-software-regulation-eu-2017745-and-2025-06-17_en)
