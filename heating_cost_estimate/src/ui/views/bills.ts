/**
 * Bills view: bills (R5, R6, R7), price changes (R8), cycle end override (R17),
 * CSV import and export (R33, R34).
 */
import { API, hasRealAmount, realAmount, SETTINGS_LIMITS } from '../../shared/api.js';
import type {
  BacktestView,
  Bill,
  BillEstimate,
  BillInput,
  IsoDate,
  StateResponse,
} from '../../shared/api.js';
import type { ApiResult } from '../api-client.js';
import { api } from '../api-client.js';
import { button, h } from '../dom.js';
import { ErrorDisplay, fieldRow, FormReader, statusLine } from '../forms.js';
import {
  formatAmount,
  formatDate,
  formatDateRange,
  formatErrorPct,
  formatNumber,
  formatPriceChange,
} from '../format.js';
import { STRINGS } from '../strings.js';
import type { View, ViewContext } from '../view.js';

const T = STRINGS.bills;

const AMOUNT_STEP = '0.01';
const ANY_STEP = 'any';
const WHOLE_STEP = '1';
const CSV_ACCEPT = '.csv,text/csv';

/** A message for the next render, after an action that re-renders the view (CSV import). */
let flash: string | null = null;
/** The same, for the start-day form, which re-renders the view because the cycle shifts. */
let startDayFlash = false;

function dateInput(value: IsoDate | null): HTMLInputElement {
  return h('input', { type: 'date', value: value ?? '' });
}

function card(heading: string, children: (Node | null)[]): HTMLElement {
  return h('section', { class: 'card' }, [h('h2', {}, [heading]), ...children]);
}

function headerRow(cells: { text: string; numeric?: boolean }[]): HTMLTableSectionElement {
  return h('thead', {}, [
    h(
      'tr',
      {},
      cells.map((cell) => h('th', { class: cell.numeric ? 'number' : null }, [cell.text])),
    ),
  ]);
}

/** Runs a delete after the user confirms it, then re-renders or shows the errors. */
function confirmDelete(
  question: string,
  remove: () => Promise<ApiResult<void>>,
  errors: ErrorDisplay,
  context: ViewContext,
): void {
  if (!window.confirm(question)) return;
  void remove().then((result) => {
    if (result.ok) void context.refresh();
    else errors.show(result.errors);
  });
}

/** Add or edit form of one bill. `bill` null means "add", prefilled with the current cycle. */
function billForm(
  bill: Bill | null,
  state: StateResponse,
  context: ViewContext,
  close: () => void,
): HTMLFormElement {
  const errors = new ErrorDisplay();
  const start = dateInput(bill ? bill.start : (state.prefill?.start ?? null));
  const end = dateInput(bill ? bill.end : (state.prefill?.end ?? null));
  const amount = h('input', {
    type: 'number',
    step: AMOUNT_STEP,
    value: bill ? String(bill.amount) : '',
  });
  const estimated = h('input', { type: 'checkbox', checked: bill?.estimated ?? false });
  // R44: an actual amount belongs only to an estimated bill, so the field follows the checkbox.
  const actual = h('input', {
    type: 'number',
    step: AMOUNT_STEP,
    value: bill?.actualAmount === null || bill === null ? '' : String(bill.actualAmount),
    disabled: !estimated.checked,
  });
  estimated.addEventListener('change', () => {
    actual.disabled = !estimated.checked;
    if (!estimated.checked) actual.value = '';
  });
  const save = h('button', { type: 'submit', class: 'primary' }, [T.save]);

  const form = h('form', { novalidate: true, class: 'bill-form' }, [
    h('h3', {}, [bill ? T.editHeading : T.addHeading]),
    h('div', { class: 'inline' }, [
      fieldRow(T.start, start, errors, 'start'),
      fieldRow(T.end, end, errors, 'end'),
      fieldRow(T.amount(state.currency), amount, errors, 'amount'),
    ]),
    h('label', { class: 'check' }, [estimated, T.estimated]),
    h('p', { class: 'muted' }, [T.estimatedHelp]),
    errors.slot('estimated', T.estimated),
    fieldRow(T.actualAmount(state.currency), actual, errors, 'actualAmount', T.actualHelp),
    errors.general,
    h('div', { class: 'form-actions' }, [save, button(T.cancel, close)]),
  ]);

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const reader = new FormReader();
    const input: BillInput = {
      start: reader.text(start, 'start'),
      end: reader.text(end, 'end'),
      amount: reader.requiredNumber(amount, 'amount'),
      estimated: estimated.checked,
      actualAmount: estimated.checked ? reader.number(actual, 'actualAmount', true) : null,
    };
    if (!reader.ok) {
      errors.show(reader.errors);
      return;
    }
    save.disabled = true;
    const request = bill ? api.editBill(bill.id, input) : api.addBill(input);
    void request.then((result) => {
      save.disabled = false;
      if (result.ok) void context.refresh();
      else errors.show(result.errors);
    });
  });
  return form;
}

