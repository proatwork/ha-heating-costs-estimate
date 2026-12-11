# Heating cost estimate for the current billing cycle

Status: building

## Why
A household learns the heating cost of a billing cycle only when the bill arrives. Mid-cycle, the owner wants to know what the current cycle will cost. The estimate uses past bills, the outdoor temperatures so far, a weather forecast, normal weather for the rest of the cycle, and the indoor temperature the household keeps. The add-on is public: any HA OS user can install it.

## Definitions
- **Bill**: a start date, an end date (both inclusive), an amount in the Home Assistant (HA) currency, and an **estimated** flag (yes / no). An estimated bill is one the supplier issued without a meter reading.
- **Default cycle**: a billing cycle that starts on the configured start day of a month and ends the day before the same day of the next month.
- **Current cycle**: the billing cycle that starts the day after the most recent bill (see R17). It has no bill yet.
- **Setpoint schedule**: one or more time blocks that cover 24 h without overlap, each with a setpoint. A single value (for example 21 °C) is one block from 00:00 to 24:00. The **schedule mean** is the time-weighted mean of the blocks.
- **Indoor value of a day**: the temperature the model uses as T_in for that day (R12, R13).
- **Degree-days (HDD) of a day**: 0 if T_out ≥ H; otherwise max(0, (T_in − G) − T_out). T_in is the indoor value, T_out the outdoor daily mean, G the internal-gains offset and H the heating-off threshold.
- **Day source**: each day of the current cycle is *measured* (today and earlier; today is partial), *forecast* (the next 7 days after today) or *normal* (all later days).
- **Temperatures**: the spec gives temperatures in °C. When HA uses imperial units, every temperature the user sees or enters is in °F (R38). Defaults convert: a difference of 2 °C is 3.6 °F, and 15 °C is 59 °F.

## Requirements

### Install and configuration
- **R1** The add-on must install as an HA add-on from a custom add-on repository (Settings → Add-ons → Add-on store → Repositories), and must be configured from the HA UI, with no file editing.
- **R2** The configuration must hold these values, and the user must be able to change each of them later without removing the add-on:
  - outdoor temperature sensor (optional)
  - outdoor sensor offset (default 0 °C)
  - outdoor sensor plausibility limit (default 5 °C)
  - indoor temperature sensors (optional, zero or more)
  - thermostats: climate entities (optional, zero or more)
  - setpoint schedule (required)
  - default cycle start day, 1–28 (default 1)
  - normals window in years (default 10)
  - non-heating share in percent (default 15)
  - internal-gains offset G (default 2 °C)
  - heating-off threshold H (default 15 °C)
  - cost limit for the alert (optional)
- **R3** The add-on must use the HA home location for all weather data, rounded to 2 decimals before it leaves HA, and the HA currency for all amounts.
- **R4** Weather data must come from services that the project chooses, that need no API key and no paid plan, and that cover the whole world. The user does not choose the service. The user's own sensors come before any service (R11, R12).

### Bills and price changes
- **R5** The user must be able to add, edit and delete bills from the add-on web page, and through an MQTT command when MQTT is available (R30). Each bill has the estimated flag, default no, and an optional actual amount (R44).
- **R6** When the user adds a bill on the web page, the dates must be prefilled with the current cycle as R17 defines it (override included), and the user must be able to change them.
- **R7** The add-on must reject a bill whose end is before its start, whose amount is zero or less, or whose dates overlap another bill. It must accept gaps between bills.
- **R8** The user must be able to add and delete price changes (a date and a percent) from the web page, and through an MQTT command when MQTT is available (R30).
- **R9** Before any calculation, the add-on must convert each bill to the current price: the share of the bill's days before a price change date is multiplied by (1 + percent / 100). Several price changes compound.
- **R10** Bills, price changes, the cycle end override (R17), the thermostat record (R35) and the projection history (R36) must persist across HA restarts, add-on restarts and add-on updates.
- **R33** The user must be able to import bills from a CSV file on the web page. The format is a header line `start,end,amount,estimated,actual_amount`, then one bill per line, with ISO dates (YYYY-MM-DD), `.` as the decimal separator, `estimated` as `yes` or `no`, and `actual_amount` empty or a number (R44). A file with the header `start,end,amount,estimated` and four columns per line (the format before 0.3.0) must still import, with no actual amounts. The add-on must check every row with the R7 rules, against existing bills and against the other rows. If any row fails, the add-on must import nothing and must list every failed row with its line number and reason.
- **R34** The user must be able to export all bills from the web page as a CSV file in the R33 format.
- **R44** The user must be able to enter, change and clear an actual amount on an estimated bill: what the bill's period really cost, typed in by hand once the user knows it. The billed amount stays as it was. The add-on must reject an actual amount on a bill that is not estimated (`actual_needs_estimated`) and an actual amount of zero or less.

### Temperatures
- **R11** For each past day, the outdoor daily mean must be the mean of the outdoor sensor's hourly values plus the offset. The add-on must use the daily mean from a historical weather service instead when:
  - no outdoor sensor is configured, or
  - the sensor has values for fewer than 80% of the hours of that day, or
  - the sensor's daily mean (with offset) differs from the historical service's daily mean by more than the plausibility limit. The add-on must log the date and both values.

  For today, the 80% counts against the hours passed so far, and the plausibility check compares with today's forecast value. If the sensor data for today is not usable, the add-on must use today's (high + low) / 2 from the forecast service.
- **R12** For each past day, the indoor value must come from the first of these that has data for that day:
  1. the equal-weight mean of the indoor sensors' daily means
  2. the equal-weight mean of the thermostats' daily mean target temperatures
  3. the schedule mean
- **R13** For forecast and normal days, the indoor value must be the equal-weight mean of the thermostats' current target temperatures. If no thermostat is configured or none has a target, it must be the schedule mean.
- **R14** For forecast days, the outdoor daily mean must be (daily high + daily low) / 2 from a weather forecast service.
- **R15** For normal days, the outdoor daily mean must be the mean of the same calendar day over the last N complete years (N = normals window). 29 February must use the mean of 28 February and 1 March.
- **R16** For the mild and cold estimates, the add-on must compute, for each year in the normals window, the mean outdoor temperature of the normal days. The mild shift is the 90th percentile of these year means minus their mean; the cold shift is the 10th percentile minus their mean. The mild and cold estimates add their shift to every normal day's value. Measured and forecast days stay the same as in the central estimate.
- **R35** The add-on must record the daily mean target temperature of each configured thermostat and keep it for 90 days. For days older than that, and for days before the add-on was installed, the thermostat level of R12 has no data unless HA's own recorder still has it.

### Current cycle
- **R17** The current cycle must start the day after the end of the most recent bill and end at the last day of the default cycle that contains its start. The user must be able to set a different end date (override) on the web page, and through an MQTT command when MQTT is available (R30). Adding a new bill must clear the override.
- **R18** If today is after the end of the current cycle, the estimate must use measured data for every day of the cycle and must report the status `awaiting_bill`.

### Cost model
- **R19** With no bills, all cost sensors must be unavailable, with the reason `no_bills`.
- **R20** The model uses only bills with a real amount: bills that are not estimated, and estimated bills with an actual amount (R44), at that actual amount. In R20 and R21, "estimated" means estimated without an actual amount. With one such bill, the add-on must use the share model: base per day = share × bill / bill days; cost per degree-day k = (1 − share) × bill / bill HDD. If every bill is estimated, the add-on must use the share model on the most recent bill and report the model as `share_estimated`.
- **R21** With two or more bills that are not estimated, the add-on must fit base per day and k by least squares over those bills, with bill amount = base × days + k × HDD. If the fit has no unique solution (for example, all bills have the same ratio of HDD to days), or gives base < 0 or k ≤ 0, the add-on must use the share model on the most recent bill that is not estimated and report the model as `share_fallback`.
- **R22** The cost of a day must be base + k × HDD of that day.

