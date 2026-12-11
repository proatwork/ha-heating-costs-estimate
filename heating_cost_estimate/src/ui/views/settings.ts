/** Settings view (R2, R38): every R2 field, entity pickers, schedule block editor. */
import { SETTINGS_LIMITS } from '../../shared/api.js';
import type {
  EntityOption,
  ScheduleBlock,
  Settings,
  TimeOfDay,
  UnitSystem,
} from '../../shared/api.js';
import {
  absoluteFromC,
  absoluteToC,
  differenceFromC,
  differenceToC,
  unitSymbol,
} from '../../shared/units.js';
import { api } from '../api-client.js';
import { button, h } from '../dom.js';
import {
  ErrorDisplay,
  fieldGroup,
  fieldRow,
  FormReader,
  sectionHelp,
  statusLine,
} from '../forms.js';
import { roundTo } from '../format.js';
import { STRINGS } from '../strings.js';
import type { View } from '../view.js';

const T = STRINGS.settings;

/** Decimals of a temperature shown in an input (removes float noise of °C ↔ °F). */
const TEMP_DISPLAY_DECIMALS = 2;
/** Decimals of a temperature sent to the API, so untouched values do not drift on each save. */
const TEMP_STORE_DECIMALS = 4;
const TEMP_STEP = '0.1';
const AMOUNT_STEP = '0.01';
const WHOLE_STEP = '1';
const ANY_STEP = 'any';
const DAY_START: TimeOfDay = '00:00';
const DAY_END: TimeOfDay = '24:00';
const TIME_INPUT_SIZE = 5;

type TempKind = 'absolute' | 'difference';

function tempFromC(valueC: number, kind: TempKind, unit: UnitSystem): number {
  const value = kind === 'absolute' ? absoluteFromC(valueC, unit) : differenceFromC(valueC, unit);
  return roundTo(value, TEMP_DISPLAY_DECIMALS);
}

function tempToC(value: number, kind: TempKind, unit: UnitSystem): number {
  const valueC = kind === 'absolute' ? absoluteToC(value, unit) : differenceToC(value, unit);
  return roundTo(valueC, TEMP_STORE_DECIMALS);
}

function numberInput(
  value: number | null,
  step: string,
  min?: number,
  max?: number,
): HTMLInputElement {
  return h('input', { type: 'number', step, min, max, value: value === null ? '' : String(value) });
}

/** Options for a picker: the API list plus any selected entity the API no longer lists. */
function withSelected(options: EntityOption[], selected: string[]): EntityOption[] {
  const known = new Set(options.map((option) => option.entityId));
  const missing = selected
    .filter((entityId) => !known.has(entityId))
    .map((entityId) => ({ entityId, name: entityId, unit: null }));
  return [...options, ...missing];
}

function entitySelect(options: EntityOption[], selected: string | null): HTMLSelectElement {
  const select = h('select', {}, [h('option', { value: '' }, [T.noOutdoorSensor])]);
  for (const option of withSelected(options, selected === null ? [] : [selected])) {
    select.append(
      h('option', { value: option.entityId, selected: option.entityId === selected }, [
        T.entityOption(option.name, option.entityId),
      ]),
    );
  }
  return select;
}

/**
 * Multi-select of entities: the chosen ones as removable rows, plus a dropdown that lists the
 * entities not yet chosen. Keeps a selection the API no longer lists (`withSelected`).
 */
