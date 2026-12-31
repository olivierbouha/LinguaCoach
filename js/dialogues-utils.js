/**
 * dialogues-utils.js — Dialogues à rôles (scripts d'appel, jeux de rôle, conversations types). Fonctions pures, testables.
 *
 * Modèle (collection `dialogues`) :
 * {
 *   id, title, sourceLang: 'fr'|'en'|'nl', createdAt, updatedAt,
 *   roles:  [{id, name}]                       // libres : 2, 3, 5 rôles… (Télépro, Prospect, Gérant, Serveur…)
 *   cases:  [label]                            // variantes (« librairie », « boucherie »…), éventuellement vide
 *   lines:  [{id, type:'phase'|'line', role:roleId|'', text, when:caseLabel|'', cond:''}]
 *            phase = titre de section ; line = réplique d'un rôle ;
 *            when  = la réplique n'existe que pour ce cas ; cond = condition libre affichée (« si le prospect insiste »)
 *   translations: { [lang]: { title, roles:{id:name}, cases:{label:label}, lines:{id:text}, conds:{id:text}, ai:boolean, updatedAt } }
 * }
 * Un champ à compléter s'écrit [Date/Heure] dans le texte.
 */
import { uid } from './utils.js';

export const DIALOGUE_LANGS = ['fr', 'en', 'nl'];
export const LANG_NAMES = { fr: 'French', en: 'English', nl: 'Dutch' };
/** Code BCP-47 de repli pour la lecture, par langue. */
export const DEFAULT_SPEECH = { fr: 'fr-FR', en: 'en-US', nl: 'nl-NL' };

export const LIMITS = { title: 200, role: 60, caseLabel: 60, text: 1500, cond: 300, lines: 400, roles: 12, cases: 12 };

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const cut = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const sameKey = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/* ------------------------------------------------------------------ */
/* Création / nettoyage                                                 */
/* ------------------------------------------------------------------ */
export function newDialogue({ title = '', sourceLang = 'fr', roles, cases = [], lines = [] } = {}, now = Date.now()) {
  const rs = roles?.length ? roles : [{ id: uid(), name: 'A' }, { id: uid(), name: 'B' }];
  return { id: uid(), title: cut(title, LIMITS.title), sourceLang: DIALOGUE_LANGS.includes(sourceLang) ? sourceLang : 'fr', createdAt: now, updatedAt: now, roles: rs, cases, lines, translations: {} };
}

export const newLine = (type = 'line', role = '') => ({ id: uid(), type, role: type === 'phase' ? '' : role, text: '', when: '', cond: '' });

/**
 * Nettoie un dialogue quelconque (import de sauvegarde, brouillon) : renvoie un objet valide, ou null si la structure est inutilisable.
 * Cohérence garantie : rôles uniques, `role` d'une réplique ∈ rôles (sinon ''), `when` ∈ cases (ajouté sinon), traductions limitées aux lignes connues.
 */
export function sanitizeDialogue(raw) {
  if (!isObj(raw) || typeof raw.id !== 'string' || !raw.id || raw.id.length > 100 || !Array.isArray(raw.lines)) return null;
  const roles = [];
  const seenRoles = new Set();
  for (const r of Array.isArray(raw.roles) ? raw.roles : []) {
    if (!isObj(r) || typeof r.id !== 'string' || !r.id || seenRoles.has(r.id)) continue;
    const name = cut(r.name, LIMITS.role);
    if (!name) continue;
    seenRoles.add(r.id); roles.push({ id: r.id, name });
    if (roles.length >= LIMITS.roles) break;
  }
  const cases = [];
  const addCase = (c) => { const v = cut(c, LIMITS.caseLabel); if (v && !cases.some((x) => sameKey(x, v)) && cases.length < LIMITS.cases) { cases.push(v); return v; } return cases.find((x) => sameKey(x, v)) ?? ''; };
  for (const c of Array.isArray(raw.cases) ? raw.cases : []) addCase(c);
  const lines = [];
  const seenLines = new Set();
  for (const l of raw.lines) {
    if (!isObj(l) || typeof l.id !== 'string' || !l.id || seenLines.has(l.id)) continue;
    const type = l.type === 'phase' ? 'phase' : 'line';
    const text = cut(l.text, LIMITS.text);
    if (!text) continue;
    seenLines.add(l.id);
    lines.push({
      id: l.id, type, role: type === 'line' && seenRoles.has(l.role) ? l.role : '', text,
      when: l.when ? addCase(l.when) : '', cond: cut(l.cond, LIMITS.cond),
    });
    if (lines.length >= LIMITS.lines) break;
  }
  const sourceLang = DIALOGUE_LANGS.includes(raw.sourceLang) ? raw.sourceLang : 'fr';
  const translations = {};
  if (isObj(raw.translations)) {
    for (const lang of DIALOGUE_LANGS) {
      const tr = raw.translations[lang];
      if (!isObj(tr) || lang === sourceLang) continue;
      const strMap = (m, keys, max) => { const o = {}; if (isObj(m)) for (const k of keys) { const v = cut(m[k], max); if (v) o[k] = v; } return o; };
      translations[lang] = {
        title: cut(tr.title, LIMITS.title),
        roles: strMap(tr.roles, roles.map((r) => r.id), LIMITS.role),
        cases: strMap(tr.cases, cases, LIMITS.caseLabel),
        lines: strMap(tr.lines, lines.map((l) => l.id), LIMITS.text),
        conds: strMap(tr.conds, lines.map((l) => l.id), LIMITS.cond),
        ai: tr.ai === true,
        updatedAt: Number.isFinite(tr.updatedAt) ? tr.updatedAt : 0,
      };
    }
  }
  return {
    id: raw.id, title: cut(raw.title, LIMITS.title), sourceLang,
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : 0, updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
    roles, cases, lines, translations,
  };
}

