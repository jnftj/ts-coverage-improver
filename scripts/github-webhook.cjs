const { existsSync } = require('node:fs');
const { setTimeout: sleep } = require('node:timers/promises');
const { githubResult, githubToken } = require('./github-cli.cjs');
const { readGeneratedWebhookSecret } = require('./webhook-secret.cjs');

const authenticationRequired = 'GitHub CLI authentication is unavailable. Run npm run auth:github.';
const retryDelays = [1000, 2000, 4000, 8000, 16000, 30000];

class RetryableRelayError extends Error {
  constructor(message, { status, retryAt = 0 } = {}) {
    super(message);
    this.status = status;
    this.retryAt = retryAt;
  }
}
class RelaySignInRequired extends RetryableRelayError {
  constructor() {
    super(authenticationRequired);
  }
}

function responseHeader(headers, name) {
  return headers?.match(new RegExp(`^${name}:[ \t]*([^\r\n]+)`, 'im'))?.[1].trim();
}

function request(args, operation, { input, retryMissing = false } = {}) {
  const result = githubResult(['api', '--hostname', 'github.com', ...args, '--include'], { input });
  if (result.status === 4) throw new RelaySignInRequired();
  let responseStatus;
  let headers;
  // gh also includes the HTTP status on failure. Keep only the last page's status.
  const body = (result.stdout ?? '')
    .replace(/^HTTP\/\S+ (\d{3})[^\n]*\n((?:[^\r\n]+\r?\n)*)\r?\n/gm, (_, code, fields) => {
      responseStatus = Number(code);
      headers = fields;
      return '';
    })
    .trim();
  if (result.status !== 0) {
    // A later request in a paginated listing can fail before receiving any headers.
    const status = responseStatus >= 400 ? responseStatus : undefined;
    if (status === 401) throw new RelaySignInRequired();
    const after = responseHeader(headers, 'Retry-After');
    const exhausted = responseHeader(headers, 'X-RateLimit-Remaining') === '0';
    const rateLimited =
      status === 429 ||
      (status === 403 && (after || exhausted || /secondary rate limit/i.test(body)));
    const detail =
      status === undefined ? 'GitHub did not return a response' : `GitHub returned HTTP ${status}`;
    const message = `${operation} failed. ${detail}.`;
    const retryable =
      status === undefined ||
      [408, 409].includes(status) ||
      status >= 500 ||
      rateLimited ||
      (status === 404 && retryMissing);
    if (!retryable) throw new Error(message);

    const now = Date.now();
    const afterTime = /^\d+$/.test(after) ? now + Number(after) * 1000 : Date.parse(after ?? '');
    const reset = exhausted ? Number(responseHeader(headers, 'X-RateLimit-Reset')) * 1000 : 0;
    const retryAt = Math.max(
      Number.isSafeInteger(afterTime) ? afterTime : 0,
      Number.isSafeInteger(reset) ? reset : 0,
    );
    throw new RetryableRelayError(message, {
      status,
      retryAt: rateLimited && retryAt === 0 ? now + 60000 : retryAt,
    });
  }
  return body;
}

function api(method, path, fields, { retryMissing = false } = {}) {
  const args = ['--method', method, path];
  const input = fields === undefined ? undefined : JSON.stringify(fields);
  if (input !== undefined) args.push('--input', '-');
  const output = request(args, `${method} ${path}`, { input, retryMissing });
  return output ? JSON.parse(output) : undefined;
}

function cliHookIds(hooks) {
  const output = request(
    ['--paginate', hooks, '--jq', '.[] | select(.name == "cli") | .id'],
    `Listing ${hooks}`,
  );
  return output.split(/\s+/).filter(Boolean);
}

function relayUrl(value) {
  const url = new URL(value);
  if (url.origin !== 'wss://webhook-forwarder.github.com' || url.username || url.password) {
    throw new Error('GitHub returned an unexpected webhook relay address.');
  }
  return url;
}