function entityPicker(options: EntityOption[], selected: string[]) {
  const all = withSelected(options, selected);
  const label = new Map(all.map((o) => [o.entityId, T.entityOption(o.name, o.entityId)]));
  const name = (entityId: string) => label.get(entityId) ?? entityId;
  let chosen = [...new Set(selected)].filter((entityId) => label.has(entityId));

  // The rows change under the user when they add or remove; announce the new list.
  const rows = h('div', { class: 'picked', 'aria-live': 'polite' });
  const add = h('select', { 'aria-label': T.addEntity });
  // A closed <select> fires `change` on every arrow key in some browsers, which would add an
  // entity while the user is only browsing the list, so adding takes an explicit button.
  const addButton = button(T.addEntityButton, () => {
    if (add.value === '') return;
    chosen = [...chosen, add.value];
    refresh();
    add.focus();
  });

  function refresh(): void {
    rows.replaceChildren(
      ...(chosen.length === 0
        ? [h('p', { class: 'muted' }, [T.noneSelected])]
        : chosen.map((entityId) =>
            h('div', { class: 'picked-row' }, [
              h('span', {}, [name(entityId)]),
              button(
                T.removeEntity,
                () => {
                  chosen = chosen.filter((other) => other !== entityId);
                  refresh();
                  // The removed button held the focus; the add control is always free now.
                  add.focus();
                },
                { 'aria-label': T.removeEntityLabel(name(entityId)) },
              ),
            ]),
          )),
    );
    const free = all.filter((o) => !chosen.includes(o.entityId));
    add.replaceChildren(
      h('option', { value: '' }, [free.length === 0 ? T.allEntitiesPicked : T.addEntity]),
      ...free.map((o) => h('option', { value: o.entityId }, [name(o.entityId)])),
    );
    add.disabled = free.length === 0;
    addButton.disabled = free.length === 0;
    add.value = '';
  }

  if (all.length === 0) {
    return { element: [h('p', { class: 'muted' }, [T.noEntities])], checked: () => [] };
  }
  refresh();
  return {
    element: [rows, h('div', { class: 'picked-add' }, [add, addButton])],
    checked: () => [...chosen],
  };
}

interface BlockRow {
  element: HTMLElement;
  start: HTMLInputElement;
  end: HTMLInputElement;
  setpoint: HTMLInputElement;
}

function timeInput(value: TimeOfDay): HTMLInputElement {
  return h('input', {
    type: 'text',
    inputmode: 'numeric',
    placeholder: T.timePlaceholder,
    size: TIME_INPUT_SIZE,
    value,
  });
}

/** Editor of the schedule blocks: add, remove, and read them back in °C. */
function scheduleEditor(blocks: ScheduleBlock[], unit: UnitSystem) {
  const rows: BlockRow[] = [];
  const list = h('div', { class: 'blocks' });
  const symbol = unitSymbol(unit);

  function addRow(start: TimeOfDay, end: TimeOfDay, setpointC: number | null): void {
    const row: BlockRow = {
      element: h('div', { class: 'inline' }),
      start: timeInput(start),
      end: timeInput(end),
      setpoint: numberInput(
        setpointC === null ? null : tempFromC(setpointC, 'absolute', unit),
        TEMP_STEP,
      ),
    };
    row.element.append(
      fieldRow(T.blockStart, row.start),
      fieldRow(T.blockEnd, row.end),
      fieldRow(T.blockSetpoint(symbol), row.setpoint),
      button(T.removeBlock, () => {
        rows.splice(rows.indexOf(row), 1);
        row.element.remove();
      }),
    );
    rows.push(row);
    list.append(row.element);
  }

  for (const block of blocks) addRow(block.start, block.end, block.setpointC);

  const add = button(T.addBlock, () => {
    const last = rows.at(-1);
    addRow(last && last.end.value !== DAY_END ? last.end.value : DAY_START, DAY_END, null);
  });

  return {
    element: [h('p', { class: 'muted' }, [T.scheduleHelp]), list, h('div', {}, [add])],
    read(reader: FormReader): ScheduleBlock[] {
      return rows.map((row) => ({
        start: reader.text(row.start, 'schedule'),
        end: reader.text(row.end, 'schedule'),
        setpointC: tempToC(reader.requiredNumber(row.setpoint, 'schedule'), 'absolute', unit),
      }));
    },
  };
}

