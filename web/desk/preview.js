'use strict';

// ---- the pages of the project, running, beside the conversation: of any version that is being worked on, or of what is live ----
const Preview = (() => {
  const app = $('#app');
  const root = $('#view');
  const [head, list, body, stage] = ['head', 'list', 'body', 'stage'].map((n) => $(`#view-${n}`));
  const frame = $('iframe', stage);
  const WIDE = 1280; // a page for computers is drawn this wide at least, and made smaller to fit
  const PHONE = [390, 844];
  const AWAY_MS = 10 * 60_000; // open, but out of sight for longer than this: as good as closed
  let got = null; // { versions, key, way, run, pictures }
  let typed = null; // the command, once it has been changed by hand
  let listing = false;
  let busy = ''; // 'load', 'start' or 'picture': what the next click has to wait for
  let size = stored.get('desk-view') === 'phone' ? 'phone' : 'computer';
  let shown = null; // which run the frame has
  let path = '/'; // where the user is in it
  let pointing = false; // the next click in it says what is meant, and does nothing else
  let seen = Date.now(); // when the dashboard was last in sight

  const alive = (r) => ['starting', 'ready'].includes(r?.status);
  const mine = () => (got?.run?.key === got?.key ? got?.run : null); // of the version that is chosen
  const nameOfVersion = (v) => (!v ? '' : v.key === 'main' ? t('已上线') : v.worker ? briefly(v.worker) : titleOf(agentById(v.agent)));
  const version = () => got?.versions.find((v) => v.key === got.key);
  const originOf = (r) => `http://${location.hostname}:${r.port}`;
  const framed = location.protocol === 'http:' || ['localhost', '127.0.0.1'].includes(location.hostname); // a page behind https may not show one without

  // ---- what is on it ----
  const tool = (act, icon, label, more = '') => `<button type="button" class="tool" data-view="${act}" title="${label}" aria-label="${label}" ${more}>${ic(icon)}</button>`;
  function headHtml() {
    const ready = mine()?.status === 'ready';
    const v = version();
    return `<button type="button" class="which" data-view="list" aria-expanded="${listing}"${got?.versions.length ? '' : ' disabled'}><span>${esc(nameOfVersion(v) || t('预览'))}</span></button><span></span>`
      + (ready && framed && !phone.matches ? `<div class="pick" role="group" aria-label="${t('宽度')}">${[['computer', t('电脑')], ['phone', t('手机')]].map(([id, label]) => `<button type="button" data-view="size" data-v="${id}" title="${label}" aria-label="${label}" ${pressed(size === id)}>${ic(id)}</button>`).join('')}</div>` : '')
      + (ready ? tool('again', 'again', t('刷新')) : '')
      + (ready && framed ? tool('point', 'point', t('指出位置'), pressed(pointing)) : '')
      + (ready && got.pictures ? tool('picture', 'camera', t('截图'), busy === 'picture' ? 'disabled' : '') : '')
      + (ready ? tool('out', 'out', t('在新标签页打开')) : '')
      + (narrow.matches ? '' : tool('full', 'full', app.classList.contains('full') ? t('还原') : t('放大'), pressed(app.classList.contains('full'))))
      + tool('close', 'close', t('关闭'));
  }
  function listHtml() {
    if (!listing) return '';
    const row = (v) => `<button type="button" class="go" data-view="version" data-v="${esc(v.key)}"${v.key === got.key ? ' aria-current="true"' : ''}>${v.worker ? face(workerLook(v.worker)) : v.key === 'main' ? `<span class="mark">${ic('branch')}</span>` : portrait(agentById(v.agent))}<span class="t"><b>${esc(nameOfVersion(v))}</b><small>${esc(v.title)}</small></span><time>${when(v.at)}</time></button>`;
    const r = got.run;
    return got.versions.map(row).join('') + (alive(r) ? `<p class="runs"><code title="${esc(r.command ?? '')}">${esc(r.command ?? '')}</code><button type="button" class="btn" data-view="stop">${t('停止')}</button></p>` : '');
  }
  const output = (r) => (r?.lines.length ? `<pre>${esc(r.lines.join('\n'))}</pre>` : '');
  function bodyHtml() {
    if (!got) return none(t('正在读取…'));
    const r = mine();
    if (r?.status === 'starting') return `<h3>${t('正在启动…')}</h3><p><code>${esc(r.command)}</code></p>${output(r)}<div class="acts"><button type="button" class="btn" data-view="stop">${t('停止')}</button></div>`;
    if (r?.status === 'ready') return framed ? '' : `<div class="acts"><button type="button" class="btn main" data-view="out">${t('在新标签页打开')}</button></div>`;
    if (!got.versions.length) return none(t('暂无改动'));
    const failed = r?.status === 'failed';
    const way = got.way;
    const title = failed ? (r.why === 'silent' ? t('未检测到网页') : t('程序已退出')) : !way ? t('未识别到启动命令') : way.command === null ? '' : r?.status === 'stopped' ? t('已停止') : t('启动命令');
    const field = way?.command === null ? '' : `<label>${way?.dir ? `<span>${esc(way.dir)}/</span>` : ''}<input data-command value="${esc(way?.command ?? '')}" placeholder="npm run dev" aria-label="${t('启动命令')}" autocomplete="off" autocapitalize="off" spellcheck="false"></label>`;
    return `${title && `<h3>${title}</h3>`}${failed ? output(r) : ''}<form>${field}<div class="acts"><button class="btn main"${busy === 'start' ? ' disabled' : ''}>${failed ? t('重试') : t('启动')}</button>${failed || !way ? `<button type="button" class="btn quiet" data-view="ask">${t('交给主 agent')}</button>` : ''}</div></form>`;
  }
  function draw() {
    if (root.hidden) return;
    const active = root.contains(document.activeElement) ? document.activeElement.dataset.view : null;
    const again = [setHtml(head, headHtml()), setHtml(list, listHtml())].some(Boolean);
    list.hidden = !listing;
    if (setHtml(body, bodyHtml()) && typed !== null && $('input', body)) $('input', body).value = typed;
    $('pre', body)?.scrollTo(0, 1e6); // the end is what it says now
    const r = mine();
    const on = r?.status === 'ready' && framed;
    body.hidden = on;
    stage.hidden = !on;
    if (!on) {
      if (shown !== null) frame.src = 'about:blank';
      shown = null;
    } else if (shown !== r.at) {
      shown = r.at;
      path = r.path;
      frame.src = originOf(r) + r.path;
    }
    if (on) fit();
    if (again && active && !root.contains(document.activeElement)) $(`[data-view="${active}"]`, root)?.focus({ preventScroll: true });
  }
  function fit() {
    const [w, h] = [stage.clientWidth, stage.clientHeight];
    if (!w) return;
    const small = size === 'phone' && !phone.matches;
    const scale = small || phone.matches ? 1 : Math.min(1, w / WIDE);
    const [fw, fh] = small ? [Math.min(PHONE[0], w), Math.min(PHONE[1], h - 32)] : [Math.round(w / scale), Math.round(h / scale)];
    stage.classList.toggle('small', small);
    Object.assign(frame.style, { width: `${fw}px`, height: `${fh}px`, transform: scale === 1 ? '' : `scale(${scale})` });
  }
  new ResizeObserver(fit).observe(stage);

  // ---- what it does ----
  async function load(key) {
    const asked = project;
    const next = await api(inProject(`/preview${key ? `?key=${encodeURIComponent(key)}` : ''}`));
    if (asked !== project) return;
    if (next.key !== got?.key) typed = null;
    got = next;
    draw();
  }
  async function start() {
    const command = got.way?.command === null ? null : ($('input', body)?.value ?? got.way.command).trim();
    if (command === '') return $('input', body).focus();
    busy = 'start';
    listing = false;
    draw();
    try {
      got.run = await api(inProject('/preview'), { key: got.key, command, dir: got.way?.dir ?? '' });
      got.way = { command, dir: got.way?.dir ?? '', approved: true };
      typed = null;
    } finally {
      busy = '';
      draw();
    }
  }
  // Goes on by itself where there is nothing to agree to: a command that has been started before, or no command at all.
  async function choose(key) {
    listing = false;
    await load(key);
    const r = mine();
    if (!alive(r) && r?.status !== 'failed' && got.way?.approved) await start();
  }
  function open(key) {
    Settings.close();
    root.hidden = false;
    app.classList.add('viewing');
    $('#view-open').setAttribute('aria-pressed', true);
    showIndex(!app.classList.contains('wide'));
    draw();
    attempt(() => choose(key));
  }
  function close() {
    if (root.hidden) return;
    root.hidden = true;
    app.classList.remove('viewing', 'full');
    $('#view-open').setAttribute('aria-pressed', false);
    showIndex(!app.classList.contains('wide'));
    listing = false;
    shown = null;
    pointing = false;
    frame.src = 'about:blank';
    toEnd();
  }
  // what the page itself knows: where the user is, how far down, and what it keeps in the browser
  const moment = () => new Promise((resolve) => {
    const end = (m) => {
      removeEventListener('message', hear);
      clearTimeout(timer);
      resolve(m);
    };
    const hear = (e) => e.source === frame.contentWindow && e.data?.cast === 'state' && end(e.data);
    const timer = setTimeout(end, 1500, { path, x: 0, y: 0, local: {}, session: {} });
    addEventListener('message', hear);
    frame.contentWindow.postMessage({ cast: 'state?' }, originOf(got.run));
  });
  // `box`: what the user has pointed at; it gets a line around it
  async function shoot({ path, x, y, local, session }, box) {
    const [width, height] = framed ? [frame.clientWidth, frame.clientHeight] : [WIDE, 800];
    const { png } = await api(inProject('/preview/picture'), { path, x, y, local, session, width, height });
    let blob = await (await fetch(`data:image/png;base64,${png}`)).blob();
    if (box) {
      const image = await createImageBitmap(blob);
      const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
      const c = canvas.getContext('2d');
      c.drawImage(image, 0, 0);
      const s = image.width / width;
      Object.assign(c, { strokeStyle: '#e0662b', lineWidth: 3 * s });
      c.strokeRect((box.x - 3) * s, (box.y - 3) * s, (box.width + 6) * s, (box.height + 6) * s);
      blob = await new Promise((done) => canvas.toBlob(done, 'image/png'));
    }
    const name = `${t('预览')} ${nameOfVersion(version())} ${path}`.replace(/[\s/\\:*?"<>|#&=]+/g, ' ').trim().slice(0, 80);
    return new File([blob], `${name}.png`, { type: 'image/png' });
  }
  function toField() {
    if (narrow.matches) close();
    app.classList.remove('full');
  }
  async function picture() {
    busy = 'picture';
    draw();
    try {
      const file = await shoot(framed ? await moment() : { path, x: 0, y: 0, local: {}, session: {} });
      toField();
      await attach([file]);
    } finally {
      busy = '';
      draw();
    }
  }
  function point() {
    pointing = !pointing;
    frame.contentWindow.postMessage({ cast: 'point?', on: pointing }, originOf(got.run));
    if (pointing) frame.focus();
  }
  // What was pointed at goes into the field, with a picture of it, for the user to say what is to change.
  async function pointed(m) {
    pointing = false;
    if (!m.place) return draw();
    busy = 'picture';
    draw();
    const at = `${nameOfVersion(version())} ${m.path}`.trim();
    try {
      const file = got.pictures ? await shoot(m, m.box).catch((e) => void toast(e.message)) : null;
      toField();
      write(`${t('预览')} ${at}\n${m.text ? `“${m.text.slice(0, 60)}” ` : ''}\`${String(m.place).replaceAll('`', '')}\`\n`);
      if (file) await attach([file]);
    } finally {
      busy = '';
      draw();
    }
  }
  function write(text) {
    field.value = [field.value.trim(), text].filter(Boolean).join('\n\n');
    stored.set(`desk-draft-${project}`, field.value);
    field.focus();
  }
  // Puts what happened into the field, for the user to send.
  function handOver() {
    const r = mine();
    const wrong = r?.lines.findIndex((l) => /error/i.test(l)) ?? -1; // what follows it is mostly where it was
    const text = r ? `${t('预览无法启动，请修复')}\n${r.command}\n${(wrong < 0 ? r.lines.slice(-12) : r.lines.slice(wrong, wrong + 12)).join('\n')}` : t('请登记预览的启动命令');
    toField();
    draw();
    write(text);
  }
  const ACTS = {
    list: () => (listing = !listing),
    version: (key) => choose(key),
    size: (v) => stored.set('desk-view', (size = v)),
    again: () => {
      pointing = false;
      frame.src = originOf(got.run) + path;
    },
    point,
    picture,
    out: () => void window.open(originOf(got.run) + path, '_blank', 'noopener'),
    full: () => app.classList.toggle('full'),
    stop: async () => {
      await api(inProject('/preview/stop'), {});
      listing = false;
      got.run = (await api(inProject('/preview/run'))).run;
    },
    ask: handOver,
    close,
  };
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-view]');
    if (b) attempt(async () => {
      await ACTS[b.dataset.view](b.dataset.v);
      draw();
    });
  });
  body.addEventListener('submit', (e) => {
    e.preventDefault();
    if (busy !== 'start') attempt(start);
  });
  body.addEventListener('input', (e) => (typed = e.target.value));
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && pointing) return void (point(), draw());
    if (e.key !== 'Escape' || !listing || e.isComposing) return;
    e.stopPropagation();
    listing = false;
    draw();
    $('.which', head).focus();
  });
  addEventListener('message', (e) => {
    if (e.source === frame.contentWindow && got?.run?.port && e.origin === originOf(got.run)) {
      if (e.data?.cast === 'at') {
        path = String(e.data.path);
        if (pointing) frame.contentWindow.postMessage({ cast: 'point?', on: true }, e.origin); // a page of its own has come
      }
      if (e.data?.cast === 'point' && pointing) attempt(() => pointed(e.data));
    }
  });
  $('#view-open').addEventListener('click', () => (root.hidden ? open() : close()));
  narrow.addEventListener('change', draw);
  phone.addEventListener('change', draw);
  // A page that is only looked at asks for nothing: this says that it is still open. Twenty minutes without that, and
  // the program ends (src/preview/index.ts); whoever comes back to it, on a phone that has slept, has it run again.
  async function stillOpen() {
    if (!document.hidden) seen = Date.now();
    if (root.hidden || !got || Date.now() - seen > AWAY_MS) return;
    const asked = project;
    const { run } = await api(inProject('/preview/run?looking'));
    if (run?.why === 'idle' && run.key === got?.key && asked === project && !root.hidden && !document.hidden && !busy) await choose(run.key);
  }
  setInterval(() => stillOpen().catch(() => {}), 60_000);
  document.addEventListener('visibilitychange', () => stillOpen().catch(() => {}));

  return {
    open, close,
    reset() {
      close();
      got = typed = null;
    },
    async changed() {
      if (!got) return;
      const { run } = await api(inProject('/preview/run'));
      if (!got) return;
      got.run = run; // also while it is closed: opened again, it does not show a page that has gone
      if (alive(run) || busy || root.hidden) draw();
      else await load(got.key); // an agent may have registered another command
    },
  };
})();
DO.preview = (key) => Preview.open(key);
