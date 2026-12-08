/* QRProtec - scenarios de vérif communs, joues par le front web (planVerif de web/app/verif-plan.js).
 *
 *   node --test tests/verif-scenarios/web.test.js      (aussi lance par manage.py test : VerifScenariosTests)
 *
 * Le serveur (database/inventory/tests/test_verif_scenarios.py) et le poste (app/tests/verif_scenarios_test.cpp)
 * jouent les memes fichiers *.json : voir LISEZMOI.md.
 */
'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { planVerif, brokenByMoves } = require('../../database/inventory/web/app/verif-plan.js');

const DIR = __dirname;

// iid d'un item du scenario : type, date (perime : 2020, frais : 2099, non perissable : sans date), compteur dans
// l'ordre du fichier (le meme ordre que les iids crees par le serveur pour un meme type et une meme date)
function iids(scenario) {
  const result = {};
  let counter = 0;
  const items = [...scenario.lots.flatMap((lot) => lot.items || []), ...(scenario.elsewhere || [])];
  for (const item of items) {
    const type = scenario.types[item.type] || {};
    const date = item.expired ? '20200101' : type.perissable === false ? '00000000' : '20991231';
    result[item.id] = item.type + date + String(++counter).padStart(8, '0');
  }
  return result;
}

function play(scenario) {
  const iid = iids(scenario);
  const label = Object.fromEntries(Object.entries(iid).map(([id, value]) => [value, id]));
  const types = scenario.types;
  const lots = scenario.lots.map((lot) => ({
    id: lot.id,
    parent: lot.parent || null,
    storage: !!lot.storage,
    requirements: Object.entries(lot.requirements || {}).map(([type, required]) => ({
      type, required, check: (types[type] || {}).physical === false, counted: !!(types[type] || {}).counted,
    })),
    items: (lot.items || []).map((item) => ({
      iid: iid[item.id],
      tear_off: !!(types[item.type] || {}).tear_off,
      consumable: (types[item.type] || {}).consumable !== false,
      expired: !!item.expired,
    })),
    missing_items: [],
  }));
  const expired = new Set([...scenario.lots.flatMap((lot) => lot.items || []), ...(scenario.elsewhere || [])]
    .filter((item) => item.expired).map((item) => item.id));
  const entries = scenario.scans.map((scan) => (scan.count
    ? { kind: 'check', iid: scan.lot, error: '', items: [], place: scan.lot, info: { type: scan.count, counted: true, count: scan.n } }
    : scan.check
    ? { kind: 'check', iid: scan.lot, error: '', items: [], place: scan.lot, info: { type: scan.check } }
    : { kind: 'item', iid: iid[scan.item], error: '', expired: expired.has(scan.item), place: scan.place || '', info: {} }));
  // vérif en cascade cote front : le lot verifie a des sous-lots (inCascade)
  const cascade = scenario.lots.some((lot) => lot.parent);
  const plan = planVerif(lots, entries, { cascade });
  return {
    target: Object.fromEntries(Object.entries(plan.target).map(([value, lot]) => [label[value], lot])),
    complete: plan.lots.filter((row) => row.complete).map((row) => row.lot.id).sort(),
    discard: [...plan.discard].map((value) => label[value]).sort(),
  };
}

for (const name of fs.readdirSync(DIR).filter((file) => file.endsWith('.json')).sort()) {
  const scenario = JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'));
  test(name, () => {
    const result = play(scenario);
    const expected = scenario.expected;
    assert.deepStrictEqual(result.target, expected.target, `${name} : lot de chaque item`);
    assert.deepStrictEqual(result.complete, [...expected.complete].sort(), `${name} : lots complets`);
    assert.deepStrictEqual(result.discard, [...(expected.discard || [])].sort(), `${name} : perimes a jeter`);
  });
}

