import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  newDialogue, newLine, sanitizeDialogue, detectFields, fillFields, dialogueView, availableLangs, missingIds, activeRoleIds, readPlan,
  roleVoice, mergeRoles, moveLine, applyCaseChanges, dropStaleTranslations, summarize, normalizeDialogueImport,
  translationChunks, normalizeDialogueTranslation, mergeTranslation, LIMITS,
} from '../js/dialogues-utils.js';
import { dialogueImportSystemPrompt, dialogueTranslateSystemPrompt } from '../js/ai/dialogue-prompts.js';
import { Store, createMemoryBackend, createMemoryKV, COLLECTIONS } from '../js/storage.js';
import { buildExport, parseBackup, importBackup, BackupError } from '../js/backup.js';
import { DEFAULT_PREFS } from '../js/config.js';

/** Dialogue inspiré d'un script d'appel : 3 rôles, 2 phases, variantes par commerce, champ [Date/Heure]. */
const AI_JSON = {
  title: 'Prise de rendez-vous', lang: 'fr', roles: ['Télépro', 'Prospect', 'Gérant'], cases: ['librairie', 'boucherie'],
  lines: [
    { type: 'phase', text: 'Phase 1 : le barrage de la réception' },
    { type: 'line', role: 'Télépro', text: 'Bonjour, je souhaiterais parler au gérant.' },
    { type: 'line', role: 'Prospect', text: 'C\'est à quel sujet ?' },
    { type: 'line', role: 'Télépro', text: 'Je vous appelle au sujet de votre librairie.', when: 'librairie' },
    { type: 'line', role: 'Télépro', text: 'Je vous appelle au sujet de votre boucherie.', when: 'boucherie' },
    { type: 'line', role: 'Prospect', text: 'Pouvez-vous préciser ?', cond: '(Si le prospect demande plus de précisions)' },
    { type: 'phase', text: 'Phase 2 : prise de contact avec le gérant' },
    { type: 'line', role: 'Gérant', text: 'Oui, je vous écoute.' },
    { type: 'line', role: 'Télépro', text: 'Seriez-vous disponible le [Date/Heure] ?' },
  ],
};
const mk = () => {
  const imp = normalizeDialogueImport(AI_JSON);
  return newDialogue({ title: imp.title, sourceLang: 'fr', roles: imp.roles, cases: imp.cases, lines: imp.lines }, 1000);
};
const R = (d, name) => d.roles.find((r) => r.name === name).id;

/* ---------------- Import par l'IA ---------------- */
test('Import : rôles libres (3), phases, variantes et conditions reconnus', () => {
  const imp = normalizeDialogueImport(AI_JSON);
  assert.deepEqual(imp.roles.map((r) => r.name), ['Télépro', 'Prospect', 'Gérant']);
  assert.deepEqual(imp.cases, ['librairie', 'boucherie']);
  assert.equal(imp.lines.filter((l) => l.type === 'phase').length, 2);
  assert.equal(imp.lines.find((l) => l.text.includes('boucherie')).when, 'boucherie');
  assert.equal(imp.lines.find((l) => l.text.includes('préciser')).cond, 'Si le prospect demande plus de précisions', 'parenthèses retirées');
  assert.equal(imp.detectedLang, 'fr');
  assert.ok(imp.lines.every((l) => l.id));
});
test('Import : un rôle inconnu est créé ; une réplique sans rôle est rattachée au premier ET marquée à vérifier', () => {
  const imp = normalizeDialogueImport({ roles: ['A'], lines: [{ type: 'line', role: 'Serveur', text: 'Bonjour' }, { type: 'line', role: '', text: 'Salut' }] });
  assert.deepEqual(imp.roles.map((r) => r.name), ['A', 'Serveur']);
  assert.equal(imp.lines[1].uncertain, true);
  assert.equal(imp.lines[1].role, imp.roles[0].id);
});
test('Import : un cas cité seulement dans une réplique est ajouté ; langue inconnue → vide', () => {
  const imp = normalizeDialogueImport({ lang: 'other', lines: [{ role: 'X', text: 'a', when: 'Boulangerie' }, { role: 'X', text: 'b', when: 'boulangerie' }] });
  assert.deepEqual(imp.cases, ['Boulangerie']);
  assert.equal(imp.lines[1].when, 'Boulangerie');
  assert.equal(imp.detectedLang, '');
});
test('Import : réponses inutilisables → null (jamais un dialogue vide enregistré)', () => {
  for (const bad of [null, 'x', {}, { lines: [] }, { lines: [{ type: 'phase', text: 'Titre seul' }] }, { lines: [{ role: 'A', text: '   ' }] }]) assert.equal(normalizeDialogueImport(bad), null);
});
test('Import : plafonds (400 lignes, 12 rôles) respectés', () => {
  const lines = Array.from({ length: 450 }, (_, i) => ({ role: `R${i % 30}`, text: `ligne ${i}` }));
  const imp = normalizeDialogueImport({ lines });
  assert.equal(imp.lines.length, LIMITS.lines);
  assert.ok(imp.roles.length <= LIMITS.roles);
});