interface Hint {
  text: string;
  toggleLabel: string;
}

/**
 * What the add-on makes of a bill's period (R45): the last projection it stored while that cycle
 * ran, else the walk-forward estimate built from the earlier bills (R46). A bill with neither
 * — the oldest one, or a bill the add-on has nothing to go on for — gets null.
 */
function hintFor(
  bill: Bill,
  view: BacktestView | undefined,
  estimate: BillEstimate | undefined,
  currency: string,
): Hint | null {
  const last = view?.projections[view.projections.length - 1];
  if (last !== undefined) {
    const real = realAmount(bill);
    return {
      text: T.estimateHint(
        formatAmount(last.value, currency),
        formatDate(last.date),
        formatErrorPct(((last.value - real) / real) * 100),
      ),
      toggleLabel: T.estimateHintToggle,
    };
  }
  if (estimate !== undefined) {
    return {
      text: T.walkForwardHint(
        formatAmount(estimate.value, currency),
        formatErrorPct(estimate.errorPct),
      ),
      toggleLabel: T.walkForwardToggle,
    };
  }
  return null;
}

/**
 * R45: on each bill with a real amount, what the add-on made of that period and its error, shown
 * on hover and on a tap. The cell that holds the real amount gets the hint: the amount of a bill
 * that is not estimated, or the actual amount of an estimated one. A failed request changes
 * nothing, so the list still shows its amounts.
 */
async function addEstimateHints(
  table: HTMLTableElement,
  bills: readonly Bill[],
  currency: string,
): Promise<void> {
  const [backtests, estimates] = await Promise.all([api.getBacktests(), api.getBillEstimates()]);
  const views = new Map<IsoDate, BacktestView>(
    backtests.ok ? backtests.data.map((view) => [view.bill.id, view]) : [],
  );
  const walkForward = new Map<IsoDate, BillEstimate>(
    estimates.ok ? estimates.data.map((estimate) => [estimate.id, estimate]) : [],
  );
  for (const bill of bills) {
    if (!hasRealAmount(bill)) continue;
    const hint = hintFor(bill, views.get(bill.id), walkForward.get(bill.id), currency);
    if (hint === null) continue;
    const cell = table.querySelector<HTMLTableCellElement>(`td[data-bill="${bill.id}"]`);
    if (cell === null) continue;
    const detail = h('div', { class: 'estimate-hint muted', hidden: true }, [hint.text]); // strings-ok
    const toggle = h(
      'button',
      {
        type: 'button',
        class: 'estimate-toggle',
        title: hint.text,
        'aria-label': `${cell.textContent ?? ''} – ${hint.toggleLabel}`,
        'aria-expanded': 'false',
      },
      [cell.textContent ?? ''],
    );
    // R45: focus opens the hint, a tap pins it open so it survives the focus a tap also gives.
    let pinned = false;
    const show = (shown: boolean): void => {
      detail.hidden = !shown;
      toggle.setAttribute('aria-expanded', String(shown));
    };
    toggle.addEventListener('focus', () => show(true));
    toggle.addEventListener('blur', () => {
      pinned = false;
      show(false);
    });
    toggle.addEventListener('click', () => {
      pinned = !pinned;
      show(pinned);
    });
    cell.replaceChildren(toggle, detail);
  }
}

