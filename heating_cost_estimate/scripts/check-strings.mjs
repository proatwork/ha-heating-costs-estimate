// R39 / AC50: user-visible text of the web page must come only from src/ui/strings.ts.
// Flags string literals that look like words (two words or a capitalised word) in src/ui/**/*.ts
// other than strings.ts, and any text between tags in public/index.html.
// Mark a deliberate non-text literal with a trailing `// strings-ok` comment.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const UI_DIR = join(ROOT, 'src/ui');
const RESOURCE = join(UI_DIR, 'strings.ts');
const HTML = join(ROOT, 'public/index.html');
const LITERAL = /(['"`])((?:\\.|(?!\1).)*)\1/g;
const LOOKS_LIKE_TEXT = /[A-Za-z]{2,}\s+[A-Za-z]{2,}|^[A-Z][a-z]{2,}/;

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : path.endsWith('.ts') ? [path] : [];
  });
}

const problems = [];
for (const file of files(UI_DIR)) {
  if (file === RESOURCE) continue;
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, i) => {
      const code = line.trim();
      if (code.startsWith('//') || code.startsWith('*') || code.startsWith('import ')) return;
      if (line.includes('// strings-ok')) return;
      for (const [, , text] of line.matchAll(LITERAL)) {
        if (LOOKS_LIKE_TEXT.test(text)) problems.push(`${relative(ROOT, file)}:${i + 1}: ${text}`);
      }
    });
}
try {
  const html = readFileSync(HTML, 'utf8').replace(/<(script|style)[\s\S]*?<\/\1>/g, '');
  for (const [, text] of html.matchAll(/>([^<]*)</g)) {
    if (/[A-Za-z]{2,}/.test(text)) problems.push(`public/index.html: ${text.trim()}`);
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

if (problems.length > 0) {
  console.error(`User-visible text outside src/ui/strings.ts:\n${problems.join('\n')}`);
  process.exit(1);
}
console.log('check:strings: ok');
