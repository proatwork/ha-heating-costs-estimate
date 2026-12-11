# Changelog

## 0.2.0

- Indoor sensors and thermostats are chosen from a dropdown that lists what you have not picked yet, instead of a long checkbox list. The entities you chose show as rows you can remove.
- The temperature sensor lists now hold sensors only. Fridge, freezer and comfort-range setpoints no longer appear among them. A sensor you chose before this release still works.
- Every setting has a line under it saying what it does, and each section says what it is for.
- The default cycle start day moved to the Bills page, under the current cycle it decides.
- The page follows your Home Assistant theme, and matches Home Assistant's own cards, fields and buttons.
- Dates read as "23 Dec 2026" throughout.

## 0.1.0

- First release: projected heating cost of the current billing cycle (central, mild, cold), cost so far, setpoint change sensors and a cost-limit binary sensor.
- Bills, price changes and the cycle end override on the add-on web page, with CSV import and export, and MQTT commands when MQTT is available.
- Back-test of past projections against each new bill.
