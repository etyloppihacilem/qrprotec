/* QRProtec - bureau : rendu des etiquettes au pixel pres comme le poste, par son moteur C++ en WebAssembly (app/wasm,
 * dans le worker web/bureau/workers/label-render.js). Voir docs/technique/web-bureau-editeur.md.
 *
 *   await labelRender.call('render', texte, valeurs, titre) -> { ok, error, width, height, pixels }
 *   labelRender.paint(canvas, rendu) : dessine un rendu (niveaux de gris) dans un <canvas>, a sa taille en pixels
 *   await labelRender.thumbnail(texte) -> URL (data:) d'une vignette
 *   await labelRender.setImages([{ name, bytes }]) : images des modeles (images/<nom>)
 *
 * Le worker n'est lance qu'a la premiere demande (ecran Editeur ouvert) : le reste du bureau ne charge rien de plus.
 */
'use strict';

// {{titre}} : titre des Reglages du poste (AppSettings::label_title), inconnu du serveur. L'impression de test le
// prend au poste qui imprime.
const LABEL_TITLE = 'PROTECTION CIVILE\nPARIS CENTRE';

const labelRender = (() => {
  let worker = null;
  let next = 1;
  const waiting = new Map();
  let configured = null;

  function start() {
    if (worker) return;
    worker = new Worker(new URL('web/bureau/workers/label-render.js', document.baseURI));
    worker.onmessage = (event) => {
      const { id, ok, result, error } = event.data || {};
      const entry = waiting.get(id);
      if (!entry) return;
      waiting.delete(id);
      if (ok) entry.resolve(result); else entry.reject(new Error(error || 'Rendu impossible'));
    };
    worker.onerror = () => {
      for (const entry of waiting.values()) entry.reject(new Error('Moteur de rendu des étiquettes indisponible.'));
      waiting.clear();
    };
  }

  function send(op, ...args) {
    start();
    return new Promise((resolve, reject) => {
      const id = next++;
      waiting.set(id, { resolve, reject });
      worker.postMessage({ id, op, args });
    });
  }

  // codes d'exemple de la forme des vrais : URL publique du serveur et code de l'antenne (comme l'apercu du poste)
  async function configure() {
    if (!configured) {
      configured = (async () => {
        let url = new URL('./', document.baseURI).href;
        try {
          const health = await rawApi('health/');
          if (health && health.public_base_url) url = health.public_base_url;
        } catch (e) { /* adresse de la page */ }
        const prefix = (document.querySelector('meta[name="qrprotec-code-prefix"]') || {}).content || '';
        await send('configure', url, prefix);
      })();
      configured.catch(() => { configured = null; });
    }
    return configured;
  }

  async function call(op, ...args) {
    await configure();
    return send(op, ...args);
  }

  function paint(canvas, rendered) {
    canvas.width = rendered.width;
    canvas.height = rendered.height;
    const context = canvas.getContext('2d');
    const image = context.createImageData(rendered.width, rendered.height);
    for (let i = 0; i < rendered.pixels.length; i++) {
      const value = rendered.pixels[i];
      image.data[i * 4] = value;
      image.data[i * 4 + 1] = value;
      image.data[i * 4 + 2] = value;
      image.data[i * 4 + 3] = 255;
    }
    context.putImageData(image, 0, 0);
    return canvas;
  }

  async function thumbnail(text, values) {
    const rendered = await call('render', text, values || null, LABEL_TITLE);
    if (!rendered.ok) throw new Error(rendered.error || 'Rendu impossible');
    return paint(document.createElement('canvas'), rendered).toDataURL('image/png');
  }

  return { call, paint, thumbnail, setImages: (list) => call('images', list), started: () => !!worker };
})();