### Outputs
- **R23** The add-on must expose these sensors, in the HA currency, rounded to 2 decimals:
  - projected cost of the current cycle (central)
  - projected cost, mild
  - projected cost, cold
  - cost so far (measured days only)
  - change for setpoint −1 degree (indoor value 1 degree lower on forecast and normal days, in the HA unit: 1 °C, or 1 °F with imperial units), as a negative number when it saves money
  - change for setpoint +1 degree, same rule
- **R24** The central projected cost sensor must have these attributes: cycle start, cycle end, number of measured, forecast and normal days, model (`share`, `fit`, `share_fallback` or `share_estimated`), last calculation time (`last_calculated`), status (`ok`, `degraded` or `awaiting_bill`), the reason when degraded, and the last back-test error in percent (`last_bill_error_pct`, R37) once one exists.
- **R25** If a cost limit is configured, a binary sensor must be on when the central projected cost is above the limit, and off otherwise. If no limit is configured, the binary sensor must not exist.
- **R26** The add-on must recalculate at least once a day, and within 1 minute after a change to bills, price changes, the override or the configuration.

### Back-test
- **R36** Each day, the add-on must store the central projected cost of the current cycle, with the date it was made.
- **R37** When the user adds a bill whose dates overlap the cycle the stored projections belong to, the web page must show for that bill:
  - a chart of the daily projections, with the bill amount as a flat line (the actual amount when the bill has one, R44)
  - a table with the projection on day 7, on the middle day (day ⌈n / 2⌉ of an n-day cycle) and on the last day, each with its error = (projected − actual) / actual × 100, rounded to 1 decimal
  - the mark "estimated" if the bill is estimated
  - the cycle dates of the projections and the bill dates, if they differ

  The error and `last_bill_error_pct` use the actual amount when the bill has one (R44).
- **R45** On the bill list, each bill with a real amount (R20) must show, on hover, focus and tap of that amount, what the add-on makes of that period and its error against the real amount (R37 formula):
  - the last stored projection of the bill's cycle, with the date it was made, when the add-on ran during that cycle (R36);
  - otherwise the walk-forward estimate (R46), with no date, named as an estimate made after the fact.
  A bill with neither shows nothing extra.
- **R46** The walk-forward estimate of a bill is what the cost model (R20–R22) would have produced for that bill's own days and HDD, fitted only on the bills that ended before the bill started, and shown at the bill's own price level (R9). A bill with no earlier bill has none, and so has a bill whose own amount is not real (R20).

### Failures
- **R27** If the forecast service fails, the add-on must use normal values for the forecast days. If the historical service fails, it must use the last data it got. In both cases the status must be `degraded` with the reason (for example `forecast_unavailable`).
- **R28** If the historical service has never answered and a past day has no usable sensor data, the cost sensors must be unavailable with the reason `no_outdoor_data`.

### Add-on interfaces
- **R29** With MQTT available, the cost sensors and the binary sensor must appear as HA entities with unique IDs under one device named "Heating cost estimate", so the user can rename them. Without MQTT, the add-on must still publish the same sensors with the same values and attributes, so they work in dashboards and automations; they may have no device and no rename, and they must reappear within 1 minute after an HA restart.
- **R30** MQTT is optional. MQTT is available when HA has an MQTT broker that the add-on can reach. Without it, the add-on must start, must not offer MQTT commands, and must log once that MQTT commands are off.
- **R31** The web page must open from HA (sidebar or "Open web UI") and must be reachable only through the HA login.
- **R32** An MQTT command that is not valid (bad dates, overlap, amount ≤ 0, unknown command) must change nothing and must log the reason in the add-on log.

### Public release
- **R38** The add-on must follow the HA unit system: with imperial units, all temperatures in the configuration, the web page and the sensors are in °F, and the costs are the same as with the equivalent °C values.
- **R39** The web page, the log messages and the documentation must be in English. All user-visible text of the web page must come from one text resource, so a translation needs no code change.
- **R40** The add-on must run on aarch64 and amd64.
- **R41** The repository must carry the MIT licence.
- **R42** The add-on's Documentation tab must describe: install, every configuration value, the CSV format, the weather services used, what data the add-on sends to them (rounded location, dates), and the known limits (heat pumps, the 90-day thermostat record and its effect on old bills).
- **R43** Every view of the web page must show, at the bottom, the text "Weather data by Open-Meteo.com" with a link to https://open-meteo.com/. The Documentation tab must name Open-Meteo as the weather service, its licence (CC BY 4.0), and the non-commercial terms of its free API.

## Acceptance criteria

### Install and configuration
- **AC1** (R1) Given HA OS with an MQTT broker, when the user adds the add-on repository URL in the Add-on store, installs the add-on and starts it, then it runs, and the user configures it from the HA UI only.
- **AC2** (R2) Given a running add-on, when the user changes the normals window from 10 to 5 and saves, then the new value is used within 1 minute (an add-on restart is acceptable), with no reinstall.
- **AC3** (R2) Given a new install, when the user leaves outdoor sensor, indoor sensors, thermostats and cost limit empty and enters a schedule, then the add-on starts and publishes its sensors.
- **AC4** (R3) Given HA home location 44.4268, 26.1025 and currency RON, when the add-on fetches weather, then every request uses 44.43, 26.10, and the cost sensors have unit RON.
- **AC5** (R4) Given no API key anywhere in the configuration, then the add-on gets archive, forecast and normals data. The configuration has no field to choose a weather service.

### Bills and price changes
- **AC6** (R5) Given no bills, when the user adds a bill 1–30 Nov, 1,388.00 on the web page, edits the amount to 1,400.00, then deletes it, then the bill list shows it, then the new amount, then nothing. A new bill shows estimated = no.
- **AC7** (R5) Given MQTT is available, when an automation publishes the documented add-bill MQTT command with 1–30 Nov, 1,388.00, estimated yes, then the bill appears on the web page marked estimated.
- **AC8** (R6) Given default start day 1 and a last bill ending 30 Nov, when the user opens Add bill, then the dates are prefilled 1 Dec – 31 Dec.
- **AC8b** (R6, R17) Given default start day 1 and an irregular last bill ending 14 Dec, when the user opens Add bill, then the dates are prefilled 15 Dec – 31 Dec. With an override of 20 Jan, they are prefilled 15 Dec – 20 Jan.
- **AC9** (R7) Given a bill 1–30 Nov, when the user adds a bill 15–20 Nov, a bill with end 1 Dec and start 5 Dec, or a bill with amount 0, then each one is rejected with an error that names the problem, and a bill 5–31 Dec is accepted.
- **AC10** (R8, R9) Given a bill 1–30 Nov, 1,000.00 and a price change +10% from 16 Nov, then the bill used in calculations is 1,050.00.
- **AC11** (R9) Given a bill 1–30 Nov, 1,000.00 and price changes +10% from 1 Dec and +10% from 1 Jan, then the bill used in calculations is 1,210.00.
- **AC12** (R10) Given two bills, one price change, an override, 10 days of thermostat record and 10 stored projections, when HA restarts and then the add-on is updated, then all of them are still present.
- **AC55** (R44) Given a bill 1–30 Nov, when the user adds a bill 1–31 Dec, 900.00, estimated, with actual amount 1,012.50, then the bill list shows both amounts.
- **AC56** (R44) Given a bill 1–30 Nov, when the user adds a bill 1–31 Dec that is not estimated with an actual amount, then the add-on rejects it with `actual_needs_estimated`; with an actual amount of 0 on an estimated bill, with `amount_not_positive`.
- **AC57** (R33, R34, R44) Given no bills, when the user imports a CSV with the five-column header and a row with actual amount 455.25, then the bill has that actual amount; a file with the four-column header imports with no actual amounts; an export then import gives the same bills, actual amounts included.
- **AC58** (R33, R44) Given a CSV whose line 2 has actual amount "lots" and whose line 3 has an actual amount on a bill that is not estimated, then nothing is imported and both lines are listed.
- **AC42** (R33) Given no bills, when the user imports a CSV with a header and 3 valid rows, then the bill list shows the 3 bills with their estimated flags.
- **AC43** (R33) Given a bill 1–30 Nov, when the user imports a CSV whose row on line 3 overlaps it and whose row on line 4 has amount −5, then no bill is imported and the page lists "line 3: overlap" and "line 4: amount" (or equivalent reasons).
- **AC44** (R33) Given a CSV where two rows overlap each other, then nothing is imported and both lines are listed.
- **AC45** (R34) Given 3 bills, when the user exports and then imports the file into a new install, then the new install has the same 3 bills.

