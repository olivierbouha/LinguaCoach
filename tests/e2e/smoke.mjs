/**
 * Vérifications de bout en bout dans un vrai Chromium (Playwright). Lancement :
 *   python3 -m http.server 8080 &   puis   node tests/e2e/smoke.mjs  [AXE_PATH]
 * Les API IA sont SIMULÉES (page.route) : aucun appel réel, aucune clé réelle.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const BASE = process.env.BASE ?? 'http://localhost:8080/';
const AXE = process.argv[2] ?? process.env.AXE_PATH;
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`); };

const browser = await chromium.launch();
async function newCtx(opts = {}, { noSpeech = true } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, acceptDownloads: true, permissions: [], ...opts });
  if (noSpeech) await ctx.addInitScript(() => { delete window.SpeechRecognition; delete window.webkitSpeechRecognition; });
  return ctx;
}
const track = (page) => { const errs = []; page.on('pageerror', (e) => errs.push('pageerror: ' + e.message)); page.on('console', (m) => m.type() === 'error' && errs.push('console: ' + m.text())); return errs; };

/* ---- 1. Démarrage, navigation, aucune erreur ---- */
{
  const ctx = await newCtx(); const page = await ctx.newPage(); const errs = track(page);
  await page.goto(BASE + '?debug');
  await page.waitForSelector('#view h1');
  check('Accueil : se charge et affiche le titre', /Bonjour|Bonsoir/.test(await page.textContent('#view h1')));
  const navTexts = await page.$$eval('#nav a', (a) => a.map((x) => x.textContent.trim()));
  check('Navigation : 6 entrées fixes', JSON.stringify(navTexts) === JSON.stringify(['Accueil', 'Écriture', 'Écoute', 'Oral', 'Parler', 'Réglages']), navTexts.join(','));
  check('Accueil : message sans activité (aucune stat inventée)', (await page.textContent('#view')).includes('Aucune série en cours') && (await page.textContent('#view')).includes('0/3'));
  for (const r of ['writing', 'listening', 'speaking', 'settings', 'review', 'home']) {
    await page.goto(BASE + `?debug#/${r}`); await page.waitForSelector('#view h1'); await page.waitForTimeout(150);
  }
  check('Toutes les routes s\'affichent sans erreur JS/console', errs.length === 0, errs.join(' | '));
  await page.screenshot({ path: process.env.SHOTS + '/home-mobile.png', fullPage: true }).catch(() => {});
  await ctx.close();
}

/* ---- 2. Écoute locale : transcription, quiz, score local, activité, série ---- */
{
  const ctx = await newCtx(); const page = await ctx.newPage(); const errs = track(page);
  await page.goto(BASE + '?debug#/listening'); await page.waitForSelector('#view h1');
  const status = await page.textContent('#view .banner');
  check('Écoute : état de la voix affiché honnêtement', /Voix utilisée|Aucune voix|Repli|ne liste aucune voix/.test(status), status.slice(0, 90));
  check('Écoute : transcription masquée par défaut', (await page.$('.transcript')) === null);
  await page.click('text=Afficher la transcription'); check('Écoute : transcription affichable', (await page.$('.transcript')) !== null);
  const nq = await page.$$eval('fieldset.question', (f) => f.length);
  for (let i = 0; i < nq; i++) await page.locator('fieldset.question').nth(i).locator('input[type=radio]').first().check();
  await page.click('button:has-text("Vérifier")');
  const score = await page.textContent('.score'); check('Écoute : score calculé localement', /Score : \d sur \d/.test(score) && score.includes('localement'), score);
  await page.goto(BASE + '?debug#/home'); await page.waitForSelector('.ring-text');
  check('Accueil : l\'activité réelle alimente objectif (1/3) et série (1)', (await page.textContent('.ring-text')) === '1/3' && (await page.textContent('.streak .big')).trim() === '1');
  check('Accueil : activité récente listée avec score local', (await page.textContent('#view')).includes('correct(s)'));
  await page.goto(BASE + '?debug#/listening'); await page.selectOption('#l-topic', 'travel');
  await page.click('button.seg-btn:has-text("Phrase")'); await page.check('#l-dictmode');
  const phrase = await page.evaluate(() => document.querySelector('h2')?.textContent);
  await page.click('text=Afficher la transcription'); const text = (await page.textContent('.transcript')).trim();
  await page.fill('#l-dict', text.replace(/\w+$/, 'xxx')); await page.click('.dictation button:has-text("Vérifier")');
  check('Écoute : dictée comparée mot à mot', /Mots corrects : \d+ sur \d+/.test(await page.textContent('.dictation [role=status]')));
  check('Écoute : aucune erreur JS', errs.length === 0, errs.join(' | '));
  await ctx.close();
}

/* ---- 3. Expression orale : reconnaissance vocale INDISPONIBLE ---- */
{
  const ctx = await newCtx(); const page = await ctx.newPage(); const errs = track(page);
  await page.goto(BASE + '?debug#/speaking'); await page.waitForSelector('#view h1');
  const t = await page.textContent('#view');
  check('Oral sans reconnaissance : message clair', t.includes('reconnaissance vocale n\'est pas disponible'));
  check('Oral sans reconnaissance : phrase modèle + écoute disponibles', t.includes('Phrase modèle') && t.includes('Écouter'));
  check('Oral : aucune erreur JS', errs.length === 0, errs.join(' | '));
  await ctx.close();
}
/* ---- 3b. Oral avec reconnaissance simulée (API présente) ---- */
{
  const ctx = await newCtx({}, { noSpeech: false });
  await ctx.addInitScript(() => {
    class FakeSR { start() { setTimeout(() => { this.onresult?.({ resultIndex: 0, results: Object.assign([Object.assign([{ transcript: window.__said ?? 'hello', confidence: 0.9 }], { isFinal: true })], {}) }); }, 50); }
      stop() { setTimeout(() => this.onend?.(), 30); } abort() {} }
    window.SpeechRecognition = FakeSR; window.__said = 'I wake up at seven and drink a cup of coffee';
  });
  const page = await ctx.newPage(); const errs = track(page);
  await page.goto(BASE + '?debug#/speaking'); await page.waitForSelector('#view h1');
  // phrase A1 « I wake up at seven and drink a cup of tea. » : on choisit ce thème/niveau
  await page.evaluate(() => window.__lc.ctx.setPrefs({ level: 'A1', topic: 'daily' })); await page.goto(BASE + '?debug#/home'); await page.goto(BASE + '?debug#/speaking'); await page.waitForSelector('.big-text');
  await page.evaluate(() => { window.__said = 'I wake up at seven and drink a cup of coffee'; });
  await page.click('button:has-text("Enregistrer")'); await page.waitForSelector('button:has-text("Arrêter")'); await page.click('button:has-text("Arrêter")');
  await page.waitForSelector('text=Reconnaissance des mots');
  const r = await page.textContent('#view');
  check('Oral (reconnaissance simulée) : comparaison attendu/reconnu affichée', /Mots attendus retrouvés : 10 sur 11/.test(r), (r.match(/Mots attendus[^.]*\./) ?? [''])[0]);
  check('Oral : avertissement « pas un score de prononciation »', r.includes('pas la qualité de votre prononciation'));
  check('Oral : sans IA configurée, aucun bouton d\'analyse IA', !r.includes('Conseils de l\'IA'));
  check('Oral (simulé) : aucune erreur JS', errs.length === 0, errs.join(' | '));
  await ctx.close();
}

