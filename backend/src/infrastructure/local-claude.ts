import type { Generator } from '../application/ports';
import { generationPrompt } from './generation-prompt';
import { runLocalGenerator } from './local-generator-process';

const args = [
  '--print',
  '--safe-mode',
  '--setting-sources',
  '',
  '--strict-mcp-config',
  '--mcp-config',
  '{"mcpServers":{}}',
  '--settings',
  '{"disableAllHooks":true,"disableClaudeAiConnectors":true}',
  '--tools',
  '',
  '--disallowed-tools',
  '*',
  '--permission-mode',
  'dontAsk',
  '--no-chrome',
  '--disable-slash-commands',
  '--no-session-persistence',
  '--output-format',
  'text',
];

export class LocalClaudeGenerator implements Generator {
  generate(input: Parameters<Generator['generate']>[0], signal?: AbortSignal): Promise<string> {
    return runLocalGenerator({
      provider: 'claude',
      args,
      // Claude uses USER to locate its saved macOS Keychain login.
      profileEnv: ['CLAUDE_CONFIG_DIR', 'USER'],
      prompt: generationPrompt(input),
      signal,
      failureMessage:
        'Local Claude generation failed. Check claude auth status and the installed CLI version.',
    });
  }
}