### Temperatures
- **AC13** (R11) Given a sensor with 24 hourly values of mean 5.0 °C, an offset of −1.2 and an archive value of 4.0 °C, then the outdoor daily mean is 3.8 °C.
- **AC14** (R11) Given a day where the sensor has 10 of 24 hourly values, then the outdoor daily mean comes from the historical service.
- **AC14b** (R11) Given today at 10:00 and a sensor with 9 hourly values today close to the forecast, then today's outdoor mean is the mean of those 9 values plus the offset. With 3 values, it comes from the forecast service.
- **AC14c** (R11) Given limit 5 °C, a day with sensor mean 20.6 °C and archive mean 2.0 °C, then the day uses 2.0 °C and the log names the date and both values. With sensor mean 6.5 °C and archive 2.0 °C, the day uses 6.5 °C.
- **AC15** (R12) Given two indoor sensors with daily means 21.0 and 20.0, then the indoor value is 20.5 °C, whatever the thermostats show.
- **AC15b** (R12, R13) Given no indoor sensors and two thermostats with daily mean targets 21.5 and 16.8, then the indoor value of that past day is 19.15 °C. With current targets 21.0 and 17.0, every forecast and normal day uses 19.0 °C.
- **AC16** (R12, R13) Given no indoor sensor, no thermostat and a schedule 06:00–22:00 at 21.5 °C and 22:00–06:00 at 19.0 °C, then the indoor value for every day is 20.67 °C.
- **AC16b** (R35) Given no indoor sensors, one thermostat and a bill whose days are 100 days old, then those days use the schedule mean, unless HA's recorder still has their targets.
- **AC17** (R14) Given a forecast day with high 3.0 °C and low −2.0 °C, then its outdoor daily mean is 0.5 °C.
- **AC18** (R15) Given N = 3 and 20 Dec means of 1.0, 2.0 and 3.0 °C in the last 3 complete years, then the normal for 20 Dec is 2.0 °C.
- **AC19** (R15) Given a normal day of 29 Feb, then its value is the mean of the 28 Feb and 1 Mar normals.
- **AC20** (R16) Given N = 10 and year means of the normal days 0, 1, …, 9 °C, then the mild shift is +3.6 °C and the cold shift is −3.6 °C (inclusive percentiles 8.1 and 0.9, mean 4.5).
- **AC20b** (definition of HDD) Given indoor value 21.0 °C, G 2 °C and H 15 °C, then a day at 15.0 °C outdoors has 0 HDD, and a day at 14.9 °C has 4.1 HDD.

### Current cycle
- **AC21** (R17) Given default start day 1, a last bill 1–30 Nov and today 8 Dec, then the cycle is 1–31 Dec with 8 measured, 7 forecast and 16 normal days.
- **AC22** (R17) Given the cycle above, when the user sets the override to 15 Jan, then the cycle end attribute is 15 Jan. When the user then adds a bill 1 Dec–15 Jan, the override is gone.
- **AC23** (R17) Given default start day 15 and a last bill ending 14 Nov, then the cycle is 15 Nov – 14 Dec.
- **AC24** (R18) Given a cycle 1–31 Dec and today 5 Jan with no new bill, then all 31 days are measured and the status is `awaiting_bill`.

### Cost model
- **AC25** (R19) Given no bills, then every cost sensor is unavailable with the reason `no_bills`.
- **AC26** (R20, R22) Given one bill 1–30 Nov, 1,388.00 with HDD 315, share 15%, and a current cycle of 31 days with HDD 559, then the projected cost is 2,308.82.
- **AC26b** (R20) Given only one bill, marked estimated, then the model is `share_estimated` and the result equals AC26 for the same numbers.
- **AC60** (R20, R44) Given only one bill 1–30 Nov, 1,000.00, marked estimated, with actual amount 1,388.00, then the model is `share` and the projected cost equals AC26 (2,308.82).
- **AC27** (R21) Given bills of 30 days / HDD 300 / 1,350.00 and 31 days / HDD 500 / 2,155.00, and a current cycle of 31 days with HDD 400, then the model is `fit` and the projected cost is 1,755.00.
- **AC27b** (R21) Given the AC27 bills plus an estimated bill of 30 days / HDD 300 / 5,000.00, then the result is still `fit` and 1,755.00.
- **AC28** (R21) Given bills of 30 days / HDD 300 / 900.00 and 30 days / HDD 600 / 2,100.00 (fit gives base −10), then the model is `share_fallback` and the result equals the share model on the 2,100.00 bill.
- **AC28b** (R21) Given bills of 30 days / HDD 300 / 1,300.00 and 30 days / HDD 300 / 1,400.00, then the model is `share_fallback`.

### Outputs
- **AC29** (R23) Given a running add-on with one bill, then the six cost sensors exist, have the HA currency as unit and show 2 decimals.
- **AC30** (R23) Given the AC26 setup, then the −1 degree change is negative, the +1 degree change is positive, and cost so far equals the sum of the measured days' costs.
- **AC31** (R16, R23) Given the AC21 cycle, then mild ≤ central ≤ cold.
- **AC32** (R24) Given the AC21 setup, then the central sensor attributes show start 1 Dec, end 31 Dec, 8 / 7 / 16 days, model `share` and status `ok`.
- **AC33** (R25) Given a limit of 2,000 and a projection of 2,308.82, then the binary sensor is on. When the limit changes to 2,500, it is off. When the limit is removed, the binary sensor is gone.
- **AC34** (R26) Given a running add-on, when the user adds a bill, then the `last_calculated` attribute changes within 1 minute. With no changes, `last_calculated` is never older than 24 h.