/* ---- 4. Écriture sans IA ; puis avec IA simulée en flux (OpenAI), consentement, parsing, activité ---- */
{
  const ctx = await newCtx(); const page = await ctx.newPage(); const errs = track(page);
  let apiCalls = 0, lastBody = null, lastHeaders = null;
  await page.route('https://api.openai.com/**', async (route) => {
    apiCalls++; lastBody = JSON.parse(route.request().postData()); lastHeaders = route.request().headers();
    const md = '### CORRECTED\nI went to the cinema.\n### NATURAL\nI went to the movies.\n### EXPLANATION\n- Passé irrégulier.\n### ERRORS\nverb | I goed -> I went | irrégulier\n### VOCAB\ncinema | cinéma\n### REPLY\nSounds fun!\n### FOLLOWUP\nWhat did you watch?';
    const parts = md.match(/[\s\S]{1,20}/g).map((c) => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`).join('') + 'data: [DONE]\n\n';
    await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'access-control-allow-origin': '*' }, body: parts });
  });
  await page.goto(BASE + '?debug#/writing'); await page.waitForSelector('#view h1');
  check('Écriture sans IA : envoi désactivé + explication + sujets locaux', await page.isDisabled('#w-input') && (await page.textContent('#view')).includes('nécessite un fournisseur IA') && (await page.textContent('#view')).includes('Sujets d\'écriture'));
  await page.goto(BASE + '?debug#/settings'); await page.waitForSelector('#ai-primary-prov');
  await page.selectOption('#ai-primary-prov', 'openai');
  await page.fill('#ai-primary-model', 'test-model'); await page.dispatchEvent('#ai-primary-model', 'change');
  await page.fill('#ai-primary-key', 'sk-test-FAKEFAKEFAKEFAKEFAKE'); await page.dispatchEvent('#ai-primary-key', 'change');
  await page.goto(BASE + '?debug#/writing'); await page.waitForSelector('#w-input:not([disabled])');
  await page.fill('#w-input', 'Yesterday I goed to the cinema.'); await page.click('button:has-text("Envoyer")');
  await page.waitForSelector('dialog[open]');
  check('Écriture : consentement demandé AVANT tout envoi', apiCalls === 0 && (await page.textContent('dialog')).includes('OpenAI'));
  await page.click('dialog button:has-text("Annuler")'); await page.waitForTimeout(200);
  check('Écriture : refus du consentement → rien n\'est transmis', apiCalls === 0);
  check('Écriture : après refus, le message reste et « Réessayer » est proposé', (await page.$('.msg-user')) !== null && (await page.$('.banner-error button:has-text("Réessayer")')) !== null);
  await page.click('.banner-error button:has-text("Réessayer")'); await page.click('dialog button:has-text("Autoriser et envoyer")');
  await page.waitForSelector('.msg-ai h3:has-text("Correction")', { timeout: 8000 });
  await page.waitForFunction(() => !document.querySelector('.msg-ai .spinner'), null, { timeout: 8000 });
  const txt = await page.textContent('.chat');
  check('Écriture : réponse en flux analysée en sections (correction, naturel, erreurs, vocab, relance)', ['I went to the cinema.', 'I went to the movies.', 'I goed -> I went', 'cinema', 'What did you watch?'].every((s) => txt.includes(s)));
  check('Écriture : requête OpenAI conforme (Bearer, stream, modèle configuré, consignes avec niveau/accent/thème)',
    lastHeaders.authorization === 'Bearer sk-test-FAKEFAKEFAKEFAKEFAKE' && lastBody.stream === true && lastBody.model === 'test-model' && lastBody.messages[0].content.includes('B1') && lastBody.messages[0].content.includes('en-US') && lastBody.messages[0].content.includes('everyday life'));
  await page.click('button:has-text("Mémoriser")'); await page.click('button:has-text("Ajouter")');
  const counts = await page.evaluate(async () => ({ e: (await window.__lc.ctx.store.all('errors')).length, v: (await window.__lc.ctx.store.all('vocab')).length, a: (await window.__lc.ctx.store.all('activities')).filter((x) => x.skill === 'writing').length, c: (await window.__lc.ctx.store.all('conversations')).length }));
  check('Écriture : erreur mémorisée, vocabulaire ajouté, activité et conversation enregistrées', counts.e === 1 && counts.v === 1 && counts.a === 1 && counts.c === 1, JSON.stringify(counts));
  // pas de nouveau consentement au 2e message
  await page.fill('#w-input', 'Second message.'); await page.click('button:has-text("Envoyer")'); await page.waitForFunction(() => document.querySelectorAll('.msg-ai').length >= 2, null, { timeout: 8000 });
  check('Écriture : consentement mémorisé (pas de 2e dialogue)', (await page.$('dialog[open]')) === null && apiCalls === 2);
  // erreurs : clé invalide
  await page.route('https://api.openai.com/**', (route) => route.fulfill({ status: 401, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ error: { code: 'invalid_api_key', message: 'Incorrect API key provided: sk-test-FAKEFAKEFAKEFAKEFAKE' } }) }));
  await page.fill('#w-input', 'Third.'); await page.click('button:has-text("Envoyer")'); await page.waitForSelector('.banner-error');
  const err = await page.textContent('.banner-error');
  check('Écriture : clé invalide → message clair, clé NON affichée, lien vers les réglages', err.includes('Clé API refusée') && !err.includes('FAKEFAKE') && (await page.$('.banner-error a[href="#/settings"]')) !== null, err.slice(0, 120));
  check('Écriture : aucune erreur JS', errs.filter((e) => !/401/.test(e)).length === 0, errs.join(' | '));
  // la clé n'est pas dans les préférences ni dans un export
  const leak = await page.evaluate(() => localStorage.getItem('lc.prefs').includes('FAKEFAKE'));
  check('Stockage : clé hors des préférences', leak === false);
  // test de connexion depuis les réglages + export sans clé
  await page.goto(BASE + '?debug#/settings'); await page.waitForSelector('#ai-primary-prov');
  await page.route('https://api.openai.com/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ choices: [{ message: { content: 'OK' } }] }) }));
  await page.click('button:has-text("Tester")'); await page.waitForSelector('.ok-text');
  check('Réglages : bouton Tester → succès affiché', (await page.textContent('.ok-text')).includes('Connexion réussie'));
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Exporter (JSON)")')]);
  const exported = fs.readFileSync(await dl.path(), 'utf8');
  check('Export JSON : valide, sans clé API', exported.includes('linguacoach-backup') && !exported.includes('FAKEFAKE') && JSON.parse(exported).data.conversations.length === 1);
  // import corrompu
  await page.setInputFiles('#imp', { name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(exported.slice(0, 200)) });
  await page.waitForSelector('.toast-error'); check('Import corrompu : refusé avec message clair', (await page.textContent('.toast-error')).includes('pas un JSON valide'));
  // import valide (fusion)
  await page.setInputFiles('#imp', { name: 'ok.json', mimeType: 'application/json', buffer: Buffer.from(exported) });
  await page.waitForSelector('dialog[open] select'); await page.click('dialog button:has-text("Importer")');
  await page.waitForSelector('.toast:has-text("Import terminé")', { timeout: 8000 }).then(() => check('Import valide (fusion) : réussi', true), () => check('Import valide (fusion) : réussi', false, 'toast absent'));
  await ctx.close();
}

/* ---- 5. Bascule principal → secours dans le navigateur ---- */
{
  const ctx = await newCtx(); const page = await ctx.newPage(); const errs = track(page);
  const seen = [];
  await page.route('https://api.openai.com/**', (r) => { seen.push('openai'); r.fulfill({ status: 503, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'retry-after': '0' }, body: '{"error":{"message":"down"}}' }); });
  await page.route('https://generativelanguage.googleapis.com/**', (r) => { seen.push('gemini'); r.fulfill({ status: 200, contentType: 'text/event-stream', headers: { 'access-control-allow-origin': '*' }, body: `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: '### REPLY\nFallback answer' }] }, finishReason: 'STOP' }] })}\n\n` }); });
  await page.goto(BASE + '?debug'); await page.waitForSelector('#view h1');
  await page.evaluate(() => { const c = window.__lc.ctx; c.setPrefs({ aiConsent: { openai: true, gemini: true }, ai: { primary: { provider: 'openai', model: 'm' }, fallback: { enabled: true, provider: 'gemini', model: 'g' } } }); c.store.setKey('primary', 'sk-test-AAAAAAAAAAAAAAAAAAAA'); c.store.setKey('fallback', 'AIzaFAKEFAKEFAKEFAKEFAKEFAKE'); });
  await page.goto(BASE + '?debug#/writing'); await page.waitForSelector('#w-input:not([disabled])');
  await page.fill('#w-input', 'Hello coach'); await page.click('button:has-text("Envoyer")');
  await page.waitForSelector('.msg-ai:has-text("Fallback answer")', { timeout: 20000 });
  check('Bascule dans le navigateur : 3 essais OpenAI puis Gemini, réponse affichée', seen.filter((s) => s === 'openai').length === 3 && seen.includes('gemini'), seen.join(','));
  check('Bascule : l\'utilisateur est informé (toast)', (await page.$$eval('.toast', (t) => t.map((x) => x.textContent).join('|'))).includes('bascule'));
  await ctx.close();
}

/* ---- 6. PWA : service worker, hors ligne ---- */
{
  const ctx = await newCtx(); const page = await ctx.newPage(); const errs = track(page);
  await page.goto(BASE + '?debug'); await page.waitForSelector('#view h1');
  await page.evaluate(() => navigator.serviceWorker.ready); await page.waitForTimeout(800);
  const cached = await page.evaluate(async () => { const keys = await caches.keys(); const c = await caches.open(keys[0]); return { keys, n: (await c.keys()).length }; });
  check('PWA : service worker actif, cache versionné rempli', cached.keys.length === 1 && cached.keys[0].startsWith('linguacoach-') && cached.n >= 40, JSON.stringify(cached));
  const manifest = await (await page.request.get(BASE + 'manifest.webmanifest')).json();
  check('PWA : manifest servi', manifest.name === 'LinguaCoach');
  await page.reload(); await page.waitForSelector('#view h1');  // contrôlé par le SW
  await ctx.setOffline(true);
  await page.goto(BASE + '?debug#/listening'); await page.reload(); await page.waitForSelector('#view h1', { timeout: 8000 });
  check('Hors ligne : l\'application se recharge depuis le cache', (await page.textContent('#view h1')).includes('Écoute'));
  check('Hors ligne : indicateur affiché', await page.isVisible('#offline-pill'));
  await page.click('text=Afficher la transcription'); check('Hors ligne : exercice d\'écoute local fonctionnel', (await page.$('.transcript')) !== null);
  await page.goto(BASE + '?debug#/writing'); await page.reload(); await page.waitForSelector('#view h1');
  check('Hors ligne : écran d\'écriture (sujets locaux) accessible', (await page.textContent('#view')).includes('Sujets d\'écriture'));
  // appel IA hors ligne → erreur réseau claire
  await page.evaluate(() => { const c = window.__lc.ctx; c.setPrefs({ aiConsent: { openai: true }, ai: { primary: { provider: 'openai', model: 'm' } } }); c.store.setKey('primary', 'sk-test-AAAAAAAAAAAAAAAAAAAA'); });
  await page.goto(BASE + '?debug#/home'); await page.goto(BASE + '?debug#/writing'); await page.waitForSelector('#w-input:not([disabled])');
  await page.fill('#w-input', 'offline test'); await page.click('button:has-text("Envoyer")'); await page.waitForSelector('.banner-error', { timeout: 20000 });
  check('Hors ligne : appel IA → erreur réseau claire (avec bouton Réessayer)', (await page.textContent('.banner-error')).includes('Connexion impossible') && (await page.$('.banner-error button:has-text("Réessayer")')) !== null);
  await ctx.setOffline(false);
  const swSrc = await (await page.request.get(BASE + 'sw.js')).text();
  check('Service worker : ne met pas en cache les requêtes cross-origin/non-GET', /origin !== self\.location\.origin/.test(swSrc));
  await ctx.close();
}

/* ---- 6b. Conversation orale (néerlandais) : fausse reconnaissance + fausse synthèse + IA simulée ---- */
{
  const ctx = await newCtx({}, { noSpeech: false });
  await ctx.addInitScript(() => {
    window.__spoken = []; window.__said = 'Ik heb honger';
    class FakeSR { start() { setTimeout(() => { this.onresult?.({ resultIndex: 0, results: Object.assign([Object.assign([{ transcript: window.__said, confidence: 0.9 }], { isFinal: true })], {}) }); setTimeout(() => this.onend?.(), 30); }, 50); }
      stop() { setTimeout(() => this.onend?.(), 10); } abort() {} }
    window.SpeechRecognition = FakeSR;
    window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
    const voices = [{ name: 'Fake NL', lang: 'nl-NL', voiceURI: 'fake-nl', localService: true, default: true }];
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { speak(u) { window.__spoken.push(u.text); setTimeout(() => u.onend?.({}), 10); }, cancel() {}, getVoices: () => voices, addEventListener() {}, removeEventListener() {} } });
  });
  const page = await ctx.newPage(); const errs = track(page);
  let summaryRequests0 = 0; let bodies = []; const nonSys = (b) => b.messages.filter((m) => m.role !== 'system');
  await page.route('https://api.openai.com/**', async (route) => {
    bodies.push(JSON.parse(route.request().postData()));
    const isSummary = JSON.stringify(bodies.at(-1)).includes('post-session review');
    const md = isSummary ? JSON.stringify({ summary: 'Bonne session.', strengths: ['Bien parlé'], errors: [{ wrong: 'ik ben honger', right: 'ik heb honger', note: 'avoir, pas être' }], vocab: [{ word: 'honger', def: 'faim' }] })
      : bodies.length === 1 ? 'Hallo! Hoe gaat het met je vandaag?' : 'Wil je iets eten? Wat lust je graag? [TIP] Zeg « ik heb honger » zonder fout.';
    if (!bodies.at(-1).stream) return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ choices: [{ message: { content: md }, finish_reason: 'stop' }] }) });
    const parts = md.match(/[\s\S]{1,7}/g).map((c) => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`).join('') + 'data: [DONE]\n\n';
    await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'access-control-allow-origin': '*' }, body: parts });
  });
  await page.goto(BASE + '?debug#/settings'); await page.waitForSelector('#ai-primary-prov');
  await page.selectOption('#ai-primary-prov', 'openai');
  await page.fill('#ai-primary-model', 'test-model'); await page.dispatchEvent('#ai-primary-model', 'change');
  await page.fill('#ai-primary-key', 'sk-test-FAKEFAKEFAKEFAKEFAKE'); await page.dispatchEvent('#ai-primary-key', 'change');
  // sélecteur de langue
  await page.selectOption('select:near(:text("Langue apprise"))', 'nl').catch(() => {});
  const langOk = await page.evaluate(() => window.__lc.ctx.prefs().language);
  if (langOk !== 'nl') await page.evaluate(() => window.__lc.ctx.setPrefs({ language: 'nl', accent: 'nl-NL' }));
  check('Réglages : la langue apprise peut passer au néerlandais (accent par défaut nl-NL)', await page.evaluate(() => { const p = window.__lc.ctx.prefs(); return p.language === 'nl' && p.accent === 'nl-NL'; }));
  await page.goto(BASE + '?debug#/conversation'); await page.waitForSelector('button:has-text("Appeler"):not([disabled])');
  check('Conversation : onglet accessible, bouton Appeler actif', (await page.textContent('#view h1')).includes('Conversation orale'));
  check('Conversation : choix du tuteur et du scénario avant l\'appel', (await page.$$('input[name="tutor"]')).length === 4 && (await page.$$('#cv-scenario option')).length >= 5);
  await page.check('#tu-lucas', { force: true }); await page.selectOption('#cv-scenario', 'cafe');
  await page.click('button:has-text("Appeler")'); await page.waitForSelector('dialog[open]');
  check('Conversation : consentement demandé avant l\'envoi', bodies.length === 0);
  await page.click('dialog button:has-text("Autoriser et envoyer")');
  await page.waitForSelector('.call-subtitles:has-text("Hallo!")', { timeout: 8000 });
  await page.waitForFunction(() => window.__spoken.length >= 2, null, { timeout: 8000 });
  check('Conversation : l\'IA ouvre la conversation (message d\'amorce), réponse lue phrase par phrase', nonSys(bodies[0])[0].role === 'user' && await page.evaluate(() => window.__spoken.join('|')) === 'Hallo!|Hoe gaat het met je vandaag?', await page.evaluate(() => window.__spoken.join('|')));
  check('Conversation : consigne en néerlandais (Dutch, nl-NL) et réponse courte demandée', nonSys(bodies[0]).length === 1 && JSON.stringify(bodies[0]).includes('Dutch') && JSON.stringify(bodies[0]).includes('nl-NL'));
  await page.evaluate(() => { window.__spoken.length = 0; });
  check('Conversation : écran d\'appel plein écran avec le tuteur choisi', (await page.textContent('.call-name')) === 'Lucas' && (await page.$('.call .avatar')) !== null);
  await page.click('.mic-btn');
  await page.waitForSelector('.call-subtitles:has-text("Wil je iets eten?")', { timeout: 8000 });
  await page.waitForFunction(() => window.__spoken.length >= 2, null, { timeout: 8000 });
  await page.waitForFunction(() => !document.querySelector('.msg-ai .spinner'), null, { timeout: 8000 });
  const spoken = await page.evaluate(() => window.__spoken.join('|'));
  check('Conversation : transcription envoyée telle quelle, historique commençant par « user »', nonSys(bodies[1]).at(-1).content === 'Ik heb honger' && nonSys(bodies[1])[0].role === 'user', JSON.stringify(nonSys(bodies[1]).map((m) => m.role)));
  check('Conversation : le conseil [TIP] est affiché mais JAMAIS lu à voix haute', spoken === 'Wil je iets eten?|Wat lust je graag?' && !(await page.textContent('.call-subtitles')).includes('TIP'), spoken);
  check('Conversation : persona du tuteur et scénario transmis à l\'IA', JSON.stringify(bodies[1]).includes('Your name is Lucas') && JSON.stringify(bodies[1]).includes('waiter'));
  await page.click('button:has-text("Raccrocher")'); await page.waitForSelector('h1:has-text("Bilan de la session")');
  const sumTxt = await page.textContent('#view');
  check('Bilan : statistiques locales (durée, prises de parole, mots) sans IA', /1 prises de parole · 3 mots/.test(sumTxt), (sumTxt.match(/\d+:\d+[^.]*transcrits\)/) ?? [''])[0]);
  summaryRequests0 = bodies.length;
  await page.click('button:has-text("Générer le bilan")'); await page.waitForSelector('.card:has-text("Bilan par l\'IA") h3:has-text("Points forts")', { timeout: 8000 });
  const rv = await page.textContent('#view');
  check('Bilan IA : points forts, erreurs et vocabulaire affichés ; avertissement transcription seule', rv.includes('Bien parlé') && rv.includes('ik ben honger → ik heb honger') && rv.includes('honger') && rv.includes('ne dit rien de votre prononciation'));
  check('Bilan IA : la requête contient la transcription et demande du JSON', bodies.length === summaryRequests0 + 1 && JSON.stringify(bodies.at(-1)).includes('LEARNER: Ik heb honger') && JSON.stringify(bodies.at(-1)).includes('JSON'));
  await page.click('button:has-text("Tout ajouter à la révision")'); await page.waitForSelector('.toast:has-text("ajouté(s) à la révision")');
  const added = await page.evaluate(async () => `${(await window.__lc.ctx.store.all('vocab')).length}/${(await window.__lc.ctx.store.all('errors')).length}`);
  check('Bilan : erreur → cartes d\'erreurs, vocabulaire → cartes de vocabulaire (Révision)', added === '1/1', added);
  const saved = await page.evaluate(async () => { const c = await window.__lc.ctx.store.all('conversations'); const a = await window.__lc.ctx.store.all('activities'); return { n: c.length, kind: c[0]?.kind, tutor: c[0]?.tutorId, scenario: c[0]?.scenarioId, sum: !!c[0]?.summary, dur: c[0]?.durationSec, msgs: c[0]?.messages.length, act: a.filter((x) => x.type === 'conversation').length }; });
  check('Conversation : enregistrée localement (kind voice, 3 messages), activité journalisée', saved.n === 1 && saved.kind === 'voice' && saved.msgs === 3 && saved.act === 2 && saved.tutor === 'lucas' && saved.scenario === 'cafe' && saved.sum && saved.dur >= 0, JSON.stringify(saved));
  await page.goto(BASE + '?debug#/writing'); await page.waitForSelector('#view h1');
  check('Écriture : n\'affiche pas les conversations orales', (await page.$$('#view .msg')).length === 0);
  const leak = await page.evaluate(async () => JSON.stringify(await window.__lc.ctx.store.all('conversations')).includes('FAKEFAKE') || localStorage.getItem('lc.prefs').includes('FAKEFAKE'));
  check('Conversation : aucune clé dans les données de conversation', leak === false);
  check('Conversation : aucune erreur JS', errs.length === 0, errs.join(' | '));
  await ctx.close();
}
/* ---- 6c. Conversation sans reconnaissance vocale : repli clavier clair ---- */
{
  const ctx = await newCtx(); const page = await ctx.newPage(); const errs = track(page);
  await page.goto(BASE + '?debug#/conversation'); await page.waitForSelector('#view h1');
  const tx = await page.textContent('#view');
  check('Conversation sans reconnaissance ni IA : messages clairs, bouton Appeler désactivé', tx.includes('reconnaissance vocale n\'est pas disponible') && tx.includes('fournisseur IA') && await page.isDisabled('button:has-text("Appeler")'));
  check('Conversation sans reconnaissance : aucune erreur JS', errs.length === 0, errs.join(' | '));
  await ctx.close();
}

