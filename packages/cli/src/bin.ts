#!/usr/bin/env node
import { runCli } from './cli.js';

// node:sqlite (used by memory) prints an ExperimentalWarning on Node 22. It says nothing the
// person can act on, so the CLI hides that one warning and passes every other through.
const emitWarning = process.emitWarning.bind(process) as (...args: unknown[]) => void;
process.emitWarning = ((warning: unknown, ...rest: unknown[]) => {
  const text = warning instanceof Error ? warning.message : String(warning);
  if (text.startsWith('SQLite is an experimental feature')) {
    return;
  }
  emitWarning(warning, ...rest);
}) as typeof process.emitWarning;

const code = await runCli(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  cwd: process.cwd(),
  env: process.env,
});
process.exitCode = code;