### Back-test
- **AC46** (R36) Given a running add-on during the cycle 1–31 Dec, then on 31 Dec the store holds one projection for each day the add-on ran, each with its date.
- **AC47** (R37) Given 31 stored projections for 1–31 Dec, with 2,400.00 on day 7, 2,300.00 on day 16 and 2,210.00 on day 31, when the user adds a bill 1–31 Dec, 2,200.00, then the page shows a chart with the projections and a flat line at 2,200.00, and a table with errors +9.1%, +4.5% and +0.5%. The central sensor's `last_bill_error_pct` is 0.5.
- **AC48** (R37) Given the AC47 projections and a bill 1 Dec – 10 Jan marked estimated, then the page shows the mark "estimated" and both date ranges.
- **AC59** (R37, R44) Given the AC47 projections and a bill 1–31 Dec, 1,800.00, estimated, with actual amount 2,200.00, then the errors are +9.1%, +4.5% and +0.5%, and `last_bill_error_pct` is 0.5.
- **AC61** (R45) Given the AC47 projections and the bill 1–31 Dec, 2,200.00, not estimated, when the user hovers over or taps its amount on the bill list, then the page shows the add-on estimate 2,210.00 of 31 Dec and +0.5%. An estimated bill without an actual amount shows nothing extra.
- **AC62** (R46) Given bills B1 1–30 Nov / HDD 300 / 1,350.00, B2 1–31 Dec / HDD 500 / 2,155.00 and B3 1–31 Jan / HDD 400 / 1,600.00, all not estimated, and share 15%, then the walk-forward estimates are: B1 none; B2 2,121.75 and −1.5% (share model on B1); B3 1,755.00 and +9.7% (fit on B1 and B2).
- **AC63** (R45) Given the AC47 projections and the bill 1–31 Dec that also has a walk-forward estimate, then the page shows the stored projection with its date, not the walk-forward estimate.
- **AC64** (R46, R9) Given the AC62 bills and a price change of +10% from 1 Feb, after all of them, then B3's walk-forward estimate is still 1,755.00 and +9.7%.

### Failures
- **AC35** (R27) Given the forecast service is unreachable, then forecast days use normal values and the status is `degraded` with the reason `forecast_unavailable`.
- **AC36** (R27) Given the historical service fails after one good fetch, then the estimate uses the cached data and the status is `degraded`.
- **AC37** (R28) Given the historical service never answered and no outdoor sensor, then the cost sensors are unavailable with the reason `no_outdoor_data`.

### Add-on interfaces
- **AC38** (R29) Given a running add-on with MQTT, then Settings → Devices shows one device "Heating cost estimate" with the cost sensors and the binary sensor. The user can rename a sensor, and after an HA restart the sensor keeps its new name and its history.
- **AC39** (R29, R30) Given no MQTT broker, when the user starts the add-on, then it runs, the log says once that MQTT commands are off, the web page works, and the six cost sensors appear in Developer tools → States with values and the R24 attributes. After an HA restart they are back within 1 minute.
- **AC39b** (R30) Given a running add-on with no MQTT broker, when the user installs and configures a broker and restarts the add-on, then MQTT commands work and the sensors appear under the "Heating cost estimate" device.
- **AC40** (R31) Given a running add-on, when the user clicks "Open web UI", then the bill page opens inside HA. When a browser that is not logged in to HA opens the page address, then it gets the HA login, not the page.
- **AC41** (R32) Given MQTT is available and a bill 1–30 Nov, when an automation publishes an add-bill command for 15–20 Nov, then the bill list is unchanged and the add-on log names the overlap.

### Public release
- **AC49** (R38) Given HA set to imperial, then the configuration shows G default 3.6 °F and H default 59 °F, and a schedule of 69.8 °F gives the same costs as 21.0 °C on a metric install with the same data. The setpoint change sensors use an indoor value 1 °F (0.56 °C) lower and higher.
- **AC50** (R39) The web page shows no text in a language other than English, and a search of the web page code finds user-visible strings only in the one text resource.
- **AC51** (R40) The add-on repository builds images for aarch64 and amd64, and the add-on installs and starts on an aarch64 HA OS and an amd64 HA OS (a VM counts).
- **AC52** (R41) The repository root has a LICENSE file with the MIT licence text.
- **AC53** (R42) The add-on's Documentation tab covers each item R42 lists, including each weather service and the data sent to it.
- **AC54** (R43) Given a running add-on, when the user opens each view of the web page (bills, settings, back-test), then the bottom of the view shows "Weather data by Open-Meteo.com", and the link opens https://open-meteo.com/. The Documentation tab names Open-Meteo, CC BY 4.0 and the non-commercial terms.

## Out of scope
- Installation through HACS as a custom integration.
- HA installations without the Supervisor (HA Container, HA Core), which cannot run add-ons.
- CPU architectures other than aarch64 and amd64.
- A custom dashboard (Lovelace) card. Users show the sensors with standard cards.
- Wall / insulation (τ) analysis from heating outages.
- Per-room setpoints, room weights, thermostat weights. Different schedules on different days of the week, or per bill.
- A user choice of weather service, and weather services that need an API key.
- Languages other than English.
- Thermostat history older than 90 days kept by the add-on, or copied into bills.
- Cooling (air conditioning) costs and cooling degree-days.
- A heat pump efficiency model. The model is fuel-agnostic; heat pumps get lower accuracy, documented as a known limit.
- Reading bills automatically from a supplier account or email.
- Gas consumption (m³ / kWh) and unit prices on bills.
- Automatic correction of the outdoor sensor bias (the user sets the offset).
- Notifications. Users build them with automations on the R25 binary sensor.

## Open questions
- None.

## Plan
A Node 24 / TypeScript HA add-on in one repository folder. Pure calculation code (`src/core`) has no I/O and takes the day, the settings and the data as inputs, so tests run it with fixed numbers. I/O code (`src/io`) talks to HA (WebSocket and REST through the Supervisor), Open-Meteo and MQTT. A small `node:http` server serves the ingress web page (plain TypeScript, no framework, inline SVG chart) and a JSON API. All settings, bills and records live in one JSON store in `/data`. The add-on Configuration tab stays empty (`options: {}`, `schema: {}`), because add-on options cannot offer entity pickers. T1 freezes every contract that crosses lanes (API shapes, error codes, MQTT topics and payloads, CSV header, scripts, tsconfigs, output paths), so the lanes never edit a shared file.

