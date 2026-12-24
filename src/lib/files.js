// Filesystem locations — static assets and runtime upload dirs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_DIR } from '../db.js';

// Repo layout is <root>/src/lib/../../public; a --build-sea bundle flattens
// src/ to the VFS mount root, where lib/../public is the hit.
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PUB = [path.join(HERE, '..', '..', 'public'), path.join(HERE, '..', 'public')].find(p => fs.existsSync(p));
export const CARDS_DIR = path.join(DATA_DIR, 'cards');
fs.mkdirSync(CARDS_DIR, { recursive: true });
export const BG_DIR = path.join(DATA_DIR, 'bg');
fs.mkdirSync(BG_DIR, { recursive: true });
export const MSGIMG_DIR = path.join(DATA_DIR, 'msgimg');
fs.mkdirSync(MSGIMG_DIR, { recursive: true });
