import { gzipSync } from 'node:zlib';

const BLOCK = 512;

function octal(value, width) {
  return `${value.toString(8).padStart(width - 1, '0')}\0`;
}

function header(name, size, mode) {
  const buf = Buffer.alloc(BLOCK, 0);
  let nameBytes = Buffer.from(name, 'utf8');
  let prefix = '';
  if (nameBytes.length > 100) {
    // Split a long path across ustar prefix/name at a slash boundary.
    const text = name;
    let cut = -1;
    for (let i = text.length - 1; i > 0; i -= 1) {
      if (text[i] === '/' && Buffer.byteLength(text.slice(0, i)) <= 155 && Buffer.byteLength(text.slice(i + 1)) <= 100) { cut = i; break; }
    }
    if (cut < 0) throw new Error(`tar path too long: ${name}`);
    prefix = text.slice(0, cut);
    nameBytes = Buffer.from(text.slice(cut + 1), 'utf8');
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

/** Build a deterministic ustar archive from `{name, data, mode}` entries, gzip-compressed. */
export function tarGz(entries) {
  const parts = [];
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data ?? ''), 'utf8');
    parts.push(header(entry.name, data.length, entry.mode ?? 0o644));
    parts.push(data);
    const pad = (BLOCK - (data.length % BLOCK)) % BLOCK;
    if (pad) parts.push(Buffer.alloc(pad, 0));
  }
  parts.push(Buffer.alloc(BLOCK * 2, 0));
  return gzipSync(Buffer.concat(parts), { level: 6 });
}
