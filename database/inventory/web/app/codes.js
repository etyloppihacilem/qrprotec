/* QRProtec - front web : lecture des codes scannes (etiquettes d'items, de lots, de paquets, cartes...).
 *
 * Fonctions pures, sans DOM : chargees par index.html (telephone) et bureau.html (ordinateur). Extraites telles quelles
 * de offline.js (2026-12-13) pour que la page du bureau lise les codes de la meme facon.
 */
'use strict';

// Meme format que le front ordinateur (app/src/core/codes.cpp). debug : code affiche par l'outil de debug du web
// (adresse marquee debug=1, debug_codes.debug_url) : la vérif ou il est scanne est une vérif de test (markDebugScan)
function parseCode(raw) {
  const scan = parseLabel(raw);
  if (scan.kind !== 'unknown' && debugMarked(raw)) scan.debug = true;
  return scan;
}

function debugMarked(raw) {
  try { return new URL(String(raw).trim()).searchParams.get('debug') === '1'; } catch (e) { return false; }
}

function parseLabel(raw) {
  const code = raw.trim();
  // etiquette d'une autre antenne (code de l'antenne devant l'iid ou l'id) : refusee, voir readIid / readId
  const foreign = (prefix) => ({ kind: 'foreign', code, prefix });
  // etiquette d'item : l'iid seul (ancien format) ou l'URL <base>/item?id=IID
  // etiquette de taches (TaskItem) : <base>/task?id=IID, un item dont les taches sont a cocher a la verif
  const itemScan = (iid, task = false) => {
    const date = iid.slice(6, 14);
    return { kind: 'item', code, id: iid, type: iid.slice(0, 6), peremption: date === '00000000' ? null : parseDate(date), task };
  };
  const bare = readIid(code);
  if (bare.iid) return itemScan(bare.iid);
  if (bare.foreign) return foreign(bare.foreign);
  let url;
  try { url = new URL(code); } catch (e) {
    // matricule seul (code d'une carte sans l'URL du badge) : badge sans cle, le serveur exige alors le PIN
    return MATRICULE_RE.test(code) ? { kind: 'user', code, id: code, key: '' } : { kind: 'unknown', code };
  }
  const route = url.pathname.replace(/\/+$/, '').split('/').pop();
  const { params: p, foreign: other } = labelParams(route, url.search);
  if (other) return foreign(other);
  if (route === 'item' && expandIid(p.get('id'))) return itemScan(expandIid(p.get('id')));
  if (route === 'task' && expandIid(p.get('id'))) return itemScan(expandIid(p.get('id')), true);
  // etiquette de comptage « Combien de … ? » (items comptes, serializers.count_labels) : <base>/count?lot=LOT&t=a,b
  // dans un lot, <base>/count?t=a pour le stock
  if (route === 'count' && p.get('t')) return { kind: 'count', code, lot: p.get('lot') || '', types: p.get('t').split(',').filter(Boolean) };
  if (route === 'verif' && p.get('lot')) return { kind: 'lot', code, id: p.get('lot'), key: p.get('key') || '' };
  // badge, QR code de connexion temporaire (t) cree par un admin dans l'outil de debug, ou carte temporaire du
  // telephone d'un secouriste connecte avec sa passkey (o : cle OTP, c : code de 30 s)
  if (route === 'badge' && p.get('m')) {
    return { kind: 'user', code, id: p.get('m'), key: p.get('key') || '', temp: p.get('t') || '',
      otp: p.get('o') || '', otpCode: p.get('c') || '' };
  }
  // etiquette du paquet ferme, ou etiquette de paquet ouvert (paquet pre-etiquete, avec sa cle o=)
  if (route === 'pack' && p.get('id')) return { kind: 'pack', code, id: p.get('id'), key: p.get('o') || '' };
  if (route === 'seal' && p.get('lot') && p.get('s')) return { kind: 'seal', code, id: p.get('lot'), key: p.get('s') };
  if (route === 'unseal' && p.get('lot') && p.get('c')) return { kind: 'sealopen', code, id: p.get('lot'), key: p.get('c') };
  if (route === 'scanner' && p.get('s') && p.get('k')) return { kind: 'remote', code, search: url.search };
  if (route === 'pinreset' && p.get('m') && p.get('t')) return { kind: 'pinreset', code, id: p.get('m'), key: p.get('t') };
  if (route === 'liste' && p.get('id')) return { kind: 'liste', code, id: p.get('id') };
  // QR code de l'application d'un poste : « Se connecter avec une passkey » (poste?r=<demande>)
  if (route === 'poste' && p.get('r')) return { kind: 'poste', code, id: p.get('r') };
  return { kind: 'unknown', code };
}

// Parametres d'une adresse d'etiquette (verif?lot=, seal?lot=, unseal?lot=, item?id=, task?id=, pack?id=) avec l'id
// de cette antenne (code de l'antenne retire) ; foreign : code d'une autre antenne, '' sinon
function labelParams(route, search) {
  const params = new URLSearchParams(search);
  const name = ['verif', 'seal', 'unseal', 'count'].includes(route) ? 'lot' : ['pack', 'item', 'task'].includes(route) ? 'id' : '';
  if (!name || !params.get(name)) return { params, foreign: '' };
  const value = params.get(name);
  let read;
  if (route === 'item' || route === 'task') {
    const item = readIid(value);
    read = { id: item.iid || value, foreign: item.foreign };
  } else {
    read = readId(value, route === 'pack' ? PACK_ID_LENGTH : LOT_ID_LENGTH);
  }
  if (!read.foreign) params.set(name, read.id);
  return { params, foreign: read.foreign };
}

