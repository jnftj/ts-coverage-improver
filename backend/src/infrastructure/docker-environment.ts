export function dockerEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  // Docker Desktop may use a named context and the user's credential helper for images.
  for (const name of ['PATH', 'HOME', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'TMPDIR'])
    if (process.env[name]) env[name] = process.env[name];
  return env;
}