async function forward(data, endpoint, signal) {
  const event = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data));
  const headers = new Headers();
  for (const [name, values] of Object.entries(event.Header ?? event.header)) {
    if (
      !['host', 'content-length', 'connection', 'transfer-encoding'].includes(name.toLowerCase())
    ) {
      for (const value of values) headers.append(name, value);
    }
  }
  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: Buffer.from(event.Body ?? event.body, 'base64'),
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  });
  return {
    Status: response.status,
    Header: Object.fromEntries(Array.from(response.headers, ([name, value]) => [name, [value]])),
    Body: Buffer.from(await response.arrayBuffer()).toString('base64'),
    ping: headers.get('x-github-event') === 'ping',
  };
}

async function runRelay({
  url,
  token,
  path,
  endpoint,
  repo,
  signal: stopSignal,
  managed,
  onReady,
}) {
  const connection = new AbortController();
  const signal = AbortSignal.any([stopSignal, connection.signal]);
  const socket = new WebSocket(url, { headers: { Authorization: token } });
  socket.binaryType = 'arraybuffer';
  let ready = false;
  let waitingForPing = false;
  let pending = Promise.resolve();
  let timeout;
  try {
    await new Promise((resolve, reject) => {
      const waitFor = (label) => {
        clearTimeout(timeout);
        timeout = setTimeout(() => reject(new RetryableRelayError(label)), 20000);
      };
      const requestPing = () => {
        if (signal.aborted) return;
        try {
          api('POST', path + '/pings', undefined, { retryMissing: true });
          waitingForPing = true;
          waitFor(
            ready
              ? 'Signed heartbeat ping did not reach the local receiver.'
              : 'Signed ping did not reach the local receiver. Check its port and webhook secret.',
          );
        } catch (error) {
          reject(error);
        }
      };
      waitFor('Timed out connecting to the GitHub webhook relay.');
      if (signal.aborted) return resolve();
      signal.addEventListener('abort', resolve, { once: true });
      socket.addEventListener(
        'open',
        () => {
          try {
            api('PATCH', path, { active: true }, { retryMissing: true });
          } catch (error) {
            reject(error);
            return;
          }
          requestPing();
        },
        { signal },
      );
      socket.addEventListener(
        'message',
        ({ data }) => {
          pending = pending
            .then(async () => {
              if (signal.aborted) return;
              let result;
              try {
                result = await forward(data, endpoint, signal);
              } catch {
                if (signal.aborted) return;
                console.error('Could not forward webhook delivery to the local receiver.');
                result = { Status: 502, Header: {}, Body: '' };
              }
              if (socket.readyState !== WebSocket.OPEN || signal.aborted) return;
              const { ping, ...response } = result;
              socket.send(JSON.stringify(response));
              if (ping && waitingForPing) {
                waitingForPing = false;
                if (response.Status !== 202) {
                  const Failure = response.Status >= 500 ? RetryableRelayError : Error;
                  reject(
                    new Failure(
                      `Local webhook receiver returned HTTP ${response.Status} for the signed ping.`,
                    ),
                  );
                  return;
                }
                clearTimeout(timeout);
                if (!ready) {
                  ready = true;
                  onReady();
                  console.log(
                    'Forwarding GitHub pushes and pull requests for %s. Signed ping accepted.',
                    repo,
                  );
                }
                if (managed) timeout = setTimeout(requestPing, 60000);
              }
            })
            .catch(reject);
        },
        { signal },
      );
      socket.addEventListener(
        'error',
        () => reject(new RetryableRelayError('GitHub webhook relay connection failed.')),
        { signal },
      );
      socket.addEventListener(
        'close',
        () => reject(new RetryableRelayError('GitHub webhook relay disconnected.')),
        { signal },
      );
    });
  } finally {
    clearTimeout(timeout);
    connection.abort();
    socket.close();
  }
}

function createHook(hooks, secret) {
  // Refuse existing CLI hooks, including another user's, and keep only the ID we create.
  const existing = cliHookIds(hooks);
  if (existing.length) throw new Error('A GitHub CLI webhook already exists for this repository.');
  const hook = api('POST', hooks, {
    name: 'cli',
    events: ['push', 'pull_request'],
    active: false,
    config: { content_type: 'json', insecure_ssl: '0', secret },
  });
  if (!Number.isSafeInteger(hook?.id) || hook.id < 1)
    throw new Error('GitHub returned an invalid webhook ID.');
  return hook;
}

