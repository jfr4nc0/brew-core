#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildBrewTimeline } from '../dist/index.js';

const args = process.argv.slice(2);
// Offline recipe planning needs only Node; account/voice tools are optional Python clients.
if (args[0] === 'timeline') {
  const fileAt = args.indexOf('--file');
  const outAt = args.indexOf('--output');
  if (fileAt < 0 || !args[fileAt + 1] || (outAt >= 0 && !args[outAt + 1])) {
    console.error('Usage: brew-assistant timeline --file recipe.json [--output timeline.json]');
    process.exitCode = 1;
  } else {
    try {
      const recipe = JSON.parse(await readFile(args[fileAt + 1], 'utf8'));
      const plan = buildBrewTimeline(recipe.data ? { ...recipe.data, name: recipe.name } : recipe);
      const json = JSON.stringify(plan, null, 2) + '\n';
      if (outAt >= 0) await writeFile(args[outAt + 1], json, { mode: 0o600 });
      else process.stdout.write(json);
    } catch (error) {
      console.error(`Cannot prepare timeline: ${error.message}`);
      process.exitCode = 1;
    }
  }
} else {
  const child = spawn('python3', [fileURLToPath(new URL('../assistant/solarpunk.py', import.meta.url)), ...args], { stdio: 'inherit' });
  child.on('error', () => { console.error('Account assistant requires Python 3.11+.'); process.exitCode = 1; });
  child.on('exit', code => { process.exitCode = code ?? 1; });
}