/* ------------------------------------------------------------------ */
/* Champs à compléter : [Date/Heure]                                    */
/* ------------------------------------------------------------------ */
const FIELD_RE = /\[([^[\]]{1,40})\]/g;

/** Libellés distincts des champs d'un texte, dans l'ordre d'apparition. */
export function detectFields(...texts) {
  const out = [];
  for (const t of texts) for (const m of String(t ?? '').matchAll(FIELD_RE)) { const k = m[1].trim(); if (k && !out.includes(k)) out.push(k); }
  return out;
}

/** Remplace [Libellé] par la valeur saisie (si non vide) ; sinon laisse le champ tel quel. */
export function fillFields(text, values = {}) {
  return String(text ?? '').replace(FIELD_RE, (all, k) => (values[k.trim()]?.trim() ? values[k.trim()].trim() : all));
}

/* ------------------------------------------------------------------ */
/* Vue d'un dialogue dans une langue                                    */
/* ------------------------------------------------------------------ */
/** Langues disponibles : la langue d'origine puis les traductions (même incomplètes). */
export const availableLangs = (d) => [d.sourceLang, ...DIALOGUE_LANGS.filter((l) => l !== d.sourceLang && d.translations?.[l])];

/** Lignes sans traduction dans `lang` (pour reprendre une traduction interrompue). */
export function missingIds(d, lang) {
  if (lang === d.sourceLang) return [];
  const tr = d.translations?.[lang];
  return d.lines.filter((l) => !tr?.lines?.[l.id]).map((l) => l.id);
}

/**
 * Vue prête à afficher dans la langue `lang`. Une ligne sans traduction a `missing: true` (et retombe sur le texte d'origine, jamais sur du vide).
 * @param {object} o  caseLabel: '' (tous les cas) | libellé d'origine d'un cas
 */
export function dialogueView(d, lang, { caseLabel = '' } = {}) {
  const tr = lang === d.sourceLang ? null : d.translations?.[lang];
  const roleName = (id) => tr?.roles?.[id] ?? d.roles.find((r) => r.id === id)?.name ?? '';
  const lines = d.lines.filter((l) => !caseLabel || !l.when || sameKey(l.when, caseLabel)).map((l) => {
    const translated = tr?.lines?.[l.id];
    return {
      id: l.id, type: l.type, roleId: l.role, roleName: l.type === 'line' ? roleName(l.role) : '',
      text: tr ? (translated ?? l.text) : l.text, source: l.text,
      cond: tr ? (tr.conds?.[l.id] ?? l.cond) : l.cond, condSource: l.cond,
      when: l.when, whenLabel: l.when ? (tr?.cases?.[l.when] ?? l.when) : '',
      missing: !!tr && !translated,
    };
  });
  return {
    lang, translated: !!tr, ai: !!tr?.ai, title: (tr?.title || d.title),
    roles: d.roles.map((r) => ({ id: r.id, name: roleName(r.id) })),
    cases: d.cases.map((c) => ({ key: c, label: tr?.cases?.[c] ?? c })),
    lines,
  };
}

/** Rôles réellement présents (au moins une réplique) dans une vue. */
export const activeRoleIds = (view) => [...new Set(view.lines.filter((l) => l.type === 'line' && l.roleId).map((l) => l.roleId))];

/**
 * Plan de lecture : répliques des rôles joués par l'IA, dans l'ordre. Les titres de phase et les répliques des
 * autres rôles ne sont pas lues. `values` remplit les champs [..].
 */
