import { readFileSync } from 'node:fs';

const file = process.argv[2];
const lines = readFileSync(file, 'utf8').split('\n');
let inFence = false;
const prose = [];
for (const line of lines) {
  const trimmed = line.trim();
  if (trimmed.startsWith('```')) {
    inFence = !inFence;
    continue;
  }
  if (inFence) continue;
  if (trimmed.startsWith('|')) continue; // table
  if (trimmed.startsWith('#')) continue; // heading
  prose.push(line);
}
// The word-count note line itself and the mermaid block (indented, not fenced as ```):
// mermaid was written as ```mermaid fence, so already excluded.
const text = prose.join('\n');
const words = text.match(/[A-Za-z0-9'’-]+/g) || [];
console.log(words.length);