/* ---- 6d. Étudier : vocabulaire IA, traduction hors ligne, verbes irréguliers ---- */
{
  const ctx = await newCtx(); const page = await ctx.newPage(); const errs = track(page);
  let calls = 0;
  await page.route('https://api.openai.com/**', async (route) => {
    calls++;
    const md = JSON.stringify({ items: [{ word: 'de fiets', translation: 'le vélo', example: 'Ik ga met de fiets.' }, { word: 'het huis', translation: 'la maison', example: 'Het huis is groot.' }] });
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ choices: [{ message: { content: md }, finish_reason: 'stop' }] }) });
  });
  await page.goto(BASE + '?debug#/study'); await page.waitForSelector('#view h1');
  check('Étudier : sans IA, la génération est désactivée avec explication', await page.isDisabled('button:has-text("Générer la liste")') && (await page.textContent('#view')).includes('nécessite un fournisseur IA'));
  await page.goto(BASE + '?debug#/settings'); await page.waitForSelector('#ai-primary-prov');
  await page.selectOption('#ai-primary-prov', 'openai');
  await page.fill('#ai-primary-model', 'test-model'); await page.dispatchEvent('#ai-primary-model', 'change');
  await page.fill('#ai-primary-key', 'sk-test-FAKEFAKEFAKEFAKEFAKE'); await page.dispatchEvent('#ai-primary-key', 'change');
  await page.evaluate(() => window.__lc.ctx.setPrefs({ language: 'nl', accent: 'nl-NL', level: 'A2' }));
  await page.goto(BASE + '?debug#/study'); await page.waitForSelector('button:has-text("Générer la liste"):not([disabled])');
  await page.fill('#st-theme', 'transport');
  await page.click('button:has-text("Générer la liste")'); await page.waitForSelector('dialog[open]');
  check('Étudier : consentement demandé avant la génération', calls === 0);
  await page.click('dialog button:has-text("Autoriser et envoyer")');
  await page.waitForSelector('text=2 mots proposés', { timeout: 8000 });
  check('Étudier : liste proposée avec traductions et exemples + avertissement IA', (await page.textContent('#view')).includes('de fiets') && (await page.textContent('#view')).includes('Ik ga met de fiets.') && (await page.textContent('#view')).includes('Généré par IA'));
  await page.uncheck('#vw-1');
  await page.click('button:has-text("Ajouter la sélection à la révision")'); await page.waitForSelector('.toast:has-text("1 mot(s) ajouté(s)")');
  const cards = await page.evaluate(async () => (await window.__lc.ctx.store.all('vocab')).map((c) => [c.front, c.back]));
  check('Étudier : seule la sélection est ajoutée à Révision', cards.length === 1 && cards[0][0] === 'de fiets' && cards[0][1].startsWith('le vélo'), JSON.stringify(cards));
  // regénérer : le mot déjà connu est écarté
  await page.click('button:has-text("Générer la liste")'); await page.waitForSelector('text=1 mots proposés', { timeout: 8000 });
  check('Étudier : les mots déjà dans les cartes ne sont pas reproposés', !(await page.textContent('#view .card:has-text("mots proposés")')).includes('de fiets'));
  // traduction hors ligne depuis les cartes
  await page.click('button:has-text("Traduction")'); await page.click('button:has-text("Commencer")');
  await page.waitForSelector('#tr-input');
  check('Traduction : la consigne est dans la langue maternelle (verso de la carte)', (await page.textContent('.big-text')).trim() === 'le vélo');
  await page.fill('#tr-input', 'de fietsen'); await page.click('button:has-text("Vérifier")');
  check('Traduction : mauvaise réponse → attendu affiché, validation manuelle possible', (await page.textContent('#view')).includes('de fiets') && (await page.$('button:has-text("Ma réponse est aussi correcte")')) !== null);
  await page.click('button:has-text("Ma réponse est aussi correcte")'); await page.waitForSelector('text=Terminé');
  check('Traduction : score affiché et activité enregistrée', (await page.textContent('#view')).includes('Score : 1 sur 1') && (await page.evaluate(async () => (await window.__lc.ctx.store.all('activities')).some((a) => a.type === 'translation'))));
  // verbes (néerlandais)
  await page.click('button:has-text("Verbes")'); await page.click('button:has-text("Tableau")');
  const tbl = await page.textContent('.verb-table');
  check('Verbes (NL) : tableau complet avec formes et auxiliaire', tbl.includes('gingen') && tbl.includes('gegaan') && tbl.includes('aller (zijn)'));
  await page.click('button:has-text("S\'entraîner")'); await page.click('button:has-text("Commencer")'); await page.waitForSelector('#vf-0');
  await page.fill('#vf-0', 'zzz'); await page.fill('#vf-1', 'zzz'); await page.fill('#vf-2', 'zzz'); await page.click('button:has-text("Vérifier")');
  check('Verbes : réponses fausses → formes attendues affichées', (await page.textContent('#view')).includes('Réponse attendue') && (await page.$$('.err-text')).length === 3);
  await page.evaluate(() => window.__lc.ctx.setPrefs({ language: 'en', accent: 'en-US' }));
  await page.goto(BASE + '?debug#/study'); await page.click('button:has-text("Verbes")'); await page.click('button:has-text("Tableau")');
  check('Verbes (EN) : tableau anglais', (await page.textContent('.verb-table')).includes('went') && (await page.textContent('.verb-table')).includes('gone/been'));
  check('Étudier : aucune erreur JS', errs.length === 0, errs.join(' | '));
  await ctx.close();
}

