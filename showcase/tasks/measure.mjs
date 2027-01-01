import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { encode } from '../../tools/node_modules/gpt-tokenizer/esm/encoding/o200k_base.js';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const count = file => encode(read(file)).length;
const lakon = count('tasks.lakon');
const client = count('Tasks.tsx');
const server = count('server.ts');
const typescript = client + server;
const saved = (100 * (1 - lakon / typescript)).toFixed(1) + '%';
console.log({ lakon, client, server, typescript, saved });
assert.ok(read('../../README.md').includes('\n' + read('tasks.lakon') + '```'));
