import { readFile, writeFile, rename } from 'node:fs/promises';
import { p } from './paths.js';

const FILE = p('state.json');
const fresh = () => ({ initialized: false, seen: [], history: [], lastMorning: '', lastAuthAlert: 0 });

export async function loadState() {
  try {
    return { ...fresh(), ...JSON.parse(await readFile(FILE, 'utf8')) };
  } catch {
    return fresh();
  }
}

export async function saveState(state) {
  state.seen = state.seen.slice(-3000);
  state.history = state.history.slice(-200);
  const tmp = `${FILE}.tmp`;
  await writeFile(tmp, JSON.stringify(state, null, 2));
  await rename(tmp, FILE); // atomic swap, so a crash can't leave half a file
}
