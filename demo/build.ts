// Puts together the page that can be tried without installing anything: the dashboard's own files, and in place of the
// server the recording (record.ts) with a stand-in that answers from it (stand-in.js). Any web server can hold it:
//   node demo/build.ts [folder]
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const here = import.meta.dirname;
const web = join(here, '..', 'web');

// What is different in the files of the dashboard. A text that is no longer there stops the build.
const CHANGES: Record<string, [from: string, to: string][]> = {
  'index.html': [
    ['<script src="../i18n.js"></script>', '<script src="i18n.js"></script>'],
    ['<script src="words.js"></script>', '<script src="words.js"></script>\n  <script src="stand-in.js"></script>'],
    ['<title>Cast</title>', '<title>Cast · Demo</title>\n  <meta name="description" content="You make the calls, agents do the work.">\n  <script>\n    // a link can say the language: ?lang=zh\n    (function () {\n      try {\n        var l = new URLSearchParams(location.search).get(\'lang\');\n        if (l === \'zh\' || l === \'en\') localStorage.setItem(\'lang\', l);\n        if (l) history.replaceState(null, \'\', location.pathname);\n      } catch (e) {}\n    })();\n  </script>'],
    ['<link rel="stylesheet" href="style.css">', '<link rel="stylesheet" href="style.css">\n  <link rel="stylesheet" href="bar.css">'],
  ],
  // the running program is a page next to this one
  'preview.js': [
    ['const originOf = (r) => `http://${location.hostname}:${r.port}`;', "const originOf = () => 'app.html';"],
    ["const framed = location.protocol === 'http:' || ['localhost', '127.0.0.1'].includes(location.hostname);", 'const framed = true;'],
  ],
};

export function build(to: string): void {
  rmSync(to, { recursive: true, force: true });
  mkdirSync(join(to, 'data'), { recursive: true });
  cpSync(join(web, 'desk'), to, { recursive: true });
  cpSync(join(web, 'i18n.js'), join(to, 'i18n.js'));
  for (const name of ['stand-in.js', 'bar.css', 'app.html', 'data/en.json', 'data/zh.json']) cpSync(join(here, name), join(to, name));
  for (const [name, changes] of Object.entries(CHANGES)) {
    let text = readFileSync(join(to, name), 'utf8');
    for (const [from, into] of changes) {
      if (text.split(from).length !== 2) throw new Error(`${name}: not there exactly once: ${from}`);
      text = text.replace(from, () => into);
    }
    writeFileSync(join(to, name), text);
  }
}

if (import.meta.main) {
  const to = process.argv[2] ?? join(here, 'dist');
  build(to);
  console.log(to);
}
