/**
 * Home Assistant themes the page that hosts this add-on, not the add-on's own frame, so none of
 * the user's theme reaches us on its own. Ingress serves this page from the HA origin, so when the
 * host frame is readable we copy the theme variables across and the add-on follows whatever theme
 * the user runs. When it is not (the page opened on its own, or the browser blocks the frame), the
 * Home Assistant defaults in style.css stand.
 */

/** Each Home Assistant theme variable and the local variable it feeds. */
const ADOPTED: readonly (readonly [string, string])[] = [
  ['--primary-background-color', '--bg'],
  ['--card-background-color', '--surface'],
  ['--primary-text-color', '--text'],
  ['--secondary-text-color', '--muted'],
  ['--divider-color', '--border'],
  ['--primary-color', '--primary'],
  ['--text-primary-color', '--primary-text'],
  ['--accent-color', '--accent'],
  ['--error-color', '--error'],
  ['--success-color', '--ok'],
];

/** Only plain colours are copied, so nothing from the host frame can carry CSS of its own in. */
const COLOR = /^#[0-9a-f]{3,8}$|^rgba?\([\d\s.,%/]+\)$|^hsla?\([\d\s.,%/]+\)$|^[a-z]{3,20}$/i;
/** These pass the keyword shape but would make every `var()` that reads them invalid. */
const CSS_WIDE = /^(initial|inherit|unset|revert|revert-layer|none|auto|currentcolor)$/i;

/** The host document element, or null when there is no host or it cannot be read. */
function readableHost(): HTMLElement | null {
  try {
    if (window.parent === window) return null;
    return window.parent.document.documentElement;
  } catch {
    return null;
  }
}

function copyTheme(host: HTMLElement): void {
  let theme: CSSStyleDeclaration;
  try {
    theme = getComputedStyle(host);
  } catch {
    return;
  }
  const own = document.documentElement.style;
  for (const [from, to] of ADOPTED) {
    const value = theme.getPropertyValue(from).trim();
    if (value !== '' && COLOR.test(value) && !CSS_WIDE.test(value)) own.setProperty(to, value);
  }
}

/**
 * Copies the host's theme colours onto this document and keeps them in step. Home Assistant
 * rewrites its variables when the user switches theme, and again when a theme set to follow the
 * system changes with it, so a single read at startup would go stale while the page is open.
 */
export function adoptHostTheme(): void {
  const host = readableHost();
  if (host === null) return;
  const apply = () => copyTheme(host);
  apply();
  new MutationObserver(apply).observe(host, {
    attributes: true,
    attributeFilter: ['style', 'class'],
  });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', apply);
}