- **Files** (all under `heating_cost_estimate/` unless the path starts with `/`):
  - `/repository.yaml`: add-on repository metadata (R1).
  - `/LICENSE`: MIT text (R41).
  - `/README.md`: repository front page that GitHub shows; explains how to add the repository URL (R1).
  - `/.github/workflows/build.yaml`: multi-arch image build and push to GHCR (R40).
  - `config.yaml`: add-on manifest: `arch: [aarch64, amd64]`, `ingress: true`, panel, `homeassistant_api: true`, `services: ["mqtt:want"]`, `map: [data]`, `options: {}`, `schema: {}` (R1, R2, R29–R31, R40).
  - `Dockerfile`: `FROM ghcr.io/home-assistant/base:3.24`, `apk add nodejs npm`, `npm ci`, build, prune dev dependencies (R40).
  - `translations/en.yaml`: add-on store texts (R39).
  - `DOCS.md`: the Documentation tab (R42, R43).
  - `README.md`: the add-on store's Info tab, which HA shows from this file (R1).
  - `CHANGELOG.md`: the HA store shows it on updates (R1).
  - `package.json`, `package-lock.json`, `tsconfig.json`, `tsconfig.ui.json`, `.prettierrc`, `vitest.config.ts`: build, test, format (T1).
  - `src/shared/api.ts`: HTTP API routes and JSON shapes, error codes, MQTT topics and payloads, CSV header (contract for all lanes).
  - `src/core/types.ts`: domain types (Bill, PriceChange, Settings, Schedule, DayRecord, Estimate).
  - `src/core/dates.ts`: ISO day arithmetic; group hourly values into local days with `Intl` and the HA time zone.
  - `src/core/units.ts`: °C/°F for absolute temperatures and for differences (offset, G, limit) (R38).
  - `src/core/prices.ts`: price conversion (R9).
  - `src/core/bills.ts`: validation, add/edit/delete, a new bill clears the override (R5, R7, R17).
  - `src/core/csv.ts`: import with every failed line listed, export (R33, R34).
  - `src/core/cycle.ts`: current cycle, day sources, `awaiting_bill` (R6, R17, R18).
  - `src/core/outdoor.ts`: outdoor daily mean with sensor, service and forecast rules (R11, R14).
  - `src/core/indoor.ts`: indoor value levels and schedule mean (R12, R13).
  - `src/core/normals.ts`: normals and mild/cold shifts (R15, R16).
  - `src/core/hdd.ts`: degree-days (definition).
  - `src/core/model.ts`: share, fit, fallbacks (R19–R22).
  - `src/core/estimate.ts`: builds the six sensors, the attributes and the binary sensor; degraded and unavailable states (R23–R25, R27, R28).
  - `src/core/backtest.ts`: projection history and errors (R36, R37).
  - `src/io/store.ts`: `/data/store.json` with schema version, atomic write (temp file + rename), 90-day pruning (R10, R35).
  - `src/io/ha.ts`: Core WebSocket and REST client: `get_config`, entity list, hourly statistics with a history fallback, thermostat targets (R3, R11–R13, R35).
  - `src/io/openmeteo.ts`: archive, forecast with `past_days`, cache, rounded location (R3, R4, R14, R15, R27).
  - `src/io/mqtt.ts`: broker lookup, device discovery, commands, republish on HA `online` (R5, R8, R17, R29, R30, R32).
  - `src/io/rest-publisher.ts`: states through the REST API without MQTT, republish after an HA restart (R29).
  - `src/server.ts`: JSON API, static files, ingress-only check (accept 172.30.32.2 only) (R31).
  - `src/scheduler.ts`: daily run and recalculation within 1 minute after a change (R26).
  - `src/main.ts`: wiring and start-up.
  - `public/index.html`, `public/style.css`: page shell.
  - `src/ui/strings.ts`: every user-visible web text and every error-code message (R39, R43).
  - `src/ui/app.ts`, `src/ui/api-client.ts`: view router, API calls with relative URLs under `X-Ingress-Path`.
  - `src/ui/views/settings.ts`, `src/ui/views/bills.ts`, `src/ui/views/backtest.ts`, `src/ui/chart.ts`: the three views and the SVG chart.
  - `test/*.test.ts`: Vitest tests, one file per module.
- **Reuse:** The repository is empty, so there is no project code to reuse. The plan uses platform parts instead of new code or packages: Node 24 global `fetch` and `WebSocket`, `node:http`, `Intl.DateTimeFormat` for time zones (no date library), `ghcr.io/home-assistant/base:3.24` (Alpine 3.24, `nodejs` 24.22.3), and the `home-assistant/builder` GitHub actions. New dependencies, approved: `mqtt` (runtime); `typescript`, `@types/node`, `prettier`, `vitest` (dev).
- **Risks:**
  - *Sensors without long-term statistics.* Recorder statistics exist only for entities with `state_class: measurement`. `ha.ts` falls back to hourly means from `history/history_during_period` (also used for thermostat targets).
  - *Archive delay.* The Open-Meteo archive is about 5 days behind. The last days come from the forecast API with `past_days`; the end date of archive requests is clamped to yesterday.
  - *Sensor value with no service value for that day.* R28 calls sensor data "usable" without a service value, so the plausibility check is skipped when the service has no value for the day. TC16 pins this.
  - *Unconfirmed HA facts.* That `get_config` returns `currency`, and that `/data` is in add-on backups. T11 checks `currency` against the HA API and logs a clear error if it is missing; the final task checks both on your HA.
  - *REST states vanish on HA restart.* `rest-publisher.ts` republishes when the WebSocket reconnects (within 1 minute, R29).
  - *Units.* The store keeps °C. `units.ts` converts absolute values (H, schedule, setpoints, sensor and thermostat readings on imperial installs) with ×1.8 + 32, and differences (offset, G, plausibility limit, the ±1 step) with ×1.8 only. A units test covers both.
  - *Image key.* `config.yaml` has no `image:` key until the release task. Without it, the Supervisor builds the image locally, so the local install works before any image exists in GHCR.
  - *No git repository and no GitHub repository yet.* T21 needs both. It is `[ask first]`.
  - *Icons.* Not in the spec. The store shows a default icon without them. Add `icon.png` and `logo.png` later if you supply images.
  - *Checks I cannot fully run on your HA.* AC51 needs a second CPU architecture (CI builds both, but an install on the other one needs a VM). AC39 and AC39b need an HA without an MQTT broker; stopping your broker affects your devices. Both stay unverified unless you provide a test VM.
- **Lanes:**
  - **L1 backend:** `src/core/*`, `src/io/*`, `src/server.ts`, `src/scheduler.ts`, `src/main.ts`, `test/*`.
  - **L2 web UI:** `public/*`, `src/ui/*`.
  - **L3 packaging and docs:** `/repository.yaml`, `/LICENSE`, `/README.md`, `/.github/*`, `config.yaml`, `Dockerfile`, `translations/*`, `DOCS.md`, `README.md`, `CHANGELOG.md`.
  - Shared contracts and build config come from T1 and are read-only for all lanes.
- **Build model:** opus, high.
- **Test-first:**
  - **R21**: least squares with three fallback cases, estimated bills left out, and the one-bill share model; numbers that are almost right look right.
  - **R17**: month-end arithmetic for start days 1–28, irregular bills, the override and its reset, `awaiting_bill` after the end.
  - **R11**: three fallback conditions, partial-day rules for today, and the plausibility log.
  - Order: T1 (scaffold, `[ask first]`) comes before the test-first tasks, because the tests need the framework it adds.

