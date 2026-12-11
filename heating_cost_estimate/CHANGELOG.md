# Changelog

## 0.3.1

- The bill list now has an estimate for bills from before you installed the add-on. Hover over or tap an amount to see what the model would have said for that period, using only the bills that ended before it started. Your oldest bill has nothing before it, so it still shows nothing.

## 0.3.0

- An estimated bill can now hold the **actual amount**, once you know what the period really cost. The cost model then learns from that bill at the actual amount, and the back-test compares with it. The billed amount stays as it was.
- On the Bills tab, hover over or tap a bill's amount to see what the add-on estimated for that cycle and how far off it was.
- The CSV file has a fifth column, `actual_amount`. Files in the old four-column format still import.
- MQTT `add_bill` and `edit_bill` accept `actualAmount`.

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
