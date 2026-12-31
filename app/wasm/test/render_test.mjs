// Test « natif = WASM » : chaque modele fourni (app/templates/*.qr, relu, jamais modifie) est rendu par le
// moteur natif (qrprotec-label-render) et par le module WebAssembly du bureau, avec les memes valeurs d'apercu ;
// les deux images doivent etre identiques au pixel pres. Voir docs/technique/web-bureau-editeur.md.
//
//   node app/wasm/test/render_test.mjs <label-render.js> <qrprotec-label-render>
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [modulePath, nativePath] = process.argv.slice(2);
if (!modulePath || !nativePath) {
  console.error('usage : node render_test.mjs <label-render.js> <qrprotec-label-render>');
  process.exit(2);
}
const templates = resolve(dirname(fileURLToPath(import.meta.url)), '../../templates');
const title = 'PROTECTION CIVILE\nPARIS CENTRE'; // titre par defaut des Reglages du poste
const cases = [['', ''], ['https://qrprotec.example.org/', 'PC']]; // codes d'exemple : sans, puis avec antenne

const require = createRequire(import.meta.url);
const factory = require(resolve(modulePath));
const module = await factory({ locateFile: (file) => join(dirname(resolve(modulePath)), file) });

// images des modeles dans /templates/images du module, comme le bureau le fera
module.FS.mkdirTree('/templates/images');
for (const name of readdirSync(join(templates, 'images')))
  module.FS.writeFile(`/templates/images/${name}`, readFileSync(join(templates, 'images', name)));
module.setTemplatesDir('/templates');

const files = readdirSync(templates).filter((name) => name.endsWith('.qr')).sort();
let failures = 0;
for (const [url, prefix] of cases) {
  module.configure(url, prefix);
  for (const file of files) {
    const path = join(templates, file);
    const text = readFileSync(path, 'utf8');
    const out = execFileSync(nativePath, [path, title, url, prefix], { encoding: 'utf8', maxBuffer: 1 << 28 });
    const [size, hex] = out.trim().split('\n');
    const [width, height] = size.split(' ').map(Number);
    const native = Buffer.from(hex, 'hex');
    const wasm = module.render(text, '', title);
    const label = `${file}${prefix ? ` (${prefix})` : ''}`;
    if (!wasm.ok) {
      console.error(`ECHEC ${label} : ${wasm.error}`);
      failures++;
      continue;
    }
    if (wasm.width !== width || wasm.height !== height) {
      console.error(`ECHEC ${label} : ${wasm.width}x${wasm.height} au lieu de ${width}x${height}`);
      failures++;
      continue;
    }
    let differ = 0;
    for (let i = 0; i < native.length; i++) if (native[i] !== wasm.pixels[i]) differ++;
    if (differ) {
      console.error(`ECHEC ${label} : ${differ} pixels differents sur ${native.length}`);
      failures++;
    } else {
      console.log(`ok ${label} ${width}x${height}`);
    }
    const normalized = JSON.parse(module.normalize(text));
    if (!normalized.ok) {
      console.error(`ECHEC ${label} : lecture ${normalized.error}`);
      failures++;
    }
  }
}
if (!JSON.parse(module.categories()).categories.length) {
  console.error('ECHEC : aucun usage');
  failures++;
}
console.log(failures ? `${failures} echec(s)` : `${files.length * cases.length} rendus identiques`);
process.exit(failures ? 1 : 0);
