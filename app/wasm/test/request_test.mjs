// Apercu avant impression du bureau (app/wasm/request_api.cpp) : les etiquettes d'une demande, faites dans le module
// WebAssembly par le code du poste (app/src/app/label_jobs.cpp), avec les modeles fournis (app/templates/*.qr, relus,
// jamais modifies) ; chaque etiquette est aussi rendue par render (meme document, memes pixels attendus).
//
//   node app/wasm/test/request_test.mjs <label-render.js>
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [modulePath] = process.argv.slice(2);
if (!modulePath) {
  console.error('usage : node request_test.mjs <label-render.js>');
  process.exit(2);
}
const templates = resolve(dirname(fileURLToPath(import.meta.url)), '../../templates');
const require = createRequire(import.meta.url);
const module = await require(resolve(modulePath))({ locateFile: (file) => join(dirname(resolve(modulePath)), file) });
module.FS.mkdirTree('/templates/images');
for (const name of readdirSync(join(templates, 'images')))
  module.FS.writeFile(`/templates/images/${name}`, readFileSync(join(templates, 'images', name)));
module.setTemplatesDir('/templates');

// modele de chaque usage : le premier fichier fait pour lui, comme le poste sans reglage
const models = {};
for (const file of readdirSync(templates).filter((name) => name.endsWith('.qr')).sort()) {
  const text = readFileSync(join(templates, file), 'utf8');
  const usage = JSON.parse(text).category;
  if (!(usage in models)) models[usage] = text;
}
const context = { today: '31/12/2026', printed_by: 'Hippolyte M.', title: 'PROTECTION CIVILE\nPARIS CENTRE' };
let failures = 0;
const check = (ok, what) => { if (!ok) { console.error(`ECHEC ${what}`); failures++; } else console.log(`ok ${what}`); };

const item = (iid, style, extra = {}) => ({ iid, type: 'compre', type_name: 'Compresses', label_style: style,
  peremption: '2027-12-31', url: `https://qrprotec.example.org/item?id=${iid}`, tasks: [], ...extra });
const reprint = { kind: 'reprint', items: [item('a1', 'qr'), item('a2', 'barcode'), item('a3', 'qr', { tasks: ['Gonfler'] })] };
const usages = JSON.parse(module.requestUsages(JSON.stringify(reprint)));
check(usages.ok && usages.usages.includes('item_barcode') && usages.usages.includes('task_item'), 'usages d\'une réimpression');

const preview = module.requestPreview(JSON.stringify(reprint), JSON.stringify(models), JSON.stringify(context));
check(preview.ok && preview.jobs.length === 3, 'trois étiquettes');
check(preview.jobs.map((job) => job.usage).join() === 'item,item_barcode,task_item', 'modèle selon le style et les tâches');
check(preview.jobs.every((job) => job.ok && job.pixels.length === job.width * job.height), 'rendues');
check(preview.jobs[0].description === 'Remplacement 1/3', 'description comme au poste');

const lot = { kind: 'lot', options: { public: true, key: true, locations: ['Poche'], copies: 2 },
  lot_data: { id: 'sacpse00000001', name: 'Sac A', public_url: 'https://qrprotec.example.org/lot?l=PC1',
    private_url: 'https://qrprotec.example.org/verif?l=PC1&key=APERCU', requirements: [{ location: 'Poche', type_name: 'Compresses', required: 4 }] } };
const lotPreview = module.requestPreview(JSON.stringify(lot), JSON.stringify(models), JSON.stringify(context));
check(lotPreview.ok && lotPreview.jobs.map((job) => job.usage).join() === 'lot_public,lot_private,lot_location,lot_location',
  'étiquettes d\'un lot : publique, clé, emplacements × 2');
const withoutPublic = { ...models };
delete withoutPublic.lot_public;
const missing = module.requestPreview(JSON.stringify(lot), JSON.stringify(withoutPublic), JSON.stringify(context));
check(missing.notices.length === 1 && missing.jobs[0].model === 'QR seul', 'usage sans modèle : code seul, et dit');
check(!module.requestPreview('pas du json', '{}', '{}').ok, 'demande illisible refusée');
console.log(failures ? `${failures} echec(s)` : 'apercu des demandes ok');
process.exit(failures ? 1 : 0);
