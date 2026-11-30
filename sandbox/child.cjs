const { spawn } = require('node:child_process');

// Stdout is reserved for structured output when a caller requests it.
async function runChild(file, args, { timeout, captureStdout = false }) {
  const child = spawn(file, args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let tail = Buffer.alloc(0);
  let bytes = 0;
  const stdout = [];
  let failure;
  function killGroup() {
    if (child.pid !== undefined) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch (error) {
        if (error.code !== 'ESRCH') failure ??= error;
      }
    }
  }
  child.once('exit', killGroup);
  const stop = (message, code) => {
    failure ??= Object.assign(new Error(message), { code });
    killGroup();
    // Grandchildren may still hold the pipes open even after the direct child has exited.
    child.stdout.destroy();
    child.stderr.destroy();
  };
  const capture = (chunk) => {
    tail = Buffer.concat([tail, chunk.subarray(-8192)]).subarray(-8192);
  };
  child.stderr.on('data', capture);
  child.stdout.on('data', (chunk) => {
    if (!captureStdout) {
      capture(chunk);
      return;
    }
    bytes += chunk.length;
    if (bytes <= 3_000_000) stdout.push(chunk);
    else stop('Output exceeded the 3 MB limit');
  });
  const timer = setTimeout(
    () => stop(`Timed out after ${timeout / 1000} seconds`, 'CHILD_TIMEOUT'),
    timeout,
  );
  try {
    const { code, signal } = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    if (failure) throw failure;
    if (code === null)
      throw Object.assign(Error('Child process terminated by ' + (signal || 'an unknown signal')), {
        code: signal === 'SIGKILL' ? 'CHILD_KILLED' : 'CHILD_SIGNAL',
      });
    if (code !== 0)
      throw Object.assign(new Error(`Child process exited with code ${code}`), {
        code: 'CHILD_EXIT',
      });
    return Buffer.concat(stdout).toString('utf8');
  } catch (error) {
    if (tail.length) process.stderr.write(tail);
    process.stderr.write('\n' + error.message + '\n');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { runChild };
