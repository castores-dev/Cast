// Goes into every page that a preview shows, before the page's own scripts. In the dashboard it tells where the user
// is, hands over what a picture of the same moment needs, and lets the user point at something; in a tab of its own it
// only says that it is still open.
(() => {
  if (window === window.top) {
    let seen = Date.now();
    const open = () => {
      if (!document.hidden) seen = Date.now();
      if (Date.now() - seen < 10 * 60_000) fetch('/__cast/open').catch(() => {}); // out of sight for longer: as good as closed
    };
    document.addEventListener('visibilitychange', open);
    return void setInterval(open, 60_000);
  }
  if (window.parent !== window.top) return;
  const at = () => location.pathname + location.search + location.hash;
  let last = '';
  const tell = () => {
    if (at() === last) return;
    last = at();
    window.parent.postMessage({ cast: 'at', path: last }, '*'); // only the dashboard can have this page in it
  };
  for (const name of ['pushState', 'replaceState']) {
    const own = history[name];
    history[name] = function (...args) {
      const done = own.apply(this, args);
      tell();
      return done;
    };
  }
  addEventListener('popstate', tell);
  addEventListener('hashchange', tell);
  const all = (kind) => {
    try {
      return { ...window[kind] };
    } catch {
      return {};
    }
  };
  const state = () => ({ path: at(), x: scrollX, y: scrollY, local: all('localStorage'), session: all('sessionStorage') });

  // While the user points, what is under the pointer has a line around it, and a click says what it is instead of doing
  // what it does.
  let aim = null; // the line around it
  let asked = ''; // by whom: the address of the dashboard
  const CROSS = new CSSStyleSheet();
  CROSS.replaceSync('* { cursor: crosshair !important }');
  const HELD = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'auxclick', 'dblclick', 'contextmenu', 'submit'];
  const named = (el) => (el.getAttribute('aria-label') || el.alt || el.innerText || el.placeholder || '').replace(/\s+/g, ' ').trim();
  const placeOf = (el) => {
    const steps = [];
    for (let x = el; x && x !== document.documentElement && steps.length < 4; x = x.parentElement) {
      const alike = [...(x.parentElement?.children ?? [])].filter((y) => y.localName === x.localName);
      steps.unshift(x.localName + (x.id ? `#${x.id}` : [...x.classList].slice(0, 2).map((c) => `.${c}`).join('') + (alike.length > 1 ? `:nth-of-type(${alike.indexOf(x) + 1})` : '')));
      if (x.id) break;
    }
    return steps.join(' > ');
  };
  const show = (e) => {
    const box = document.elementFromPoint(e.clientX, e.clientY)?.getBoundingClientRect();
    Object.assign(aim.style, box ? { display: 'block', left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` } : { display: 'none' });
  };
  const hide = () => (aim.style.display = 'none');
  const hold = (e) => {
    e.stopImmediatePropagation();
    if (!e.type.startsWith('touch')) e.preventDefault(); // without a touch there would be no click
  };
  const choose = (e) => {
    hold(e);
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el) return;
    const { x, y, width, height } = el.getBoundingClientRect();
    point(false);
    window.parent.postMessage({ cast: 'point', ...state(), place: placeOf(el), text: named(el).slice(0, 200), box: { x, y, width, height } }, asked);
  };
  const leave = (e) => {
    if (e.key !== 'Escape') return;
    hold(e);
    point(false);
    window.parent.postMessage({ cast: 'point' }, asked);
  };
  function point(on) {
    if (on === Boolean(aim)) return;
    const turn = on ? addEventListener : removeEventListener;
    for (const type of HELD) turn(type, hold, { capture: true, passive: false });
    turn('click', choose, true);
    turn('pointermove', show, true);
    turn('scroll', hide, true);
    turn('keydown', leave, true);
    document.adoptedStyleSheets = on ? [...document.adoptedStyleSheets, CROSS] : document.adoptedStyleSheets.filter((s) => s !== CROSS);
    if (!on) return void (aim.remove(), (aim = null));
    aim = document.createElement('div');
    Object.assign(aim.style, { position: 'fixed', zIndex: 2147483647, pointerEvents: 'none', display: 'none', boxSizing: 'border-box', outline: '2px solid #e0662b', outlineOffset: '2px', background: 'rgb(224 102 43 / .08)' });
    document.documentElement.append(aim);
  }

  addEventListener('message', (e) => {
    if (e.source !== window.parent) return;
    if (e.data?.cast === 'state?') e.source.postMessage({ cast: 'state', ...state() }, e.origin);
    if (e.data?.cast === 'point?') {
      asked = e.origin;
      point(Boolean(e.data.on));
    }
  });
  tell();
})();
