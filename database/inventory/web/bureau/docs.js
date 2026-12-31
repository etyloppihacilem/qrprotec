/* QRProtec - bureau : Documentation (onglet de l'ecran Administration, admins), comme Administration > Documentation
 * du poste (app/src/ui/windows/doc_window.cpp) : arborescence de docs/ a gauche, page a droite, liens relatifs suivis.
 * Precedent / Suivant : le retour du navigateur (chaque page a son adresse).
 *
 * Adresse : #admin/doc/<page>[:<ancre>] (ex. #admin/doc/technique/web-bureau.md:la-page-bureau).
 * Pages lues sur le serveur (GET docs/, docs/<page>), rendues ici : titres (avec ancres comme sur GitHub et au poste,
 * app/src/core/markdown.cpp), paragraphes, listes imbriquees, citations, code, tableaux, filets, gras, italique,
 * code en ligne, liens. Aucun HTML de la page n'est interprete : tout est construit avec el().
 *
 * deskDocs.render(box, rest) : dessine l'onglet dans box ; deskDocs.update(rest) : autre page, meme onglet.
 */
'use strict';

const deskDocs = (() => {
  let pages = null;        // [{ path, title }] (GET docs/)
  let error = '';
  const cache = new Map(); // page -> { title, text }
  let box = null;
  let split = null;
  let current = '';
  let anchor = '';

  const pageHref = (path, hash = '') => `#admin/doc/${path}${hash ? `:${hash}` : ''}`;

  function parseRest(rest) {
    const value = String(rest || '');
    const colon = value.lastIndexOf(':');
    const path = colon < 0 ? value : value.slice(0, colon);
    return { path: path || 'README.md', anchor: colon < 0 ? '' : value.slice(colon + 1) };
  }

  // ----------------------------------------------------------------------------------------------
  // Ancres : comme GitHub et le poste (markdown.cpp, slug) : minuscules, espaces en tirets, lettres latines gardees,
  // le reste retire ; une ancre deja prise recoit -1, -2...

  function slug(text) {
    let out = '';
    for (const ch of text) {
      const code = ch.codePointAt(0);
      if (code < 0x80) {
        if (/[A-Za-z0-9_-]/.test(ch)) out += ch.toLowerCase();
        else if (ch === ' ') out += '-';
      } else if (code >= 0xC0 && code <= 0x24F && code !== 0xD7 && code !== 0xF7) {
        if (code >= 0xC0 && code <= 0xDE) out += String.fromCodePoint(code + 0x20);
        else if (code === 0x152) out += 'œ';
        else if (code < 0x800) out += ch;
      }
    }
    return out;
  }

  // ----------------------------------------------------------------------------------------------
  // Liens : page de docs/, ancre de la page, externe, ou hors de la doc (texte seul)

  function resolve(from, link) {
    if (/^[a-z]+:\/\//i.test(link) || link.startsWith('mailto:')) return { kind: 'external', href: link };
    const hash = link.indexOf('#');
    const target = hash < 0 ? link : link.slice(0, hash);
    const wanted = hash < 0 ? '' : decodeURIComponent(link.slice(hash + 1));
    if (!target) return { kind: 'anchor', path: from, anchor: wanted };
    const parts = from.split('/').slice(0, -1);
    for (const part of decodeURIComponent(target).split('/')) {
      if (part === '..') { if (!parts.length) return { kind: 'outside' }; parts.pop(); } else if (part && part !== '.') parts.push(part);
    }
    let path = parts.join('/');
    if (!path.endsWith('.md')) path = `${path ? `${path}/` : ''}README.md`;
    if (pages && !pages.some((page) => page.path === path)) return { kind: 'outside' };
    return { kind: 'page', path, anchor: wanted };
  }

  // ----------------------------------------------------------------------------------------------
  // En ligne : `code`, **gras**, *italique*, [lien](cible), echappements

  function inline(text, from) {
    const nodes = [];
    let plain = '';
    const flush = () => { if (plain) { nodes.push(plain); plain = ''; } };
    let i = 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\\' && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!|<>~]/.test(text[i + 1])) { plain += text[i + 1]; i += 2; continue; }
      if (ch === '`') {
        let run = 0;
        while (text[i + run] === '`') run += 1;
        const close = text.indexOf('`'.repeat(run), i + run);
        if (close > 0) {
          flush();
          nodes.push(el('code', {}, text.slice(i + run, close).replace(/^ (.+) $/, '$1')));
          i = close + run;
          continue;
        }
        plain += '`'.repeat(run);
        i += run;
        continue;
      }
      if (ch === '!' && text[i + 1] === '[') { i += 1; continue; } // image : son texte seul (pas d'image dans docs/)
      if (ch === '[') {
        const end = matchBracket(text, i);
        if (end > 0 && text[end + 1] === '(') {
          const close = text.indexOf(')', end + 2);
          if (close > 0) {
            flush();
            nodes.push(link(text.slice(end + 2, close).trim().split(/\s+/)[0], inline(text.slice(i + 1, end), from), from));
            i = close + 1;
            continue;
          }
        }
      }
      if ((ch === '*' || ch === '_') && !(ch === '_' && /\w/.test(text[i - 1] || ''))) {
        const strong = text[i + 1] === ch;
        const mark = strong ? ch + ch : ch;
        const close = findClose(text, i + mark.length, mark);
        if (close > i + mark.length && !/\s/.test(text[i + mark.length])) {
          flush();
          nodes.push(el(strong ? 'strong' : 'em', {}, inline(text.slice(i + mark.length, close), from)));
          i = close + mark.length;
          continue;
        }
      }
      if (ch === '<') {
        const close = text.indexOf('>', i);
        const inner = close > 0 ? text.slice(i + 1, close) : '';
        if (/^https?:\/\/\S+$/.test(inner)) { flush(); nodes.push(link(inner, [inner], from)); i = close + 1; continue; }
      }
      plain += ch;
      i += 1;
    }
    flush();
    return nodes;
  }

  function matchBracket(text, start) {
    let depth = 0;
    for (let i = start; i < text.length; i += 1) {
      if (text[i] === '\\') { i += 1; continue; }
      if (text[i] === '`') { const close = text.indexOf('`', i + 1); if (close > 0) { i = close; continue; } }
      if (text[i] === '[') depth += 1;
      else if (text[i] === ']') { depth -= 1; if (!depth) return i; }
    }
    return -1;
  }

  function findClose(text, from, mark) {
    for (let i = from; i < text.length; i += 1) {
      if (text[i] === '\\') { i += 1; continue; }
      if (text[i] === '`') { const close = text.indexOf('`', i + 1); if (close > 0) { i = close; continue; } }
      if (text.startsWith(mark, i) && !/\s/.test(text[i - 1]) && (mark.length === 2 || text[i + 1] !== mark)) {
        if (mark[0] === '_' && /\w/.test(text[i + mark.length] || '')) continue;
        return i;
      }
    }
    return -1;
  }

  function link(target, children, from) {
    const to = resolve(from, target);
    if (to.kind === 'external') return el('a', { href: to.href, target: '_blank', rel: 'noopener noreferrer' }, ...children);
    if (to.kind === 'outside') return el('span', { class: 'desk-doc-outside', title: `Hors de la documentation : ${target}` }, ...children);
    return el('a', { href: pageHref(to.path, to.anchor), onclick: (event) => {
      event.preventDefault();
      if (to.path === current && to.anchor) { deskGo(`admin/doc/${to.path}:${to.anchor}`, { replace: true, quiet: true }); showAnchor(to.anchor); return; }
      deskGo(`admin/doc/${to.path}${to.anchor ? `:${to.anchor}` : ''}`);
    } }, ...children);
  }

  // ----------------------------------------------------------------------------------------------
  // Blocs

  const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
  const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

  function cells(line) {
    let row = line.trim();
    if (row.startsWith('|')) row = row.slice(1);
    if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1);
    const out = [];
    let cell = '';
    let code = false;
    for (let i = 0; i < row.length; i += 1) {
      const ch = row[i];
      if (ch === '\\' && row[i + 1] === '|') { cell += '|'; i += 1; continue; }
      if (ch === '`') code = !code;
      if (ch === '|' && !code) { out.push(cell.trim()); cell = ''; continue; }
      cell += ch;
    }
    out.push(cell.trim());
    return out;
  }

  function render(text, from) {
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    const used = new Map();
    const out = [];
    let i = 0;
    const isBlockStart = (line) => /^\s*(#{1,6}\s|```|~~~|>)/.test(line) || LIST_ITEM.test(line) || /^\s*([-*_])(\s*\1){2,}\s*$/.test(line);
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i += 1; continue; }
      const fence = line.match(/^\s*(```+|~~~+)\s*(\S*)/);
      if (fence) {
        const body = [];
        i += 1;
        while (i < lines.length && !lines[i].trim().startsWith(fence[1])) { body.push(lines[i]); i += 1; }
        i += 1;
        out.push(el('pre', { class: 'desk-doc-code' }, el('code', {}, body.join('\n'))));
        continue;
      }
      const heading = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
      if (heading) {
        const level = heading[1].length;
        const content = inline(heading[2], from);
        const base = slug(el('span', {}, content).textContent);
        const count = used.get(base) || 0;
        used.set(base, count + 1);
        const id = count ? `${base}-${count}` : base;
        out.push(el(`h${Math.min(level + 1, 6)}`, { class: `desk-doc-h${level}`, 'data-anchor': id }, ...inline(heading[2], from)));
        i += 1;
        continue;
      }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(el('hr', {})); i += 1; continue; }
      if (/^\s*>/.test(line)) {
        const body = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) { body.push(lines[i].replace(/^\s*>\s?/, '')); i += 1; }
        out.push(el('blockquote', {}, ...render(body.join('\n'), from)));
        continue;
      }
      if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
        const head = cells(line);
        const aligns = cells(lines[i + 1]).map((cell) => (cell.endsWith(':') ? (cell.startsWith(':') ? 'center' : 'right') : ''));
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) { rows.push(cells(lines[i])); i += 1; }
        const cell = (tag, value, index) => el(tag, aligns[index] ? { style: `text-align:${aligns[index]}` } : {}, ...inline(value, from));
        out.push(el('div', { class: 'desk-doc-table' }, el('table', {},
          el('thead', {}, el('tr', {}, ...head.map((value, index) => cell('th', value, index)))),
          el('tbody', {}, ...rows.map((row) => el('tr', {}, ...head.map((_, index) => cell('td', row[index] || '', index))))))));
        continue;
      }
      if (LIST_ITEM.test(line)) {
        const block = [];
        while (i < lines.length) {
          const current = lines[i];
          if (!current.trim()) {
            // ligne vide : la liste continue si la suivante est un element ou un texte en retrait
            const next = lines[i + 1] || '';
            if (LIST_ITEM.test(next) || /^\s{2,}\S/.test(next)) { block.push(''); i += 1; continue; }
            break;
          }
          if (!LIST_ITEM.test(current) && !/^\s/.test(current) && block.length && isBlockStart(current)) break;
          block.push(current);
          i += 1;
        }
        out.push(list(block, from));
        continue;
      }
      const para = [];
      while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])
        && !(lines[i].includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]))) {
        para.push(lines[i].trim());
        i += 1;
      }
      out.push(el('p', {}, ...inline(para.join(' '), from)));
    }
    return out;
  }

  // Liste (et ses sous-listes, par le retrait) : ul ou ol selon le premier element
  function list(lines, from) {
    const first = lines[0].match(LIST_ITEM);
    const indent = first[1].length;
    const ordered = /\d/.test(first[2]);
    const items = [];
    for (const line of lines) {
      const match = line.match(LIST_ITEM);
      if (match && match[1].length <= indent + 1) items.push([match[3]]);
      else if (items.length) items[items.length - 1].push(line);
    }
    const start = ordered ? parseInt(first[2], 10) : 1;
    return el(ordered ? 'ol' : 'ul', ordered && start !== 1 ? { start: String(start) } : {}, ...items.map(([head, ...rest]) => {
      const children = [];
      const own = [head];
      let k = 0;
      while (k < rest.length && rest[k].trim() && !LIST_ITEM.test(rest[k])) { own.push(rest[k].trim()); k += 1; }
      children.push(...inline(own.join(' '), from));
      const more = rest.slice(k);
      if (more.some((line) => line.trim())) {
        const strip = Math.min(...more.filter((line) => line.trim()).map((line) => line.match(/^\s*/)[0].length));
        children.push(...render(more.map((line) => line.slice(strip)).join('\n'), from));
      }
      return el('li', {}, ...children);
    }));
  }

  // ----------------------------------------------------------------------------------------------
  // Ecran

  async function loadPages() {
    try {
      const data = await deskApi('docs/');
      pages = data.pages;
      error = data.available ? '' : 'La documentation n\'est pas installée sur ce serveur (dossier docs/ absent).';
    } catch (e) {
      error = e.message;
    }
  }

  function tree() {
    if (!pages) return el('p', { class: error ? 'desk-alert bad' : 'hint desk-doc-pad' }, error || 'Lecture de la documentation…');
    const groups = new Map();
    for (const page of pages) {
      const folder = page.path.includes('/') ? page.path.slice(0, page.path.lastIndexOf('/')) : '';
      if (!groups.has(folder)) groups.set(folder, []);
      groups.get(folder).push(page);
    }
    const parts = [];
    for (const [folder, rows] of groups) {
      const readme = rows.find((page) => page.path.endsWith('README.md'));
      parts.push(el('li', { class: 'desk-doc-folder' },
        folder ? el('span', { class: 'desk-doc-folder-name' }, readme ? readme.title : folder) : '',
        el('ul', {}, ...rows.map((page) => el('li', {},
          el('a', { href: pageHref(page.path), class: page.path === current ? 'active' : '',
            onclick: (event) => { event.preventDefault(); deskGo(`admin/doc/${page.path}`); } },
          page.path.endsWith('README.md') && folder ? 'Sommaire' : page.title))))));
    }
    return el('nav', { class: 'desk-doc-tree', 'aria-label': 'Pages de la documentation' }, el('ul', {}, ...parts));
  }

  function showAnchor(id) {
    if (!split) return;
    const pane = split.node.querySelector('.desk-fiche');
    const target = id ? [...pane.querySelectorAll('[data-anchor]')].find((node) => node.dataset.anchor === id) : null;
    if (target) target.scrollIntoView({ block: 'start' });
    else pane.scrollTop = 0;
  }

  async function showPage() {
    if (!split) return;
    const path = current;
    let page = cache.get(path);
    if (!page) {
      split.showFiche(el('p', { class: 'hint desk-doc-pad' }, 'Lecture de la page…'));
      try {
        page = await deskApi(`docs/${path.split('/').map(encodeURIComponent).join('/')}`);
        cache.set(path, page);
      } catch (e) {
        if (path !== current) return;
        split.showFiche(el('div', { class: 'desk-doc-page' }, el('p', { class: 'desk-alert bad' }, e.status === 404
          ? `Page introuvable : ${path}` : e.message),
          el('a', { href: pageHref('README.md'), onclick: (event) => { event.preventDefault(); deskGo('admin/doc'); } }, 'Accueil de la documentation')));
        return;
      }
    }
    if (path !== current) return;
    split.showFiche(el('article', { class: 'desk-doc-page' },
      el('p', { class: 'desk-doc-path mono hint' }, `docs/${path}`), ...render(page.text, path)));
    showAnchor(anchor);
  }

  function paintTree() {
    const left = split && split.node.querySelector('.desk-list');
    if (left) left.replaceChildren(tree());
  }

  return {
    render(node, rest) {
      box = node;
      ({ path: current, anchor } = parseRest(rest));
      // arborescence plus etroite que les listes des autres ecrans, tant qu'on n'a pas tire la separation
      try { if (!localStorage.getItem('qrprotec.bureau.split.docs')) localStorage.setItem('qrprotec.bureau.split.docs', '0.3'); } catch (e) { /* ignore */ }
      split = deskSplit({ list: tree(), id: 'docs', empty: 'Choisissez une page.' });
      split.node.classList.add('desk-doc');
      box.replaceChildren(split.node);
      const ready = pages ? Promise.resolve() : loadPages();
      ready.then(() => {
        if (!box || !box.isConnected) return;
        paintTree();
        if (pages && pages.length) showPage();
        else split.showFiche(el('p', { class: 'desk-alert warn desk-doc-pad' }, error || 'Aucune page.'));
      });
    },
    update(rest) {
      if (!box || !box.isConnected || !split) return false;
      const next = parseRest(rest);
      const samePage = next.path === current;
      current = next.path;
      anchor = next.anchor;
      paintTree();
      if (samePage) showAnchor(anchor); else if (pages) showPage();
      return true;
    },
  };
})();
