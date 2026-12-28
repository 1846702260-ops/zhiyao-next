import { gzipSync } from 'node:zlib';

export const BLOCK = 512;

function octal(value, width) {
  const text = value.toString(8);
  if (text.length > width - 1) throw new Error('tar field overflow');
  return `${text.padStart(width - 1, '0')}\0`;
}

export function tarHeader(name, size, mode = 0o644) {
  const buf = Buffer.alloc(BLOCK, 0);
  let nameBytes = Buffer.from(name, 'utf8');
  let prefix = '';
  if (nameBytes.length > 100) {
    // Split a long path across ustar prefix/name at a slash boundary.
    let cut = -1;
    for (let i = name.length - 1; i > 0; i -= 1) {
      if (name[i] === '/' && Buffer.byteLength(name.slice(0, i)) <= 155 && Buffer.byteLength(name.slice(i + 1)) <= 100) { cut = i; break; }
    }
    if (cut < 0) throw new Error(`tar path too long: ${name}`);
    prefix = name.slice(0, cut);
    nameBytes = Buffer.from(name.slice(cut + 1), 'utf8');
  }
  nameBytes.copy(buf, 0);
  buf.write(octal(mode, 8), 100, 'ascii');
  buf.write(octal(0, 8), 108, 'ascii');
  buf.write(octal(0, 8), 116, 'ascii');
  buf.write(octal(size, 12), 124, 'ascii');
  buf.write(octal(0, 12), 136, 'ascii');
  buf.fill(0x20, 148, 156);
  buf.write('0', 156, 'ascii');
  buf.write('ustar\0', 257, 'ascii');
  buf.write('00', 263, 'ascii');
  Buffer.from(prefix, 'utf8').copy(buf, 345);
  let sum = 0;
  for (const byte of buf) sum += byte;
  buf.write(octal(sum, 8), 148, 'ascii');
  return buf;
}

export function tarPadding(size) {
  const pad = (BLOCK - (size % BLOCK)) % BLOCK;
  return pad ? Buffer.alloc(pad, 0) : null;
}

/** In-memory gzip tar for small archives/tests; production downloads use streaming tar+gzip. */
export function tarGz(entries) {
  const parts = [];
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data ?? ''), 'utf8');
    parts.push(tarHeader(entry.name, data.length, entry.mode ?? 0o644));
    parts.push(data);
    const pad = tarPadding(data.length);
    if (pad) parts.push(pad);
  }
  parts.push(Buffer.alloc(BLOCK * 2, 0));
  return gzipSync(Buffer.concat(parts), { level: 6 });
}
