// Read-only exploration of a signed-in ClickStack web app.
// Run: bombadil/run.sh   (see bombadil/README.md)
// Actions are limited to navigating the sidebar's data pages, scrolling and
// pressing "Run"; nothing creates, edits or deletes team data.
import { always } from '@antithesishq/bombadil';
import {
  actions,
  extract,
  registerCustomAction,
  weighted,
} from '@antithesishq/bombadil/browser';
import { scroll } from '@antithesishq/bombadil/browser/defaults/actions';

export {
  noHttpErrorCodes,
  noUnhandledPromiseRejections,
} from '@antithesishq/bombadil/browser/defaults/properties';

const SAFE_PAGES = [
  '/search',
  '/chart',
  '/dashboards',
  '/alerts',
  '/sessions',
  '/service-map',
  '/services',
];

const path = extract(s => s.window.location.pathname);

// Text that means a query or render failed visibly. ClickHouseQueryError is
// the toast the Hotdata proxy bug used to raise on every page.
const errorText = extract(s => {
  const body = s.document.body?.innerText ?? '';
  return [/ClickHouseQueryError/, /Something went wrong/i, /Application error/i]
    .filter(re => re.test(body))
    .map(re => re.source);
});

const unexpectedExceptions = extract(s =>
  s.errors.uncaughtExceptions.map(
    e => `${e.text} ${e.remote_object?.description ?? ''}`,
  ),
);

export const noVisibleQueryErrors = always(
  () => errorText.current.length === 0,
);

export const noUncaughtExceptions = always(
  () => unexpectedExceptions.current.length === 0,
);

// A valid session cookie never lands on the login page.
export const staysSignedIn = always(() => !path.current.startsWith('/login'));

const goTo = registerCustomAction(
  'goTo',
  async (_document, window, page: string) => {
    window.history.pushState({}, '', page);
    window.dispatchEvent(new PopStateEvent('popstate'));
  },
);

const pressRun = registerCustomAction('pressRun', async document => {
  const run = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    b => b.textContent?.trim() === 'Run' && !b.disabled,
  );
  if (!run) throw new Error('no Run button');
  run.click();
});

const navigation = actions(() => SAFE_PAGES.map(p => goTo(p)));
const runQuery = actions(() => [pressRun()]);

export const explore = weighted([
  [40, navigation],
  [20, runQuery],
  [10, scroll],
]);