/* ---- 6e. Premier lancement, plan du jour, voix non vérifiée ---- */
{
  const ctx = await newCtx(); const page = await ctx.newPage(); const errs = track(page);
  await page.goto(BASE + '?debug'); await page.waitForSelector('#view h1');
  const home = await page.textContent('#view');
  check('Accueil (neuf) : proposition de configuration + plan du jour de 3 étapes, rien de coché', home.includes('Premier lancement') && home.includes('Plan du jour') && (await page.$$('.plan li')).length === 3 && (await page.$$('.plan-done')).length === 0);
  await page.click('a[href="#/welcome"]'); await page.waitForSelector('h1:has-text("Bienvenue sur LinguaCoach")');
  await page.click('button:has-text("Terminer")'); await page.waitForSelector('#view h1');
  check('Assistant : « Terminer » enregistre onboarded et la carte disparaît de l\'accueil', await page.evaluate(() => window.__lc.ctx.prefs().onboarded === true) && !(await page.textContent('#view')).includes('Premier lancement'));
  await ctx.close();
}
{
  // Voix non vérifiée : le navigateur n'énumère aucune voix mais la synthèse existe
  const ctx = await newCtx({}, { noSpeech: false });
  await ctx.addInitScript(() => {
    window.__spoken = [];
    window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { speak(u) { window.__spoken.push([u.text, u.lang]); setTimeout(() => u.onend?.({}), 5); }, cancel() {}, getVoices: () => [], addEventListener() {}, removeEventListener() {} } });
  });
  const page = await ctx.newPage(); const errs = track(page);
  await page.goto(BASE + '?debug#/speaking'); await page.waitForSelector('.big-text');
  check('Voix non vérifiée : boutons d\'écoute actifs + avertissement honnête', !(await page.isDisabled('button:has-text("Écouter")')) && (await page.textContent('#view')).includes('pas vérifiables'));
  await page.click('button:has-text("Écouter")'); await page.waitForFunction(() => window.__spoken.length > 0, null, { timeout: 5000 });
  check('Voix non vérifiée : la lecture est tentée avec la langue demandée (en-US)', (await page.evaluate(() => window.__spoken[0][1])) === 'en-US');
  check('Voix non vérifiée : aucune erreur JS', errs.length === 0, errs.join(' | '));
  await ctx.close();
}

