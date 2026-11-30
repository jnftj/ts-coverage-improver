const { randomBytes } = require('node:crypto');
const { linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { parseEnv } = require('node:util');

const secretFile = '.env.webhook';
const secretKey = 'GITHUB_WEBHOOK_SECRET';

function readGeneratedWebhookSecret() {
  let contents;
  try {
    contents = readFileSync(secretFile, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  const secret = parseEnv(contents)[secretKey];
  if (!/^[0-9a-f]{64}$/.test(secret ?? '')) {
    throw new Error(
      'The generated webhook secret file is invalid. Restore it or set GITHUB_WEBHOOK_SECRET.',
    );
  }
  return secret;
}

function setupWebhookSecret() {
  if (readGeneratedWebhookSecret()) return;
  const directory = mkdtempSync('.webhook-setup-');
  try {
    const draft = join(directory, secretFile);
    writeFileSync(draft, secretKey + '=' + randomBytes(32).toString('hex') + '\n', { mode: 0o600 });
    // Publish a complete file without replacing a secret created by another setup process.
    try {
      linkSync(draft, secretFile);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      readGeneratedWebhookSecret();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (require.main === module) {
  setupWebhookSecret();
  console.log('Local webhook signing secret is ready.');
}

module.exports = { readGeneratedWebhookSecret };