## Test cases
- **TC1** (R20, R22, AC26) One-bill share model. Given one bill 1–30 Nov, 1,388.00, not estimated, with HDD 315, share 15%, when the model projects a 31-day cycle with HDD 559, then the cost is 2,308.82 and the model is `share`.
- **TC2** (R20, AC26b) All bills estimated. Given only the TC1 bill marked estimated, when the model projects the same cycle, then the model is `share_estimated` and the cost is 2,308.82.
- **TC3** (R21, AC27) Fit. Given bills 30 days / HDD 300 / 1,350.00 and 31 days / HDD 500 / 2,155.00, when the model projects 31 days with HDD 400, then the model is `fit` and the cost is 1,755.00.
- **TC4** (R21, AC27b) Estimated bill ignored. Given the TC3 bills plus an estimated bill 30 days / HDD 300 / 5,000.00, when the model projects 31 days with HDD 400, then the model is `fit` and the cost is 1,755.00.
- **TC5** (R21, AC28) Negative base. Given bills 30 days / HDD 300 / 900.00 and 30 days / HDD 600 / 2,100.00, when the model is built, then it is `share_fallback` and the projection equals the share model on the 2,100.00 bill.
- **TC6** (R21, AC28b) No unique solution. Given bills 30 days / HDD 300 / 1,300.00 and 30 days / HDD 300 / 1,400.00, when the model is built, then it is `share_fallback`.
- **TC7** (R17, AC21) Regular cycle. Given start day 1, last bill 1–30 Nov and today 8 Dec, when the current cycle is computed, then it is 1–31 Dec with 8 measured, 7 forecast and 16 normal days.
- **TC8** (R17, AC23) Start day 15. Given start day 15 and a last bill ending 14 Nov, when the current cycle is computed, then it is 15 Nov – 14 Dec.
- **TC9** (R17, R6, AC8b) Irregular bill and override. Given start day 1 and a last bill ending 14 Dec, when the current cycle is computed, then it is 15–31 Dec; with an override of 20 Jan, it is 15 Dec – 20 Jan.
- **TC10** (R17, AC22) Override reset. Given the TC7 cycle with an override of 15 Jan, when a bill 1 Dec – 15 Jan is added, then the override is gone.
- **TC11** (R18, AC24) Awaiting bill. Given a cycle 1–31 Dec and today 5 Jan, when the current cycle is computed, then all 31 days are measured and the status is `awaiting_bill`.
- **TC12** (R11, AC13) Sensor with offset. Given 24 hourly values with mean 5.0 °C, offset −1.2 and a service mean of 4.0 °C, when the outdoor daily mean is computed, then it is 3.8 °C from the sensor.
- **TC13** (R11, AC14) Too few hours. Given 10 of 24 hourly values, when the outdoor daily mean is computed, then it is the service value.
- **TC14** (R11, AC14c) Plausibility. Given limit 5 °C, sensor mean 20.6 and service mean 2.0, when the outdoor daily mean is computed, then it is 2.0 and a log entry names the date and both values; with sensor mean 6.5, it is 6.5.
- **TC15** (R11, AC14b) Today. Given today at 10:00 and 9 hourly sensor values close to the forecast, when today's mean is computed, then it is their mean plus the offset; with 3 values, it is the forecast (high + low) / 2.
- **TC16** (R11) No sensor, no service value. Given no outdoor sensor, when a past day's mean is computed, then it is the service value. Given a sensor with 24 values and no service value for that day, then it is the sensor mean plus the offset.

## Tasks
Run every command in `heating_cost_estimate/`.

- [x] **T1** (R2, R39, R40) [ask first] Scaffold: `package.json` (scripts `build`, `test`, `typecheck`, `format`, `format:check`, `check:strings`), dependencies `mqtt`, dev `typescript @types/node prettier vitest`, both tsconfigs, `vitest.config.ts`, `.prettierrc`, output paths (`dist/` for the server, `dist/ui/` and `public/` for the page). Write `src/shared/api.ts` (routes, JSON shapes, error codes, MQTT topics and payloads, CSV header) and `src/core/types.ts`. Verify: `npm ci && npm run typecheck && npm test -- --passWithNoTests`
- [x] **T2** (R20, R21, R22) [test-first] Write TC1–TC6 as tests in `test/model.test.ts` and watch them fail. Verify: `npm test -- model` fails on missing code, not on test errors.
- [x] **T3** (R6, R17, R18) [test-first] Write TC7–TC11 as tests in `test/cycle.test.ts` and watch them fail. Verify: `npm test -- cycle`
- [x] **T4** (R11) [test-first] Write TC12–TC16 as tests in `test/outdoor.test.ts` and watch them fail. Verify: `npm test -- outdoor`
- [x] **T5** (R5, R7, R8, R9, R33, R34, R38) [L1] `dates.ts`, `units.ts`, `prices.ts`, `bills.ts`, `csv.ts`, with tests for AC9, AC10, AC11, AC42–AC45, and a units test for absolute values and differences (AC49). Verify: `npm test -- dates units prices bills csv`
- [x] **T6** (R6, R17, R18) [L1] `cycle.ts`. Verify: `npm test -- cycle` (TC7–TC11 pass)
- [x] **T7** (R11, R12, R13, R14, R15, R16) [L1] `outdoor.ts`, `indoor.ts`, `normals.ts`, `hdd.ts`, with tests for AC15, AC15b, AC16, AC17, AC18, AC19, AC20, AC20b. Verify: `npm test -- outdoor indoor normals hdd` (TC12–TC16 pass)
- [x] **T8** (R19, R20, R21, R22, R23, R24, R25, R27, R28, R38) [L1] `model.ts` and `estimate.ts`, with tests for AC25, AC29–AC33, AC35–AC37 and the AC49 cost equality and ±1 °F step. Verify: `npm test -- model estimate` (TC1–TC6 pass)
- [x] **T9** (R36, R37) [L1] `backtest.ts`, with tests for AC46 and the AC47/AC48 numbers (+9.1%, +4.5%, +0.5%, `last_bill_error_pct` 0.5, estimated mark, both ranges). Verify: `npm test -- backtest`
- [x] **T10** (R10, R35) [L1] `store.ts`, with tests: reload after restart keeps every item of AC12; schema version kept; a write cut in half leaves the old file valid; targets older than 90 days pruned (AC16b). Verify: `npm test -- store`
- [x] **T11** (R3, R11, R12, R13, R35, R38) [L1] `ha.ts`, tested against a fake WebSocket server: location rounded to 44.43, 26.10 and currency RON (AC4); statistics, with history fallback for entities without statistics; yesterday's mean thermostat target recorded once a day. Verify: `npm test -- ha`
- [x] **T12** (R3, R4, R14, R15, R27) [L1] `openmeteo.ts`, tested with a fake `fetch`: rounded coordinates in every URL (AC4), no key (AC5), archive end clamped, `past_days` fill, cache reused after a failure (AC36), forecast failure reported (AC35). Verify: `npm test -- openmeteo`
- [x] **T13** (R5, R8, R17, R25, R29, R30, R32) [L1] `mqtt.ts` and `rest-publisher.ts`, tested with fakes: discovery payload with one device and unique IDs (AC38 data side); add-bill command (AC7); invalid command changes nothing and logs the reason (AC41); binary sensor removed when the limit is removed (AC33); one log line when no broker (AC39 log side); REST republish after a reconnect. Verify: `npm test -- mqtt publisher`
- [x] **T14** (R2, R5, R6, R8, R17, R26, R31, R33, R34) [L1] `server.ts`, `scheduler.ts`, `main.ts`, with route tests for AC6, AC8, AC8b, AC9, a 403 for any address other than 172.30.32.2, settings change applied (AC2), and a fake-clock scheduler test for AC34. Verify: `npm test && npm run typecheck`
- [x] **T15** (R39, R43) [L2] `public/index.html`, `public/style.css`, `src/ui/strings.ts`, `src/ui/app.ts`, `src/ui/api-client.ts`: page shell, view router, relative URLs, error-code messages, and the footer "Weather data by Open-Meteo.com" linked to https://open-meteo.com/ on every view. Verify: `npm run build && npm run check:strings`
- [x] **T16** (R2, R38) [L2] `views/settings.ts`: every R2 field, entity pickers filled from the API, schedule block editor, temperature labels in the HA unit. Verify: `npm run build && npm run check:strings`
- [x] **T17** (R5, R6, R7, R8, R17, R33, R34) [L2] `views/bills.ts`: bill list with add, edit and delete, prefilled dates, error messages, price changes, override, CSV import with the failed-line list, CSV export. Verify: `npm run build && npm run check:strings`
- [x] **T18** (R37) [L2] `views/backtest.ts`, `chart.ts`: SVG chart with the flat bill line, the table and the estimated mark. Verify: `npm run build && npm run check:strings`
- [x] **T19** (R1, R2, R29, R30, R31, R39, R40) [L3] `/repository.yaml`, `config.yaml` (no `image:` key yet), `Dockerfile`, `translations/en.yaml`. Verify: `npm run format:check`, and the config.yaml keys match the list in Files.
- [x] **T20** (R1, R41, R42, R43) [L3] `/LICENSE`, `/README.md`, `README.md`, `DOCS.md` (every R42 item, Open-Meteo, CC BY 4.0, the non-commercial terms, MQTT commands and CSV format from `api.ts`), `CHANGELOG.md`. Verify: `npm run format:check`, and each R42 and R43 item is present (AC52, AC53, AC54 doc part).
- [ ] **T21** (R40) [L3] [ask first] `/.github/workflows/build.yaml` for aarch64 and amd64 images in GHCR, and the `image:` key in `config.yaml`. Needs a git repository, a GitHub repository and a push. Verify: the workflow run on GitHub builds both images (AC51 build part).
- [x] **T22** (R39, R40) Integrate after the lanes: `npm run format:check && npm run typecheck && npm test && npm run build && npm run check:strings`, then `docker buildx build --platform linux/arm64,linux/amd64 .` (AC50; AC51 build part).
- [ ] **T23** (R1, R2, R10, R26, R29, R31, R38, R43) [ask first] Install on your HA as a local add-on and check by hand: AC1, AC2, AC3, AC6, AC8, AC8b, AC12 (HA restart and add-on update), AC34, AC38, AC40, AC47 and AC48 on the page, AC49 labels, AC54. AC39, AC39b and AC51 (second architecture) stay unverified unless you provide a test VM.

