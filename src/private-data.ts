import { git } from './git.ts';

// What a release would make public that may be meant for nobody else: phone numbers, addresses, numbers of identity
// cards and keys. Looked for in the lines that it adds, by their form alone: a reminder for the CEO, no proof.

export type Private = { kind: 'phone' | 'email' | 'address' | 'id' | 'key'; path: string; line: number; shown: string };
export type Found = { items: Private[]; unread: string[] }; // unread: new documents that nobody has looked into

const PHONE = [
  /(?<![\w.+#/-])(?:\+?86[- ]?)?1[3-9]\d[- ]?\d{4}[- ]?\d{4}(?![\w-])/g,
  /(?<![\w.+#/-])(?:\+?1[-. ])?(?:\(\d{3}\) ?|\d{3}[-. ])\d{3}[-. ]\d{4}(?![\w-])/g,
  /(?<![\w.)\]])\+\d{1,3}[ -]?\(?\d{1,4}\)?(?:[ -]?\d{2,4}){2,4}(?![\w-])/g,
];
const EMAIL = /(?<![\w.+/-])[\w.+-]+@(?:[\w-]+\.)+[A-Za-z]{2,}(?![\w-])/g;
const ADDRESS = [
  /[\u4e00-\u9fff]{2,}(?:路|街|大道|巷|弄|胡同) ?\d+ ?(?:号|弄)/g,
  /(?<![\w.#-])\d{1,5} (?:[A-Z][a-z]+ ){1,3}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct)(?![\w-])/g,
];
const ID = /(?<![\w.-])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![\w-])/g;
const KEY = [
  /-{5}BEGIN (?:[A-Z]+ )*PRIVATE KEY-{5}/g,
  /(?<![\w-])(?:(?:sk|xox[abprs])-[\w-]{20,}|(?:gh[pousr]|github_pat)_\w{30,}|(?:AKIA)[0-9A-Z]{16}|(?:AIza)[\w-]{35})/g,
];

const MADE_UP = {
  phone: (v: string) => /55501\d\d$/.test(v) || v.endsWith('13800138000') || /(\d)\1{6,}$|12345678?9?0?$|01234567/.test(v),
  email: (v: string) => /@(?:.+\.)?example\.\w+$|\.(?:example|test|invalid|localhost)$|^(?:git|you|your|your\.?name|name|user|username|test|someone|email|no-?reply)@|noreply/i.test(v)
    || /\.(?:png|jpe?g|gif|webp|avif|svg|ico|css|m?[jt]sx?|json|html?|vue|md)$/i.test(v),
  // the last place is worked out from the others
  id: (v: string) => '10X98765432'[[...v.slice(0, 17)].reduce((n, c, i) => n + Number(c) * (2 ** (17 - i) % 11), 0) % 11] !== v[17].toUpperCase(),
};
const LOCKS = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|[^/]+\.lock|go\.sum)$|\.(?:svg|map)$|\.min\.\w+$/;
const TRIED = /(?:^|\/)(?:tests?|__tests__|fixtures?|vendor)\/|\.(?:test|spec)\.\w+$/; // made up for a test
const DOCUMENT = /\.(?:pdf|docx?|xlsx?|pptx?|pages|numbers|key)$/i;
const MAX = 200;

// Never the whole of it: what this says is kept, and read by others.
const part = (v: string): string => (v.length < 8 ? `${v.slice(0, 2)}…` : `${v.slice(0, 3)}…${v.slice(-2)}`);

type Seen = Private & { value: string };
function inLine(text: string, path: string, line: number): Seen[] {
  const all: Seen[] = [];
  const look = (kind: Private['kind'], forms: RegExp[], madeUp: (v: string) => boolean = () => false, show = part) => {
    for (const form of forms) for (const [value] of text.matchAll(form))
      if (!madeUp(value) && !all.some((x) => x.value.includes(value))) all.push({ kind, path, line, value, shown: show(value) });
  };
  look('key', KEY, undefined, (v) => `${v.slice(0, 4)}…`);
  if (TRIED.test(path)) return all;
  look('id', [ID], MADE_UP.id);
  look('phone', PHONE, (v) => MADE_UP.phone(v.replace(/\D/g, '')));
  look('email', [EMAIL], MADE_UP.email, (v) => `${v.slice(0, 2)}…${v.slice(v.indexOf('@'))}`);
  look('address', ADDRESS);
  return all;
}

export async function privateIn(repo: string, base: string, sha: string): Promise<Found> {
  const range = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', base, sha];
  const [diff, added] = await Promise.all([
    git(repo, '-c', 'core.quotepath=false', 'diff', '-U0', ...range),
    git(repo, 'diff', '--name-only', '--diff-filter=AM', '-z', ...range),
  ]);
  const seen = new Map<string, Seen>();
  let [path, line] = ['', 0];
  for (const l of diff.split('\n')) {
    if (l.startsWith('+++ ')) path = l.replace(/^\+\+\+ (?:"?b\/)?/, '').replace(/"?\t?$/, '');
    else if (l.startsWith('@@')) line = Number(/\+(\d+)/.exec(l)?.[1] ?? 0);
    else if (l.startsWith('+')) {
      if (!LOCKS.test(path) && seen.size < MAX) for (const x of inLine(l.slice(1, 5000), path, line)) if (!seen.has(x.value)) seen.set(x.value, x);
      line++;
    }
  }
  // what is public already is no news
  const known = seen.size ? await git(repo, 'grep', '-hoIF', ...[...seen.keys()].flatMap((v) => ['-e', v]), base).catch(() => '') : '';
  const before = new Set(known.split('\n'));
  return {
    items: [...seen.values()].filter((x) => !before.has(x.value)).map(({ value: _, ...x }) => x),
    unread: added.split('\0').filter((f) => DOCUMENT.test(f)),
  };
}

// For the release card.
export function privateLines({ items, unread }: Found, words: (en: string, zh: string) => string): string[] {
  const names = {
    phone: words('phone number', '电话号码'), email: words('e-mail address', '邮箱'), address: words('street address', '住址'),
    id: words('identity card number', '身份证号'), key: words('secret key', '密钥'),
  };
  const MANY = 8;
  const list = items.slice(0, MANY).map((x) => words(`${names[x.kind]} ${x.shown} (${x.path}:${x.line})`, `${names[x.kind]} ${x.shown}（${x.path}:${x.line}）`));
  return [
    ...(items.length ? [`⚠️ ${words('**This release makes public:** ', '**上线后会公开**：')}${list.join(words(', ', '、'))}${items.length > MANY ? ' …' : ''}`] : []),
    ...(unread.length ? [`⚠️ ${words('**Documents whose content nobody has checked for personal data:** ', '**以下文件的内容没有检查过是否含个人信息**：')}${unread.slice(0, MANY).join(words(', ', '、'))}${unread.length > MANY ? ' …' : ''}`] : []),
  ];
}
