#!/usr/bin/env node
// Runs one command under a watchdog, so an unattended step can fail but can
// never wait for ever.
//
//   node scripts/lib/with-timeout.mjs [--stdin inherit] <seconds> -- <command> [<argument> ...]
//
// The command's output, standard error included and in the order written,
// comes out on this process's standard output. Two things end the wait:
//
// - The limit. The command is sent SIGTERM, then SIGKILL after a short
//   grace, and the exit status is 124.
// - The command exiting. This process then returns even if something the
//   command started is still holding its output open, so a pipeline that
//   reads from here (`... | tee log`) always sees end of file.
//
// By default the command gets no standard input and its own process group,
// so the signal reaches everything it started. With `--stdin inherit` it
// keeps this terminal and this process group, for a step a person answers;
// then only the command itself is signalled.
//
// A SIGINT, SIGTERM, or SIGHUP sent to this process is passed on to the
// command, and this process then ends by that same signal, so a shell script
// that is interrupted stops exactly as it would without the watchdog.
//
// Exit status: the command's own; 124 timed out; 127 the command could not
// be started; 128+n the command was killed by signal n; 64 usage error.

import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const TIMED_OUT = 124;

const USAGE = 'usage: node scripts/lib/with-timeout.mjs [--stdin inherit] <seconds> -- <command> [<argument> ...]';

/**
 * Runs `command` and resolves to { status, timedOut, signalled }. `signalled`
 * names the signal this process was sent and passed on, or is null.
 *   seconds       the limit; a positive number
 *   stdin         'closed' (default) or 'inherit'
 *   output        where the command's output goes; default process.stdout
 *   notice        where the watchdog's own message goes; default process.stderr
 *   killGraceMs   SIGTERM to SIGKILL
 *   drainGraceMs  how long after the command exits to wait for output that
 *                 something else still holds open
 */
export function runWithTimeout({
  command,
  args = [],
  seconds,
  stdin = 'closed',
  output = process.stdout,
  notice = process.stderr,
  killGraceMs = 5000,
  drainGraceMs = 2000,
}) {
  return new Promise((resolve) => {
    const ownGroup = stdin !== 'inherit';
    // The shell only joins the two output streams into one pipe, so their
    // order is kept, and then replaces itself with the command.
    const child = spawn('/bin/sh', ['-c', 'exec "$@" 2>&1', 'sh', command, ...args], {
      stdio: [ownGroup ? 'ignore' : 'inherit', 'pipe', 'inherit'],
      detached: ownGroup,
    });

    let timedOut = false;
    let forwarded = null;
    let exited = null;
    let finished = false;
    let killTimer = null;
    let giveUpTimer = null;
    let drainTimer = null;

    const signal = (name) => {
      if (child.pid === undefined) return;
      try {
        process.kill(ownGroup ? -child.pid : child.pid, name);
      } catch {
        // Already gone.
      }
    };

    const limitTimer = setTimeout(() => {
      timedOut = true;
      notice.write(`with-timeout: timed out after ${seconds}s: ${[command, ...args].join(' ')}\n`);
      signal('SIGTERM');
      killTimer = setTimeout(() => {
        signal('SIGKILL');
        // SIGKILL cannot be refused, but the wait still has an end of its own.
        giveUpTimer = setTimeout(() => {
          exited ??= { code: null, signal: 'SIGKILL' };
          finish();
        }, killGraceMs);
      }, killGraceMs);
    }, seconds * 1000);

    // A signal meant for this process is meant for the command too. Without
    // this, interrupting the caller would leave the command running in its
    // own process group.
    const forward = (name) => {
      forwarded = name;
      signal(name === 'SIGPIPE' ? 'SIGTERM' : name);
    };
    const handlers = ['SIGINT', 'SIGTERM', 'SIGHUP'].map((name) => {
      const handler = () => forward(name);
      process.on(name, handler);
      return [name, handler];
    });

    // After a timeout or an interrupt nothing the command started may outlive
    // it. The first signal can miss a process that was being started at that
    // moment, so once the command itself is gone its whole group is ended.
    const sweep = () => {
      if (ownGroup && (timedOut || forwarded !== null)) signal('SIGKILL');
    };

    // The reader went away (for example `tee` was killed). Nobody is left to
    // read the command's output, so the command is stopped, not orphaned.
    const onOutputError = () => forward('SIGPIPE');
    output.on('error', onOutputError);

    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(limitTimer);
      clearTimeout(killTimer);
      clearTimeout(giveUpTimer);
      clearTimeout(drainTimer);
      output.off('error', onOutputError);
      for (const [name, handler] of handlers) process.off(name, handler);
      sweep();
      child.stdout.unpipe(output);
      child.stdout.destroy();

      let status;
      if (timedOut) status = TIMED_OUT;
      else if (forwarded !== null) status = 128 + (os.constants.signals[forwarded] ?? 0);
      else if (exited.signal !== null) status = 128 + (os.constants.signals[exited.signal] ?? 0);
      else status = exited.code ?? 1;
      resolve({ status, timedOut, signalled: forwarded === 'SIGPIPE' ? null : forwarded });
    };

    child.stdout.pipe(output, { end: false });
    child.on('error', (error) => {
      notice.write(`with-timeout: cannot start ${command}: ${error.message}\n`);
      exited = { code: 127, signal: null };
      finish();
    });
    child.on('exit', (code, signalName) => {
      exited = { code, signal: signalName };
      sweep();
      // Output still held open by something the command left behind is not
      // waited for beyond the grace.
      drainTimer = setTimeout(finish, drainGraceMs);
    });
    child.on('close', () => {
      if (exited !== null) finish();
    });
  });
}

function parseArguments(argv) {
  const options = { stdin: 'closed' };
  let index = 0;
  if (argv[index] === '--stdin') {
    if (argv[index + 1] !== 'inherit' && argv[index + 1] !== 'closed') return null;
    options.stdin = argv[index + 1];
    index += 2;
  }
  const seconds = Number(argv[index]);
  if (argv[index] === undefined || !/^\d+(?:\.\d+)?$/.test(argv[index]) || !(seconds > 0)) return null;
  if (argv[index + 1] !== '--' || argv[index + 2] === undefined || argv[index + 2] === '') return null;
  return { ...options, seconds, command: argv[index + 2], args: argv.slice(index + 3) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = parseArguments(process.argv.slice(2));
  if (options === null) {
    console.error(USAGE);
    process.exitCode = 64;
  } else {
    const { status, signalled } = await runWithTimeout(options);
    // No process.exit: output already handed to stdout is written first.
    process.exitCode = status;
    if (signalled !== null) {
      // End the way an interrupted command ends. A shell decides whether to
      // go on with its script by whether its child died of the signal.
      process.stdout.write('', () => process.kill(process.pid, signalled));
    }
  }
}
