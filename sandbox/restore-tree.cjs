const fs = require('node:fs');
const { dirname } = require('node:path');
const { safeRepositoryPath } = require('./path.cjs');

module.exports = async function restoreTree(input) {
  function entry(header) {
    const [path, size, executable] = JSON.parse(header.toString('utf8'));
    if (!safeRepositoryPath(path) || !Number.isSafeInteger(size) || size < 0)
      throw Error('Invalid checkout entry');
    fs.mkdirSync(dirname(path), { recursive: true });
    return { path, size, fd: fs.openSync(path, 'wx', executable ? 0o755 : 0o644) };
  }
  const paths = [];
  let header = Buffer.alloc(0);
  let fd;
  let remaining = 0;
  function closeEntry() {
    fs.closeSync(fd);
    fd = undefined;
  }
  function writeChunk(chunk, length) {
    let written = 0;
    while (written < length) written += fs.writeSync(fd, chunk, written, length - written);
  }
  try {
    for await (let chunk of input) {
      while (chunk.length) {
        if (remaining) {
          const length = Math.min(chunk.length, remaining);
          writeChunk(chunk, length);
          remaining -= length;
          chunk = chunk.subarray(length);
          if (!remaining) closeEntry();
          continue;
        }
        const end = chunk.indexOf(10);
        header = Buffer.concat([header, end === -1 ? chunk : chunk.subarray(0, end)]);
        if (header.length > 4096) throw Error('Invalid checkout header');
        if (end === -1) break;
        const next = entry(header);
        const { path, size } = next;
        fd = next.fd;
        paths.push(path);
        header = Buffer.alloc(0);
        remaining = size;
        chunk = chunk.subarray(end + 1);
        if (!remaining) closeEntry();
      }
    }
    if (remaining || header.length) throw Error('Incomplete checkout');
    return paths;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
};