export const renderSettings: View = async (root, { state }) => {
  root.append(h('p', {}, [STRINGS.loading]));
  const entities = await api.getEntities();
  const { settings, unitSystem: unit, currency } = state;
  const symbol = unitSymbol(unit);
  const sensors = entities.ok ? entities.data.sensors : [];
  const climates = entities.ok ? entities.data.climates : [];
  const errors = new ErrorDisplay();
  const status = statusLine();
  const limits = SETTINGS_LIMITS;

  const outdoorSensor = entitySelect(sensors, settings.outdoorSensor);
  const temp = (valueC: number, kind: TempKind) =>
    numberInput(tempFromC(valueC, kind, unit), TEMP_STEP);
  const outdoorOffset = temp(settings.outdoorOffsetC, 'difference');
  const plausibilityLimit = temp(settings.plausibilityLimitC, 'difference');
  const indoorSensors = entityPicker(sensors, settings.indoorSensors);
  const thermostats = entityPicker(climates, settings.thermostats);
  const schedule = scheduleEditor(settings.schedule, unit);
  const normalsYears = numberInput(
    settings.normalsYears,
    WHOLE_STEP,
    limits.normalsYears.min,
    limits.normalsYears.max,
  );
  const nonHeatingShare = numberInput(
    settings.nonHeatingSharePct,
    ANY_STEP,
    limits.nonHeatingSharePct.min,
    limits.nonHeatingSharePct.max,
  );
  const gainsOffset = temp(settings.gainsOffsetC, 'difference');
  const heatingOff = temp(settings.heatingOffC, 'absolute');
  const costLimit = numberInput(settings.costLimit, AMOUNT_STEP);

  function read(reader: FormReader): Settings {
    const tempC = (input: HTMLInputElement, field: string, kind: TempKind) =>
      tempToC(reader.requiredNumber(input, field), kind, unit);
    return {
      outdoorSensor: outdoorSensor.value === '' ? null : outdoorSensor.value,
      outdoorOffsetC: tempC(outdoorOffset, 'outdoorOffsetC', 'difference'),
      plausibilityLimitC: tempC(plausibilityLimit, 'plausibilityLimitC', 'difference'),
      indoorSensors: indoorSensors.checked(),
      thermostats: thermostats.checked(),
      schedule: schedule.read(reader),
      // The start day is edited on the Bills page, under the current cycle; keep it unchanged.
      cycleStartDay: settings.cycleStartDay,
      normalsYears: reader.requiredNumber(normalsYears, 'normalsYears'),
      nonHeatingSharePct: reader.requiredNumber(nonHeatingShare, 'nonHeatingSharePct'),
      gainsOffsetC: tempC(gainsOffset, 'gainsOffsetC', 'difference'),
      heatingOffC: tempC(heatingOff, 'heatingOffC', 'absolute'),
      costLimit: reader.number(costLimit, 'costLimit', true),
    };
  }

  const save = h('button', { type: 'submit', class: 'primary' }, [T.save]);
  const form = h('form', { novalidate: true }, [
    h('section', { class: 'card' }, [
      h('h2', {}, [T.sensorsHeading]),
      sectionHelp(T.sensorsHelp),
      entities.ok ? null : h('p', { class: 'muted' }, [T.entitiesFailed]),
      fieldRow(T.outdoorSensor, outdoorSensor, errors, 'outdoorSensor', T.outdoorSensorHelp),
      fieldRow(
        T.outdoorOffset(symbol),
        outdoorOffset,
        errors,
        'outdoorOffsetC',
        T.outdoorOffsetHelp,
      ),
      fieldRow(
        T.plausibilityLimit(symbol),
        plausibilityLimit,
        errors,
        'plausibilityLimitC',
        T.plausibilityLimitHelp,
      ),
      fieldGroup(
        T.indoorSensors,
        indoorSensors.element,
        errors,
        'indoorSensors',
        T.indoorSensorsHelp,
      ),
      fieldGroup(T.thermostats, thermostats.element, errors, 'thermostats', T.thermostatsHelp),
    ]),
    h('section', { class: 'card' }, [
      fieldGroup(T.scheduleHeading, schedule.element, errors, 'schedule'),
    ]),
    h('section', { class: 'card' }, [
      h('h2', {}, [T.modelHeading]),
      sectionHelp(T.modelHelp),
      fieldRow(T.normalsYears, normalsYears, errors, 'normalsYears', T.normalsYearsHelp),
      fieldRow(
        T.nonHeatingSharePct,
        nonHeatingShare,
        errors,
        'nonHeatingSharePct',
        T.nonHeatingSharePctHelp,
      ),
      fieldRow(T.gainsOffset(symbol), gainsOffset, errors, 'gainsOffsetC', T.gainsOffsetHelp),
      fieldRow(T.heatingOff(symbol), heatingOff, errors, 'heatingOffC', T.heatingOffHelp),
      fieldRow(T.costLimit(currency), costLimit, errors, 'costLimit', T.costLimitHelp),
    ]),
    errors.general,
    status,
    h('div', { class: 'form-actions' }, [save]),
  ]);

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    status.textContent = '';
    const reader = new FormReader();
    const next = read(reader);
    if (!reader.ok) {
      errors.show(reader.errors);
      return;
    }
    save.disabled = true;
    void api.putSettings(next).then((result) => {
      save.disabled = false;
      if (!result.ok) {
        errors.show(result.errors);
        return;
      }
      errors.clear();
      status.textContent = T.saved;
    });
  });

  root.replaceChildren(form);
};
