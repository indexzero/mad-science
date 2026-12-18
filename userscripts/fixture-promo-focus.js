// Owner user script for the promo-overlay fixture.
//
// The declarative rules give the overlay its dialog role and name and make its
// close control a button. Focus handling is this script's job:
//
//   - when #promo becomes visible, remember the focused element, set inert on
//     #page, and move focus to the close control;
//   - when #promo is hidden again, remove inert and return focus to the
//     remembered element, or to the h1 when nothing was focused.
//
// It only moves focus. It never activates the close control or the claim
// control, makes no network request, and never throws into the page. It does
// not use `report`: the shared scope gate already reports that the script ran.

const PROMO_SELECTOR = '#promo';
const PAGE_SELECTOR = '#page';
const CLOSE_SELECTOR = '[data-testid="promo-close"]';

// Attributes that can show or hide the overlay, plus tabindex so a close
// control that becomes focusable a moment after the overlay opens still
// receives focus. This script's own writes of `inert` are not in the list.
const WATCHED_ATTRIBUTES = ['hidden', 'class', 'style', 'tabindex'];

export default function run(context) {
  try {
    start(context ?? {});
  } catch {
    // A user script must never break the page it runs on.
  }
}

function start({ document, window, signal }) {
  if (!document || !window || signal?.aborted) return;

  let open = false;
  let remembered = null; // the element that had focus when the overlay opened
  let inertTarget = null; // the element this script made inert
  let borrowedHeading = null; // the h1 this script made focusable

  const guarded = (fn) => (...args) => {
    try {
      return fn(...args);
    } catch {
      return undefined;
    }
  };

  const isVisible = (element) => {
    if (!element || !element.isConnected || element.hasAttribute('hidden')) return false;
    const style = window.getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden';
  };

  const focusedElement = () => {
    const active = document.activeElement;
    if (!active || active === document.body || active === document.documentElement) return null;
    return active;
  };

  const releaseHeading = () => {
    if (!borrowedHeading) return;
    borrowedHeading.removeAttribute('tabindex');
    borrowedHeading = null;
  };

  // The h1 gets tabindex="-1" only so it can take focus here, and loses it
  // again when focus moves on.
  const focusHeading = () => {
    const heading = document.querySelector('h1');
    if (!heading) return;
    if (!heading.hasAttribute('tabindex')) {
      heading.setAttribute('tabindex', '-1');
      borrowedHeading = heading;
      heading.addEventListener('blur', guarded(releaseHeading), { once: true });
    }
    heading.focus();
  };

  const focusClose = (promo) => {
    if (promo.contains(document.activeElement)) return;
    const close = promo.querySelector(CLOSE_SELECTOR);
    if (close) close.focus();
  };

  const onOpen = (promo) => {
    open = true;
    const active = focusedElement();
    remembered = active && !promo.contains(active) ? active : null;

    const page = document.querySelector(PAGE_SELECTOR);
    if (page && !page.hasAttribute('inert')) {
      page.setAttribute('inert', '');
      inertTarget = page;
    }
    focusClose(promo);
  };

  const onClose = () => {
    open = false;
    if (inertTarget) {
      inertTarget.removeAttribute('inert');
      inertTarget = null;
    }
    const target = remembered;
    remembered = null;

    // Focus is lost when it sits nowhere or inside the hidden overlay. If the
    // person already moved it somewhere else, leave it there.
    const promo = document.querySelector(PROMO_SELECTOR);
    const active = focusedElement();
    if (active && !(promo && promo.contains(active))) return;

    if (target && target.isConnected) {
      target.focus();
      if (document.activeElement === target) return;
    }
    focusHeading();
  };

  const sync = guarded(() => {
    const promo = document.querySelector(PROMO_SELECTOR);
    const visible = isVisible(promo);
    if (visible && !open) onOpen(promo);
    else if (!visible && open) onClose();
    else if (visible) focusClose(promo);
  });

  const observer = new window.MutationObserver(sync);
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: WATCHED_ATTRIBUTES
  });

  // Leaving scope: stop observing and take back what this script added.
  const stop = guarded(() => {
    observer.disconnect();
    if (inertTarget) {
      inertTarget.removeAttribute('inert');
      inertTarget = null;
    }
    releaseHeading();
    open = false;
    remembered = null;
  });
  signal?.addEventListener('abort', stop, { once: true });

  sync();
}