function billsCard(context: ViewContext): HTMLElement {
  const { state } = context;
  const errors = new ErrorDisplay();
  const formSlot = h('div');
  const closeForm = () => formSlot.replaceChildren();
  const openForm = (bill: Bill | null) => {
    formSlot.replaceChildren(billForm(bill, state, context, closeForm));
    formSlot.querySelector('input')?.focus();
  };

  const bills = [...state.bills].sort((a, b) => b.start.localeCompare(a.start));
  const list =
    bills.length === 0
      ? h('p', { class: 'muted' }, [T.empty])
      : h('table', {}, [
          headerRow([
            { text: T.start },
            { text: T.end },
            { text: T.amount(state.currency), numeric: true },
            { text: T.estimated },
            { text: T.actual(state.currency), numeric: true },
            { text: T.actions },
          ]),
          h(
            'tbody',
            {},
            bills.map((bill) =>
              h('tr', {}, [
                h('td', {}, [formatDate(bill.start)]),
                h('td', {}, [formatDate(bill.end)]),
                h('td', { class: 'number', 'data-bill': bill.estimated ? null : bill.id }, [
                  formatNumber(bill.amount),
                ]),
                h('td', {}, [bill.estimated ? T.yes : T.no]),
                h('td', { class: 'number', 'data-bill': bill.estimated ? bill.id : null }, [
                  bill.actualAmount === null ? T.noActual : formatNumber(bill.actualAmount),
                ]),
                h('td', { class: 'actions' }, [
                  button(T.edit, () => openForm(bill)),
                  button(T.delete, () =>
                    confirmDelete(
                      T.confirmDelete(formatDate(bill.start), formatDate(bill.end)),
                      () => api.deleteBill(bill.id),
                      errors,
                      context,
                    ),
                  ),
                ]),
              ]),
            ),
          ),
        ]);

  if (list instanceof HTMLTableElement) void addEstimateHints(list, bills, state.currency);

  return card(T.heading, [
    h('div', { class: 'form-actions' }, [
      button(T.add, () => openForm(null), { class: 'primary' }),
    ]),
    formSlot,
    errors.general,
    list,
  ]);
}

function priceChangesCard(context: ViewContext): HTMLElement {
  const { state } = context;
  const errors = new ErrorDisplay();
  const changes = [...state.priceChanges].sort((a, b) => b.date.localeCompare(a.date));
  const list =
    changes.length === 0
      ? h('p', { class: 'muted' }, [T.priceEmpty])
      : h('table', {}, [
          headerRow([
            { text: T.priceDate },
            { text: T.pricePercent, numeric: true },
            { text: T.actions },
          ]),
          h(
            'tbody',
            {},
            changes.map((change) =>
              h('tr', {}, [
                h('td', {}, [formatDate(change.date)]),
                h('td', { class: 'number' }, [formatPriceChange(change.percent)]),
                h('td', { class: 'actions' }, [
                  button(T.delete, () =>
                    confirmDelete(
                      T.confirmPriceDelete(formatDate(change.date)),
                      () => api.deletePriceChange(change.id),
                      errors,
                      context,
                    ),
                  ),
                ]),
              ]),
            ),
          ),
        ]);

  const date = dateInput(null);
  const percent = h('input', { type: 'number', step: ANY_STEP });
  const add = h('button', { type: 'submit' }, [T.priceAdd]);
  const form = h('form', { novalidate: true }, [
    h('div', { class: 'inline' }, [
      fieldRow(T.priceDate, date, errors, 'date'),
      fieldRow(T.pricePercent, percent, errors, 'percent'),
      add,
    ]),
  ]);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const reader = new FormReader();
    const input = {
      date: reader.text(date, 'date'),
      percent: reader.requiredNumber(percent, 'percent'),
    };
    if (!reader.ok) {
      errors.show(reader.errors);
      return;
    }
    add.disabled = true;
    void api.addPriceChange(input).then((result) => {
      add.disabled = false;
      if (result.ok) void context.refresh();
      else errors.show(result.errors);
    });
  });

  return card(T.priceHeading, [list, form, errors.general]);
}