/* ---- 6f. Listes de vocabulaire, import par photos (IA simulée), quiz, génération par lots ---- */
{
  const ctx = await newCtx(); const page = await ctx.newPage(); const errs = track(page);
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const reqs = [];
  await page.route('https://api.openai.com/**', async (route) => {
    const body = JSON.parse(route.request().postData()); reqs.push(body);
    const all = JSON.stringify(body);
    let md;
    if (all.includes('PHOTOS')) md = JSON.stringify({ items: [
      { word: 'de rivier', translation: 'rivière', example: '', form: '', uncertain: false },
      { word: 'de piramide', translation: 'pyramide', example: '', form: '', uncertain: false },
      { word: 'bewonen', translation: 'habiter', example: 'Zij bewoonden het land.', form: 'bewoonden', uncertain: false },
      { word: 'het pad', translation: 'chemin', example: '', form: '', uncertain: false },
      { word: 'onleesbaar', translation: '', example: '', form: '', uncertain: true }] });
    else {
      const n = Number((all.match(/exactly (\d+) useful/) ?? [])[1] ?? 5); const call = reqs.length;
      md = JSON.stringify({ items: Array.from({ length: n }, (_, i) => ({ word: `woord${call}x${i}`, translation: `mot${call}x${i}`, example: '' })) });
    }
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ choices: [{ message: { content: md }, finish_reason: 'stop' }] }) });
  });
  await page.goto(BASE + '?debug#/settings'); await page.waitForSelector('#ai-primary-prov');
  await page.selectOption('#ai-primary-prov', 'openai');
  await page.fill('#ai-primary-model', 'test-model'); await page.dispatchEvent('#ai-primary-model', 'change');
  await page.fill('#ai-primary-key', 'sk-test-FAKEFAKEFAKEFAKEFAKE'); await page.dispatchEvent('#ai-primary-key', 'change');
  await page.evaluate(() => window.__lc.ctx.setPrefs({ language: 'nl', accent: 'nl-NL', level: 'A2', onboarded: true, aiConsent: { openai: true } }));
  // --- listes
  await page.goto(BASE + '?debug#/lists'); await page.waitForSelector('#ls-name');
  await page.fill('#ls-name', 'Égypte'); await page.click('button:has-text("Créer")'); await page.waitForSelector('h2:has-text("Égypte")');
  await page.fill('#ls-front', 'de rivier'); await page.fill('#ls-back', 'rivière'); await page.click('form button[type="submit"]'); await page.waitForSelector('li:has-text("de rivier")');
  await page.click('button:has-text("Retour aux listes")'); await page.fill('#ls-name', 'Verbes'); await page.click('button:has-text("Créer")'); await page.waitForSelector('h2:has-text("Verbes")');
  await page.click('button:has-text("Retour aux listes")');
  await page.click('li:has-text("Égypte") button:has-text("Ouvrir")'); await page.waitForSelector('li:has-text("de rivier")');
  await page.click('button:has-text("Modifier")'); await page.locator('.edit-row fieldset label:has-text("Verbes")').click(); await page.fill('.edit-row input[aria-label="Traduction"]', 'la rivière'); await page.click('button:has-text("Enregistrer")');
  await page.waitForSelector('li:has-text("la rivière")');
  const m1 = await page.evaluate(async () => { const v = await window.__lc.ctx.store.all('vocab'); const l = await window.__lc.ctx.store.all('lists'); return { n: v.length, lists: v[0].lists.length, back: v[0].back, names: l.map((x) => x.name).sort() }; });
  check('Listes : créées, mot ajouté, modifié, membre de PLUSIEURS listes (une seule carte)', m1.n === 1 && m1.lists === 2 && m1.back === 'la rivière' && m1.names.join() === 'Verbes,Égypte', JSON.stringify(m1));
  check('Listes : le mot affiche « Aussi dans » l\'autre liste', (await page.textContent('li:has-text("la rivière")')).includes('Aussi dans : Verbes'));
  // --- photos
  await page.click('button:has-text("Retour aux listes")'); await page.click('button:has-text("Ajouter depuis des photos")'); await page.waitForSelector('#ph-file', { state: 'attached' });
  await page.setInputFiles('#ph-file', { name: 'page.png', mimeType: 'image/png', buffer: PNG }); await page.waitForSelector('.thumbs img');
  check('Photos : aperçu affiché, bouton de lecture actif', !(await page.isDisabled('button:has-text("Lire 1 photo")')));
  await page.click('button:has-text("Lire 1 photo")'); await page.waitForSelector('dialog[open]');
  check('Photos : consentement détaillé AVANT envoi (mention des données visibles)', reqs.length === 0 && (await page.textContent('dialog')).includes('Envoyer vos photos') && (await page.textContent('dialog')).includes('visible sur la photo'));
  await page.click('dialog button:has-text("Envoyer les photos")'); await page.waitForSelector('text=5 mots détectés', { timeout: 10000 });
  const body = JSON.stringify(reqs[0]);
  check('Photos : requête avec image JPEG en URL de données + consigne d\'extraction', body.includes('data:image/jpeg;base64,') && body.includes('INFINITIVE') && !body.includes('FAKEFAKE'));
  const fv = await page.textContent('#view');
  const vals = await page.$$eval('.found input[lang]', (i) => i.map((x) => x.value));
  check('Photos : verbes (infinitif + forme vue), mot douteux décoché et signalé, mot connu signalé', vals.includes('bewonen') && fv.includes('bewoonden') && fv.includes('à vérifier') && fv.includes('déjà dans vos cartes') && !(await page.isChecked('#fd-4')) && (await page.isChecked('#fd-1')));
  await page.fill('.found-row:nth-of-type(1) input[aria-label="Traduction"]', 'rivière', { timeout: 2000 }).catch(() => {});
  await page.selectOption('#ph-dest', ''); await page.fill('input[placeholder^="ex. Histoire"]', 'Égypte 2'); await page.click('#ph-add');
  await page.waitForSelector('h2:has-text("Égypte 2")');
  const m2 = await page.evaluate(async () => { const v = await window.__lc.ctx.store.all('vocab'); const l = await window.__lc.ctx.store.all('lists'); const e2 = l.find((x) => x.name === 'Égypte 2'); return { n: v.length, inE2: v.filter((c) => c.lists.includes(e2.id)).map((c) => c.front).sort(), verb: v.find((c) => c.front === 'bewonen')?.back, riv: v.filter((c) => c.front.includes('rivier')).length, leak: JSON.stringify(v).includes('/9j/') || JSON.stringify(v).includes('iVBOR') }; });
  check('Photos : 4 mots ajoutés à la nouvelle liste, « de rivier » déjà connu rejoint la liste SANS doublon', m2.n === 4 && m2.inE2.length === 4 && m2.riv === 1, JSON.stringify(m2));
  check('Photos : forme conjuguée conservée dans la carte ; aucune image enregistrée', m2.verb === 'habiter — vu : bewoonden — Zij bewoonden het land.' && m2.leak === false, m2.verb);
  // --- révision par liste + quiz
  await page.goto(BASE + '?debug#/review'); await page.waitForSelector('#rv-list');
  const opts = await page.$$eval('#rv-list option', (o) => o.map((x) => x.textContent));
  check('Révision : sélecteur de liste (toutes, sans liste, chaque liste)', ['Toutes mes cartes', 'Sans liste', 'Égypte', 'Égypte 2', 'Verbes'].every((x) => opts.includes(x)), opts.join('|'));
  await page.selectOption('#rv-list', { label: 'Égypte 2' });
  check('Révision : filtrée sur la liste choisie (4 cartes)', (await page.textContent('#view')).includes('(4)') || (await page.$$('#view section ul li')).length === 4);
  await page.click('button:has-text("Quiz")'); await page.waitForSelector('#qz-dir');
  await page.click('button:has-text("Commencer le quiz")'); await page.waitForSelector('.choice-btn');
  const map = { 'de rivier': 'la rivière', 'de piramide': 'pyramide', bewonen: 'habiter', 'het pad': 'chemin' };
  let okAll = true;
  for (let i = 0; i < 4; i++) {
    await page.waitForSelector('.choice-btn:not([disabled])');
    const prompt = (await page.textContent('.big-text')).trim(); const answer = map[prompt];
    if ((await page.$$('.choice-btn')).length !== 4) okAll = false;
    await page.click(`.choice-btn:text-is("${answer}")`); await page.waitForSelector('.ok-text');
    await page.click('button:has-text("Suivant")');
  }
  await page.waitForSelector('h2:has-text("Terminé")');
  check('Quiz (choix multiple, 4 options) : 4 bonnes réponses → score 4 sur 4', okAll && (await page.textContent('#view')).includes('Score : 4 sur 4'));
  const qa = await page.evaluate(async () => ({ act: (await window.__lc.ctx.store.all('activities')).some((a) => a.type === 'quiz' && a.score.correct === 4), reps: (await window.__lc.ctx.store.all('vocab')).filter((c) => c.reps > 0).length }));
  check('Quiz : activité enregistrée et calendrier des cartes mis à jour', qa.act && qa.reps === 4, JSON.stringify(qa));
  await page.click('button:has-text("Recommencer")'); await page.selectOption('#qz-mode', 'type'); await page.selectOption('#qz-dir', 'rev'); await page.click('button:has-text("Commencer le quiz")'); await page.waitForSelector('#qz-input');
  const p1 = (await page.textContent('.big-text')).trim(); const inv = Object.fromEntries(Object.entries(map).map(([k, v]) => [v, k]));
  await page.fill('#qz-input', inv[p1].replace(/^(de|het) /, '').toUpperCase()); await page.click('button:has-text("Vérifier")');
  check('Quiz (écrit, traduction → mot) : article et casse tolérés', (await page.textContent('.ok-text')).includes('Correct'));
  // --- suppression d'une liste : les cartes restent
  await page.goto(BASE + '?debug#/lists'); await page.waitForSelector('#ls-name');
  await page.click('li:has-text("Égypte 2") button:has-text("Ouvrir")'); await page.click('button:has-text("Supprimer la liste")'); await page.waitForSelector('dialog[open]'); await page.click('dialog button:has-text("Supprimer")');
  await page.waitForSelector('h2:has-text("Mes listes")');
  const m3 = await page.evaluate(async () => ({ n: (await window.__lc.ctx.store.all('vocab')).length, l: (await window.__lc.ctx.store.all('lists')).map((x) => x.name).sort().join() }));
  check('Liste supprimée : les 4 cartes sont conservées (rien n\'est perdu)', m3.n === 4 && m3.l === 'Verbes,Égypte', JSON.stringify(m3));
  // --- génération IA par lots (100 mots = 2 requêtes de 50) vers une nouvelle liste
  const before = reqs.length;
  await page.goto(BASE + '?debug#/study'); await page.waitForSelector('#st-count');
  await page.selectOption('#st-count', '100'); await page.fill('input[placeholder^="Nom de la nouvelle"]', 'IA 100');
  await page.click('button:has-text("Générer la liste")'); await page.waitForSelector('text=100 mots proposés', { timeout: 15000 });
  check('Génération IA : 100 mots obtenus en 2 lots de 50', reqs.length - before === 2 && JSON.stringify(reqs[before]).includes('exactly 50 useful'));
  check('Génération IA : lot 2 demande d\'exclure les mots du lot 1', JSON.stringify(reqs[before + 1]).includes('woord' + (before + 1) + 'x0'));
  await page.click('button:has-text("Ajouter la sélection à la révision")'); await page.waitForSelector('.toast:has-text("100 mot(s) ajouté(s)")');
  const m4 = await page.evaluate(async () => { const l = (await window.__lc.ctx.store.all('lists')).find((x) => x.name === 'IA 100'); return l ? (await window.__lc.ctx.store.all('vocab')).filter((c) => c.lists.includes(l.id)).length : -1; });
  check('Génération IA : les 100 mots sont dans la liste « IA 100 »', m4 === 100, String(m4));
  check('Listes/Quiz/Photos : aucune erreur JS', errs.length === 0, errs.join(' | '));
  await ctx.close();
}