function removeHook(hooks, id, repo) {
  try {
    api('DELETE', hooks + '/' + id, undefined, { retryMissing: true });
  } catch (error) {
    if (!(error instanceof RetryableRelayError) || error.status !== 404) throw error;
    // GitHub can remove the hook when the socket disconnects before DELETE reaches it.
    if (cliHookIds(hooks).includes(String(id))) {
      throw new RetryableRelayError(
        `Could not confirm removal of temporary webhook ${id} for ${repo}.`,
      );
    }
  }
}

async function keepRelayConnected({ repo, secret, endpoint, signal, managed }) {
  const hooks = 'repos/' + repo + '/hooks';
  let hook;
  let failures = 0;
  let retryAt = 0;
  let rejectedToken;
  const cleanup = () => {
    if (!hook) return;
    removeHook(hooks, hook.id, repo);
    hook = undefined;
  };
  try {
    while (!signal.aborted) {
      retryAt = 0;
      let readySince;
      let token;
      try {
        token = githubToken();
        if (!token || token === rejectedToken) throw new RelaySignInRequired();
        cleanup();
        hook = createHook(hooks, secret);
        await runRelay({
          url: relayUrl(hook.ws_url),
          token,
          path: hooks + '/' + hook.id,
          endpoint,
          repo,
          signal,
          managed,
          onReady: () => {
            readySince = performance.now();
          },
        });
        return;
      } catch (error) {
        if (signal.aborted) return;
        if (
          !(error instanceof RetryableRelayError) ||
          (!managed && error instanceof RelaySignInRequired)
        )
          throw error;
        if (token && error instanceof RelaySignInRequired) rejectedToken = token;
        retryAt = error.retryAt;
        if (readySince !== undefined && performance.now() - readySince >= 60000) failures = 0;
        if (!managed && failures === retryDelays.length)
          throw new Error(`${error.message} Retry limit reached for ${repo}.`, { cause: error });
        const backoff = retryDelays[Math.min(failures++, retryDelays.length - 1)];
        const delay = Math.max(backoff, Math.ceil((retryAt - Date.now()) / 1000) * 1000);
        const seconds = delay / 1000;
        console.error(
          '%s Retrying %s in %s second%s.',
          error.message,
          repo,
          seconds,
          seconds === 1 ? '' : 's',
        );
        // Node timers accept at most a signed 32-bit millisecond delay.
        for (let remaining = delay; remaining > 0 && !signal.aborted;) {
          const wait = Math.min(remaining, 2 ** 31 - 1);
          await sleep(wait, undefined, { signal }).catch((error) => {
            if (!signal.aborted) throw error;
          });
          remaining -= wait;
        }
      }
    }
  } finally {
    if (hook && retryAt > Date.now()) {
      console.error(
        `Could not confirm removal of temporary webhook ${hook.id} for ${repo} before GitHub's retry deadline.`,
      );
      process.exitCode = 1;
    } else {
      try {
        cleanup();
      } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
      }
    }
  }
}

async function main() {
  const managed = process.argv.includes('--managed');
  if (!managed && existsSync('.env')) process.loadEnvFile('.env');
  const repo = process.env.REPO;
  if (!repo || !/^[a-zA-Z0-9-]+\/(?!\.{1,2}$)[a-zA-Z0-9_.-]+$/.test(repo)) {
    throw new Error('Pass a GitHub repository as REPO=owner/repo.');
  }
  const secret =
    process.env.GITHUB_WEBHOOK_SECRET ?? (managed ? undefined : readGeneratedWebhookSecret());
  if (!secret) throw new Error('Run npm run setup and npm start to start the webhook receiver.');
  const port = Number(process.env.WEBHOOK_PORT ?? 4318);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Choose a valid WEBHOOK_PORT.');
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  if (managed && process.channel) {
    process.once('disconnect', stop);
    process.channel.unref();
    if (!process.connected) stop();
  }
  await keepRelayConnected({
    repo,
    secret,
    endpoint: `http://127.0.0.1:${port}/webhooks/github`,
    signal: controller.signal,
    managed,
  });
}

main().catch((error) => {
  console.error(
    error instanceof SyntaxError || error instanceof TypeError
      ? 'GitHub returned an invalid webhook response.'
      : error.message,
  );
  process.exitCode = 1;
});