/** The default cycle start day (R2), saved through the settings API, shown with the cycle. */
function startDayForm(context: ViewContext): HTMLElement {
  const errors = new ErrorDisplay();
  const { settings } = context.state;
  const limit = SETTINGS_LIMITS.cycleStartDay;
  const day = h('input', {
    type: 'number',
    step: WHOLE_STEP,
    min: limit.min,
    max: limit.max,
    value: String(settings.cycleStartDay),
  });
  const save = h('button', { type: 'submit' }, [T.cycleStartDaySave]);
  const status = statusLine();
  if (startDayFlash) {
    status.textContent = T.cycleStartDaySaved;
    startDayFlash = false;
  }
  const form = h('form', { novalidate: true }, [
    h('div', { class: 'inline' }, [
      fieldRow(T.cycleStartDay, day, errors, 'cycleStartDay', T.cycleStartDayHelp),
      save,
    ]),
    errors.general,
    status,
  ]);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    status.textContent = '';
    const reader = new FormReader();
    const cycleStartDay = reader.requiredNumber(day, 'cycleStartDay');
    if (!reader.ok) {
      errors.show(reader.errors);
      return;
    }
    save.disabled = true;
    void api.putSettings({ ...settings, cycleStartDay }).then((result) => {
      save.disabled = false;
      if (!result.ok) {
        errors.show(result.errors);
        return;
      }
      errors.clear();
      // The next Bills render shows the message; a render of another view never does, so clear
      // the flag once the refresh settles instead of leaving it for a later visit.
      startDayFlash = true;
      void context.refresh().finally(() => {
        startDayFlash = false;
      });
    });
  });
  return form;
}

function cycleCard(context: ViewContext): HTMLElement {
  const { state } = context;
  const errors = new ErrorDisplay();
  const end = dateInput(state.override);
  const set = h('button', { type: 'submit' }, [T.overrideSet]);
  const clear = button(T.overrideClear, () => send(null));
  clear.disabled = state.override === null;

  function send(value: IsoDate | null): void {
    set.disabled = true;
    clear.disabled = true;
    void api.setOverride({ end: value }).then((result) => {
      set.disabled = false;
      clear.disabled = state.override === null;
      if (result.ok) void context.refresh(result.data);
      else errors.show(result.errors);
    });
  }

  const form = h('form', { novalidate: true }, [
    h('div', { class: 'inline' }, [fieldRow(T.overrideEnd, end, errors, 'end'), set, clear]),
  ]);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const reader = new FormReader();
    const value = reader.text(end, 'end');
    if (reader.ok) send(value);
    else errors.show(reader.errors);
  });

  const { prefill } = state;
  return card(T.cycleHeading, [
    h('p', {}, [prefill ? T.currentCycle(formatDateRange(prefill.start, prefill.end)) : T.noCycle]),
    startDayForm(context),
    h('p', {}, [state.override ? T.overrideCurrent(formatDate(state.override)) : T.overrideNone]),
    form,
    h('p', { class: 'muted' }, [T.overrideHelp]),
    errors.general,
  ]);
}

function csvCard(context: ViewContext): HTMLElement {
  const errors = new ErrorDisplay();
  const intro = h('p', { class: 'errors-intro' });
  const status = statusLine();
  if (flash) status.textContent = flash;
  flash = null;

  const file = h('input', { type: 'file', accept: CSV_ACCEPT });
  const importButton = h('button', { type: 'submit' }, [T.csvImport]);
  const form = h('form', { novalidate: true }, [
    h('div', { class: 'inline' }, [fieldRow(T.csvFile, file), importButton]),
  ]);

  async function importFile(selected: File): Promise<void> {
    let csv: string;
    try {
      csv = await selected.text();
    } catch {
      errors.show([]);
      return;
    }
    const result = await api.importBills(csv);
    if (result.ok) {
      flash = T.csvImported(result.data.imported);
      await context.refresh();
      return;
    }
    if (result.errors.length > 0) intro.textContent = T.csvFailed;
    errors.show(result.errors);
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    status.textContent = '';
    intro.textContent = '';
    errors.clear();
    const selected = file.files?.[0];
    if (!selected) {
      intro.textContent = T.csvNoFile;
      return;
    }
    importButton.disabled = true;
    void importFile(selected).finally(() => {
      importButton.disabled = false;
    });
  });

  return card(T.csvHeading, [
    h('p', { class: 'muted' }, [T.csvFormat]),
    form,
    status,
    intro,
    errors.general,
    h('p', {}, [h('a', { href: API.billsExport, class: 'button', download: true }, [T.csvExport])]),
  ]);
}

export const renderBills: View = (root, context) => {
  root.append(billsCard(context), priceChangesCard(context), cycleCard(context), csvCard(context));
};