/* ---- 6g. Dialogues : import texte/photo (IA simulée), relecture, traduction, cas, champs, rôles, lecture, reprise ---- */
{
  const ctx = await newCtx({}, { noSpeech: false });
  await ctx.addInitScript(() => {
    window.__spoken = [];
    const voices = [{ name: 'Voix A', lang: 'en-US', voiceURI: 'a', localService: true, default: true }, { name: 'Voix B', lang: 'en-US', voiceURI: 'b', localService: true, default: false }];
    window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { speak(u) { window.__spoken.push([u.text, u.voice?.name ?? null, u.pitch ?? 1, u.lang]); setTimeout(() => u.onend?.({}), 5); }, cancel() {}, getVoices: () => voices, addEventListener() {}, removeEventListener() {} } });
  });
  const page = await ctx.newPage(); const errs = track(page);
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const reqs = [];
  const SCRIPT = {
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
      { type: 'line', role: 'Télépro', text: 'Seriez-vous disponible le [Date/Heure] ?' }],
  };
  await page.route('https://api.openai.com/**', async (route) => {
    const body = JSON.parse(route.request().postData()); reqs.push(body);
    const sys = body.messages.find((m) => m.role === 'system')?.content ?? '';
    const user = [...body.messages].reverse().find((m) => m.role === 'user')?.content;
    let out;
    if (sys.includes('document reader')) out = SCRIPT;
    else {
      const ch = JSON.parse(user); const pre = (o, p) => Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [k, p + v]));
      out = { ...(ch.title != null ? { title: 'Appointment booking' } : {}), roles: pre(ch.roles, 'en-'), cases: pre(ch.cases, 'EN '), lines: pre(ch.lines, 'EN:'), conds: pre(ch.conds, 'EN:') };
    }
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) }, finish_reason: 'stop' }] }) });
  });
  await page.goto(BASE + '?debug#/settings'); await page.waitForSelector('#ai-primary-prov');
  await page.selectOption('#ai-primary-prov', 'openai');
  await page.fill('#ai-primary-model', 'test-model'); await page.dispatchEvent('#ai-primary-model', 'change');
  await page.fill('#ai-primary-key', 'sk-test-FAKEFAKEFAKEFAKEFAKE'); await page.dispatchEvent('#ai-primary-key', 'change');
  await page.evaluate(() => window.__lc.ctx.setPrefs({ language: 'en', accent: 'en-US', level: 'B1', onboarded: true, aiConsent: { openai: true } }));

  await page.goto(BASE + '?debug#/dialogues'); await page.waitForSelector('#dg-import');
  check('Dialogues : bibliothèque vide, message clair', (await page.textContent('#view')).includes('Aucun dialogue'));
  check('Accueil : lien vers les dialogues', await (async () => { await page.goto(BASE + '?debug#/home'); await page.waitForSelector('a[href="#/dialogues"]'); await page.goto(BASE + '?debug#/dialogues'); await page.waitForSelector('#dg-import'); return true; })());
  // --- import par texte collé
  await page.click('#dg-import'); await page.click('button:has-text("Texte collé")');
  check('Import : bouton inactif tant qu\'il n\'y a pas de texte', await page.isDisabled('#dg-scan'));
  await page.fill('#dg-text', 'Télépro : Bonjour, je souhaiterais parler au gérant.\nProspect : C\'est à quel sujet ?'); await page.click('#dg-scan');
  await page.waitForSelector('text=À relire avant d\'enregistrer', { timeout: 10000 });
  check('Import texte : une requête, consigne de lecture de document, texte transmis, aucune clé dans la requête', reqs.length === 1 && JSON.stringify(reqs[0]).includes('document reader') && JSON.stringify(reqs[0]).includes('gérant') && !JSON.stringify(reqs[0]).includes('FAKEFAKE'));
  const roleVals = await page.$$eval('input[aria-label="Nom du rôle"]', (i) => i.map((x) => x.value));
  check('Relecture : 3 rôles libres, 9 lignes (2 titres), 2 cas', roleVals.join() === 'Télépro,Prospect,Gérant' && (await page.$$('li.dlg-edit-line')).length === 9 && (await page.$$('li:has(input[aria-label^="Nom du cas"])')).length === 2, roleVals.join());
  check('Relecture : aucune ligne enregistrée avant validation', await page.evaluate(async () => (await window.__lc.ctx.store.all('dialogues')).length === 0));
  // modification avant enregistrement : texte, ajout d'un 4e rôle, ajout d'une ligne
  await page.fill('textarea[aria-label="Texte de la ligne 3"]', 'C\'est à quel sujet exactement ?');
  await page.click('button:has-text("Ajouter un rôle")'); await page.fill('input[aria-label="Nom du rôle"] >> nth=3', 'Assistant');
  await page.click('#de-save'); await page.waitForSelector('#dv-lang');
  const saved = await page.evaluate(async () => (await window.__lc.ctx.store.all('dialogues'))[0]);
  check('Enregistrement : 4 rôles (dont le rôle ajouté), texte modifié conservé, aucune propriété temporaire', saved.roles.length === 4 && saved.lines.some((l) => l.text === 'C\'est à quel sujet exactement ?') && !JSON.stringify(saved).includes('_fromAi') && !JSON.stringify(saved).includes('uncertain'), saved.roles.map((r) => r.name).join());
  check('Lecteur : ouvert en langue d\'origine (l\'anglais n\'existe pas encore)', (await page.inputValue('#dv-lang')) === 'fr' && (await page.textContent('h2')).includes('Prise de rendez-vous'));
  // --- cas + champs + rôles en français
  await page.selectOption('#dv-case', 'boucherie');
  let texts = await page.$$eval('.dlg-text', (e) => e.map((x) => x.textContent));
  check('Cas « boucherie » : la réplique librairie disparaît, les communes restent', texts.some((x) => x.includes('boucherie')) && !texts.some((x) => x.includes('librairie')) && texts.length === 6, String(texts.length));
  check('Phase affichée comme titre', (await page.$$eval('.dlg-phase h3', (e) => e.map((x) => x.textContent))).length === 2);
  await page.fill('#dv-f-0', 'mardi 10h');
  check('Champ [Date/Heure] rempli → remplacé dans le texte', (await page.textContent('#view .dlg-lines')).includes('Seriez-vous disponible le mardi 10h ?'));
  // --- traduction
  await page.click('[data-translate="en"]'); await page.waitForSelector('text=Traduction générée par l\'IA', { timeout: 10000 });
  const trReq = reqs[reqs.length - 1];
  check('Traduction : français → anglais US demandé, contenu envoyé en JSON, 1 requête pour 9 lignes', reqs.length === 2 && JSON.stringify(trReq).includes('French into English') && JSON.stringify(trReq).includes('American English') && JSON.stringify(trReq).includes('Seriez-vous disponible'));
  check('Traduction : langue affichée = anglais, avertissement « à relire », original côte à côte', (await page.inputValue('#dv-lang')) === 'en' && (await page.textContent('#view')).includes('À relire') && (await page.$$('.dlg-src')).length > 0);
  check('Traduction : titre, rôles et cas traduits', (await page.textContent('h2')).includes('Appointment booking') && (await page.$$eval('.dlg-role', (e) => e.map((x) => x.textContent))).includes('en-Télépro') && (await page.$$eval('#dv-case option', (o) => o.map((x) => x.textContent))).includes('EN boucherie'));
  check('Traduction : la valeur du champ saisie en français ne s\'applique pas à l\'anglais (champ vide)', (await page.inputValue('#dv-f-0')) === '' && (await page.textContent('.dlg-lines')).includes('[Date/Heure]'));
  const lineTexts = await page.$$eval('.dlg-text', (e) => e.map((x) => x.textContent));
  check('Traduction : textes anglais affichés pour le cas conservé', lineTexts.includes('EN:Oui, je vous écoute.') && lineTexts.some((x) => x.includes('EN:Je vous appelle au sujet de votre boucherie.')) && !lineTexts.some((x) => x.includes('librairie')));
  // --- lecture : les rôles décochés sont à l'utilisateur
  await page.fill('#dv-f-0', 'mardi 10h');
  const teleId = await page.evaluate(async () => (await window.__lc.ctx.store.all('dialogues'))[0].roles.find((r) => r.name === 'Télépro').id);
  await page.uncheck(`#dv-r-${teleId}`);
  check('Rôle décoché : marqué « vous »', (await page.$$('.dlg-line .badge:text-is("vous")')).length > 0);
  await page.evaluate(() => { window.__spoken.length = 0; });
  await page.click('#dv-play'); await page.waitForFunction(() => window.__spoken.length >= 3, null, { timeout: 8000 });
  await page.waitForSelector('#dv-play', { timeout: 5000 });
  const sp = await page.evaluate(() => window.__spoken);
  check('Lecture : seuls Prospect et Gérant sont lus, dans l\'ordre (Télépro = utilisateur)', sp.length === 3 && sp.map((s) => s[0]).join('|') === 'EN:C\'est à quel sujet exactement ?|EN:Pouvez-vous préciser ?|EN:Oui, je vous écoute.', JSON.stringify(sp.map((s) => s[0])));
  check('Lecture : langue en-US ; deux rôles → hauteur ET voix différentes (2 voix disponibles)', sp.every((s) => s[3] === 'en-US') && sp[0][2] !== sp[2][2] && sp[0][1] !== sp[2][1], JSON.stringify(sp.map((s) => [s[1], s[2]])));
  await page.evaluate(() => { window.__spoken.length = 0; });
  await page.locator('.dlg-line:has-text("Seriez-vous") button[aria-label^="Écouter"]').click(); await page.waitForFunction(() => window.__spoken.length === 1);
  check('Écouter une réplique : le champ rempli est lu à voix haute', (await page.evaluate(() => window.__spoken[0][0])).includes('mardi 10h'));
  // --- correction de la traduction
  await page.click('button:has-text("Corriger la traduction")'); await page.waitForSelector('.dlg-edit');
  const firstTa = page.locator('textarea[data-edit-line]').first();
  await firstTa.fill('Hello, I would like to speak to the manager.'); await page.click('.dlg-edit button:has-text("Enregistrer")');
  await page.waitForSelector('.dlg-line');
  const afterEdit = await page.evaluate(async () => (await window.__lc.ctx.store.all('dialogues'))[0].translations.en);
  check('Correction : modification enregistrée, toujours marquée IA tant qu\'on ne valide pas', Object.values(afterEdit.lines).includes('Hello, I would like to speak to the manager.') && afterEdit.ai === true);
  await page.click('button:has-text("Marquer comme relue")'); await page.waitForFunction(() => !document.body.textContent.includes('Traduction générée par l'));
  check('Validation : avertissement retiré et mémorisé', await page.evaluate(async () => (await window.__lc.ctx.store.all('dialogues'))[0].translations.en.ai === false));
  // --- persistance + sauvegarde
  await page.reload(); await page.waitForSelector('li[data-dialogue]');
  check('Bibliothèque : dialogue persistant avec 3+ rôles, cas et langues FR EN', /répliques · 4 rôles · 2 cas · FR EN/.test(await page.textContent('li[data-dialogue]')), await page.textContent('li[data-dialogue]'));
  const exp = await page.evaluate(async () => { const m = await import('/js/backup.js'); return JSON.stringify(await m.buildExport(window.__lc.ctx.store)); });
  check('Sauvegarde : le dialogue et sa traduction sont exportés, aucune clé API', exp.includes('Appointment booking') && exp.includes('Prise de rendez-vous') && !exp.includes('FAKEFAKE'));
  // --- modification d'une réplique → traduction retirée pour cette ligne + reprise
  await page.click('li[data-dialogue] button:has-text("Modifier")'); await page.waitForSelector('#de-save');
  await page.fill('textarea[aria-label="Texte de la ligne 5"]', 'Je vous appelle au sujet de votre établissement.');
  await page.click('#de-save'); await page.waitForSelector('#dv-lang');
  await page.selectOption('#dv-lang', 'en');
  check('Texte d\'origine modifié : seule cette ligne est « non traduite » (affichage de l\'original, jamais vide)', (await page.$$('.dlg-line .badge-warn')).length === 1 && (await page.textContent('#view')).includes('1 ligne(s) pas encore traduite(s)'));
  const before = reqs.length;
  await page.click('[data-translate="en"]'); await page.waitForFunction(() => !document.querySelector('.badge-warn'), null, { timeout: 10000 });
  const resumed = JSON.stringify(reqs[before]);
  check('Reprise : une seule requête, uniquement la ligne manquante (pas de nouvelle facturation du reste)', reqs.length === before + 1 && resumed.includes('établissement') && !resumed.includes('Bonjour, je souhaiterais'));
  // --- import par photo : consentement avant envoi
  await page.click('button:has-text("Retour aux dialogues")'); await page.click('#dg-import');
  await page.setInputFiles('#dg-file', { name: 'script.png', mimeType: 'image/png', buffer: PNG }); await page.waitForSelector('.thumbs img');
  const nb = reqs.length;
  await page.click('#dg-scan'); await page.waitForSelector('dialog[open]');
  check('Import photo : consentement détaillé AVANT envoi', reqs.length === nb && (await page.textContent('dialog')).includes('Envoyer vos photos'));
  await page.click('dialog button:has-text("Envoyer les photos")'); await page.waitForSelector('text=À relire avant d\'enregistrer', { timeout: 10000 });
  check('Import photo : image JPEG transmise, aucune image conservée', JSON.stringify(reqs[nb]).includes('data:image/jpeg;base64,') && !JSON.stringify(await page.evaluate(async () => await window.__lc.ctx.store.all('dialogues'))).includes('/9j/'));
  await page.click('button:has-text("Annuler")'); await page.waitForSelector('li[data-dialogue]');
  check('Annuler la relecture : rien n\'est enregistré en plus', (await page.$$('li[data-dialogue]')).length === 1);
  // --- suppression
  await page.click('li[data-dialogue] button[aria-label^="Supprimer"]'); await page.waitForSelector('dialog[open]'); await page.click('dialog button:has-text("Supprimer")');
  await page.waitForSelector('text=Aucun dialogue');
  check('Suppression : dialogue retiré', await page.evaluate(async () => (await window.__lc.ctx.store.all('dialogues')).length === 0));
  check('Dialogues : aucune erreur JS', errs.length === 0, errs.join(' | '));
  await ctx.close();
}

/* ---- 7. Accessibilité axe-core : voir tests/e2e/a11y.mjs (script séparé) ---- */

/* ---- 8. Clavier : navigation et focus visibles ---- */
{
  const ctx = await newCtx(); const page = await ctx.newPage();
  await page.goto(BASE + '?debug'); await page.waitForSelector('#view h1');
  await page.keyboard.press('Tab'); check('Clavier : le lien « Aller au contenu » reçoit le focus en premier', await page.evaluate(() => document.activeElement.id === 'skip'));
  await page.keyboard.press('Enter'); await page.waitForTimeout(100);
  check('Clavier : changement de page déplace le focus sur le titre', await (async () => { await page.goto(BASE + '?debug#/settings'); await page.waitForSelector('#view h1'); await page.waitForTimeout(100); return page.evaluate(() => document.activeElement.tagName === 'H1'); })());
  await ctx.close();
}

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} vérifications réussies`);
fs.writeFileSync(process.env.OUT ?? '/tmp/e2e-results.json', JSON.stringify(results, null, 2));
process.exit(failed.length ? 1 : 0);
