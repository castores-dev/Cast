'use strict';

// The agents as little figures: people, cats, dogs and other animals, one that a model drew, or a picture
// the CEO uploaded.
// Everything is drawn here as SVG. A spec ({ kind, …parts }) comes from the server, so its words are only
// ever looked up in the tables below or checked as a colour, never put into the markup as they are.
const Figures = (() => {
  // ---- parts ----
  const SKIN = { fair: ['#f9dcc4', '#ecc0a0'], light: ['#f5cfae', '#e3b08a'], tan: ['#e6b48a', '#cf9568'], brown: ['#c98d5f', '#ad7145'], deep: ['#96613f', '#7a4b2d'], dark: ['#6d452e', '#553320'] };
  const HAIR = { black: '#24202a', ink: '#3a3f4b', brown: '#8a4b2a', chestnut: '#5b3522', ginger: '#cf6a32', blonde: '#e3b45a', silver: '#c9c6c1', blue: '#5478c9', pink: '#dd7fa5' };
  // [drawn behind the head, drawn over the forehead]
  const STYLE = {
    side: ['', '<path d="M38 55c-4-24 8-33 23-33 15 0 24 9 21 32-3-9-7-13-13-15-9 5-21 6-31 16z"/>'],
    short: ['', '<path d="M38 50c-1-18 8-26 22-26s23 8 22 26c-3-5-6-8-9-9-8 2-18 2-26 0-4 1-6 4-9 9z"/>'],
    spiky: ['', '<path d="M38 52c-4-9-3-17 2-22l2 5c2-6 6-10 11-12l0 5c4-5 10-6 15-4l-3 4c6-1 11 2 14 7l-4 1c5 4 6 10 5 16-3-6-7-9-12-10-9 3-20 3-30 10z"/>'],
    bob: ['<path d="M34 76c-5-36 4-55 26-55s31 19 26 55c-4 5-9 5-12 2V48H46v30c-3 3-8 3-12-2z"/>', '<path d="M39 52c1-15 9-21 21-21s20 6 21 21c-9-2-15-6-19-11-5 6-13 10-23 11z"/>'],
    long: ['<path d="M33 98c-3-16 0-26 0-44 0-22 10-33 27-33s27 11 27 33c0 18 3 28 0 44-5 4-11 3-14 0V48H47v50c-3 3-9 4-14 0z"/>', '<path d="M39 54c0-16 8-23 21-23s21 7 21 23c-4-9-10-14-18-16-6 8-14 13-24 16z"/>'],
    pony: ['<path d="M76 34c14-4 21 6 18 20-2 10-6 16-4 24-9-2-14-12-12-24z"/>', '<path d="M38 53c-2-20 8-29 22-29s24 9 22 29c-5-9-12-13-20-14-9 1-18 5-24 14z"/>'],
    bun: ['<circle cx="60" cy="17" r="10"/>', '<path d="M38 53c-2-20 8-29 22-29s24 9 22 29c-4-9-10-14-22-14s-18 5-22 14z"/>'],
    curl: ['', '<circle cx="42" cy="42" r="8"/><circle cx="47" cy="31" r="9"/><circle cx="60" cy="27" r="10"/><circle cx="73" cy="31" r="9"/><circle cx="78" cy="42" r="8"/>'],
    bald: ['', ''],
  };
  // name, fur, darker fur, muzzle or belly, ears; marks: what is drawn on the face
  const COAT = {
    cat: {
      orange: { n: '橘猫', f: '#f0a255', d: '#d9813a', m: '#fdeedd', marks: 'stripes' },
      gray: { n: '灰猫', f: '#a3a9b5', d: '#7d8492', m: '#eceef2', marks: 'stripes' },
      black: { n: '黑猫', f: '#3b3a42', d: '#25242b', m: '#4c4b55', marks: '' },
      white: { n: '白猫', f: '#fbfaf7', d: '#dcd8d0', m: '#fff', marks: '' },
      tuxedo: { n: '奶牛猫', f: '#3b3a42', d: '#25242b', m: '#fff', marks: 'blaze' },
      calico: { n: '三花', f: '#fbf6ee', d: '#e6b583', m: '#fff', marks: 'patches' },
      siamese: { n: '暹罗', f: '#f1e4d2', d: '#6a5146', m: '#6a5146', marks: 'mask', ear: '#6a5146' },
    },
    dog: {
      shiba: { n: '柴犬', f: '#e79a52', d: '#c97b35', m: '#fdf0e0', ears: 'point', marks: 'brows' },
      golden: { n: '金毛', f: '#ecc07c', d: '#d19d50', m: '#f8e3bd', ears: 'flop' },
      husky: { n: '哈士奇', f: '#8c97a8', d: '#657083', m: '#fff', ears: 'point', marks: 'blaze' },
      corgi: { n: '柯基', f: '#e5a05c', d: '#c57d3a', m: '#fff', ears: 'big', marks: 'blaze' },
      poodle: { n: '贵宾', f: '#b9805a', d: '#97633f', m: '#cf9a74', ears: 'puff' },
      lab: { n: '拉布拉多', f: '#4a4244', d: '#322c2e', m: '#5d5355', ears: 'flop' },
      beagle: { n: '比格', f: '#d18f55', d: '#5b4034', m: '#fff', ears: 'flop', marks: 'blaze' },
      dalmatian: { n: '斑点狗', f: '#fdfcfa', d: '#38353a', m: '#fff', ears: 'flop', marks: 'spots' },
    },
    rabbit: { white: { n: '白兔', f: '#fbf8f5', d: '#e3dcd6', m: '#fff' }, gray: { n: '灰兔', f: '#b4b0b3', d: '#938e92', m: '#eeebec' }, brown: { n: '棕兔', f: '#c39a74', d: '#a47b55', m: '#f3e4d3' } },
    bear: { brown: { n: '棕熊', f: '#a9744f', d: '#865738', m: '#e6c7a5' }, polar: { n: '北极熊', f: '#f8f6f1', d: '#d9d4c9', m: '#fff' }, panda: { n: '熊猫', f: '#fbfaf8', d: '#2f2d33', m: '#fff', marks: 'panda' } },
  };
  const COLORS = ['#34495e', '#4d7fd6', '#38a89d', '#5fa85a', '#e3a63c', '#ff8f6b', '#e06a7d', '#7d6bd6', '#b98b4e', '#8b8f99'];
  const GROUNDS = ['#a9c7f2', '#b8e6d6', '#cfe5a8', '#f1ddb4', '#ffd3c2', '#f9c6d3', '#d8cdfa', '#d5d9e0'];
  const GLASSES = { none: null, round: '#262b36', red: '#c0563f', sun: '#1d1f26' };
  const EXTRAS = ['none', 'headphones', 'tie', 'bow', 'scarf', 'cap', 'beanie', 'crown'];

  const person = (hair, color, skin, shirt, bg, more = {}) => ({ kind: 'person', hair, color, skin, shirt, bg, glasses: 'none', extra: 'none', beard: 'no', ...more });
  const animal = (kind, coat, shirt, bg, more = {}) => ({ kind, coat, shirt, bg, glasses: 'none', extra: 'none', ...more });
  // a few to start from: the parts below change them, and a model draws whatever else is wanted
  const PRESETS = [
    person('side', 'ink', 'light', '#34495e', '#a9c7f2', { glasses: 'round', extra: 'tie' }),
    person('bob', 'brown', 'fair', '#ff8f6b', '#ffd3c2', { extra: 'headphones' }),
    person('short', 'black', 'tan', '#38a89d', '#b8e6d6'),
    person('bun', 'black', 'light', '#7d6bd6', '#d8cdfa', { glasses: 'red' }),
    person('curl', 'silver', 'light', '#b98b4e', '#f1ddb4', { beard: 'yes' }),
    person('curl', 'black', 'deep', '#e3a63c', '#cfe5a8'),
    animal('cat', 'orange', '#4d7fd6', '#ffd3c2'),
    animal('cat', 'tuxedo', '#e06a7d', '#a9c7f2', { extra: 'bow' }),
    animal('dog', 'shiba', '#38a89d', '#f1ddb4', { extra: 'scarf' }),
    animal('dog', 'corgi', '#7d6bd6', '#cfe5a8'),
    animal('rabbit', 'white', '#e06a7d', '#f9c6d3'),
    animal('bear', 'panda', '#5fa85a', '#b8e6d6'),
  ];
  const LABELS = {
    hair: { label: '发型', values: { side: '侧分', short: '短发', spiky: '刺猬头', bob: '波波头', long: '长发', pony: '马尾', bun: '丸子头', curl: '卷发', bald: '光头' } },
    color: { label: '发色', swatch: HAIR },
    skin: { label: '肤色', swatch: Object.fromEntries(Object.entries(SKIN).map(([k, v]) => [k, v[0]])) },
    beard: { label: '胡子', values: { no: '没有', yes: '有' } },
    glasses: { label: '眼镜', values: { none: '没有', round: '黑框', red: '红框', sun: '墨镜' } },
    extra: { label: '配饰', values: { none: '没有', headphones: '耳机', tie: '领带', bow: '领结', scarf: '围巾', cap: '棒球帽', beanie: '毛线帽', crown: '皇冠' } },
    shirt: { label: '衣服', swatch: Object.fromEntries(COLORS.map((c) => [c, c])) },
    bg: { label: '背景', swatch: Object.fromEntries(GROUNDS.map((c) => [c, c])) },
  };

  // ---- drawing ----
  const pick = (table, key, fallback) => (Object.hasOwn(table, key) ? table[key] : table[fallback]);
  const color = (c, fallback) => (/^#[0-9a-f]{6}$/i.test(c ?? '') ? c : fallback);

  // where things sit on a face: people have a narrow head, animals a wide one
  const FACE = { person: { l: 52, r: 68, y: 56, lens: 7.2, side: 38, top: 25 }, animal: { l: 49, r: 71, y: 55, lens: 8.6, side: 33, top: 31 } };

  function eyes(at, mood, dark = '#2a2220', shine = '#fff') {
    if (mood === 'idle') return `<path d="M${at.l - 4} ${at.y + 1}q4 3.5 8 0M${at.r - 4} ${at.y + 1}q4 3.5 8 0" fill="none" stroke="${dark}" stroke-width="2.2" stroke-linecap="round"/>`;
    const y = mood === 'work' ? at.y + 3 : at.y;
    const r = at === FACE.person ? 2.9 : 3.6;
    return `<g class="fig-eyes" fill="${dark}"><circle cx="${at.l}" cy="${y}" r="${r}"/><circle cx="${at.r}" cy="${y}" r="${r}"/><g fill="${shine}"><circle cx="${at.l + 1}" cy="${y - 1.2}" r="1"/><circle cx="${at.r + 1}" cy="${y - 1.2}" r="1"/></g></g>`;
  }
  function glasses(at, key) {
    const line = pick(GLASSES, key, 'none');
    if (!line) return '';
    const bridge = `<path d="M${at.l + at.lens} ${at.y}q${(at.r - at.l) / 2 - at.lens}-2.5 ${at.r - at.l - 2 * at.lens} 0"/>`;
    return `<g fill="${key === 'sun' ? '#1d1f26' : '#ffffff26'}" stroke="${line}" stroke-width="2"><circle cx="${at.l}" cy="${at.y}" r="${at.lens}"/><circle cx="${at.r}" cy="${at.y}" r="${at.lens}"/>${bridge}</g>${key === 'sun' ? `<path d="M${at.l - 4} ${at.y - 3}l4-2M${at.r - 4} ${at.y - 3}l4-2" stroke="#fff8" stroke-width="1.6" stroke-linecap="round"/>` : ''}`;
  }
  // things worn on the head
  function hat(at, key) {
    const w = 60 - at.side + 1;
    if (key === 'headphones')
      return `<path d="M${at.side - 1} 57c-3-${at.top + 5} ${w - 14}-38 ${w}-38s${w + 3} ${33 - at.top + 5} ${w} 38" fill="none" stroke="#f4f4f6" stroke-width="4"/><g fill="#fff" stroke="#0001"><rect x="${at.side - 6}" y="49" width="10" height="18" rx="5"/><rect x="${116 - at.side}" y="49" width="10" height="18" rx="5"/></g>`;
    if (key === 'cap') return `<path d="M${60 - w} 40c0-15 ${w - 8}-21 ${w}-21s${w} 6 ${w} 21c-${w / 2}-5-${w * 1.5}-5-${w * 2} 0z" fill="#e0564f"/><path d="M${60 - w} 40c${w / 2}-5 ${w * 1.5}-5 ${w * 2} 0l10 3c-3 4-9 5-14 3-12-4-28-4-${w * 2 - 6} 0z" fill="#b93f3a"/><circle cx="60" cy="19" r="2.5" fill="#b93f3a"/>`;
    if (key === 'beanie') return `<path d="M${60 - w} 40c0-17 ${w - 8}-24 ${w}-24s${w} 7 ${w} 24z" fill="#4d7fd6"/><rect x="${58 - w}" y="35" width="${w * 2 + 4}" height="9" rx="4.5" fill="#355fae"/><circle cx="60" cy="14" r="6" fill="#fff"/>`;
    if (key === 'crown') return '<path d="M43 31l-3-18 11 8 9-12 9 12 11-8-3 18z" fill="#f5c542"/><path d="M43 31h34v4H43z" fill="#dca427"/><circle cx="60" cy="24" r="2.5" fill="#e0564f"/>';
    return '';
  }
  // things worn at the neck
  function collar(key) {
    if (key === 'tie') return '<path d="M50 89l10 8 10-8 4 3-10 12-4-4-4 4-10-12z" fill="#fff"/><path d="M57 98h6l3 22H54z" fill="#e0564f"/>';
    if (key === 'bow') return '<path d="M60 92l-13-6v13zM60 92l13-6v13z" fill="#e0564f"/><circle cx="60" cy="92" r="3.5" fill="#b93f3a"/>';
    if (key === 'scarf') return '<path d="M42 84c10 7 26 7 36 0l2 8c-11 8-29 8-40 0z" fill="#e0564f"/><path d="M69 92l9-2 3 20-9 2z" fill="#c4433d"/>';
    return '<path d="M50 88c2 6 6 8 10 8s8-2 10-8" fill="none" stroke="#0002" stroke-width="3"/>';
  }
  const mouth = (mood, y) =>
    mood === 'wait' ? `<path d="M54.5 ${y}q5.5 6 11 0z" fill="#9c3f3a"/>` : `<path d="M55 ${y + 1}q5 3.8 10 0" fill="none" stroke="#9c4a3f" stroke-width="2.2" stroke-linecap="round"/>`;

  function drawPerson(s, mood) {
    const at = FACE.person;
    const [skin, shade] = pick(SKIN, s.skin, 'light');
    const hair = pick(HAIR, s.color, 'brown');
    const [back, front] = pick(STYLE, s.hair, 'short');
    const covered = s.extra === 'cap' || s.extra === 'beanie';
    const brow = mood === 'wait' ? 46.5 : 49;
    return `${s.hair === 'bun' && covered ? '' : `<g fill="${hair}">${back}</g>`}<circle cx="40" cy="58" r="5" fill="${shade}"/><circle cx="80" cy="58" r="5" fill="${shade}"/>
      <path d="M41 50c0-14 8-20 19-20s19 6 19 20v9c0 12-8 20-19 20s-19-8-19-20z" fill="${skin}"/>
      ${s.beard === 'yes' ? `<path d="M42 62c2 14 9 20 18 20s16-6 18-20c-4 4-9 5-12 4-4-2-8-2-12 0-3 1-8 0-12-4z" fill="${hair}"/>` : ''}
      <g fill="#f08a7a" opacity=".32"><circle cx="47" cy="65" r="3.5"/><circle cx="73" cy="65" r="3.5"/></g>
      ${eyes(at, mood)}<path d="M47.5 ${brow}q4-2.5 8 0M64.5 ${brow}q4-2.5 8 0" fill="none" stroke="${hair}" stroke-width="2" stroke-linecap="round" opacity=".85"/>
      ${mouth(mood, 68)}<g fill="${hair}">${front}</g>${glasses(at, s.glasses)}${hat(at, s.extra)}`;
  }

  const EARS = {
    cat: (c) => `<path d="M35 46l0-28c0-3 3-4 5-2l17 16zM85 46l0-28c0-3-3-4-5-2L63 32z" fill="${c.ear ?? c.f}"/><path d="M40 36V24l9 9zM80 36V24l-9 9z" fill="#f2a9a5"/>`,
    point: (c) => `<path d="M34 46l2-24c0-4 4-5 6-2l12 14zM86 46l-2-24c0-4-4-5-6-2L66 34z" fill="${c.f}"/><path d="M39 37l1-11 7 9zM81 37l-1-11-7 9z" fill="${c.d}"/>`,
    big: (c) => `<path d="M33 48L30 18c0-5 5-6 8-3l18 20zM87 48l3-30c0-5-5-6-8-3L64 35z" fill="${c.f}"/><path d="M37 38l-2-17 13 15zM83 38l2-17-13 15z" fill="#f2b9a5"/>`,
    rabbit: (c) => `<g fill="${c.f}"><rect x="41" y="9" width="14" height="38" rx="7" transform="rotate(-7 48 40)"/><rect x="65" y="9" width="14" height="38" rx="7" transform="rotate(7 72 40)"/></g><g fill="#f6b8b8"><rect x="45" y="15" width="6" height="26" rx="3" transform="rotate(-7 48 40)"/><rect x="69" y="15" width="6" height="26" rx="3" transform="rotate(7 72 40)"/></g>`,
    bear: (c) => `<g fill="${c.marks === 'panda' ? c.d : c.f}"><circle cx="38" cy="34" r="10"/><circle cx="82" cy="34" r="10"/></g><g fill="${c.marks === 'panda' ? '#4a474f' : c.m}"><circle cx="38" cy="34" r="5"/><circle cx="82" cy="34" r="5"/></g>`,
  };
  // these hang in front of the head
  const FLOP = {
    flop: (c) => `<path d="M39 35c-12-2-18 10-16 27 1 9 9 11 13 3 3-7 3-18 7-26zM81 35c12-2 18 10 16 27-1 9-9 11-13 3-3-7-3-18-7-26z" fill="${c.d}"/>`,
    puff: (c) => `<g fill="${c.d}"><circle cx="31" cy="46" r="9"/><circle cx="29" cy="57" r="9"/><circle cx="33" cy="66" r="7"/><circle cx="89" cy="46" r="9"/><circle cx="91" cy="57" r="9"/><circle cx="87" cy="66" r="7"/></g><g fill="${c.f}"><circle cx="50" cy="31" r="9"/><circle cx="60" cy="27" r="10"/><circle cx="70" cy="31" r="9"/></g>`,
  };
  const MARKS = {
    stripes: (c) => `<g stroke="${c.d}" stroke-width="3.2" stroke-linecap="round"><path d="M60 33v9M52 35l1.5 6M68 35l-1.5 6M33 56l7 1M34 63l6-1M87 56l-7 1M86 63l-6-1"/></g>`,
    blaze: (c) => `<path d="M55 32h10c-1 10 1 18 5 24H50c4-6 6-14 5-24z" fill="${c.m}"/>`,
    patches: () => '<path d="M33 50c-1-11 8-18 20-19 1 11-6 21-20 19z" fill="#e8964a"/><path d="M87 48c-1-9-7-15-16-17-2 9 4 18 16 17z" fill="#4a4147"/>',
    mask: (c) => `<ellipse cx="60" cy="61" rx="17" ry="14" fill="${c.d}" opacity=".9"/>`,
    brows: (c) => `<g fill="${c.m}"><ellipse cx="50" cy="45" rx="4" ry="2.5"/><ellipse cx="70" cy="45" rx="4" ry="2.5"/></g>`,
    spots: (c) => `<g fill="${c.d}"><circle cx="47" cy="39" r="3.5"/><circle cx="70" cy="36" r="2.8"/><circle cx="81" cy="49" r="3"/><circle cx="38" cy="66" r="2.6"/><circle cx="61" cy="43" r="2"/></g>`,
    panda: (c) => `<g fill="${c.d}"><ellipse cx="48" cy="56" rx="7.5" ry="9" transform="rotate(18 48 56)"/><ellipse cx="72" cy="56" rx="7.5" ry="9" transform="rotate(-18 72 56)"/></g>`,
  };

  function drawAnimal(s, mood) {
    const at = FACE.animal;
    const c = coatOf(s);
    const dogEars = c.ears ?? 'flop';
    const behind = s.kind === 'dog' ? (EARS[dogEars]?.(c) ?? '') : EARS[s.kind](c);
    const dark = c.f === '#3b3a42' || c.f === '#4a4244';
    const lit = dark || c.marks === 'panda'; // light eyes on dark fur
    const muzzle =
      s.kind === 'dog' ? `<ellipse cx="60" cy="67" rx="13" ry="10.5" fill="${c.m}"/>`
      : s.kind === 'bear' ? `<ellipse cx="60" cy="66" rx="11.5" ry="9.5" fill="${c.m}"/>`
      : `<g fill="${c.m}"><ellipse cx="55" cy="67" rx="7.5" ry="6"/><ellipse cx="65" cy="67" rx="7.5" ry="6"/></g>`;
    const small = s.kind === 'cat' || s.kind === 'rabbit';
    const nose = small ? '<path d="M56.5 61h7l-3.5 4z" fill="#e58a8a"/>' : '<ellipse cx="60" cy="61.5" rx="4.8" ry="3.5" fill="#2a2426"/><ellipse cx="58.7" cy="60.5" rx="1.4" ry=".8" fill="#fff9"/>';
    const lipColor = dark && c.m !== '#fff' ? '#e9dede' : c.marks === 'mask' ? '#f1e4d2' : '#5a4038';
    const lips = `<path d="M60 65v2.5M60 67.5q-3 4-7 1.5M60 67.5q3 4 7 1.5" fill="none" stroke="${lipColor}" stroke-width="1.8" stroke-linecap="round"/>`;
    const tongue = mood === 'wait' && !small ? '<path d="M56 70.5h8v4a4 4 0 0 1-8 0z" fill="#ee7f88"/>' : mood === 'wait' ? '<path d="M57 70.5q3 4 6 0z" fill="#d9636b"/>' : '';
    const whiskers = s.kind === 'cat' ? `<path d="M41 65l-12-2M41 69l-11 3M79 65l12-2M79 69l11 3" stroke="${dark ? '#d5d2da' : '#8a7f78'}" stroke-width="1.2" stroke-linecap="round" opacity=".75"/>` : '';
    const eyeColor = dark ? '#f3cf5a' : '#2a2220';
    const seen = mood === 'idle' ? eyes(at, mood, lit ? '#f4f1ee' : '#2a2220')
      : dark ? `<g class="fig-eyes"><g fill="${eyeColor}"><circle cx="${at.l}" cy="${at.y + (mood === 'work' ? 2 : 0)}" r="4.6"/><circle cx="${at.r}" cy="${at.y + (mood === 'work' ? 2 : 0)}" r="4.6"/></g><g fill="#1c1a1f"><circle cx="${at.l}" cy="${at.y + (mood === 'work' ? 3 : 0)}" r="2.4"/><circle cx="${at.r}" cy="${at.y + (mood === 'work' ? 3 : 0)}" r="2.4"/></g></g>`
      : eyes(at, mood, c.marks === 'panda' ? '#fff' : '#2a2220', c.marks === 'panda' ? '#2f2d33' : '#fff');
    return `${behind}<path d="M32 56c0-16 12-26 28-26s28 10 28 26c0 15-12 25-28 25S32 71 32 56z" fill="${c.f}"/>
      ${c.marks && MARKS[c.marks] ? MARKS[c.marks](c) : ''}${muzzle}${s.kind === 'dog' ? (FLOP[dogEars]?.(c) ?? '') : ''}
      ${dark ? '' : '<g fill="#f08a7a" opacity=".3"><circle cx="40" cy="65" r="4"/><circle cx="80" cy="65" r="4"/></g>'}
      ${seen}${nose}${lips}${tongue}${whiskers}${glasses(at, s.glasses)}${hat(at, s.extra)}`;
  }
  const isAnimal = (s) => Object.hasOwn(COAT, s.kind);
  const coatOf = (s) => pick(COAT[s.kind], s.coat, Object.keys(COAT[s.kind])[0]);

  // the head and shoulders, in a 120 × 122 box
  function bust(s, mood, src) {
    const shirt = color(s.shirt, '#4d7fd6');
    const body = `<path d="M22 122c0-24 15-35 38-35s38 11 38 35z" fill="${shirt}"/>`;
    // a drawing has its own body, down to the desk
    if (s.kind === 'drawn') return src ? `<image href="${src}" x="10" y="6" width="100" height="131.25"/>` : body;
    if (s.kind === 'image') {
      return `${body}<path d="M52 76h16v12c0 5-3 8-8 8s-8-3-8-8z" fill="${color(s.bg, '#d5d9e0')}"/><circle cx="60" cy="50" r="38" fill="#fff"/>
        <circle cx="60" cy="50" r="36" fill="${color(s.bg, '#d5d9e0')}"/>${src ? `<image href="${src}" x="24" y="14" width="72" height="72" preserveAspectRatio="xMidYMid slice" clip-path="url(#fig-face)"/>` : ''}`;
    }
    const neck = isAnimal(s) ? coatOf(s).f : pick(SKIN, s.skin, 'light')[1];
    return `${body}<path d="M52 72h16v13c0 5-3 8-8 8s-8-3-8-8z" fill="${neck}"/>${collar(s.extra)}${isAnimal(s) ? `<g transform="translate(-5.4 1.5) scale(1.09)">${drawAnimal(s, mood)}</g>` : drawPerson(s, mood)}`;
  }
  const hand = (s) => (isAnimal(s) ? coatOf(s).f : s.kind === 'drawn' ? color(s.skin, '#f5cfae') : s.kind === 'image' ? '#f5cfae' : pick(SKIN, s.skin, 'light')[0]);
  const tidy = (svg) => svg.replace(/\n\s+/g, '');

  const hasPicture = (s) => s.kind === 'image' || s.kind === 'drawn';

  // a round portrait; `src`: the address of the picture, for the kinds that have one
  function avatar(s, mood = 'ready', src = '') {
    const bg = color(s.bg, '#d5d9e0');
    if (hasPicture(s)) return `<span class="avatar" style="background:${bg}">${src ? `<img src="${src}" alt="">` : ''}</span>`;
    return `<span class="avatar" style="background:${bg}"><svg viewBox="14 8 92 92" aria-hidden="true">${tidy(bust(s, mood))}</svg></span>`;
  }

  // One small robot per one-shot worker, next to its lead's desk.
  const robot = (x, y, busy) =>
    `<g transform="translate(${x} ${y})" ${busy ? 'class="fig-hop"' : 'opacity=".55"'}><path d="M11 0v6" stroke="#8b93a3" stroke-width="2"/><circle cx="11" cy="0" r="2.6" fill="${busy ? '#30c463' : '#aab0bc'}"/><rect x="0" y="5" width="22" height="17" rx="6" fill="#e9edf4" stroke="#b9c0cd"/><rect x="3.5" y="9" width="15" height="8" rx="4" fill="#2c3340"/><circle cx="8" cy="13" r="1.7" fill="#7fe3ff"/><circle cx="14" cy="13" r="1.7" fill="#7fe3ff"/><rect x="4" y="23" width="14" height="8" rx="3.5" fill="#cfd6e2"/></g>`;

  // The figure at its desk, in a 164 × 196 box. mood: work (typing), wait (hand up), ready, idle (a break)
  function desk(s, mood = 'ready', { src = '', busy = 0, queued = 0 } = {}) {
    const shirt = color(s.shirt, '#4d7fd6');
    const skin = hand(s);
    const arm = mood === 'wait'
      ? `<g class="fig-wave"><path d="M90 114c15-8 19-26 17-42" fill="none" stroke="${shirt}" stroke-width="13" stroke-linecap="round"/><circle cx="107" cy="64" r="8" fill="${skin}"/></g>` : '';
    const onDesk = mood === 'idle'
      ? '<rect x="85" y="118" width="17" height="16" rx="4" fill="#fff"/><path d="M102 122h3a4 4 0 0 1 0 8h-3" fill="none" stroke="#fff" stroke-width="3"/><path class="fig-steam" d="M90 113q3-4 0-8M97 113q3-4 0-8" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" opacity=".7"/><rect x="12" y="122" width="44" height="6" rx="2" fill="#d9695f"/><rect x="16" y="128" width="42" height="6" rx="2" fill="#5b8bd0"/>'
      : '<path d="M33 106h54a4 4 0 0 1 4 4v24H29v-24a4 4 0 0 1 4-4z" fill="#c9ccd3"/><path d="M33 106h54a4 4 0 0 1 4 4v2H29v-2a4 4 0 0 1 4-4z" fill="#dfe2e8"/><circle cx="60" cy="121" r="3.5" fill="#fff"/>';
    const hands = mood === 'work' ? `<circle class="fig-type" cx="24" cy="131" r="6.5" fill="${skin}"/><circle class="fig-type b" cx="96" cy="131" r="6.5" fill="${skin}"/>` : '';
    const bubble = mood === 'wait'
      ? '<g class="fig-bubble"><path d="M108 14h20a10 10 0 0 1 10 10v8a10 10 0 0 1-10 10h-10l-8 8 0-9a10 10 0 0 1-12-9v-8a10 10 0 0 1 10-10z" fill="#ff9f0a"/><path d="M118 20v9M118 35h.01" stroke="#fff" stroke-width="4" stroke-linecap="round"/></g>' : '';
    const dream = mood === 'idle' ? '<g class="fig-dream" fill="none" stroke="var(--ink2)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M96 30h8l-8 9h8"/><path d="M109 16h6l-6 7h6"/></g>' : '';
    // on the desk: right, left, and a third on the first one's head
    const robots = [[112, 103], [-12, 103], [112, 72]].slice(0, busy + queued).map(([x, y], i) => robot(x, y, i < busy)).join('');
    return `<svg class="desk" viewBox="-22 0 164 196" aria-hidden="true">${tidy(`<ellipse cx="60" cy="189" rx="72" ry="6" fill="#0002"/><rect x="28" y="88" width="64" height="54" rx="16" fill="#0000001f"/>
      <g class="fig-body">${bust(s, mood, src)}</g>${arm}<rect x="-8" y="134" width="136" height="12" rx="6" fill="var(--desk)"/><rect x="0" y="146" width="120" height="40" rx="4" fill="var(--desk2)"/>${onDesk}${hands}${robots}${bubble}${dream}`)}</svg>`;
  }

  // The room behind the desks; day or night follows the page's theme (classes .day / .night in style.css).
  const scenery = {
    window: `<svg class="decor window" viewBox="0 0 150 104" aria-hidden="true"><rect width="150" height="104" rx="14" fill="var(--sky)"/><g class="night"><circle cx="114" cy="32" r="13" fill="#f4eccb"/><g fill="#fff"><circle cx="30" cy="28" r="1.8"/><circle cx="58" cy="50" r="1.5"/><circle cx="84" cy="22" r="1.5"/></g></g><g class="day"><circle cx="114" cy="32" r="14" fill="#ffd65c"/><path d="M20 62a12 12 0 0 1 22-7 10 10 0 0 1 16 7z" fill="#fff"/></g><path d="M0 104V84q24-18 48-4t52-6 50 6v10a14 14 0 0 1-14 14H14A14 14 0 0 1 0 90z" fill="var(--hill)"/><path d="M75 0v104" stroke="var(--frame)" stroke-width="5"/><rect x="3" y="3" width="144" height="98" rx="12" fill="none" stroke="var(--frame)" stroke-width="6"/></svg>`,
    shelf: `<svg class="decor shelf" viewBox="0 0 110 76" aria-hidden="true"><rect width="110" height="8" y="66" rx="3" fill="var(--desk)"/>${['#d9695f', '#5b8bd0', '#e9b44c', '#4fa56a', '#8d7bd8'].map((c, i) => `<rect x="${12 + i * 17}" y="${22 + (i % 3) * 6}" width="13" height="${44 - (i % 3) * 6}" rx="2.5" fill="${c}"/>`).join('')}</svg>`,
    plant: `<svg class="decor plant" viewBox="0 0 40 82" aria-hidden="true"><path d="M20 52C4 42-2 22 4 4c14 8 18 26 16 48zM20 52C36 40 44 20 36 0 22 10 16 32 20 52z" fill="#4fa56a"/><path d="M6 50h28l-4 30H10z" fill="#e8e4dc"/></svg>`,
  };

  // What an agent looks like until the CEO picks something: the same figure every time, and a different one
  // for each lead as long as there are enough. `place`: the agent's position among the leads.
  function defaultFor(agent, place) {
    if (agent.role === 'director') return PRESETS[0];
    if (agent.role === 'archivist') return PRESETS[4];
    const rest = PRESETS.filter((_, i) => i !== 0 && i !== 4);
    return rest[Math.max(0, place) % rest.length];
  }

  const any = (list) => list[Math.floor(Math.random() * list.length)];
  function random() {
    const s = { ...any(PRESETS) };
    if (isAnimal(s)) s.coat = any(Object.keys(COAT[s.kind]));
    else Object.assign(s, { hair: any(Object.keys(STYLE)), color: any(Object.keys(HAIR)), skin: any(Object.keys(SKIN)), beard: Math.random() < 0.2 ? 'yes' : 'no' });
    return Object.assign(s, { glasses: Math.random() < 0.35 ? any(['round', 'red', 'sun']) : 'none', extra: any(EXTRAS), shirt: any(COLORS), bg: any(GROUNDS) });
  }
  // which settings the editor offers for a figure: [part, { label, and values (words) or swatch (colours) }]
  function options(s) {
    if (s.kind === 'drawn') return [['bg', LABELS.bg]];
    if (s.kind === 'image') return ['shirt', 'bg'].map((p) => [p, LABELS[p]]);
    const own = isAnimal(s)
      ? [['coat', { label: s.kind === 'dog' ? '品种' : '毛色', values: Object.fromEntries(Object.entries(COAT[s.kind]).map(([k, c]) => [k, c.n])) }]]
      : ['hair', 'color', 'skin', 'beard'].map((p) => [p, LABELS[p]]);
    return [...own, ...['glasses', 'extra', 'shirt', 'bg'].map((p) => [p, LABELS[p]])];
  }
  const known = (s) => s && (s.kind === 'person' || hasPicture(s) || isAnimal(s));

  document.body.insertAdjacentHTML('beforeend', '<svg width="0" height="0" style="position:absolute" aria-hidden="true"><clipPath id="fig-face"><circle cx="60" cy="50" r="36"/></clipPath></svg>');
  return { avatar, desk, scenery, defaultFor, random, options, known, PRESETS };
})();
