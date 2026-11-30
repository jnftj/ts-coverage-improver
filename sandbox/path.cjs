function safeRepositoryPath(path) {
  return (
    typeof path === 'string' &&
    path.length <= 512 &&
    !/[\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(path) &&
    !path
      .split('/')
      .some((part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')
  );
}

module.exports = { safeRepositoryPath };
