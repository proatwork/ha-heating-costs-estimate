# Heating cost estimate — Home Assistant add-on

![The add-on's Bills page and its projected-cost card on a Home Assistant dashboard.](images/banner.png)

Know what the current heating bill will be before it arrives.

This repository holds one Home Assistant add-on. It reads your past bills and the weather, works out how much your home costs to heat per degree-day, and projects the bill for the billing cycle you are in. The projection is republished as sensors you can put on a dashboard or use in automations.

[![Open your Home Assistant instance and show the add add-on repository dialog.](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2Fproatwork%2Fha-heating-costs-estimate)

## What it does

- **Projects the current cycle.** A central estimate, plus a mild (90th percentile) and a cold (10th percentile) variant, so you see the spread rather than one number.
- **Prices the days that already happened.** Your outdoor sensor for days it covered, Open-Meteo for the rest (the ERA5 archive, and the forecast API for the recent days the archive does not have yet), your indoor sensors and thermostats for the temperature you actually kept.
- **Prices the days to come.** A 7-day forecast, then normal weather from the last complete years for the remainder of the cycle.
- **Answers "what if I turn it down?"** Two sensors give the cost change of setting the thermostat one degree lower or higher for the days after today.
- **Checks itself.** Every day's projection is stored. When the real bill arrives, the Back-test tab compares the projections from day 7, the middle day and the last day against it.
- **Keeps the bills.** Add, edit and delete bills and price changes on the add-on's own page, import and export them as CSV, or drive them over MQTT from an automation.
- **No cloud account.** Weather comes from Open-Meteo, which needs no API key. All it is sent is your Home Assistant home location rounded to about 1 km and a date range — no entity names, no bills, no temperatures.

## How the estimate works

Each day gets a degree-day figure from the indoor temperature you kept, minus an internal-gains offset for the heat people, appliances and sun give you for free, minus the outdoor daily mean. A day whose outdoor mean is at or above the heating-off threshold counts as zero.

The cost of a period is then `base × days + k × degree-days`. The add-on fits `base` and `k` to your own bills, which is why the estimate gets better as you add them:

- **Two or more bills from real meter readings** — both numbers are fitted to your bills (`fit`).
- **One real bill** — that bill is split by the non-heating share (15% by default) into a weather-independent part and a heating part (`share`).
- **Only estimated bills** — the most recent bill of any kind is split the same way (`share_estimated`). Estimated bills never take part in the fit.
- **A fit with no sensible result**, for example when all your bills had similar weather — the share split on your most recent real bill (`share_fallback`).

The `model` attribute of the projected-cost sensor says which of the four was used.

## Requirements

- Home Assistant OS or a Supervised installation. Add-ons need the Supervisor, so Home Assistant Container and Core cannot run this.
- `aarch64` or `amd64`.
- At least one past heating bill. Nothing is estimated before you enter one.
- Optional: an MQTT broker (for example the Mosquitto add-on), an outdoor temperature sensor, indoor temperature sensors, and thermostats. The add-on works without any of them.

## Install

1. In Home Assistant, open **Settings → Add-ons → Add-on store**.
2. Open the **⋮** menu → **Repositories**, and add `https://github.com/proatwork/ha-heating-costs-estimate`. The button above does the same.
3. Find **Heating cost estimate** in the store, install it and start it.
4. Click **Open web UI**, or **Heating cost** in the sidebar.
5. On **Settings**, enter the indoor temperature you heat to. On **Bills**, add at least one past bill.

The add-on's **Configuration** tab is empty on purpose: the entity pickers need the Home Assistant API, which the add-on can only reach from its own page, so every setting lives there instead.

Amounts use your Home Assistant currency, and temperatures follow your Home Assistant unit system — with imperial units, the page and the sensors are in °F.

## Sensors

| Entity                                               | Meaning                                                       |
| ---------------------------------------------------- | ------------------------------------------------------------- |
| `sensor.heating_cost_estimate_projected`             | Projected cost of the current cycle                           |
| `sensor.heating_cost_estimate_projected_mild`        | Projection if the rest of the cycle is as mild as a mild year |
| `sensor.heating_cost_estimate_projected_cold`        | Projection if it is as cold as a cold year                    |
| `sensor.heating_cost_estimate_cost_so_far`           | Cost of the days up to today                                  |
| `sensor.heating_cost_estimate_setpoint_minus_change` | Cost change of one degree lower for the days after today      |
| `sensor.heating_cost_estimate_setpoint_plus_change`  | Cost change of one degree higher                              |
| `binary_sensor.heating_cost_estimate_over_limit`     | On while the projection is above the cost limit you set       |

With an MQTT broker the sensors form a device you can rename; without one they are published through the Home Assistant API and keep these IDs. The projected-cost sensor carries the cycle dates, the day counts, the model, the status and the last back-test error as attributes.

## Documentation

[**DOCS.md**](heating_cost_estimate/DOCS.md) is the full reference, and [CHANGELOG.md](heating_cost_estimate/CHANGELOG.md) lists what changed in each version. DOCS, and the same text appears on the add-on's **Documentation** tab: every setting, the CSV format, all sensor attributes and statuses, the MQTT commands with example payloads, what is sent to Open-Meteo, and the known limits.

Known limits in short: heat pumps are less accurate because their efficiency moves with the outdoor temperature; the setpoint schedule is the same on every day of the week; thermostat history is kept for 90 days and older days fall back to the Home Assistant recorder or your setpoint; cooling is not estimated.

## Development

The add-on is TypeScript with no runtime dependency except `mqtt`, and no frontend framework. Node 24 or newer.

```bash
cd heating_cost_estimate
npm ci
npm test            # vitest
npm run typecheck
npm run build
npm run format      # prettier
npm run check:strings   # user-visible text must live in src/ui/strings.ts
```

Layout. All paths are relative to `heating_cost_estimate/`, except the last one.

| Path                                       | What is in it                                                                                                     |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `src/core/`                                | The model: degree-days, bills, cycle, outdoor and indoor resolution, estimate, back-test. Pure functions, no I/O. |
| `src/io/`                                  | Home Assistant API, Open-Meteo, MQTT, storage, the calculation run.                                               |
| `src/shared/`                              | Types and constants the server and the page both use.                                                             |
| `src/main.ts`, `server.ts`, `scheduler.ts` | Entry point, the HTTP server behind ingress, and the daily schedule.                                              |
| `src/ui/`, `public/`                       | The add-on's web page. All its visible text lives in `src/ui/strings.ts`.                                         |
| `test/`                                    | Vitest tests, with fakes in `test/fakes/`.                                                                        |
| `config.yaml`, `Dockerfile`, `DOCS.md`     | The add-on itself: what Home Assistant reads.                                                                     |
| `scripts/`                                 | Repository checks, run from the npm scripts above.                                                                |
| `.paw/specs/` (repository root)            | The spec the tests are written from.                                                                              |

## Licence

MIT, see [LICENSE](LICENSE).

Weather data by [Open-Meteo.com](https://open-meteo.com/), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The free Open-Meteo API is for non-commercial use, which includes personal home automation.
