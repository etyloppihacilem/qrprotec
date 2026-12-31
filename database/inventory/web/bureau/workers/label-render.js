/* QRProtec - bureau : moteur de rendu des etiquettes du poste (app/wasm, WebAssembly) dans un Web Worker, pour
 * l'editeur d'etiquettes (web/bureau/label-editor.js, par web/bureau/label-render.js). Le dessin ne bloque jamais la
 * page, et la CSP de /bureau ne change pas (le module est compile ici, comme le decodeur zxing du telephone).
 *
 * Messages : { id, op, args } -> { id, ok, result | error }. op : configure(url publique, code d'antenne), images
 * ([{ name, bytes }] : remplace les images des modeles), render(texte .qr, valeurs JSON, titre), info(texte, titre),
 * normalize(texte), validate(texte), categories(), placeholders(texte), et pour l'edition (regles du poste, texte
 * reecrit) : applyLabelType(texte, type | null), setDesignRotation(texte, quarts), setCategory(texte, usage),
 * newTemplate(largeur, hauteur, titre), labelTypeInfo(type) ; requestUsages(demande), requestPreview(demande,
 * modeles, contexte) (apercu avant impression, web/bureau/print-preview.js).
 * Le module est servi seulement s'il a ete construit (make label-wasm) : sinon, chaque reponse dit qu'il manque.
 */
'use strict';

let module = null;
let failure = '';

const ready = (async () => {
  try {
    importScripts('../wasm/label-render.js');
    // eslint-disable-next-line no-undef
    // journal du moteur (info_log) : sur la console, pas en erreur
    module = await QRProtecLabelRender({ printErr: (text) => console.info(text), locateFile: (file) => new URL(`../wasm/${file}`, self.location.href).href });
    module.FS.mkdirTree('/templates/images');
    module.setTemplatesDir('/templates');
  } catch (e) {
    failure = 'Moteur de rendu des étiquettes absent du serveur (make label-wasm).';
  }
})();

function setImages(list) {
  const dir = '/templates/images';
  for (const name of module.FS.readdir(dir)) if (name !== '.' && name !== '..') module.FS.unlink(`${dir}/${name}`);
  for (const image of list || []) module.FS.writeFile(`${dir}/${image.name}`, new Uint8Array(image.bytes));
  return list ? list.length : 0;
}

const OPS = {
  configure: (url, prefix) => { module.configure(url || '', prefix || ''); return true; },
  images: (list) => setImages(list),
  render: (text, values, title) => module.render(text, values ? JSON.stringify(values) : '', title || ''),
  info: (text, title) => JSON.parse(module.info(text, title || '')),
  normalize: (text) => JSON.parse(module.normalize(text)),
  validate: (text) => JSON.parse(module.validate(text)),
  categories: () => JSON.parse(module.categories()),
  placeholders: (text) => JSON.parse(module.placeholders(text)),
  applyLabelType: (text, type) => JSON.parse(module.applyLabelType(text, type ? JSON.stringify(type) : '')),
  setDesignRotation: (text, quarters) => JSON.parse(module.setDesignRotation(text, quarters)),
  setCategory: (text, category) => JSON.parse(module.setCategory(text, category)),
  newTemplate: (width, height, title) => JSON.parse(module.newTemplate(width, height, title || '')),
  labelTypeInfo: (type) => JSON.parse(module.labelTypeInfo(JSON.stringify(type))),
  // apercu avant impression (web/bureau/print-preview.js) : etiquettes d'une demande, faites comme au poste
  requestUsages: (request) => JSON.parse(module.requestUsages(JSON.stringify(request))),
  requestPreview: (request, models, context) => module.requestPreview(JSON.stringify(request), JSON.stringify(models || {}),
    JSON.stringify(context || {})),
};

self.onmessage = async (event) => {
  const { id, op, args } = event.data || {};
  await ready;
  if (!module) { self.postMessage({ id, ok: false, error: failure }); return; }
  try {
    const result = OPS[op](...(args || []));
    // pixels du rendu passes sans copie
    self.postMessage({ id, ok: true, result }, result && result.pixels ? [result.pixels.buffer] : []);
  } catch (e) {
    self.postMessage({ id, ok: false, error: String((e && e.message) || e) });
  }
};
