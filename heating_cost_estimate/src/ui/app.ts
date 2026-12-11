/** Page shell: header with tabs, hash router, state loading, footer (R39, R43). */
import type { StateResponse } from '../shared/api.js';
import { api } from './api-client.js';
import { button, h } from './dom.js';
import { ErrorDisplay } from './forms.js';
import { STRINGS } from './strings.js';
import { adoptHostTheme } from './theme.js';
import type { View } from './view.js';
import { renderBacktest } from './views/backtest.js';
import { renderBills } from './views/bills.js';
import { renderSettings } from './views/settings.js';

const ROUTES = {
  bills: renderBills,
  settings: renderSettings,
  backtest: renderBacktest,
} satisfies Record<keyof typeof STRINGS.tabs, View>;

type Route = keyof typeof ROUTES;

/** The bill page opens first (AC40). */
const DEFAULT_ROUTE: Route = 'bills';
const HASH_PREFIX = '#';

function element(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(id);
  return el;
}

const titleEl = element('app-title');
const tabsEl = element('app-tabs');
const viewEl = element('app-view');
const footerEl = element('app-footer');

function isRoute(name: string): name is Route {
  return Object.hasOwn(ROUTES, name);
}

function currentRoute(): Route {
  const name = window.location.hash.slice(HASH_PREFIX.length);
  return isRoute(name) ? name : DEFAULT_ROUTE;
}

function renderShell(): void {
  document.title = STRINGS.appTitle;
  titleEl.textContent = STRINGS.appTitle;
  const routes = Object.keys(ROUTES) as Route[];
  tabsEl.replaceChildren(
    ...routes.map((route) =>
      h('a', { href: HASH_PREFIX + route, class: 'tab', 'data-route': route }, [
        STRINGS.tabs[route],
      ]),
    ),
  );
  footerEl.replaceChildren(
    h('a', { href: STRINGS.footer.url, target: '_blank', rel: 'noopener' }, [STRINGS.footer.text]),
  );
}

function markActiveTab(route: Route): void {
  for (const tab of tabsEl.querySelectorAll<HTMLElement>('[data-route]')) {
    if (tab.dataset.route === route) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
}

/** Counts renders, so a slow render that a newer one replaced does not draw over it. */
let renderCount = 0;

async function render(next?: StateResponse): Promise<void> {
  renderCount += 1;
  const ticket = renderCount;
  const route = currentRoute();
  markActiveTab(route);
  const root = h('section', { class: 'view' });

  let state = next;
  if (!state) {
    if (viewEl.childElementCount === 0) viewEl.replaceChildren(h('p', {}, [STRINGS.loading]));
    const result = await api.getState();
    if (ticket !== renderCount) return;
    if (!result.ok) {
      const errors = new ErrorDisplay();
      errors.show(result.errors);
      viewEl.replaceChildren(
        h('p', {}, [STRINGS.loadFailed]),
        errors.general,
        button(STRINGS.retry, () => void render()),
      );
      return;
    }
    state = result.data;
  }

  viewEl.replaceChildren(root);
  await ROUTES[route](root, { state, refresh: render });
}

renderShell();
window.addEventListener('hashchange', () => void render());
adoptHostTheme();
void render();
