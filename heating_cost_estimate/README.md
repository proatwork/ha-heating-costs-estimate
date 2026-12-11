# Heating cost estimate

Know what the current heating bill will be before it arrives.

The add-on reads your past bills, the indoor and outdoor temperatures in Home Assistant, a 7-day weather forecast and normal weather for the remaining days. It publishes the projected cost of the current billing cycle as sensors, with mild and cold variants, the cost so far, and what one degree on the thermostat changes.

- **No cloud account.** Weather comes from Open-Meteo, which needs no API key. All it is sent is the Home Assistant home location, rounded to about 1 km, and date ranges: no entity names, no bills, no temperatures.
- **Works with what you have.** An outdoor sensor, indoor sensors and thermostats all help, but none are required: the only setting you must fill in is the indoor temperature you heat to.
- **Sensors with or without MQTT.** With an MQTT broker the sensors form a renameable device; without one they are published through the Home Assistant API.
- **Checks itself.** The add-on stores each day's projection, so once the real bill arrives the **Back-test** tab shows how close it was.

The add-on's **Configuration** tab is empty on purpose: picking entities needs the Home Assistant API, which the add-on can only reach from its own page. After starting it, click **Open web UI** (or **Heating cost** in the sidebar), enter your setpoint on **Settings**, and add at least one past bill on **Bills**.

See the **Documentation** tab for every setting, the CSV format, the sensors it publishes, MQTT commands and known limits.

Weather data by [Open-Meteo.com](https://open-meteo.com/).
