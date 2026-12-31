/**
 * modules/dialogues.js — Dialogues à rôles : bibliothèque, import (photos ou texte collé) lu par l'IA, relecture/édition
 * des rôles, variantes et répliques, puis lecteur (voir dialogue-view.js).
 * Les photos ne sont pas conservées. Rien n'est enregistré avant la relecture de l'utilisateur.
 */
import { h } from '../utils.js';
import { banner, spinner, icon, toast, confirmDialog } from '../ui.js';
import { extractJson } from '../ai/prompts.js';
import { dialogueImportSystemPrompt } from '../ai/dialogue-prompts.js';
import { fileToJpeg, MAX_PHOTOS } from '../image.js';
import {
  DIALOGUE_LANGS, LIMITS, newDialogue, newLine, sanitizeDialogue, normalizeDialogueImport, summarize,
  mergeRoles, moveLine, applyCaseChanges, dropStaleTranslations,
} from '../dialogues-utils.js';
import { uid } from '../utils.js';
import { drawReader } from './dialogue-view.js';

const LANG_LABEL = { fr: 'Français', en: 'English', nl: 'Nederlands' };
const MAX_TEXT = 20000;

export async function render(root, ctx) {
  const { t, store } = ctx;
  let items = [];
  let destroyed = false;
  let reader = null;
  // import
  let mode = 'photo';
  let photos = [];
  let pasted = '';
  let scanning = false;
  let scanErr = null;
  // édition
  let draft = null; // dialogue en cours d'édition (avec lignes éventuellement `uncertain`)
  let original = null; // version enregistrée avant édition (null si nouveau)
  let focusId = null;
  const holder = h('div', {});

  const load = async () => { items = (await store.all('dialogues')).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)); };
  const stopReader = () => { reader?.destroy(); reader = null; };
  const show = (...nodes) => { stopReader(); holder.replaceChildren(...nodes.filter(Boolean)); };

  /* ================= Bibliothèque ================= */
  function drawLibrary() {
    draft = null; original = null;
    show(
      h('section', { class: 'card' }, h('h2', {}, t('dlg.add')), h('p', { class: 'muted' }, t('dlg.addHint')),
        h('div', { class: 'btn-row' },
          h('button', { class: 'btn btn-primary', type: 'button', id: 'dg-import', onclick: () => drawImport() }, icon('book', 18), ' ', t('dlg.import')),
          h('button', { class: 'btn', type: 'button', id: 'dg-blank', onclick: () => startBlank() }, t('dlg.blank')))),
      h('section', {}, h('h2', {}, t('dlg.mine', { n: items.length })),
        items.length ? h('ul', { class: 'list' }, items.map((d) => {
          const s = summarize(d);
          return h('li', { class: 'list-item', 'data-dialogue': d.id },
            h('span', {}, h('strong', {}, d.title || t('dlg.untitled')),
              h('span', { class: 'muted block' }, t('dlg.summary', { lines: s.lines, roles: s.roles }) + (s.cases ? ` · ${t('dlg.casesN', { n: s.cases })}` : '') + ` · ${s.langs.map((l) => l.toUpperCase()).join(' ')}`)),
            h('span', { class: 'btn-row' },
              h('button', { class: 'btn btn-small', type: 'button', onclick: () => drawRead(d) }, t('dlg.open')),
              h('button', { class: 'btn btn-small', type: 'button', onclick: () => drawEdit(d) }, t('dlg.edit')),
              h('button', { class: 'btn btn-small btn-danger', type: 'button', 'aria-label': t('dlg.deleteAria', { name: d.title || t('dlg.untitled') }), onclick: () => remove(d) }, icon('trash', 16))));
        })) : h('p', { class: 'muted' }, t('dlg.empty'))));
  }

  async function remove(d) {
    if (!(await confirmDialog({ title: t('dlg.deleteTitle', { name: d.title || t('dlg.untitled') }), message: t('dlg.deleteMsg'), confirmLabel: t('common.delete'), danger: true }))) return;
    await store.delete('dialogues', d.id);
    await load(); drawLibrary();
  }

  /* ================= Lecteur ================= */
  function drawRead(d) {
    stopReader();
    const box = h('div', {});
    holder.replaceChildren(box);
    reader = drawReader({
      holder: box, ctx, dialogue: d,
      onBack: async () => { await load(); drawLibrary(); },
      onEdit: (cur) => drawEdit(cur),
      save: async (next) => { await store.put('dialogues', next); },
    });
  }

  /* ================= Import ================= */
  async function addFiles(files) {
    for (const f of [...files]) {
      if (photos.length >= MAX_PHOTOS) { toast(t('lists.maxPhotos', { n: MAX_PHOTOS }), { kind: 'warn' }); break; }
      try { photos.push(await fileToJpeg(f)); } catch (e) { toast(`${f.name} : ${e.message}`, { kind: 'warn' }); }
    }
    if (!destroyed && holder.querySelector('#dg-mode')) drawImport();
  }
  const cleanupPhotos = () => { for (const p of photos) URL.revokeObjectURL(p.previewUrl); photos = []; };

  async function scan() {
    if (scanning) return;
    const usingPhotos = mode === 'photo';
    if (usingPhotos ? !photos.length : !pasted.trim()) return;
    scanning = true; scanErr = null; drawImport();
    try {
      const req = {
        system: dialogueImportSystemPrompt(),
        messages: [{ role: 'user', content: usingPhotos ? 'Convert the dialogue script in the attached photo(s). The pages are in reading order.' : `Convert this dialogue script:\n\n${pasted.slice(0, MAX_TEXT)}` }],
        maxTokens: 8000,
        ...(usingPhotos ? { images: photos.map(({ mimeType, base64 }) => ({ mimeType, base64 })) } : {}),
      };
      const r = await ctx.askAI(req, {});
      const imp = normalizeDialogueImport(extractJson(r.text));
      if (!imp) throw new Error(t('dlg.nothingFound'));
      const native = ctx.prefs().nativeLang;
      const d = newDialogue({ title: imp.title, sourceLang: imp.detectedLang || (DIALOGUE_LANGS.includes(native) ? native : 'fr'), roles: imp.roles, cases: imp.cases, lines: imp.lines });
      scanning = false; cleanupPhotos(); pasted = '';
      draft = { ...d, _fromAi: true, _langDetected: !!imp.detectedLang }; original = null;
      if (!destroyed) drawEditScreen();
      return;
    } catch (e) { scanErr = e.message; }
    scanning = false;
    if (!destroyed) drawImport();
  }

  function drawImport() {
    const configured = ctx.ai.isConfigured();
    const pick = h('input', { id: 'dg-file', type: 'file', accept: 'image/*', multiple: true, class: 'sr-only', tabindex: -1, 'aria-label': t('lists.choosePhotos'), onchange: (e) => { addFiles(e.target.files); e.target.value = ''; } });
    const cam = h('input', { id: 'dg-cam', type: 'file', accept: 'image/*', capture: 'environment', class: 'sr-only', tabindex: -1, 'aria-label': t('lists.takePhoto'), onchange: (e) => { addFiles(e.target.files); e.target.value = ''; } });
    const lbl = (id, input, text) => h('button', { class: 'btn', type: 'button', onclick: () => input.click() }, text);
    const ready = mode === 'photo' ? photos.length > 0 : pasted.trim().length > 0;
    show(
      h('p', {}, h('button', { class: 'btn btn-small', type: 'button', onclick: () => { cleanupPhotos(); scanErr = null; drawLibrary(); } }, '← ', t('dlg.back'))),
      h('section', { class: 'card' }, h('h2', {}, t('dlg.import')),
        !configured ? banner('info', t('lists.needAi'), ' ', h('a', { href: '#/settings' }, t('home.noAiLink'))) : null,
        h('p', { class: 'muted' }, t('dlg.importPrivacy')),
        h('div', { id: 'dg-mode', class: 'btn-row tabs', role: 'group', 'aria-label': t('dlg.importMode') },
          h('button', { class: 'btn btn-small seg-btn', type: 'button', 'aria-pressed': String(mode === 'photo'), onclick: () => { mode = 'photo'; drawImport(); } }, t('dlg.modePhoto')),
          h('button', { class: 'btn btn-small seg-btn', type: 'button', 'aria-pressed': String(mode === 'text'), onclick: () => { mode = 'text'; drawImport(); } }, t('dlg.modeText'))),
        mode === 'photo'
          ? h('div', {}, pick, cam,
            h('div', { class: 'btn-row' }, lbl('dg-file', pick, t('lists.choosePhotos')), lbl('dg-cam', cam, t('lists.takePhoto'))),
            h('p', { class: 'hint' }, t('dlg.photoOrder')),
            photos.length ? h('ul', { class: 'thumbs' }, photos.map((p, i) => h('li', {},
              h('img', { src: p.previewUrl, alt: t('lists.photoAlt', { i: i + 1 }), width: 96, height: 96 }),
              h('button', { class: 'btn btn-small', type: 'button', 'aria-label': t('lists.removePhoto', { i: i + 1 }), onclick: () => { URL.revokeObjectURL(p.previewUrl); photos.splice(i, 1); drawImport(); } }, icon('trash', 14))))) : null)
          : h('div', { class: 'field' }, h('label', { for: 'dg-text' }, t('dlg.pasteLabel')),
            h('textarea', { id: 'dg-text', class: 'input', rows: 10, maxlength: MAX_TEXT, placeholder: t('dlg.pastePh'), oninput: (e) => { pasted = e.target.value; const b = document.getElementById('dg-scan'); if (b) b.disabled = !pasted.trim() || !ctx.ai.isConfigured(); } }, pasted)),
        h('button', { id: 'dg-scan', class: 'btn btn-primary', type: 'button', disabled: !ready || !configured || scanning, onclick: () => scan() }, scanning ? spinner(t('dlg.scanning')) : t('dlg.scan'))),
      scanErr ? banner('error', scanErr) : null);
    const ta = holder.querySelector('#dg-text'); if (ta) ta.value = pasted;
  }

  /* ================= Édition / relecture ================= */
  function startBlank() {
    const d = newDialogue({ title: '', sourceLang: ctx.prefs().nativeLang });
    d.lines = [newLine('line', d.roles[0].id), newLine('line', d.roles[1].id)];
    draft = d; original = null; drawEditScreen();
  }
  function drawEdit(d) {
    draft = structuredClone(d); original = d; drawEditScreen();
  }

  const clean = (d) => { const { _fromAi, _langDetected, ...rest } = d; return { ...rest, lines: rest.lines.map(({ uncertain, ...l }) => l) }; };

  async function saveDraft() {
    const lines = draft.lines.filter((l) => l.text.trim());
    if (!lines.some((l) => l.type === 'line')) { toast(t('dlg.needLine'), { kind: 'warn' }); return; }
    if (lines.some((l) => l.type === 'line' && !draft.roles.some((r) => r.id === l.role))) { toast(t('dlg.needRole'), { kind: 'warn' }); return; }
    if (draft.roles.some((r) => !r.name.trim())) { toast(t('dlg.needRoleName'), { kind: 'warn' }); return; }
    const next = sanitizeDialogue({ ...clean(draft), lines, title: draft.title.trim() || t('dlg.untitled'), updatedAt: Date.now() });
    if (!next) { toast(t('dlg.invalid'), { kind: 'warn' }); return; }
    const toSave = dropStaleTranslations(original, next);
    await store.put('dialogues', toSave);
    await load(); toast(t('dlg.saved'), { kind: 'success' });
    drawRead(toSave);
  }

  function drawEditScreen() {
    const d = draft;
    const roleSel = (l, i) => h('select', { class: 'input', 'aria-label': t('dlg.lineRole', { i: i + 1 }), onchange: (e) => { l.role = e.target.value; } },
      [h('option', { value: '', selected: !l.role }, t('dlg.chooseRole')), ...d.roles.map((r) => h('option', { value: r.id, selected: l.role === r.id }, r.name || '?'))]);
    const whenSel = (l, i) => h('select', { class: 'input', 'aria-label': t('dlg.lineCase', { i: i + 1 }), onchange: (e) => { l.when = e.target.value; } },
      [h('option', { value: '', selected: !l.when }, t('dlg.allCases')), ...d.cases.map((c) => h('option', { value: c, selected: l.when === c }, c))]);
    const redraw = () => { const y = window.scrollY; drawEditScreen(); window.scrollTo(0, y); };
    const insertAfter = (i) => { const nl = newLine('line', d.lines[i]?.role ?? d.roles[0]?.id ?? ''); d.lines.splice(i + 1, 0, nl); focusId = nl.id; redraw(); };

    const lineCard = (l, i) => h('li', { class: `card dlg-edit-line${l.uncertain ? ' is-uncertain' : ''}`, 'data-line': l.id },
      h('div', { class: 'dlg-edit-top' },
        h('select', { class: 'input', 'aria-label': t('dlg.lineType', { i: i + 1 }), onchange: (e) => { l.type = e.target.value; if (l.type === 'phase') { l.role = ''; l.when = ''; l.cond = ''; } else if (!l.role) l.role = d.roles[0]?.id ?? ''; redraw(); } },
          [h('option', { value: 'line', selected: l.type === 'line' }, t('dlg.typeLine')), h('option', { value: 'phase', selected: l.type === 'phase' }, t('dlg.typePhase'))]),
        l.type === 'line' ? roleSel(l, i) : null,
        l.type === 'line' && d.cases.length ? whenSel(l, i) : null,
        l.uncertain ? h('span', { class: 'badge badge-warn' }, t('lists.uncertain')) : null),
      h('textarea', { id: `dl-${l.id}`, class: 'input', rows: l.type === 'phase' ? 1 : 3, maxlength: LIMITS.text, 'aria-label': t('dlg.lineText', { i: i + 1 }), lang: d.sourceLang, oninput: (e) => { l.text = e.target.value; l.uncertain = false; } }, l.text),
      l.type === 'line' ? h('input', { class: 'input', maxlength: LIMITS.cond, value: l.cond ?? '', placeholder: t('dlg.condPh'), 'aria-label': t('dlg.lineCond', { i: i + 1 }), lang: d.sourceLang, oninput: (e) => { l.cond = e.target.value; } }) : null,
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn btn-small', type: 'button', disabled: i === 0, 'aria-label': t('dlg.up', { i: i + 1 }), onclick: () => { d.lines = moveLine(d.lines, l.id, -1); focusId = l.id; redraw(); } }, '↑'),
        h('button', { class: 'btn btn-small', type: 'button', disabled: i === d.lines.length - 1, 'aria-label': t('dlg.down', { i: i + 1 }), onclick: () => { d.lines = moveLine(d.lines, l.id, 1); focusId = l.id; redraw(); } }, '↓'),
        h('button', { class: 'btn btn-small', type: 'button', onclick: () => insertAfter(i) }, t('dlg.insertAfter')),
        h('button', { class: 'btn btn-small btn-danger', type: 'button', 'aria-label': t('dlg.deleteLine', { i: i + 1 }), onclick: () => { d.lines.splice(i, 1); redraw(); } }, icon('trash', 16))));

    const roleRow = (r) => {
      const others = d.roles.filter((x) => x.id !== r.id);
      const used = d.lines.filter((l) => l.role === r.id).length;
      return h('li', { class: 'list-item edit-row' },
        h('div', { class: 'btn-row' },
          h('input', { class: 'input', value: r.name, maxlength: LIMITS.role, 'aria-label': t('dlg.roleName'), oninput: (e) => { r.name = e.target.value; } }),
          others.length ? h('select', { class: 'input', 'aria-label': t('dlg.mergeInto', { name: r.name }), onchange: (e) => { if (e.target.value) { Object.assign(d, mergeRoles(d, r.id, e.target.value)); redraw(); } } },
            [h('option', { value: '' }, t('dlg.merge')), ...others.map((o) => h('option', { value: o.id }, o.name || '?'))]) : null,
          h('button', { class: 'btn btn-small btn-danger', type: 'button', disabled: d.roles.length <= 1 || used > 0, title: used ? t('dlg.roleUsed') : '', 'aria-label': t('dlg.deleteRole', { name: r.name }), onclick: () => { d.roles = d.roles.filter((x) => x.id !== r.id); redraw(); } }, icon('trash', 16))),
        used ? h('span', { class: 'muted' }, t('dlg.roleLines', { n: used })) : null);
    };

    const caseRow = (c, i) => h('li', { class: 'list-item' },
      h('input', { class: 'input', value: c, maxlength: LIMITS.caseLabel, 'aria-label': t('dlg.caseName', { i: i + 1 }), onchange: (e) => { Object.assign(d, applyCaseChanges(d, { [c]: e.target.value })); redraw(); } }));

    const langSel = h('select', { id: 'de-lang', class: 'input', onchange: (e) => { d.sourceLang = e.target.value; } },
      DIALOGUE_LANGS.map((l) => h('option', { value: l, selected: l === d.sourceLang }, LANG_LABEL[l])));

    show(
      h('p', {}, h('button', { class: 'btn btn-small', type: 'button', onclick: () => { if (original) drawRead(original); else drawLibrary(); } }, '← ', t('common.cancel'))),
      d._fromAi ? banner('warn', h('strong', {}, t('dlg.reviewTitle')), ' ', t('dlg.reviewNote'), !d._langDetected ? ` ${t('dlg.langUnknown')}` : '') : null,
      h('section', { class: 'card' }, h('h2', {}, original ? t('dlg.editTitle') : t('dlg.newTitle')),
        h('div', { class: 'field' }, h('label', { for: 'de-title' }, t('dlg.titleLabel')), h('input', { id: 'de-title', class: 'input', maxlength: LIMITS.title, value: d.title, oninput: (e) => { d.title = e.target.value; } })),
        h('div', { class: 'field' }, h('label', { for: 'de-lang' }, t('dlg.sourceLang')), langSel, original && Object.keys(original.translations ?? {}).length ? h('p', { class: 'hint' }, t('dlg.langChangeWarn')) : null)),
      h('section', { class: 'card' }, h('h3', {}, t('dlg.roles')), h('p', { class: 'hint' }, t('dlg.rolesHint')),
        h('ul', { class: 'list' }, d.roles.map(roleRow)),
        h('button', { class: 'btn btn-small', type: 'button', onclick: () => { d.roles.push({ id: uid(), name: '' }); redraw(); } }, t('dlg.addRole'))),
      h('section', { class: 'card' }, h('h3', {}, t('dlg.cases')), h('p', { class: 'hint' }, t('dlg.casesHint')),
        d.cases.length ? h('ul', { class: 'list' }, d.cases.map(caseRow)) : null,
        h('button', { class: 'btn btn-small', type: 'button', onclick: () => { const n = t('dlg.newCase', { n: d.cases.length + 1 }); d.cases.push(n); redraw(); } }, t('dlg.addCase'))),
      h('section', {}, h('h3', {}, t('dlg.lines', { n: d.lines.length })), h('ol', { class: 'dlg-edit-lines' }, d.lines.map(lineCard)),
        h('button', { class: 'btn', type: 'button', onclick: () => insertAfter(d.lines.length - 1) }, t('dlg.addLine')),
        h('button', { class: 'btn', type: 'button', onclick: () => { const p = newLine('phase'); d.lines.push(p); focusId = p.id; redraw(); } }, t('dlg.addPhase'))),
      h('div', { class: 'btn-row dlg-save' }, h('button', { id: 'de-save', class: 'btn btn-primary', type: 'button', onclick: () => saveDraft() }, t('dlg.save'))));
    if (focusId) { document.getElementById(`dl-${focusId}`)?.focus({ preventScroll: false }); focusId = null; }
  }

  root.replaceChildren(h('h1', {}, t('dlg.title')), holder);
  await load();
  const wanted = location.hash.replace(/^#\/?/, '').split('/')[1];
  const open = wanted && items.find((d) => d.id === wanted);
  if (open) drawRead(open); else drawLibrary();
  return { destroy() { destroyed = true; stopReader(); cleanupPhotos(); } };
}
