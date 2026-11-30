import type { Generator } from '../application/ports';
import { generationPrompt } from './generation-prompt';
import { runLocalGenerator } from './local-generator-process';

// CLI auth uses its own credential store. The model only receives the worker's selected text.
const disabled = [
  'shell_tool',
  'unified_exec',
  'shell_snapshot',
  'view_image',
  'computer_use',
  'browser_use',
  'apps',
  'plugins',
  'hooks',
  'multi_agent',
  'goals',
  'image_generation',
  'skill_search',
  'tool_suggest',
  'code_mode_host',
  'workspace_dependencies',
  'sleep_tool',
];
const args = [
  '--no-daemon',
  '-c',
  'cli_auth_credentials_store="file"',
  '-a',
  'never',
  'exec',
  '--ephemeral',
  '--ignore-user-config',
  '--ignore-rules',
  '--skip-git-repo-check',
  '--sandbox',
  'read-only',
  '--enable',
  'skip_host_skill_discovery',
  ...disabled.flatMap((name) => ['--disable', name]),
  '-c',
  'web_search="disabled"',
  '-c',
  'project_doc_max_bytes=0',
  '-c',
  'skills.include_instructions=false',
  '-c',
  'tools.experimental_request_user_input.enabled=false',
  '--color',
  'never',
  '-',
];

export class LocalCodexGenerator implements Generator {
  generate(input: Parameters<Generator['generate']>[0], signal?: AbortSignal): Promise<string> {
    return runLocalGenerator({
      provider: 'codex',
      args,
      profileEnv: ['CODEX_HOME'],
      prompt: generationPrompt(input),
      signal,
      failureMessage:
        'Local Codex generation failed. Check codex login status and the installed CLI version.',
    });
  }
}
