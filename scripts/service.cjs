const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { closeSync, lstatSync, mkdirSync, openSync, realpathSync, unlinkSync } = require('node:fs');
const { createConnection, createServer } = require('node:net');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const START_TIMEOUT = 30000;
const STOP_TIMEOUT = 30000;
const POLL_INTERVAL = 150;
const LOCK_BUSY_EXIT = 75;

function paths() {
  const root = realpathSync(process.cwd());
  const data = join(root, 'data');
  const user = process.getuid();
  // Unix socket paths have a small OS-dependent length limit. Keep them short even in deep checkouts.
  const directory = `/tmp/tscoverage-${user}`;
  const checkout = createHash('sha256').update(root).digest('hex').slice(0, 32);
  mkdirSync(directory, { mode: 0o700, recursive: true });
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.uid !== user || (stat.mode & 0o077) !== 0)
    throw new Error(`Expected a private directory owned by the current user at ${directory}.`);
  return {
    root,
    data,
    lock: join(data, 'service.lock.sqlite'),
    log: join(data, 'service.log'),
    socket: join(directory, checkout + '.sock'),
  };
}

function request(paths, action) {
  return new Promise((resolve, reject) => {
    const connection = createConnection(paths.socket);
    let response = '';
    connection.setEncoding('utf8');
    connection.setTimeout(2000, () =>
      connection.destroy(new Error('Service control request timed out.')),
    );
    connection.once('connect', () => connection.write(action + '\n'));
    connection.on('data', (chunk) => {
      response += chunk;
    });
    connection.once('error', (error) => {
      if (['ENOENT', 'ECONNREFUSED', 'ENOTSOCK'].includes(error.code)) resolve(undefined);
      else reject(error);
    });
    connection.once('end', () => {
      try {
        resolve(JSON.parse(response));
      } catch {
        reject(new Error('Service control returned an invalid response.'));
      }
    });
  });
}

async function serviceStatus() {
  const location = paths();
  const status = await request(location, 'status');
  return { state: status?.state ?? 'stopped', url: status?.url, log: location.log };
}

async function listenForControl(status, stop) {
  const location = paths();
  const { DatabaseSync } = require('node:sqlite');
  const lock = new DatabaseSync(location.lock);
  try {
    // Keep the OS-backed lock until this supervisor exits. A hard crash releases it.
    lock.exec('BEGIN IMMEDIATE');
  } catch (error) {
    lock.close();
    if (typeof error.errcode === 'number' && (error.errcode & 255) === 5) return false;
    throw error;
  }
  const server = createServer((connection) => {
    let command = '';
    connection.setEncoding('utf8');
    connection.setTimeout(2000, () => connection.destroy());
    connection.on('error', () => connection.destroy());
    connection.on('data', (chunk) => {
      command += chunk;
      if (command.length > 16) return connection.destroy();
      if (!command.endsWith('\n')) return;
      if (command === 'stop\n') stop(0);
      else if (command !== 'status\n') return connection.destroy();
      connection.end(JSON.stringify(status()));
    });
  });
  try {
    if (await request(location, 'status')) {
      lock.close();
      return false;
    }
    try {
      unlinkSync(location.socket);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(location.socket, resolve);
    });
  } catch (error) {
    lock.close();
    throw error;
  }
  // The listener holds the lock until process teardown.
  server.once('close', () => lock.close());
  server.unref();
  process.once('exit', () => {
    try {
      unlinkSync(location.socket);
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Could not remove service socket:', error.message);
    }
  });
  return true;
}

function launch(location) {
  mkdirSync(location.data, { recursive: true });
  const log = openSync(location.log, 'a', 0o600);
  try {
    const child = spawn(process.execPath, [join(__dirname, 'start.cjs'), '--managed-service'], {
      cwd: location.root,
      detached: true,
      stdio: ['ignore', log, log],
    });
    const result = {};
    child.once('error', (error) => {
      result.error = error;
    });
    child.once('exit', (code, signal) => {
      result.exit = code ?? signal;
    });
    child.unref();
    return result;
  } finally {
    closeSync(log);
  }
}

async function start() {
  const location = paths();
  const first = await request(location, 'status');
  if (first?.state === 'stopping') throw new Error('The service is still stopping.');
  const child = first ? undefined : launch(location);
  const deadline = Date.now() + START_TIMEOUT;
  for (let status = first; Date.now() < deadline; status = await request(location, 'status')) {
    if (status?.state === 'running') {
      console.log(`Dashboard at ${status.url}`);
      console.log(`Logs at ${location.log}`);
      return;
    }
    const childExit = child?.exit === LOCK_BUSY_EXIT ? undefined : child?.exit;
    const failure = status ? status.exitCode || undefined : childExit;
    if (failure !== undefined)
      throw new Error(`The service failed to start (${failure}). See ${location.log}.`);
    if (status?.state === 'stopping')
      throw new Error(`The service is stopping. See ${location.log}.`);
    if (child?.error) throw child.error;
    await delay(POLL_INTERVAL);
  }
  throw new Error(`The dashboard did not become ready within 30 seconds. See ${location.log}.`);
}

async function stop() {
  const location = paths();
  if (!(await request(location, 'stop'))) {
    console.log('Service is stopped.');
    return;
  }
  const deadline = Date.now() + STOP_TIMEOUT;
  while (Date.now() < deadline) {
    await delay(POLL_INTERVAL);
    if (!(await request(location, 'status'))) {
      console.log('Service stopped.');
      return;
    }
  }
  throw new Error(`The service is still stopping. See ${location.log}.`);
}

async function main(action) {
  switch (action) {
    case 'start':
      return start();
    case 'stop':
      return stop();
    case 'restart':
      await stop();
      return start();
    case 'status': {
      const { state, url, log } = await serviceStatus();
      console.log(`Service is ${state}.${url ? ` Dashboard at ${url}` : ''}`);
      console.log(`Logs at ${log}`);
      return;
    }
    case 'logs': {
      const { log } = paths();
      try {
        const fd = openSync(log, 'r');
        closeSync(fd);
      } catch (error) {
        if (error.code === 'ENOENT')
          throw new Error(`No service log at ${log}. Start the service first.`, { cause: error });
        throw error;
      }
      const tail = spawn('tail', ['-n', '100', log], { stdio: 'inherit' });
      await new Promise((resolve, reject) => {
        tail.once('error', reject);
        tail.once('exit', (code) =>
          code === 0 ? resolve() : reject(new Error('Unable to read the service log.')),
        );
      });
      return;
    }
    default:
      throw new Error('Usage: node scripts/service.cjs start|stop|status|restart|logs');
  }
}

if (require.main === module) {
  main(process.argv[2]).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { listenForControl, serviceStatus, LOCK_BUSY_EXIT };
