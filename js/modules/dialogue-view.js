/**
 * modules/dialogue-view.js — Lecteur de dialogue : langue (origine / traductions), choix du cas, champs à compléter,
 * rôles joués par l'IA, lecture à voix haute (une voix/hauteur par rôle), traduction EN/NL par l'IA modifiable ligne par ligne.
 *
 * Honnêteté : la traduction vient de l'IA (marquée « à relire » tant que l'utilisateur ne la valide pas) ; la voix dépend de l'appareil
 * (voix distinctes seulement si l'appareil en propose plusieurs pour la variante demandée, sinon seule la hauteur change).
 */
import { h } from '../utils.js';
import { banner, spinner, icon, toast } from '../ui.js';
import { getAccent } from '../config.js';
import { extractJson } from '../ai/prompts.js';
import { dialogueTranslateSystemPrompt } from '../ai/dialogue-prompts.js';
import { speechSupport, voicesForLanguage, createSpeechQueue } from '../speech.js';
import {
  DIALOGUE_LANGS, DEFAULT_SPEECH, availableLangs, missingIds, dialogueView, activeRoleIds, readPlan, roleVoice,
  detectFields, fillFields, translationChunks, normalizeDialogueTranslation, mergeTranslation,
} from '../dialogues-utils.js';

const LANG_LABEL = { fr: 'Français', en: 'English', nl: 'Nederlands' };
const norm = (c) => String(c ?? '').toLowerCase().replace('_', '-');

/**
 * @param {{holder:HTMLElement, ctx:object, dialogue:object, onBack:Function, onEdit:Function, save:(d:object)=>Promise<void>}} o
 * @returns {{destroy():void}}
 */
