// TumbleYard — entry program for the make.fun physics sandbox bounty.
// Copies game/ and screenshots/ from this repository into the output
// directory and writes dossier.json with buildDossier from the kit's
// vendor/makefun-game.ts (copied unchanged). Standard library only, no
// network, fully deterministic: two runs write the same bytes.
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-game.ts';

const ROOT = dirname(fileURLToPath(import.meta.url));
const OUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

async function copyTree(src: string, dst: string): Promise<void> {
  await mkdir(dst, { recursive: true });
  await cp(src, dst, { recursive: true, dereference: false });
}

async function main(): Promise<void> {
  await mkdir(OUT, { recursive: true });
  await copyTree(join(ROOT, 'game'), join(OUT, 'game'));
  await copyTree(join(ROOT, 'screenshots'), join(OUT, 'screenshots'));
  const dossier = buildDossier(OUT, {
    text_max_bytes: 163840,
    screenshots: { max: 4, max_bytes: 262144 },
    game_max_files: 993,
    game_max_bytes: 48 * 1024 * 1024,
    game_path_max_bytes: 1000
  });
  await writeFile(join(OUT, 'dossier.json'), dossier);
}

await main();
