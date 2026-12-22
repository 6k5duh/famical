import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipEntry {
  name: string;
  data: Buffer;
}

function createZipBuffer(entries: ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const uncompressed = entry.data;
    const compressed = zlib.deflateRawSync(uncompressed, { level: 9 });
    const useDeflate = compressed.length < uncompressed.length;
    const payload = useDeflate ? compressed : uncompressed;
    const method = useDeflate ? 8 : 0;
    const checksum = crc32(uncompressed);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0x21, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x21, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

const NAS_ITEMS = [
  'VERSION',
  'compose.yaml',
  'compose.ghcr.yaml',
  'Dockerfile',
  '.dockerignore',
  'setupmanual.md',
  'README.md',
  'initial-admin.env.example',
  '.env.example',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'server.ts',
  'src',
  'views',
  'static',
  'scripts/manage_users.mjs',
  'scripts/nas-auto-update.sh',
  'native/assets/calendar.dat',
];

function collectFiles(rootDir: string, relPath: string, out: string[]): void {
  const full = path.join(rootDir, relPath);
  if (!fs.existsSync(full)) return;
  const stat = fs.statSync(full);
  if (stat.isDirectory()) {
    const names = fs.readdirSync(full).sort();
    for (const name of names) {
      collectFiles(rootDir, path.posix.join(relPath.replace(/\\/g, '/'), name), out);
    }
  } else if (stat.isFile()) {
    out.push(relPath.replace(/\\/g, '/'));
  }
}

export function buildNasZip(rootDir: string): { version: string; filename: string; buffer: Buffer } {
  const version = fs.readFileSync(path.join(rootDir, 'VERSION'), 'utf8').trim();
  if (!/^[0-9][A-Za-z0-9_.-]{0,127}$/.test(version)) {
    throw new Error('VERSION must be a Docker tag beginning with a digit');
  }

  const relativeFiles: string[] = [];
  for (const item of NAS_ITEMS) {
    collectFiles(rootDir, item, relativeFiles);
  }
  const uniqueSorted = [...new Set(relativeFiles)].sort();

  const entries: ZipEntry[] = uniqueSorted.map((rel) => {
    const full = path.join(rootDir, rel);
    if (rel === 'compose.yaml') {
      let compose = fs.readFileSync(full, 'utf8');
      compose = compose.replaceAll('${FAMICAL_VERSION:+versioned}', 'versioned');
      compose = compose.replace(/\$\{FAMICAL_VERSION:-[^}]*\}/g, version);
      return { name: rel, data: Buffer.from(compose, 'utf8') };
    }
    return { name: rel, data: fs.readFileSync(full) };
  });

  return {
    version,
    filename: `famical-nas-${version}.zip`,
    buffer: createZipBuffer(entries),
  };
}
