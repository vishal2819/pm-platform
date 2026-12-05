#!/usr/bin/env node
// Exports OpenCode sessions for this repository from the local OpenCode store into readable
// Markdown. Run with: node scripts/export-opencode-transcript.mjs
//
// why: the assignment asks for the complete AI transcript, and the CLI `opencode export` could
// not see these sessions. This reads the same SQLite store the app writes. It is a dev-machine
// tool; paths and IDs are local.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'ai-transcript', 'raw');
const DB = path.join(os.homedir(), '.local', 'share', 'opencode', 'opencode.db');
const PROJECTS = [
  '5119ad272c22958ed3f2f74d36d56249a87b3421', // pm-platform (sessions live here)
  '9025c895350f8837ef65817ced8fab1facf3fce1', // pm-platform (empty worktree variant)
];
const MAIN = 'ses_dbaa2a498fferKYLQyOlJ3OO6S';
const CRITIQUE = 'ses_dba1a1b38ffeRoG4erZrqS894m';

const db = new DatabaseSync(DB, { readOnly: true });
const sessions = PROJECTS.flatMap((id) =>
  db.prepare('select * from session_v2 where project_id = ? order by time_created').all(id),
);
if (sessions.length === 0) throw new Error('no sessions found for this project');

function partsOf(messageId) {
  return db
    .prepare('select type, data from session_part where message_id = ? order by ordinal')
    .all(messageId)
    .map((p) => ({ type: p.type, data: JSON.parse(p.data) }));
}

function iso(ms) {
  return new Date(ms)
    .toISOString()
    .replace('T', ' ')
    .replace(/\.\d+Z$/, 'Z');
}

function fence(text, lang = '') {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? ['']).map((m) => m.length));
  const ticks = '`'.repeat(longest + 1);
  return `${ticks}${lang}\n${text}\n${ticks}`;
}

function renderSession(session) {
  const out = [];
  out.push(`# Session ${session.id} - ${session.title}`);
  out.push('');
  out.push(`- Created: ${iso(session.time_created)}`);
  out.push(`- Updated: ${iso(session.time_updated)}`);
  out.push(`- Parent session: ${session.parent_id ?? 'none'}`);
  out.push(`- Directory: ${session.directory}`);
  out.push('');
  out.push(
    'This is an unedited export of the conversation (user prompts, assistant replies, tool calls and ' +
      'tool output). Internal reasoning traces are not included; they are model working state, not ' +
      'prompts or replies. Timestamps are UTC.',
  );
  out.push('');
  const messages = db
    .prepare('select * from session_message where session_id = ? order by seq')
    .all(session.id);
  let turn = 0;
  for (const m of messages) {
    const data = JSON.parse(m.data);
    if (m.type === 'user') {
      turn += 1;
      out.push(`## ${turn}. User - ${iso(m.time_created)}`);
      out.push('');
      if (data.text) out.push(fence(data.text));
      else if (data.metadata?.displayText) out.push(fence(data.metadata.displayText));
      out.push('');
      continue;
    }
    if (m.type !== 'assistant') continue;
    const parts = partsOf(m.id);
    const text = parts.filter((p) => p.type === 'text' && p.data.text).map((p) => p.data.text);
    const tools = parts.filter((p) => p.type === 'tool');
    if (text.length === 0 && tools.length === 0) continue;
    out.push(`### Assistant - ${iso(m.time_created)}`);
    out.push('');
    for (const t of text) out.push(t, '');
    for (const t of tools) {
      const d = t.data;
      out.push(`**Tool: ${d.name}**`);
      out.push('');
      if (d.state?.input) out.push(fence(JSON.stringify(d.state.input, null, 2), 'json'), '');
      const content = d.state?.content ?? [];
      for (const c of content) {
        if (c.type === 'text' && typeof c.text === 'string') out.push(fence(c.text), '');
      }
      if (d.state?.status && d.state.status !== 'completed') {
        out.push(`_Tool status: ${d.state.status}_`, '');
      }
    }
  }
  return out.join('\n');
}

const slug = (title) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);

fs.mkdirSync(OUT, { recursive: true });
const roots = sessions.filter((s) => !s.parent_id);
const children = sessions.filter((s) => s.parent_id);
const files = [];

for (const s of roots) {
  const name =
    s.id === MAIN
      ? 'session-main.md'
      : s.id === CRITIQUE
        ? 'session-part1-critique.md'
        : `session-${slug(s.title) || s.id}.md`;
  const file = path.join(OUT, name);
  fs.writeFileSync(file, renderSession(s));
  files.push(file);
}
if (children.length > 0) {
  const file = path.join(OUT, 'session-subagents.md');
  const out = [
    '# Subagent sessions',
    '',
    'Every child session spawned from the main session, in creation order. Each section is an ' +
      'unedited export in the same format as the root sessions.',
    '',
  ];
  for (const s of children) {
    out.push(`\n---\n\n# ${s.title} (${s.id})`, '', `Parent: ${s.parent_id}`, '');
    const body = renderSession(s).split('\n').slice(5).join('\n'); // drop duplicate header block
    out.push(body);
  }
  fs.writeFileSync(file, out.join('\n'));
  files.push(file);
}

for (const f of files) {
  const kb = (fs.statSync(f).size / 1024).toFixed(0);
  console.log(`${path.relative(ROOT, f)} ${kb} kB`);
}
console.log(`${sessions.length} sessions, ${roots.length} root, ${children.length} child`);