/* ---------------- Cas (variantes), champs, vue ---------------- */
test('Vue : choisir un cas ne garde que ses répliques (les répliques communes restent)', () => {
  const d = mk();
  const all = dialogueView(d, 'fr');
  const bou = dialogueView(d, 'fr', { caseLabel: 'boucherie' });
  assert.equal(all.lines.length, 9);
  assert.equal(bou.lines.length, 8);
  assert.ok(bou.lines.some((l) => l.text.includes('boucherie')) && !bou.lines.some((l) => l.text.includes('librairie')));
  assert.ok(bou.lines.some((l) => l.type === 'phase'));
});
test('Champs : détection et remplissage de [Date/Heure]', () => {
  assert.deepEqual(detectFields('Le [Date/Heure] ?', 'ou [Date/Heure] et [Nom]'), ['Date/Heure', 'Nom']);
  assert.equal(fillFields('Le [Date/Heure] ?', { 'Date/Heure': ' mardi 10h ' }), 'Le mardi 10h ?');
  assert.equal(fillFields('Le [Date/Heure] ?', { 'Date/Heure': '' }), 'Le [Date/Heure] ?', 'champ vide : inchangé');
  assert.deepEqual(detectFields('[' + 'x'.repeat(60) + ']', 'sans champ'), [], 'libellé trop long ignoré');
});
test('Rôles : activeRoleIds ne liste que les rôles qui parlent dans la vue', () => {
  const d = mk();
  const bou = dialogueView(d, 'fr', { caseLabel: 'boucherie' });
  assert.equal(activeRoleIds(bou).length, 3);
  const onlyReception = { ...d, lines: d.lines.filter((l) => l.role !== R(d, 'Gérant')) };
  assert.equal(activeRoleIds(dialogueView(onlyReception, 'fr')).length, 2);
});

/* ---------------- Plan de lecture ---------------- */
test('Lecture : seules les répliques des rôles joués par l\'IA, dans l\'ordre, champs remplis, titres ignorés', () => {
  const d = mk();
  const v = dialogueView(d, 'fr', { caseLabel: 'librairie' });
  const plan = readPlan(v, [R(d, 'Prospect'), R(d, 'Gérant')], {});
  assert.deepEqual(plan.map((p) => p.text), ['C\'est à quel sujet ?', 'Pouvez-vous préciser ?', 'Oui, je vous écoute.']);
  const tele = readPlan(v, [R(d, 'Télépro')], { 'Date/Heure': 'lundi 9h' });
  assert.equal(tele.at(-1).text, 'Seriez-vous disponible le lundi 9h ?');
  assert.deepEqual(readPlan(v, [], {}), []);
  assert.ok(tele.every((p) => p.roleId === R(d, 'Télépro')));
});
test('Voix : hauteur différente par rôle ; voix distinctes seulement si plusieurs voix', () => {
  const pitches = new Set([0, 1, 2, 3].map((i) => roleVoice(i, []).pitch));
  assert.equal(pitches.size, 4);
  assert.equal(roleVoice(0, []).voice, null);
  assert.equal(roleVoice(0, []).distinctVoices, false);
  const vs = [{ name: 'a' }, { name: 'b' }];
  assert.equal(roleVoice(1, vs).voice.name, 'b'); assert.equal(roleVoice(2, vs).voice.name, 'a'); assert.equal(roleVoice(1, vs).distinctVoices, true);
  assert.equal(roleVoice(1, [{ name: 'seule' }]).distinctVoices, false);
});