## Log
- T1: added `tsconfig.build.json` (emit) next to `tsconfig.json` (typecheck of src + test), so tests are typechecked.
- T1: unit conversion lives in `src/shared/units.ts`, not `src/core/units.ts`, so the web UI and the backend share it.
- T1: added `scripts/check-strings.mjs` (AC50 check), `.gitignore`, `.dockerignore`, `.prettierignore`. UI output goes to `dist/web/`.
- T1: bill ID = start date and price change ID = date (bills never overlap), so MQTT commands can name a bill. Two price changes on one date are rejected (`duplicate`).
- T1: with no schedule entered, the cost sensors are unavailable with the reason `not_configured` (R2 makes the schedule required; the spec names no reason for this case).
- T1: TypeScript 7.0, Vitest 5.1, Prettier 3.10, MQTT.js 5.17, @types/node 24 (matches Node 24.22 in the container).
- T2 red: `npm test -- model` → 6 failing
- T3 red: `npm test -- cycle` → 5 failing
- T4 red: `npm test -- outdoor` → 5 failing
- Frozen tests: heating_cost_estimate/test/model.test.ts, heating_cost_estimate/test/cycle.test.ts, heating_cost_estimate/test/outdoor.test.ts
- Lane L1 worktree: /Users/proatwork/htdocs/proatwork/ai-dev/ha-estimate-plugin-paw-heating-cost-estimate-L1 (branch paw/heating-cost-estimate-L1)
- Lane L2 worktree: /Users/proatwork/htdocs/proatwork/ai-dev/ha-estimate-plugin-paw-heating-cost-estimate-L2 (branch paw/heating-cost-estimate-L2)
- L3: T21 skipped by you (no GitHub repository yet), so L3 is not parallel; I build T19 and T20 in this checkout while L1 and L2 run (no shared files).
- T19: no `map: [data]` in `config.yaml`: the Supervisor always mounts `/data` for an add-on, and `map` is only for other folders. Added `init: false` because the base image brings its own init (s6-overlay).
- T19: no `translations/en.yaml`: the Configuration tab has no options, so there is nothing to translate.
- T20: `LICENSE` names "The heating-cost-estimate contributors" as copyright holder (no personal name). `repository.yaml` has no `url` until the GitHub repository exists (T21).
- L2: added UI helpers not in Files: `src/ui/dom.ts` (element builders), `forms.ts` (field errors, inputs), `format.ts` (amounts, percents), `view.ts` (view types, avoids an import cycle).
- L2: forms use `novalidate`, so browser validation text never shows (R39); the client checks only `required` and `invalid_number`, the server does the rest. Deletes ask with `confirm()`. Multi-entity pickers are a removable-row list plus an "add" dropdown of the entities not yet chosen.
- L2: smoke-tested the built UI in a browser against a mock API under an ingress-style prefix (not a project check).
- Lane L2 removed: /Users/proatwork/htdocs/proatwork/ai-dev/ha-estimate-plugin-paw-heating-cost-estimate-L2
- L1: added files not in Files: `core/math.ts` (mean, rounding, inclusive percentile), `core/validate.ts`, `core/settings.ts` (settings body checks), `io/actions.ts` (one command layer for HTTP and MQTT, each change inside one store update, so concurrent requests lose nothing), `io/calculate.ts` (one run: gather, estimate, project, publish), `io/http-status.ts`, `test/fakes/*`.
- L1: env vars `DATA_DIR` (default `/data`) and `PORT` (default 8099) for local runs and tests. Fake HA WebSocket server works at socket level (a real `ws` server would be a new dependency).
- L1: judgment calls: `no_bills` before `not_configured`; `awaiting_bill` wins over `degraded` (reason kept); a measured day with no outdoor value uses its normal (degraded) when the archive answered before, else `no_outdoor_data`; a bill with 0 HDD in the share model puts all of it in the base (k = 0); a CSV import clears the override like a new bill; an override before the cycle start is rejected (`out_of_range`); a malformed JSON body gives `required` codes; a non-boolean `estimated` gives `invalid_number`; one projection per day (the last run of the day wins).
- L1: scheduler runs on start, checks every 15 min, does the daily run when the local date changes or the last run is 23 h old, and recalculates 5 s after the last change. MQTT counts as available only when the broker accepts the connection within 15 s.
- Lane L1 removed: /Users/proatwork/htdocs/proatwork/ai-dev/ha-estimate-plugin-paw-heating-cost-estimate-L1
- Review (7 reviewers): fixed: CSV amount → Infinity; dates bounded to 1940–2100; Dockerfile `CMD` did not pass `SUPERVISOR_TOKEN` under s6 (seen in a container run; now `with-contenv`); one failed HA read aborted the run; unbounded history requests (now per bill and cycle, in parts of ≤ 31 days); forecast gaps reported as `archive_unavailable`; partial years in mild/cold; archive not refetched for newly needed years; no retry backoff for Open-Meteo; forecast fills marked a year complete; HA calls before `auth_ok`; statistics now requested in °C; one failed re-subscription skipped the others; store fsync, corrupt-file and newer-schema handling, temp-file cleanup; web page waited for HA and MQTT before listening; no timeouts on Supervisor requests; failed runs not retried and debounce without a maximum; REST republish without retry; 413 lost; Content-Type not checked; MQTT templates on unavailable; states not shown with 2 decimals; UI treated a non-JSON 200 as success; "Add block" after 24:00; four DOCS.md inaccuracies.
- Review: skipped: DST at local midnight (America/Santiago and similar; marginal effect on the 80% rule); quoted CSV cells (R33 does not require them).
- Review fix: the fixer bounded thermostat reads to 90 days; I removed that bound, because R35 and AC16b use the HA recorder for older days. Reads stay in parts of ≤ 31 days and skip days the record covers.
- T22: a multi-platform `docker buildx` build needs a `docker-container` builder; to avoid creating one, each platform was built on its own with `--load`.

