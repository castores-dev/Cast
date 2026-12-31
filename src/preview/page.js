// Goes into every page that a preview shows, before the page's own scripts. In the dashboard it tells where the user
// is, and hands over what a picture of the same moment needs; in a tab of its own it does nothing.
(() => {
  if (window === window.top || window.parent !== window.top) return;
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
  addEventListener('message', (e) => {
    if (e.source !== window.parent || e.data?.cast !== 'state?') return;
    e.source.postMessage({ cast: 'state', path: at(), x: scrollX, y: scrollY, local: all('localStorage'), session: all('sessionStorage') }, e.origin);
  });
  tell();
})();
