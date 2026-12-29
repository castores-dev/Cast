import { parse } from 'yaml';

// The yaml library keeps comments, but it lays lists and long lines out its own way, so that saving one
// setting used to reflow half a file. This puts every changed stretch of lines back as it was, unless
// that would change what the file says.
export function keepLayout(before: string, after: string): string {
  const want = JSON.stringify(parse(after));
  const says = (text: string) => {
    try {
      return JSON.stringify(parse(text)) === want;
    } catch {
      return false;
    }
  };
  const parts = compare(before.split('\n'), after.split('\n'));
  const text = () => parts.flatMap((p) => p.now).join('\n');
  for (const p of parts) {
    if (p.was === p.now) continue;
    const now = p.now;
    if (!candidates(p.was, now).some((c) => says(((p.now = c), text())))) p.now = now;
  }
  return text();
}

// What a stretch could look like, the most of the old lines first: all of them, or what is new before or after them.
function candidates(was: string[], now: string[]): string[][] {
  const out = [was];
  if (was.length * now.length > 400) return out;
  for (let keep = was.length; keep > 0; keep--)
    for (let cut = now.length - 1; cut > 0; cut--) out.push([...was.slice(0, keep), ...now.slice(cut)], [...now.slice(0, now.length - cut), ...was.slice(was.length - keep)]);
  return out;
}

type Part = { was: string[]; now: string[] }; // the same array twice: unchanged

// The two files side by side, along their longest common subsequence of lines.
function compare(a: string[], b: string[]): Part[] {
  const common = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) common[i][j] = a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
  const parts: Part[] = [];
  let [i, j] = [0, 0];
  while (i < a.length || j < b.length) {
    const [was, now]: [string[], string[]] = [[], []];
    while ((i < a.length || j < b.length) && a[i] !== b[j]) {
      if (j >= b.length || (i < a.length && common[i + 1][j] >= common[i][j + 1])) was.push(a[i++]);
      else now.push(b[j++]);
    }
    // line by line where they pair up, so that one real change does not hold back the lines around it
    if (was.length === now.length) was.forEach((line, k) => parts.push({ was: [line], now: [now[k]] }));
    else parts.push({ was, now });
    if (i < a.length && j < b.length) {
      const same = [a[i++]];
      parts.push({ was: same, now: same });
      j++;
    }
  }
  return parts;
}