- After install: the Settings label "Setpoint schedule" was unclear (your feedback). The web page now says "Indoor temperature you heat to (setpoint)", with help text on what it is, when the estimate uses it, and a night-setback example; DOCS.md matches.

- Back-test on your 12 real bills (2025-11 – 2026-11) with HA sensor data: mean error on heating bills 15.5% (outdoor + indoor sensor, H 13 °C). The outdoor sensor reads 2.0 °C above Open-Meteo, so forecast and normal days come out about 2 °C too cold (day-7 projection +8.6% on the Oct–Nov bill). Bias correction of forecast and normals: you deferred it ("Not now"); it stays out of scope.

## Verification
Commands run in `heating_cost_estimate/`: `npm run format:check` (pass), `npm run typecheck` (pass), `npm test` (191 passed), `npm run build` (pass), `npm run check:strings` (ok), `docker buildx build --platform linux/<arm64|amd64> --load .` (both pass), `docker run -e SUPERVISOR_TOKEN=… <image>` (both: "Web page listening on port 8099", token received, HA reconnect loop as expected without HA).

- AC1 (R1): not verified, needs the install on HA (T23).
- AC2 (R2): `test/server.test.ts` settings change applied, `test/scheduler.test.ts` recalculation within 1 minute: pass. On HA: T23.
- AC3 (R2): `test/estimate.test.ts` estimate with only a schedule: pass. Install with empty optional fields: T23.
- AC4 (R3): `test/ha.test.ts` (44.43, 26.10, currency RON), `test/openmeteo.test.ts` (rounded coordinates in every URL): pass.
- AC5 (R4): `test/openmeteo.test.ts` no key in any URL: pass. Settings view has no service field (UI review).
- AC6 (R5): `test/bills.test.ts`, `test/server.test.ts` add, edit, delete, estimated = no: pass.
- AC7 (R5): `test/mqtt.test.ts` add_bill with estimated yes: pass.
- AC8 (R6): `test/server.test.ts` prefill 1–31 Dec: pass.
- AC8b (R6, R17): `test/cycle.test.ts` TC9 and `test/server.test.ts` prefill with override: pass.
- AC9 (R7): `test/bills.test.ts`, `test/server.test.ts` each rejection code, 5–31 Dec accepted: pass.
- AC10 (R8, R9): `test/prices.test.ts` 1,050.00: pass.
- AC11 (R9): `test/prices.test.ts` 1,210.00: pass.
- AC12 (R10): `test/store.test.ts` reload keeps bills, price change, override, record, projections: pass. HA restart and add-on update: T23.
- AC42–AC45 (R33, R34): `test/csv.test.ts` import of 3 rows, failed lines 3 and 4 listed, rows overlapping each other, export → import round trip: pass.
- AC13, AC14, AC14b, AC14c (R11): frozen `test/outdoor.test.ts` TC12–TC15: pass.
- AC15, AC15b, AC16 (R12, R13): `test/indoor.test.ts` 20.5, 19.15 / 19.0, 20.67: pass.
- AC16b (R35): `test/store.test.ts` 90-day pruning, `test/calculate.test.ts` older days read from the HA recorder: pass.
- AC17 (R14): `test/estimate.test.ts` "AC17": pass.
- AC18, AC19, AC20 (R15, R16): `test/normals.test.ts` 2.0, 29 Feb, ±3.6: pass.
- AC20b (HDD): `test/hdd.test.ts` 0 and 4.1: pass.
- AC21–AC24 (R17, R18): frozen `test/cycle.test.ts` TC7–TC11, `test/estimate.test.ts` awaiting_bill: pass.
- AC25 (R19): `test/estimate.test.ts` no_bills: pass.
- AC26, AC26b, AC27, AC27b, AC28, AC28b (R20, R21, R22): frozen `test/model.test.ts` TC1–TC6, `test/estimate.test.ts` 2,308.82: pass.
- AC29 (R23): `test/estimate.test.ts`, `test/mqtt.test.ts` (unit, display precision 2), `test/rest-publisher.test.ts` (2100.50): pass. On HA: T23.
- AC30, AC31, AC32 (R16, R23, R24): `test/estimate.test.ts`: pass.
- AC33 (R25): `test/estimate.test.ts`, `test/mqtt.test.ts`, `test/rest-publisher.test.ts` on / off / removed: pass.
- AC34 (R26): `test/scheduler.test.ts` (fake clock: change → run within 1 minute, daily run, retry): pass.
- AC35, AC36, AC37 (R27, R28): `test/estimate.test.ts`, `test/openmeteo.test.ts`: pass.
- AC38 (R29): `test/mqtt.test.ts` one device, unique IDs: pass. Rename and history on HA: T23.
- AC39 (R29, R30): `test/mqtt.test.ts` one log line without a broker, `test/rest-publisher.test.ts` republish after restart: pass. On an HA without a broker: not verified (needs a test VM).
- AC39b (R30): not verified (needs an HA without a broker, then one with).
- AC40 (R31): `test/server.test.ts` 403 for any address but 172.30.32.2: pass. Ingress and login on HA: T23.
- AC41 (R32): `test/mqtt.test.ts` overlap logged, nothing changed: pass.
- AC46, AC47, AC48 (R36, R37): `test/backtest.test.ts` one projection per day, +9.1 / +4.5 / +0.5, 0.5, estimated mark, both ranges: pass. Page view: L2 smoke test with a mock API; on HA: T23.
- AC49 (R38): `test/units.test.ts`, `test/estimate.test.ts` (same cost at 69.8 °F, ±1 °F step): pass. Labels 3.6 °F / 59 °F: L2 smoke test; on HA: T23.
- AC50 (R39): `npm run check:strings`: ok.
- AC51 (R40): both images build and start (see above). Install on aarch64 and amd64 HA OS: not verified.
- AC52 (R41): `LICENSE` at the repository root, MIT text: looked, pass.
- AC53 (R42): `DOCS.md` has every R42 item (packaging reviewer and I checked): pass.
- AC54 (R43): footer text and link in `src/ui/strings.ts`, shown by the shell on every view (UI reviewer; L2 smoke test); `DOCS.md` names Open-Meteo, CC BY 4.0 and the non-commercial terms: pass. On HA: T23.
- AC55, AC56 (R44): `test/bills.test.ts`: pass.
- AC57, AC58 (R33, R34, R44): `test/csv.test.ts`, `test/server.test.ts` (old header imports, export adds the column): pass.
- AC59 (R37, R44): `test/backtest.test.ts`: pass. Page: actual amount line and "Actual amount" legend, checked in a browser with sample data.
- AC60 (R20, R44): `test/estimate.test.ts`: pass.
- AC61 (R45): checked in a browser with sample data at 0.3.0 (hover title and tap toggle on the amount; none on an estimated bill without an actual). No automated UI test. On HA: not verified.
- AC63 (R45): `hintFor` in `src/ui/views/bills.ts` takes the stored projection before the walk-forward estimate: read, not run (no stored projections in the preview). The test environment is `node` with no DOM, so there is no automated UI test. The 0.3.1 page was checked in a browser against the built output with 12 sample bills: every bill but the oldest carries the dotted underline, and a tap opens "Estimate from earlier bills: 1,323.14 RON (−4.8%)". On HA: not verified.
- AC62, AC64 (R46, R9): `test/backtest.test.ts`: pass. The route is in `test/server.test.ts`.
