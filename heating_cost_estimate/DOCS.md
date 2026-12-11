# Heating cost estimate

The add-on estimates the heating cost of your current billing cycle. It uses:

- your past bills (amount and dates),
- the outdoor temperature so far (your sensor, or a weather service),
- the indoor temperature you keep (indoor sensors, thermostats, or the setpoint you enter),
- a 7-day weather forecast,
- normal weather (the mean of the last years) for the days after the forecast.

## Install

1. Open **Settings → Add-ons → Add-on store**, then **⋮ → Repositories**, and add the URL of this add-on repository.
2. Install **Heating cost estimate** and start it.
3. Click **Open web UI** (or **Heating cost** in the sidebar). Open **Settings**, enter the indoor temperature you heat to (setpoint), and save.
4. Open **Bills** and add at least one past bill.

The add-on uses the home location and the currency of Home Assistant. It follows the Home Assistant unit system: with imperial units, every temperature on the web page and in the sensors is in °F.

MQTT is optional. If Home Assistant has an MQTT broker (for example the Mosquitto add-on), the sensors belong to a device named "Heating cost estimate", you can rename them, and automations can send commands (see [MQTT commands](#mqtt-commands)). Without a broker, the add-on publishes the same sensors through the Home Assistant API. They have no device, and you cannot rename them. If you install a broker later, restart the add-on.

## Configuration

Settings are on the add-on web page, not in the add-on's **Configuration** tab, which has no options: entity pickers need the Home Assistant API. Most of them are on the **Settings** tab; the cycle start day sits on the **Bills** tab, under the cycle it decides. Each one also carries a short explanation under its label on the page.

| Setting                                   | Default  | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Outdoor temperature sensor                | none     | Your outdoor sensor. The add-on falls back to the weather service for any day the sensor has values for less than 80% of the hours (for today, of the hours passed so far), and for every day when no sensor is set. Forecast and normal days always come from the weather service.                                                                                                                                                                                                                                                               |
| Outdoor sensor offset                     | 0 °C     | Added to every sensor value, to correct a sensor that reads too high or too low. Use a negative value for a sensor in the sun or against a warm wall.                                                                                                                                                                                                                                                                                                                                                                                             |
| Plausibility limit                        | 5 °C     | If the sensor's daily mean (with the offset) differs from the weather service by more than this, the add-on uses the weather service for that day and writes the date and both values to the log. Today is compared against today's forecast.                                                                                                                                                                                                                                                                                                     |
| Indoor temperature sensors                | none     | Zero or more `sensor.*` temperature entities. For today and earlier days, the mean of the daily means of the sensors that have data, each with equal weight, comes first. The days after today use your thermostats' current target instead.                                                                                                                                                                                                                                                                                                      |
| Thermostats                               | none     | Zero or more climate entities. Their daily mean target is used for a past day when the indoor sensors have no data, and their current target, when they have one, is what forecast and normal days are projected at.                                                                                                                                                                                                                                                                                                                              |
| Indoor temperature you heat to (setpoint) | required | The temperature you set on the thermostat, for example 21 °C. The estimate falls back to it for a past day when your indoor sensors and thermostats have no data, and for every forecast and normal day when no thermostat reports a current target; indoor sensors never shape the days still to come. Enter it as time blocks that cover the whole day without overlap: one block from 00:00 to 24:00 for one temperature all day, or several blocks for a lower night temperature (for example 06:00–22:00 at 21 °C and 22:00–06:00 at 19 °C). |
| Cycle start day (**Bills** tab)           | 1        | Day of the month (1–28) on which a normal billing cycle starts. The current cycle begins the day after your most recent bill, so this sets where it ends; a cycle end override replaces that. Days 29–31 are missing from some months, so 28 is the highest.                                                                                                                                                                                                                                                                                      |
| Normals window                            | 10 years | Number of past complete years that make the normal weather.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Non-heating share                         | 15 %     | Share of a bill that does not depend on the weather (hot water, cooking, standing charges). Used when there is only one bill that is not estimated, when every bill is estimated, or when the fit gives no sensible result. The estimate is then anchored on your most recent bill that is not estimated, or on your most recent bill of any kind when all of them are estimated.                                                                                                                                                                 |
| Internal-gains offset (G)                 | 2 °C     | Heat from people, appliances and sun. Heating is needed only below the indoor temperature minus G. It applies to your past bills and to the current cycle alike.                                                                                                                                                                                                                                                                                                                                                                                  |
| Heating-off threshold (H)                 | 15 °C    | At or above this outdoor daily mean, a day has no heating.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Cost limit                                | none     | When set, a binary sensor turns on while the projected cost is above it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

With imperial units, the defaults show as 3.6 °F (G), 59 °F (H) and 9 °F (plausibility limit).

## Bills, price changes and the cycle

- **Bills.** Add, edit and delete bills on the **Bills** tab. A bill has a start date, an end date (both included), an amount, and the mark **estimated** for a bill the supplier issued without a meter reading. Bills must not overlap. Gaps are allowed. Estimated bills are not used to fit the cost model.
- **Actual amount.** When you learn what an estimated bill's period really cost (for example from your own meter reading), edit the bill and enter it as the **actual amount**. The cost model then uses that bill again, at the actual amount, and the back-test compares with it. The field is only for bills marked estimated. The billed amount stays as it was, for your records.
- **Estimate of a past bill.** On the Bills tab, a dotted underline under an amount means the add-on has an estimate for that period. Hover over it, or tap it. For a cycle the add-on ran through, it shows the estimate it last made at the time, with the date. For an older bill, it shows what the model would have said for that period from the bills that ended before it, so you can see how the estimate would have done on bills from before you installed the add-on. It shows on bills that are not estimated, and on the actual amount of an estimated bill. Your oldest bill has nothing before it, so it shows nothing.
- **Current cycle.** It starts the day after the end of the most recent bill and ends on the last day of the normal cycle that contains its start. When a bill covers an irregular period, set a different **cycle end** on the Bills tab. A new bill, or a CSV import, clears it.
- **Price changes.** If the price per unit changed, add the date and the percent (for example +10). Older bills are converted to today's prices before the calculation.
- **Back-test.** The add-on stores each day's projection. When you add the bill for that cycle, the **Back-test** tab compares the projections on day 7, the middle day and the last day with the real amount.

## CSV format

Import and export bills on the **Bills** tab. The file is plain text:

```csv
start,end,amount,estimated,actual_amount
2026-10-01,2026-10-31,950.00,no,
2026-11-01,2026-11-30,1388.00,yes,1450.00
```

- The first line is exactly `start,end,amount,estimated,actual_amount`. Files exported before version 0.3.0, with the first line `start,end,amount,estimated` and four columns, still import.
- Dates are `YYYY-MM-DD`. The decimal separator is `.`. Do not use a thousands separator.
- `estimated` is `yes` or `no`.
- `actual_amount` is empty, or a number on a line whose `estimated` is `yes`.
- If any line is wrong (bad date, a date outside 1940–2100, an amount that is not a number or is 0 or less, end before start, or an overlap with another bill or another line), nothing is imported. The page lists every wrong line with its number and the reason.

## Sensors

| Entity                                               | Meaning                                                                                                                                                                                                                           |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sensor.heating_cost_estimate_projected`             | Projected cost of the current cycle. Its attributes show the cycle dates, the number of measured, forecast and normal days, the model, the last calculation time, the status, and the last back-test error.                       |
| `sensor.heating_cost_estimate_projected_mild`        | Projected cost if the rest of the cycle is as mild as a mild year (90th percentile).                                                                                                                                              |
| `sensor.heating_cost_estimate_projected_cold`        | Projected cost if the rest of the cycle is as cold as a cold year (10th percentile).                                                                                                                                              |
| `sensor.heating_cost_estimate_cost_so_far`           | Cost of the days up to today.                                                                                                                                                                                                     |
| `sensor.heating_cost_estimate_setpoint_minus_change` | Change of the projected cost if you set the thermostat 1 degree lower for the days after today (negative = saving). The degree is applied to your thermostats' current target, or to the setpoint when no thermostat reports one. |
| `sensor.heating_cost_estimate_setpoint_plus_change`  | Change if you set it 1 degree higher.                                                                                                                                                                                             |
| `binary_sensor.heating_cost_estimate_over_limit`     | On while the projected cost is above the cost limit. Exists only when a limit is set.                                                                                                                                             |

These are the default entity IDs. With MQTT, you can rename the entities, and Home Assistant can give them different IDs.

**Status.** `ok`; `degraded` when a weather service did not answer and the add-on used normal or cached values (the attribute `reason` is `forecast_unavailable` or `archive_unavailable`); `awaiting_bill` when the cycle has ended and the add-on waits for the new bill. The sensors are unavailable with the reason `no_bills` (no bill yet), `no_outdoor_data` (no outdoor data for a past day) or `not_configured` (no setpoint entered yet).

## MQTT commands

When MQTT is available, publish a JSON payload to `heating_cost_estimate/cmd/<command>`. A command that is not valid changes nothing, and the add-on log gives the reason. A bill's ID is its start date; a price change's ID is its date.

| Command               | Payload                                                                                                                           |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `add_bill`            | `{"start": "2026-12-01", "end": "2026-12-31", "amount": 1500.00, "estimated": false}`                                             |
| `edit_bill`           | `{"id": "2026-12-01", "start": "2026-12-01", "end": "2026-12-31", "amount": 1550.00, "estimated": false}`                         |
| `edit_bill` (actual)  | `{"id": "2026-12-01", "start": "2026-12-01", "end": "2026-12-31", "amount": 1550.00, "estimated": true, "actualAmount": 1610.00}` |
| `delete_bill`         | `{"id": "2026-12-01"}`                                                                                                            |
| `add_price_change`    | `{"date": "2027-01-01", "percent": 10}`                                                                                           |
| `delete_price_change` | `{"id": "2027-01-01"}`                                                                                                            |
| `set_override`        | `{"end": "2027-01-15"}`, or `{"end": null}` to clear it                                                                           |

Example automation action:

```yaml
action: mqtt.publish
data:
  topic: heating_cost_estimate/cmd/add_bill
  payload: '{"start": "2026-12-01", "end": "2026-12-31", "amount": 1500.00}'
```

## Weather services

Your own sensors come first. For the rest, the add-on uses **Open-Meteo** (<https://open-meteo.com/>). It needs no API key and covers the whole world.

- Historical weather (ERA5 archive): daily means of past days and of the last years, for the normal weather.
- Forecast: the next 7 days, and the last days that the archive does not have yet.

**Data sent to Open-Meteo:** the Home Assistant home location rounded to 2 decimals (about 1 km), and date ranges. Nothing else: no entity names, no bills, no temperatures.

**Licence and terms.** Open-Meteo data is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Daily means and normals are computed from Open-Meteo data. The free Open-Meteo API is for non-commercial use only, which includes personal home automation. See <https://open-meteo.com/en/terms>.

Weather data by [Open-Meteo.com](https://open-meteo.com/).

## Known limits

- **Heat pumps.** The model assumes the cost grows in line with degree-days. A heat pump's efficiency changes with the outdoor temperature, so estimates for heat pumps are less accurate.
- **Thermostat record.** The add-on keeps the daily mean target of each thermostat for 90 days. For older days, and for days before you installed the add-on, it uses the Home Assistant recorder if it still has the data, otherwise the setpoint you entered. Old bills therefore use the setpoint more often.
- **Accuracy needs bills.** With one bill, the add-on splits it by the non-heating share. With two or more bills that are not estimated, it fits the split to your bills, which is usually more accurate. If the fit gives no sensible result (for example, all bills had similar weather), it uses the share split on the most recent bill. The attribute `model` of the projected cost sensor shows which: `share`, `fit`, `share_fallback` or `share_estimated`.
- **One setpoint for every day.** The setpoint blocks are the same for every day of the week.
- **Cooling** is not estimated.