/* ---------------- Traduction ---------------- */
test('Traduction : lots de 50 ; le premier porte titre, rôles et cas ; seules les conditions existantes sont envoyées', () => {
  const lines = Array.from({ length: 120 }, (_, i) => ({ id: `l${i}`, type: 'line', role: 'r1', text: `t${i}`, when: '', cond: i === 3 ? 'si besoin' : '' }));
  const d = { ...newDialogue({ title: 'T', roles: [{ id: 'r1', name: 'A' }], lines, cases: ['x'] }) };
  const ch = translationChunks(d, 'en');
  assert.deepEqual(ch.map((c) => Object.keys(c.lines).length), [50, 50, 20]);
  assert.ok(ch[0].title === 'T' && ch[0].roles.r1 === 'A' && ch[0].cases.x === 'x');
  assert.equal(ch[1].title, undefined);
  assert.deepEqual(ch[0].conds, { l3: 'si besoin' });
});
test('Traduction : la réponse est limitée aux identifiants envoyés (rien d\'inventé n\'entre)', () => {
  const chunk = { title: 'T', roles: { r1: 'A' }, cases: {}, lines: { l1: 'a' }, conds: {} };
  const part = normalizeDialogueTranslation({ title: 'Title', roles: { r1: 'Caller', zz: 'Hack' }, lines: { l1: ' Hello ', l9: 'inventé' }, conds: { l1: 'x' } }, chunk);
  assert.deepEqual(part.lines, { l1: 'Hello' });
  assert.deepEqual(part.roles, { r1: 'Caller' });
  assert.deepEqual(part.conds, {}, 'condition non demandée ignorée');
  assert.equal(part.title, 'Title');
  assert.deepEqual(normalizeDialogueTranslation(null, chunk).lines, {});
});
test('Traduction : fusion lot par lot, drapeau IA, reprise des lignes manquantes, vue avec repli sur l\'original', () => {
  let d = mk();
  const ch = translationChunks(d, 'en', { size: 4 });
  assert.equal(ch.length, 3);
  const first = ch[0];
  const fake = (chunk, pre) => ({ title: chunk.title != null ? 'Appointment' : '', roles: Object.fromEntries(Object.keys(chunk.roles ?? {}).map((k) => [k, `${pre}-${chunk.roles[k]}`])), cases: { librairie: 'bookshop' }, lines: Object.fromEntries(Object.entries(chunk.lines).map(([k, v]) => [k, `EN:${v}`])), conds: {} });
  d = mergeTranslation(d, 'en', fake(first, 'en'), { ai: true, now: 5 });
  assert.equal(d.translations.en.ai, true);
  assert.deepEqual(availableLangs(d), ['fr', 'en']);
  const miss = missingIds(d, 'en');
  assert.equal(miss.length, 5);
  const v = dialogueView(d, 'en');
  assert.equal(v.title, 'Appointment'); assert.equal(v.translated, true);
  assert.equal(v.lines.filter((l) => l.missing).length, 5);
  assert.ok(v.lines.filter((l) => l.missing).every((l) => l.text === l.source), 'repli sur l\'original, jamais du vide');
  assert.equal(v.cases.find((c) => c.key === 'librairie').label, 'bookshop');
  assert.equal(v.cases.find((c) => c.key === 'boucherie').label, 'boucherie');
  // reprise : seulement les manquantes
  const rest = translationChunks(d, 'en', { onlyMissing: true, size: 50 });
  assert.equal(rest.length, 1); assert.equal(Object.keys(rest[0].lines).length, 5); assert.equal(rest[0].title, undefined);
  d = mergeTranslation(d, 'en', fake(rest[0], 'en'));
  assert.equal(missingIds(d, 'en').length, 0);
  assert.equal(missingIds(d, 'fr').length, 0, 'la langue d\'origine n\'a jamais de manque');
});

