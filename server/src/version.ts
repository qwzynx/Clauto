import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Clauto's version, from the root package.json, so a release bump is one edit (CLAUTO_ROOT: see repoRoot in service.ts). */
export const VERSION: string = JSON.parse(readFileSync(join(process.env.CLAUTO_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), '../..'), 'package.json'), 'utf8')).version;