export function drawReader({ holder, ctx, dialogue, onBack, onEdit, save }) {
  const { t } = ctx;
  const prefs = ctx.prefs();
  let d = dialogue;
  let lang = availableLangs(d).includes(prefs.language) ? prefs.language : d.sourceLang;
  let caseLabel = '';
  let aiRoles = new Set(d.roles.map((r) => r.id));
  let showSource = true;
  let editing = false;
  let translating = null; // langue en cours de traduction
  let err = null;
  let playing = false;
  let playGen = 0;
  let destroyed = false;
  const values = {}; // champs à compléter, par langue
  const queues = new Map();
  let voiceInfo = null; // { code, voices, unverified }
  const support = speechSupport();

  const speechCode = () => (lang === prefs.language ? getAccent(prefs).code : DEFAULT_SPEECH[lang]);
  const view = () => dialogueView(d, lang, { caseLabel });
  const linesBox = h('ol', { class: 'dlg-lines' });
  const fieldsBox = h('div', {});
  const controls = h('div', {});
  const top = h('div', {});

  /* ---------------- voix ---------------- */
  async function loadVoiceInfo() {
    const code = speechCode();
    if (voiceInfo?.code === code) return voiceInfo;
    const all = await ctx.allVoices();
    let voices = voicesForLanguage(all, code).filter((v) => norm(v.lang) === norm(code));
    if (lang === prefs.language) {
      const pick = await ctx.voicePick();
      if (pick.voice) voices = [pick.voice, ...voices.filter((v) => v.voiceURI !== pick.voice.voiceURI)];
    }
    if (!voices.length) voices = voicesForLanguage(all, code).slice(0, 1); // repli : même langue, autre variante (signalé par la voix choisie)
    voiceInfo = { code, voices: voices.slice(0, 4), unverified: !all.length };
    return voiceInfo;
  }
  function stopAll() {
    playGen++; playing = false;
    for (const q of queues.values()) q.cancel();
    markLine(null);
  }
  async function queueFor(roleId, roleIndex) {
    const info = await loadVoiceInfo();
    const key = `${info.code}|${roleId}`;
    if (!queues.has(key)) {
      const rv = roleVoice(roleIndex, info.voices);
      queues.set(key, createSpeechQueue({ voice: rv.voice, lang: info.code, rate: prefs.speechRate, pitch: rv.pitch }));
    }
    return queues.get(key);
  }
  const roleIndex = (id) => Math.max(0, d.roles.findIndex((r) => r.id === id));

  function markLine(id) {
    for (const li of linesBox.querySelectorAll('li')) {
      const on = li.dataset.line === id;
      li.classList.toggle('is-playing', on);
      if (on) { li.setAttribute('aria-current', 'true'); li.scrollIntoView?.({ block: 'nearest' }); } else li.removeAttribute('aria-current');
    }
  }

  async function speakLine(l) {
    const was = playing;
    stopAll();
    if (was) drawControls();
    const g = playGen;
    const q = await queueFor(l.roleId, roleIndex(l.roleId));
    if (g !== playGen) return;
    markLine(l.id); q.enqueue(fillFields(l.text, values[lang])); await q.whenIdle();
    if (g === playGen) markLine(null);
  }

  async function playAll() {
    stopAll();
    const v = view();
    const plan = readPlan(v, [...aiRoles].filter((id) => v.lines.some((l) => l.roleId === id)), values[lang]);
    if (!plan.length) { toast(t('dlg.nothingToRead'), { kind: 'warn' }); return; }
    const g = ++playGen; playing = true; drawControls();
    for (const step of plan) {
      if (g !== playGen || destroyed) return;
      markLine(step.lineId);
      const q = await queueFor(step.roleId, roleIndex(step.roleId));
      if (g !== playGen) return;
      q.enqueue(step.text); await q.whenIdle();
    }
    if (g === playGen) { playing = false; markLine(null); drawControls(); }
  }

  /* ---------------- traduction ---------------- */
  async function translate(target, onlyMissing) {
    if (translating) return;
    translating = target; err = null; drawTop();
    try {
      const chunks = translationChunks(d, target, { onlyMissing });
      for (const chunk of chunks) {
        const r = await ctx.askAI({
          system: dialogueTranslateSystemPrompt(ctx.prefs(), { source: d.sourceLang, target }),
          messages: [{ role: 'user', content: JSON.stringify(chunk) }],
          maxTokens: 6000,
        }, {});
        const part = normalizeDialogueTranslation(extractJson(r.text), chunk);
        if (!Object.keys(part.lines).length && Object.keys(chunk.lines).length) throw new Error(t('dlg.badAnswer'));
        d = mergeTranslation(d, target, part, { ai: true });
        await save(d); // chaque lot est enregistré : une coupure ne fait pas perdre le travail déjà payé
      }
      lang = target;
    } catch (e) { err = e.message; }
    translating = null;
    if (!destroyed) { drawTop(); drawAll(); }
  }

  async function saveEdits(form) {
    const tr = { ...d.translations[lang] };
    const lines = { ...tr.lines }, conds = { ...tr.conds }, roles = { ...tr.roles };
    for (const el of form.querySelectorAll('[data-edit-line]')) { const v = el.value.trim(); if (v) lines[el.dataset.editLine] = v; else delete lines[el.dataset.editLine]; }
    for (const el of form.querySelectorAll('[data-edit-role]')) { const v = el.value.trim(); if (v) roles[el.dataset.editRole] = v; }
    d = { ...d, updatedAt: Date.now(), translations: { ...d.translations, [lang]: { ...tr, lines, conds, roles, updatedAt: Date.now() } } };
    await save(d); editing = false; toast(t('dlg.saved'), { kind: 'success' }); drawTop(); drawAll();
  }
  async function markReviewed() {
    d = { ...d, translations: { ...d.translations, [lang]: { ...d.translations[lang], ai: false, updatedAt: Date.now() } } };
    await save(d); drawTop(); drawAll();
  }

  /* ---------------- rendu ---------------- */
  function drawTop() {
    const langs = availableLangs(d);
    const targets = DIALOGUE_LANGS.filter((l) => l !== d.sourceLang);
    const langSel = h('select', { id: 'dv-lang', class: 'input', onchange: (e) => { stopAll(); lang = e.target.value; editing = false; drawAll(); } },
      langs.map((l) => h('option', { value: l, selected: l === lang }, `${LANG_LABEL[l]}${l === d.sourceLang ? ` (${t('dlg.original')})` : ''}`)));
    const translateBtns = targets.map((l) => {
      const miss = missingIds(d, l).length;
      const has = !!d.translations?.[l];
      if (has && !miss) return null;
      return h('button', { class: 'btn', type: 'button', disabled: !!translating || !ctx.ai.isConfigured(), 'data-translate': l, onclick: () => translate(l, has) },
        has ? t('dlg.resume', { lang: LANG_LABEL[l], n: miss }) : t('dlg.translateTo', { lang: LANG_LABEL[l] }));
    }).filter(Boolean);
    const tr = lang !== d.sourceLang ? d.translations?.[lang] : null;
    top.replaceChildren(
      h('p', {}, h('button', { class: 'btn btn-small', type: 'button', onclick: () => { stopAll(); onBack(); } }, '← ', t('dlg.back'))),
      h('section', { class: 'card' },
        h('h2', {}, view().title || d.title),
        h('div', { class: 'field' }, h('label', { for: 'dv-lang' }, t('dlg.language')), langSel),
        tr?.ai ? banner('warn', h('strong', {}, t('dlg.aiTitle')), ' ', t('dlg.aiNote'), ' ', h('button', { class: 'btn btn-small', type: 'button', onclick: markReviewed }, t('dlg.markReviewed'))) : null,
        tr && missingIds(d, lang).length ? banner('warn', t('dlg.incomplete', { n: missingIds(d, lang).length })) : null,
        translateBtns.length ? h('div', {}, !ctx.ai.isConfigured() ? banner('info', t('lists.needAi'), ' ', h('a', { href: '#/settings' }, t('home.noAiLink'))) : h('p', { class: 'muted' }, t('dlg.translateNote')),
          h('div', { class: 'btn-row' }, translateBtns)) : null,
        translating ? spinner(t('dlg.translating', { lang: LANG_LABEL[translating] })) : null,
        err ? banner('error', err) : null,
        h('div', { class: 'btn-row' },
          h('button', { class: 'btn btn-small', type: 'button', onclick: () => { stopAll(); onEdit(d); } }, t('dlg.edit')),
          tr ? h('button', { class: 'btn btn-small', type: 'button', onclick: () => { editing = !editing; drawTop(); drawAll(); } }, editing ? t('dlg.stopEdit') : t('dlg.editTranslation')) : null)));
  }

  function drawControls() {
    const v = view();
    const ids = activeRoleIds(v);
    const caseSel = d.cases.length ? h('div', { class: 'field' }, h('label', { for: 'dv-case' }, t('dlg.case')),
      h('select', { id: 'dv-case', class: 'input', onchange: (e) => { stopAll(); caseLabel = e.target.value; drawAll(); } },
        [h('option', { value: '', selected: !caseLabel }, t('dlg.allCases')), ...v.cases.map((c) => h('option', { value: c.key, selected: c.key === caseLabel }, c.label))]),
      h('p', { class: 'hint' }, t('dlg.caseHint'))) : null;
    const roleBoxes = h('fieldset', { class: 'dlg-roles' }, h('legend', {}, t('dlg.aiRoles')),
      v.roles.filter((r) => ids.includes(r.id)).map((r) => h('div', { class: 'choice' },
        h('input', { type: 'checkbox', id: `dv-r-${r.id}`, checked: aiRoles.has(r.id), onchange: (e) => { stopAll(); if (e.target.checked) aiRoles.add(r.id); else aiRoles.delete(r.id); drawControls(); drawLines(); } }),
        h('label', { for: `dv-r-${r.id}` }, r.name))),
      h('p', { class: 'hint' }, t('dlg.aiRolesHint')));
    const info = voiceInfo;
    controls.replaceChildren(h('section', { class: 'card' },
      caseSel, roleBoxes,
      h('label', { class: 'choice' }, h('input', { type: 'checkbox', id: 'dv-src', checked: showSource, disabled: lang === d.sourceLang, onchange: (e) => { showSource = e.target.checked; drawLines(); } }), ' ', t('dlg.showSource', { lang: LANG_LABEL[d.sourceLang] })),
      !support.synthesis ? banner('warn', t('dlg.noSpeech')) : h('div', { class: 'btn-row' },
        playing
          ? h('button', { class: 'btn btn-primary', type: 'button', id: 'dv-stop', onclick: () => { stopAll(); drawControls(); } }, t('dlg.stop'))
          : h('button', { class: 'btn btn-primary', type: 'button', id: 'dv-play', onclick: playAll }, icon('listen', 18), ' ', t('dlg.play'))),
      support.synthesis ? h('p', { class: 'hint' }, info ? (info.voices.length > 1 ? t('dlg.voicesMany', { n: info.voices.length }) : info.unverified ? t('dlg.voicesUnverified') : t('dlg.voicesOne')) : t('dlg.voicesNote')) : null));
  }

  function drawFields() {
    const v = view();
    const fields = detectFields(...v.lines.map((l) => l.text));
    values[lang] ??= {};
    fieldsBox.replaceChildren(fields.length ? h('section', { class: 'card' }, h('h3', {}, t('dlg.fields')), h('p', { class: 'hint' }, t('dlg.fieldsHint')),
      fields.map((f, i) => h('div', { class: 'field' }, h('label', { for: `dv-f-${i}` }, `[${f}]`),
        h('input', { id: `dv-f-${i}`, class: 'input', maxlength: 80, value: values[lang][f] ?? '', lang, oninput: (e) => { values[lang][f] = e.target.value; drawLines(); } })))) : null);
  }

  function drawLines() {
    const v = view();
    const L = lang;
    if (editing && lang !== d.sourceLang) { drawEditForm(v); return; }
    linesBox.className = 'dlg-lines';
    linesBox.replaceChildren(...v.lines.map((l) => {
      if (l.type === 'phase') return h('li', { class: 'dlg-phase', 'data-line': l.id }, h('h3', { lang: L }, fillFields(l.text, values[L])));
      const ri = roleIndex(l.roleId);
      return h('li', { class: `dlg-line dlg-r${ri % 6}${aiRoles.has(l.roleId) ? ' is-ai' : ''}`, 'data-line': l.id },
        h('div', { class: 'dlg-head' },
          h('strong', { class: 'dlg-role' }, l.roleName || '?'), aiRoles.has(l.roleId) ? null : h('span', { class: 'badge' }, t('dlg.you')),
          l.whenLabel && !caseLabel ? h('span', { class: 'badge' }, l.whenLabel) : null,
          support.synthesis ? h('button', { class: 'btn btn-small', type: 'button', 'aria-label': t('dlg.listenLine', { role: l.roleName }), onclick: () => speakLine(l) }, icon('listen', 16)) : null),
        l.cond ? h('p', { class: 'dlg-cond muted' }, `(${l.cond})`) : null,
        h('p', { class: 'dlg-text', lang: L }, fillFields(l.text, values[L])),
        l.missing ? h('p', { class: 'badge badge-warn' }, t('dlg.notTranslated')) : null,
        showSource && v.translated ? h('p', { class: 'dlg-src muted', lang: d.sourceLang }, fillFields(l.source, values[d.sourceLang])) : null);
    }));
  }

  function drawEditForm(v) {
    const form = h('form', { class: 'dlg-edit', onsubmit: (e) => { e.preventDefault(); saveEdits(form); } },
      h('p', { class: 'muted' }, t('dlg.editHint')),
      h('div', { class: 'card' }, h('h3', {}, t('dlg.roles')), v.roles.map((r) => h('div', { class: 'field' }, h('label', { for: `er-${r.id}` }, d.roles.find((x) => x.id === r.id).name),
        h('input', { id: `er-${r.id}`, class: 'input', 'data-edit-role': r.id, value: r.name, maxlength: 60, lang })))),
      v.lines.map((l, i) => h('div', { class: 'field' },
        h('label', { for: `el-${l.id}` }, `${i + 1}. ${l.type === 'phase' ? t('dlg.phase') : l.roleName}`, h('span', { class: 'muted block', lang: d.sourceLang }, l.source)),
        h('textarea', { id: `el-${l.id}`, class: 'input', rows: 2, maxlength: 1500, lang, 'data-edit-line': l.id }, l.missing ? '' : l.text))),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn btn-primary', type: 'submit' }, t('common.save')),
        h('button', { class: 'btn', type: 'button', onclick: () => { editing = false; drawTop(); drawAll(); } }, t('common.cancel'))));
    for (const ta of form.querySelectorAll('textarea')) ta.value = ta.textContent; // valeur initiale (le DOM n'interprète pas de HTML)
    linesBox.className = '';
    linesBox.replaceChildren(h('li', {}, form));
  }

  function drawAll() { drawControls(); drawFields(); drawLines(); }

  holder.replaceChildren(top, controls, fieldsBox, linesBox);
  drawTop(); drawAll();
  loadVoiceInfo().then(() => { if (!destroyed && !editing) drawControls(); }).catch(() => {});
  return { destroy() { destroyed = true; stopAll(); } };
}