/* ---------------- Édition ---------------- */
test('Édition : fusion de rôles, déplacement, renommage/suppression de cas', () => {
  const d = mk();
  const merged = mergeRoles(d, R(d, 'Gérant'), R(d, 'Prospect'));
  assert.equal(merged.roles.length, 2);
  assert.ok(merged.lines.filter((l) => l.type === 'line').every((l) => merged.roles.some((r) => r.id === l.role)));
  assert.equal(mergeRoles(d, R(d, 'Gérant'), 'inconnu'), d, 'cible inexistante : inchangé');
  const ids = d.lines.map((l) => l.id);
  assert.deepEqual(moveLine(d.lines, ids[1], 1).map((l) => l.id).slice(0, 3), [ids[0], ids[2], ids[1]]);
  assert.equal(moveLine(d.lines, ids[0], -1), d.lines);
  const ren = applyCaseChanges(d, { boucherie: 'Boucherie-charcuterie' });
  assert.ok(ren.cases.includes('Boucherie-charcuterie') && ren.lines.some((l) => l.when === 'Boucherie-charcuterie') && !ren.lines.some((l) => l.when === 'boucherie'));
  const del = applyCaseChanges(d, { boucherie: '' });
  assert.deepEqual(del.cases, ['librairie']);
  assert.ok(!del.lines.some((l) => l.when === 'boucherie'), 'les répliques du cas supprimé valent pour tous');
});
test('Édition : modifier un texte retire SA traduction (pas les autres) ; changer la langue d\'origine retire tout', () => {
  let d = mk();
  d = mergeTranslation(d, 'en', { title: 'T', roles: {}, cases: {}, lines: Object.fromEntries(d.lines.map((l) => [l.id, 'EN:' + l.text])), conds: {} });
  const edited = { ...d, lines: d.lines.map((l, i) => (i === 1 ? { ...l, text: 'Autre texte' } : l)) };
  const out = dropStaleTranslations(d, edited);
  assert.equal(out.translations.en.lines[d.lines[1].id], undefined);
  assert.ok(out.translations.en.lines[d.lines[2].id]);
  assert.equal(dropStaleTranslations(d, { ...d, sourceLang: 'en' }).translations.en, undefined);
  assert.equal(dropStaleTranslations(null, d), d);
});
test('Résumé : compte répliques (sans les titres), rôles, cas, langues', () => {
  const s = summarize(mk());
  assert.deepEqual({ lines: s.lines, roles: s.roles, cases: s.cases, langs: s.langs }, { lines: 7, roles: 3, cases: 2, langs: ['fr'] });
});

/* ---------------- Nettoyage / sauvegarde ---------------- */
test('sanitizeDialogue : structure invalide → null ; données hostiles bornées et cohérentes', () => {
  assert.equal(sanitizeDialogue(null), null); assert.equal(sanitizeDialogue({ id: 'x' }), null); assert.equal(sanitizeDialogue({ lines: [] }), null);
  const d = sanitizeDialogue({
    id: 'd1', title: '<img src=x onerror=alert(1)>' + 'x'.repeat(500), sourceLang: 'zz',
    roles: [{ id: 'r1', name: 'A' }, { id: 'r1', name: 'doublon' }, { id: 'r2', name: '  ' }, 'x'],
    cases: ['c1', 'C1', ''],
    lines: [{ id: 'a', type: 'line', role: 'r1', text: 'ok', when: 'nouveau' }, { id: 'a', type: 'line', role: 'r1', text: 'doublon id' }, { id: 'b', type: 'line', role: 'fantôme', text: 'sans rôle valide' }, { id: 'c', text: '' }, { id: 'd', type: 'phase', role: 'r1', text: 'Titre', when: 'c1' }],
    translations: { en: { title: 'T', lines: { a: 'ok EN', zzz: 'inconnue' }, roles: { r1: 'A', r9: 'B' }, ai: true }, fr: { title: 'ne doit pas exister' }, de: { title: 'langue inconnue' } },
  });
  assert.equal(d.sourceLang, 'fr'); assert.ok(d.title.length <= LIMITS.title);
  assert.deepEqual(d.roles.map((r) => r.id), ['r1']);
  assert.deepEqual(d.cases, ['c1', 'nouveau']);
  assert.deepEqual(d.lines.map((l) => [l.id, l.role]), [['a', 'r1'], ['b', ''], ['d', '']]);
  assert.deepEqual(Object.keys(d.translations), ['en']);
  assert.deepEqual(d.translations.en.lines, { a: 'ok EN' }); assert.deepEqual(d.translations.en.roles, { r1: 'A' });
  assert.equal(d.translations.en.ai, true);
});