// Objets pris dans un lot (vérif en cascade) : lots qui n'ont plus leur compte (brokenByMoves). Hippolyte, 2026-12-05 :
// compresse neuve mise dans le sac O2 (valide), puis rescannee dans le sac de soin : le sac O2 n'est plus complet.
test('brokenByMoves : lot vide par un objet pris ailleurs', () => {
  const sacO2 = { id: 'O2', requirements: [{ type: 'COMPRE', type_name: 'Compresse', required: 1 }],
    items: [{ iid: 'COMPRE1', type: 'COMPRE' }, { iid: 'COMPRE2', type: 'COMPRE', expired: true }] };
  const broken = brokenByMoves([sacO2], [{ iid: 'COMPRE1', from: 'O2' }]);
  assert.strictEqual(broken.length, 1);
  assert.strictEqual(broken[0].lot, sacO2);
  assert.deepStrictEqual(broken[0].rows.map(({ row, missing }) => [row.type, missing]), [['COMPRE', 1]]);
  // le perime ne comptait deja pas : le prendre ne change rien
  assert.deepStrictEqual(brokenByMoves([sacO2], [{ iid: 'COMPRE2', from: 'O2' }]), []);
});

test('brokenByMoves : lot qui a son compte sans lui, rangement, facultatif', () => {
  const extra = { id: 'A', requirements: [{ type: 'COMPRE', required: 1 }],
    items: [{ iid: 'COMPRE1', type: 'COMPRE' }, { iid: 'COMPRE2', type: 'COMPRE' }] };
  assert.deepStrictEqual(brokenByMoves([extra], [{ iid: 'COMPRE1', from: 'A' }]), []);
  const storage = { ...extra, id: 'S', storage: true };
  assert.deepStrictEqual(brokenByMoves([storage], [{ iid: 'COMPRE1', from: 'S' }, { iid: 'COMPRE2', from: 'S' }]), []);
  const optional = { id: 'F', requirements: [{ type: 'CASQUE', required: 0, optional: true, expected: 1 }],
    items: [{ iid: 'CASQUE1', type: 'CASQUE' }] };
  assert.deepStrictEqual(brokenByMoves([optional], [{ iid: 'CASQUE1', from: 'F' }]), []);
  assert.strictEqual(brokenByMoves([optional], [{ iid: 'CASQUE1', from: 'F' }], { full: true }).length, 1);
});

test('brokenByMoves : type a unites', () => {
  const lot = { id: 'B', requirements: [{ type: 'SERUMP', required: 100, unit: 'mL', fills: { SERU50: 50 } }],
    items: [{ iid: 'SERU501', type: 'SERU50' }, { iid: 'SERU502', type: 'SERU50' }] };
  const broken = brokenByMoves([lot], [{ iid: 'SERU501', from: 'B' }]);
  assert.deepStrictEqual(broken[0].rows.map(({ missing }) => missing), [50]);
});

test('planVerif : O2 compte en gaz restant (pression × volume)', () => {
  // « 1 m³ d'O2 » : type parent O2 en L, bouteilles de 5 L (contenance 1000 L) ; elles comptent pour le gaz restant
  const lot = { id: 'V', requirements: [{ type: 'OXYGEN', required: 1000, unit: 'L', fills: { BOUO2X: 1000 } }],
    items: [{ iid: 'BOUO2X1', type: 'BOUO2X' }, { iid: 'BOUO2X2', type: 'BOUO2X' }] };
  const info = { gauge: true, gauge_volume: 5, gauge_level: null };
  const scan = (iid, gauge) => ({ kind: 'item', iid, code: iid, info, gauge, place: 'V' });
  assert.strictEqual(planVerif([lot], [scan('BOUO2X1', 110), scan('BOUO2X2', 60)]).lots[0].complete, false);
  assert.strictEqual(planVerif([lot], [scan('BOUO2X1', 150), scan('BOUO2X2', 60)]).lots[0].complete, true);
  assert.strictEqual(planVerif([lot], [scan('BOUO2X1', null)]).lots[0].complete, true); // jamais relevee : contenance
  const gauged = { ...lot, items: [{ iid: 'BOUO2X1', type: 'BOUO2X', gauge_liters: 800 }, { iid: 'BOUO2X2', type: 'BOUO2X', gauge_liters: 400 }] };
  assert.deepStrictEqual(brokenByMoves([gauged], [{ iid: 'BOUO2X2', from: 'V' }])[0].rows.map(({ missing }) => missing), [200]);
});
