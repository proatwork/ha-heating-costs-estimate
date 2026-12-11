/** Back-test view (R37): per bill, a chart of the daily projections and the error table. */
import { realAmount, type BacktestView } from '../../shared/api.js';
import { api } from '../api-client.js';
import { lineChart } from '../chart.js';
import { h } from '../dom.js';
import { ErrorDisplay } from '../forms.js';
import {
  formatAmount,
  formatDate,
  formatDateRange,
  formatErrorPct,
  formatNumber,
} from '../format.js';
import { STRINGS } from '../strings.js';
import type { View } from '../view.js';

const T = STRINGS.backtest;

function errorTable(view: BacktestView, currency: string): HTMLTableElement {
  return h('table', {}, [
    h('thead', {}, [
      h('tr', {}, [
        h('th', {}, [T.columnRow]),
        h('th', { class: 'number' }, [T.columnDay]),
        h('th', {}, [T.columnDate]),
        h('th', { class: 'number' }, [T.columnProjected(currency)]),
        h('th', { class: 'number' }, [T.columnError]),
      ]),
    ]),
    h(
      'tbody',
      {},
      view.rows.map((row) =>
        h('tr', {}, [
          h('td', {}, [T.rowLabels[row.kind]]),
          h('td', { class: 'number' }, [String(row.day)]),
          h('td', {}, [formatDate(row.date)]),
          h('td', { class: 'number' }, [
            row.projected === null ? T.none : formatNumber(row.projected),
          ]),
          h('td', { class: 'number' }, [
            row.errorPct === null ? T.none : formatErrorPct(row.errorPct),
          ]),
        ]),
      ),
    ),
  ]);
}

function legend(hasActual: boolean): HTMLElement {
  return h('ul', { class: 'legend' }, [
    h('li', {}, [h('span', { class: 'swatch-line' }), T.legendProjection]),
    h('li', {}, [h('span', { class: 'swatch-bill' }), hasActual ? T.legendActual : T.legendBill]),
  ]);
}

function backtestCard(view: BacktestView, currency: string): HTMLElement {
  const { bill } = view;
  const billRange = formatDateRange(bill.start, bill.end);
  const cycleRange = formatDateRange(view.cycleStart, view.cycleEnd);
  const chart =
    view.projections.length === 0
      ? h('p', { class: 'muted' }, [T.noProjections])
      : h('figure', { class: 'chart-figure' }, [
          lineChart({
            points: view.projections,
            // R44: compared with the actual amount when the user entered one.
            flatValue: realAmount(bill),
            from: view.cycleStart,
            to: view.cycleEnd,
            label: T.chartLabel(cycleRange),
            pointTitle: (point) =>
              T.pointTitle(formatDate(point.date), formatAmount(point.value, currency)),
          }),
          legend(bill.actualAmount !== null),
        ]);

  return h('section', { class: 'card' }, [
    h('h2', {}, [
      T.billHeading(billRange),
      bill.estimated ? h('span', { class: 'mark' }, [T.estimatedMark]) : null,
    ]),
    h('p', {}, [T.billAmount(formatAmount(bill.amount, currency))]),
    bill.actualAmount === null
      ? null
      : h('p', {}, [T.actualAmount(formatAmount(bill.actualAmount, currency))]),
    view.rangesDiffer
      ? h('ul', { class: 'ranges' }, [
          h('li', {}, [T.billDates(billRange)]),
          h('li', {}, [T.projectionDates(cycleRange)]),
        ])
      : null,
    chart,
    errorTable(view, currency),
  ]);
}

export const renderBacktest: View = async (root, { state }) => {
  root.append(h('p', {}, [STRINGS.loading]));
  const result = await api.getBacktests();
  if (!result.ok) {
    const errors = new ErrorDisplay();
    errors.show(result.errors);
    root.replaceChildren(errors.general);
    return;
  }
  const views = result.data;
  root.replaceChildren(
    h('h2', { class: 'view-heading' }, [T.heading]),
    views.length === 0
      ? h('p', { class: 'muted' }, [T.empty])
      : h('p', { class: 'muted' }, [T.intro]),
    ...views.map((view) => backtestCard(view, state.currency)),
  );
};
