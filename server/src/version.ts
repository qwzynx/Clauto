import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Clauto's version, from the root package.json, so a release bump is one edit. */
export const VERSION: string = JSON.parse(readFileSync(join(resolve(dirname(fileURLToPath(import.meta.url)), '../..'), 'package.json'), 'utf8')).version;
