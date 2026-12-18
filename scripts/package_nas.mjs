import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildNasZip } from '../src/nasZip.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const outDir = path.resolve(process.argv[2] || path.join(rootDir, 'dist'));

fs.mkdirSync(outDir, { recursive: true });
const { filename, buffer } = buildNasZip(rootDir);

const versionedPath = path.join(outDir, filename);
const latestPath = path.join(outDir, 'famical-nas-latest.zip');
fs.writeFileSync(versionedPath, buffer);
fs.writeFileSync(latestPath, buffer);

console.log(versionedPath);
console.log(latestPath);