export function readPlan(view, aiRoleIds, values = {}) {
  const ai = new Set(aiRoleIds);
  return view.lines.filter((l) => l.type === 'line' && ai.has(l.roleId) && l.text.trim())
    .map((l) => ({ lineId: l.id, roleId: l.roleId, text: fillFields(l.text, values) }));
}

/** Réglages de voix d'un rôle (index dans la liste des rôles) : hauteurs différentes ; la voix change aussi si l'appareil en propose plusieurs. */
const PITCHES = [1, 0.82, 1.2, 0.92, 1.3, 0.75, 1.1, 0.88, 1.25, 0.8, 1.15, 0.95];
export function roleVoice(index, voices = []) {
  return { voice: voices.length ? voices[index % voices.length] : null, pitch: PITCHES[index % PITCHES.length], distinctVoices: voices.length > 1 };
}

/* ------------------------------------------------------------------ */
/* Édition (immuable)                                                   */
/* ------------------------------------------------------------------ */
/** Fusionne le rôle `fromId` dans `toId` (les répliques passent à `toId`). Les traductions du rôle disparu sont retirées. */
export function mergeRoles(d, fromId, toId) {
  if (fromId === toId || !d.roles.some((r) => r.id === toId)) return d;
  return { ...d, roles: d.roles.filter((r) => r.id !== fromId), lines: d.lines.map((l) => (l.role === fromId ? { ...l, role: toId } : l)) };
}