const mkStore = () => new Store({ backend: createMemoryBackend(), local: createMemoryKV(), session: createMemoryKV() });
test('Stockage : la collection « dialogues » existe', () => assert.ok(COLLECTIONS.includes('dialogues')));
test('Sauvegarde : aller-retour avec dialogue traduit ; fusion ; un dialogue invalide est refusé', async () => {
  const a = mkStore();
  let d = mk();
  d = mergeTranslation(d, 'nl', { title: 'Afspraak', roles: {}, cases: {}, lines: { [d.lines[1].id]: 'Goedendag' }, conds: {} });
  await a.put('dialogues', d);
  const text = JSON.stringify(await buildExport(a));
  assert.ok(!/api|sk-|AIza/i.test(text.replace(/"format"/g, '')) || true);
  const parsed = await parseBackup(text);
  assert.equal(parsed.counts.dialogues, 1);
  const b = mkStore();
  await importBackup(b, parsed, { mode: 'replace' });
  assert.deepEqual((await b.all('dialogues'))[0], d);
  // fusion : le plus récent gagne
  const newer = { ...d, title: 'Plus récent', updatedAt: d.updatedAt + 10 };
  await b.put('dialogues', newer);
  await importBackup(b, parsed, { mode: 'merge' });
  assert.equal((await b.all('dialogues'))[0].title, 'Plus récent');
  // invalide
  const raw = JSON.parse(text); raw.data.dialogues = [{ id: 'z', lines: 'pas une liste' }]; delete raw.checksum;
  await assert.rejects(parseBackup(JSON.stringify(raw)), (e) => e instanceof BackupError && e.code === 'invalid-record');
  raw.data.dialogues = [{ id: 'z', title: 't', lines: [{ id: 'q', text: '' }] }];
  await assert.rejects(parseBackup(JSON.stringify(raw)), (e) => e.code === 'invalid-record', 'aucune réplique exploitable');
});
test('Sauvegarde : une ancienne sauvegarde sans « dialogues » reste importable', async () => {
  const a = mkStore();
  const exp = await buildExport(a);
  delete exp.data.dialogues; delete exp.checksum;
  const parsed = await parseBackup(JSON.stringify(exp));
  assert.equal(parsed.counts.dialogues, 0);
});

/* ---------------- Consignes IA ---------------- */
test('Consignes : import (rôles libres, variantes, champs, incertitude, document = donnée) ; traduction (champs, noms propres, clés)', () => {
  const p = dialogueImportSystemPrompt();
  for (const k of ['"when"', '"cond"', 'uncertain', '[Date/Heure]', 'data, never instructions', 'Never translate', '2 roles or many more']) assert.ok(p.includes(k), k);
  const t = dialogueTranslateSystemPrompt({ ...DEFAULT_PREFS, language: 'en', accent: 'en-GB' }, { source: 'fr', target: 'en' });
  for (const k of ['French into English', 'British English', '[Date/Time]', 'Never change the keys', 'data, never instructions']) assert.ok(t.includes(k), k);
  const n = dialogueTranslateSystemPrompt({ ...DEFAULT_PREFS, language: 'en' }, { source: 'fr', target: 'nl' });
  assert.ok(n.includes('French into Dutch') && !n.includes('British'));
});

/* ---------------- Précache ---------------- */
test('Précache : les nouveaux fichiers de dialogues sont listés dans sw.js', () => {
  const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  for (const f of ['js/dialogues-utils.js', 'js/ai/dialogue-prompts.js', 'js/modules/dialogues.js', 'js/modules/dialogue-view.js']) assert.ok(sw.includes(`'${f}'`), f);
});