export function moveLine(lines, id, dir) {
  const i = lines.findIndex((l) => l.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= lines.length) return lines;
  const out = [...lines];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/** Renomme / supprime des cas : `map` = { ancienLibellé: nouveauLibellé ('' = supprimé, les répliques deviennent « pour tous les cas ») }. */
export function applyCaseChanges(d, map) {
  const cases = [];
  for (const c of d.cases) {
    const n = c in map ? cut(map[c], LIMITS.caseLabel) : c;
    if (n && !cases.some((x) => sameKey(x, n))) cases.push(n);
  }
  const rename = (w) => { if (!w) return ''; const n = w in map ? cut(map[w], LIMITS.caseLabel) : w; return cases.find((x) => sameKey(x, n)) ?? ''; };
  return { ...d, cases, lines: d.lines.map((l) => ({ ...l, when: rename(l.when) })) };
}

/** Résumé pour la bibliothèque. */
export function summarize(d) {
  return { lines: d.lines.filter((l) => l.type === 'line').length, roles: d.roles.length, cases: d.cases.length, langs: availableLangs(d) };
}

/* ------------------------------------------------------------------ */
/* Import par l'IA → brouillon                                          */
/* ------------------------------------------------------------------ */
/**
 * Transforme la réponse JSON de l'IA en brouillon de dialogue (pas encore enregistré). Tolérant : lignes vides ignorées,
 * rôles inconnus créés, répliques sans rôle rattachées au premier rôle ET marquées « à vérifier » (`uncertain`).
 * @returns {{title, sourceLang:string, detectedLang:string, roles, cases, lines}|null}  null si rien d'exploitable
 */
export function normalizeDialogueImport(obj) {
  if (!isObj(obj) || !Array.isArray(obj.lines)) return null;
  const roles = [];
  const roleByName = (name) => {
    const n = cut(name, LIMITS.role);
    if (!n) return null;
    let r = roles.find((x) => sameKey(x.name, n));
    if (!r && roles.length < LIMITS.roles) { r = { id: uid(), name: n }; roles.push(r); }
    return r ?? null;
  };
  for (const r of Array.isArray(obj.roles) ? obj.roles : []) roleByName(typeof r === 'string' ? r : r?.name);
  const cases = [];
  const caseByName = (name) => {
    const n = cut(name, LIMITS.caseLabel);
    if (!n) return '';
    const ex = cases.find((x) => sameKey(x, n));
    if (ex) return ex;
    if (cases.length >= LIMITS.cases) return '';
    cases.push(n); return n;
  };
  for (const c of Array.isArray(obj.cases) ? obj.cases : []) caseByName(typeof c === 'string' ? c : c?.name);
  const lines = [];
  for (const l of obj.lines) {
    if (!isObj(l)) continue;
    const text = cut(l.text, LIMITS.text);
    if (!text) continue;
    const isPhase = ['phase', 'title', 'section', 'heading'].includes(String(l.type ?? '').toLowerCase());
    let uncertain = l.uncertain === true;
    let role = '';
    if (!isPhase) {
      const r = roleByName(l.role);
      if (r) role = r.id;
      else {
        const first = roles[0] ?? roleByName('A');
        role = first?.id ?? ''; uncertain = true;
      }
    }
    lines.push({ id: uid(), type: isPhase ? 'phase' : 'line', role, text, when: caseByName(l.when), cond: cut(l.cond, LIMITS.cond).replace(/^\(|\)$/g, ''), ...(uncertain ? { uncertain: true } : {}) });
    if (lines.length >= LIMITS.lines) break;
  }
  if (!lines.some((l) => l.type === 'line')) return null;
  const lang = String(obj.lang ?? '').toLowerCase().slice(0, 2);
  return { title: cut(obj.title, LIMITS.title), detectedLang: DIALOGUE_LANGS.includes(lang) ? lang : '', roles, cases, lines };
}

/* ------------------------------------------------------------------ */
/* Traduction par l'IA                                                  */
/* ------------------------------------------------------------------ */
/** Entrée envoyée à l'IA pour un lot de lignes (le premier lot porte aussi titre, rôles et cas). */
export function translationChunks(d, lang, { size = 50, onlyMissing = false } = {}) {
  const ids = onlyMissing ? new Set(missingIds(d, lang)) : null;
  const lines = d.lines.filter((l) => !ids || ids.has(l.id));
  const chunks = [];
  for (let i = 0; i < lines.length; i += size) {
    const part = lines.slice(i, i + size);
    chunks.push({
      lines: Object.fromEntries(part.map((l) => [l.id, l.text])),
      conds: Object.fromEntries(part.filter((l) => l.cond).map((l) => [l.id, l.cond])),
    });
  }
  const tr = d.translations?.[lang];
  const needHead = !tr || !tr.title;
  if (needHead || !chunks.length) {
    const head = { title: d.title, roles: Object.fromEntries(d.roles.map((r) => [r.id, r.name])), cases: Object.fromEntries(d.cases.map((c) => [c, c])) };
    if (chunks.length) Object.assign(chunks[0], head); else chunks.push({ lines: {}, conds: {}, ...head });
  }
  return chunks;
}

/** Réponse de l'IA pour un lot → valeurs nettoyées, limitées aux identifiants envoyés (rien d'inventé n'entre dans le dialogue). */
export function normalizeDialogueTranslation(obj, chunk) {
  const out = { title: '', roles: {}, cases: {}, lines: {}, conds: {} };
  if (!isObj(obj)) return out;
  const pick = (src, keys, max) => { const o = {}; if (isObj(src)) for (const k of Object.keys(keys ?? {})) { const v = cut(src[k], max); if (v) o[k] = v; } return o; };
  if (chunk.title != null) out.title = cut(obj.title, LIMITS.title);
  out.roles = pick(obj.roles, chunk.roles, LIMITS.role);
  out.cases = pick(obj.cases, chunk.cases, LIMITS.caseLabel);
  out.lines = pick(obj.lines, chunk.lines, LIMITS.text);
  out.conds = pick(obj.conds, chunk.conds, LIMITS.cond);
  return out;
}

/** Fusionne un lot traduit dans le dialogue (immuable). `ai` : la traduction vient de l'IA. Une modification manuelle ne change pas ce drapeau. */
export function mergeTranslation(d, lang, part, { ai = true, now = Date.now() } = {}) {
  const cur = d.translations?.[lang] ?? { title: '', roles: {}, cases: {}, lines: {}, conds: {}, ai, updatedAt: 0 };
  const next = {
    title: part.title || cur.title, roles: { ...cur.roles, ...part.roles }, cases: { ...cur.cases, ...part.cases },
    lines: { ...cur.lines, ...part.lines }, conds: { ...cur.conds, ...part.conds }, ai: cur.ai || ai, updatedAt: now,
  };
  return { ...d, updatedAt: now, translations: { ...d.translations, [lang]: next } };
}

/**
 * À l'enregistrement d'un dialogue modifié : retire les traductions devenues fausses (texte ou condition d'origine changés,
 * nom de rôle changé). Si la langue d'origine change, toutes les traductions sont retirées. Les lignes concernées apparaîtront
 * « non traduites » et pourront être retraduites.
 */
export function dropStaleTranslations(before, after) {
  if (!before) return after;
  if (before.sourceLang !== after.sourceLang) return { ...after, translations: {} };
  const old = new Map(before.lines.map((l) => [l.id, l]));
  const translations = {};
  for (const [lang, tr] of Object.entries(after.translations ?? {})) {
    const lines = { ...tr.lines }, conds = { ...tr.conds }, roles = { ...tr.roles };
    for (const l of after.lines) {
      const o = old.get(l.id);
      if (o && o.text !== l.text) delete lines[l.id];
      if (o && o.cond !== l.cond) delete conds[l.id];
    }
    for (const r of after.roles) { const o = before.roles.find((x) => x.id === r.id); if (o && o.name !== r.name) delete roles[r.id]; }
    translations[lang] = { ...tr, lines, conds, roles };
  }
  return { ...after, translations };
}
