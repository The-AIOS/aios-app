/** One-tap answers (#222): which replies get the two chips, and what a tap does. Runs the page's own functions. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';

const app = fs.readFileSync('renderer/app.js', 'utf8');
const part = (from: string, to: string): string => { const i = app.indexOf(from), j = app.indexOf(to, i); assert.ok(i > 0 && j > i, from); return app.slice(i, j); };
const rule = part('const CHAT_ASK = {', '/** The reply the chips answer');
const yesNo = new Function(rule + 'return chatYesNo;')() as (text: string, locale: string) => string;

const YES: Record<string, string[]> = {
  "en": [
    "Want me to go ahead?",
    "I found the bug in the panel. Shall I fix it?",
    "Done, all tests pass. Do you want me to push the branch?",
    "The draft is ready. Should I send it?",
    "Would you like me to check what failed?",
    "Is that right?",
    "Ready to publish?",
    "I can rename the file as well. Sound good?",
    "Can I delete the old folder?",
    "Does this look good to you?",
    "It takes about **ten minutes**. Shall I start now?",
    "So the plan is: read, fix, test. OK to proceed?",
    "I changed `a ? b : c` in the file. Shall I commit it?",
    "Do you want me to open the pull request when the tests pass?",
    "See https://example.com/a?b=1 for details. Want me to follow it?",
    "Shall I go on? 🙂",
    "Should I stop here?",
    "Do you want me to wait?",
    "Shall I hold off?",
    "Shall I leave it as it is?",
    "Should I skip it?",
    "Do you want to look at it before I push?",
    "Should I wait for your review before merging?",
    "I can delete it now. Do you still need the old folder?",
    "Read [the notes](https://example.com/a?b=1) first. Shall I start?",
  ],
  "es": [
    "¿Quieres que siga?",
    "Encontré el error. ¿Lo corrijo?",
    "Ya está listo. ¿Lo publico ahora?",
    "¿Te parece bien?",
    "¿Procedo con el cambio?",
    "El borrador está en la nota. ¿Quieres que lo envíe cuando terminen las pruebas?",
    "¿Puedo borrar la carpeta vieja?",
    "¿Sigo?",
    "Todo pasó. ¿Abro el pull request?",
    "¿Paro aquí?",
    "¿Quieres que espere?",
    "¿Lo dejo como está?",
    "¿Prefieres hacerlo tú?",
    "¿Quieres revisarlo antes de que lo publique?",
  ],
  "pt-br": [
    "Quer que eu continue?",
    "Encontrei o erro. Posso corrigir?",
    "Está pronto. Publico agora?",
    "Você quer que eu envie o rascunho?",
    "Devo apagar a pasta antiga?",
    "Tudo passou. Posso abrir o pull request quando você terminar?",
    "Isso está bom para você?",
    "Prossigo com a mudança?",
    "Posso parar aqui?",
    "Quer que eu espere?",
    "Devo parar aqui?",
    "Você quer revisar antes de eu publicar?",
  ],
  "fr": [
    "Voulez-vous que je continue ?",
    "J’ai trouvé l’erreur. Est-ce que je la corrige ?",
    "C’est prêt. Je le publie maintenant ?",
    "Dois-je envoyer le brouillon ?",
    "Puis-je supprimer l’ancien dossier ?",
    "Tu veux que je continue ?",
    "Ça vous va ?",
    "Souhaitez-vous que j’ouvre la pull request ?",
    "Dois-je attendre ?",
    "Je m'arrête ici ?",
    "Voulez-vous relire avant que je publie ?",
  ],
  "el": [
    "Θέλεις να συνεχίσω;",
    "Βρήκα το λάθος. Να το διορθώσω;",
    "Είναι έτοιμο. Να το δημοσιεύσω τώρα;",
    "Συμφωνείς;",
    "Να σβήσω τον παλιό φάκελο;",
    "Σου φαίνεται καλό;",
    "Θέλεις να ανοίξω το pull request όταν περάσουν τα τεστ?",
    "Να περιμένω;",
    "Να σταματήσω εδώ;",
    "Να το αφήσω όπως είναι;",
    "Θέλεις να το δεις πριν το δημοσιεύσω;",
  ],
};
const NO: Record<string, string[]> = {
  "en": [
    "What should I do next?",
    "Which one do you want?",
    "Shall I fix it? And should I push it?",
    "Do you want the short one or the long one?",
    "Shall I go ahead, or wait?",
    "Anything else?",
    "Any questions?",
    "Can you send me the file?",
    "Could you paste the log here?",
    "Do you know which one it is?",
    "I asked: shall I go on? You said yes.",
    "Shall I go ahead.",
    "So, which way?",
    "And in what order?",
    "Pick one:\n- Fix both?",
    "1. Shall I start?",
    "> Shall I go on?",
    "```\nShall I go on?\n```",
    "Do you prefer that I tell you how it works?",
    "Done.",
    "",
    "Thoughts?",
    "Is it on? If so, shall I stop it?",
    "Suggested agent: accountant (invoices). Wear it here, or open it as its own session?",
    "Where do you want it?",
    "How does that sound?",
    "Do you have a preference?",
    "Is there a deadline for this?",
    "Would you mind if I renamed it?",
    "You don't want me to push it, right?",
    "Shouldn’t we test it first?",
    "I'll push it now, unless you'd rather I wait?",
  ],
  "es": [
    "¿Qué hago ahora?",
    "¿Cuál prefieres?",
    "¿Lo corrijo? ¿Y lo publico?",
    "¿Quieres el corto o el largo?",
    "¿Algo más?",
    "¿Puedes pasarme el archivo?",
    "¿En qué carpeta lo guardo?",
    "¿Me puedes decir la fecha?",
    "¿Sabes cuál es?",
    "¿Cómo te parece?",
    "¿Alguna duda?",
    "¿Tienes alguna pregunta?",
    "¿Hay una fecha límite?",
    "¿Te importa si lo renombro?",
    "¿No quieres que lo publique?",
    "Lo publico ahora, ¿salvo que quieras que espere?",
    "¿Lo publico, a menos que quieras esperar?",
  ],
  "pt-br": [
    "O que eu faço agora?",
    "Qual você prefere?",
    "Corrijo? E publico?",
    "Você quer o curto ou o longo?",
    "Mais alguma coisa?",
    "Você pode me enviar o arquivo?",
    "Em que pasta eu salvo?",
    "Como você quer que eu faça?",
    "Alguma dúvida?",
    "Por que não funcionou para você?",
    "Você tem alguma preferência?",
    "Você não quer que eu publique?",
    "Você se importa se eu renomear?",
    "Posso publicar agora, a menos que você queira esperar?",
  ],
  "fr": [
    "Que dois-je faire maintenant ?",
    "Lequel voulez-vous, et quel format ?",
    "Je corrige ? Et je publie ?",
    "Voulez-vous la version courte ou la longue ?",
    "Autre chose ?",
    "Pouvez-vous m’envoyer le fichier ?",
    "Dans quel dossier voulez-vous que je le mette ?",
    "Qu’est-ce que vous en pensez ?",
    "Comment voulez-vous que je fasse ?",
    "Avez-vous d’autres questions ?",
    "Y a-t-il une date limite ?",
    "Cela vous dérange si je le renomme ?",
    "Vous ne voulez pas que je le publie ?",
    "Je le publie, sauf si vous voulez attendre ?",
  ],
  "el": [
    "Τι να κάνω τώρα;",
    "Ποιο προτιμάς;",
    "Να το διορθώσω; Και να το δημοσιεύσω;",
    "Θέλεις το μικρό ή το μεγάλο;",
    "Κάτι άλλο;",
    "Μπορείς να μου στείλεις το αρχείο;",
    "Σε ποιον φάκελο να το βάλω;",
    "Πώς σου φαίνεται;",
    "Πού να το βάλω;",
    "Έχεις κάποια προτίμηση;",
    "Δεν θέλεις να το δημοσιεύσω;",
    "Σε πειράζει να το μετονομάσω;",
    "Να το δημοσιεύσω, εκτός αν θέλεις να περιμένω;",
  ],
  "other": [
    "Soll ich weitermachen?",
    "Vuoi che continui?",
    "続けますか?",
    "Ska jag fortsätta?",
  ],
};

test('#222: a reply that ends on one plain yes-or-no question is recognised, in the language of the question', () => {
  for (const [lang, texts] of Object.entries(YES)) for (const x of texts) for (const locale of ['en', 'el']) assert.equal(yesNo(x, locale), lang, x);
});
test('#222: an open question, more than one, a choice, a request or a negative one gets no chips', () => {
  for (const [lang, texts] of Object.entries(NO)) for (const x of texts) for (const locale of ['en', lang]) assert.equal(yesNo(x, locale), '', x);
});
test('#222: a very long reply of brackets is read at once', () => {
  for (const x of ['[', '![', '[](', '`', '```']) {
    const from = Date.now(); yesNo('x ' + x.repeat(200_000) + '\nShall I go on?', 'en');
    assert.ok(Date.now() - from < 1500, x + ': ' + (Date.now() - from) + ' ms');
  }
});

type Row = { uuid: string; role: string; text: string; fromBus?: boolean; node: { hidden: boolean; isConnected: boolean } };
function chat() {
  const node = () => ({ hidden: false, isConnected: true });
  const el = (tag: string, cls: string, text = '') => { const on: Record<string, () => void> = {}; return { tag, cls, text, dataset: {} as Record<string, string>, hidden: false, kids: [] as unknown[], lang: '', type: '', append(x: unknown) { this.kids.push(x); }, replaceChildren() { this.kids = []; }, addEventListener(k: string, f: () => void) { on[k] = f; }, click() { on.click(); } }; };
  const rows: Row[] = [{ uuid: 'u1', role: 'user', text: 'Look at it', fromBus: false, node: node() }, { uuid: 'a1', role: 'assistant', text: 'Found it. ¿Lo corrijo?', node: node() }];
  const cs: Record<string, unknown> & { input: { value: string; focus: () => void }; queued: unknown[]; oneTapEl: ReturnType<typeof el> } = { state: 'live', input: { value: '', focus: () => { /* */ } }, queued: [], oneTapEl: el('div', 'chat-onetap'),
    get items() { return new Map(rows.map((r) => [r.uuid, r])); }, get log() { return { children: rows.map((r) => r.node) }; } } as never;
  const p: Record<string, unknown> = { view: 'chat', chatSkin: cs }, screen = { working: false, panel: false, empty: true }, sent: string[] = [], prefs = { oneTap: true }, clock = { now: 1_000 };
  const paint = new Function('chatPrefs', 'el', 'window', 'chatSkinPaneIdOf', 'panes', 'chatSkinWorking', 'chatSkinPanelOpen', 'chatSkinPromptEmpty', 'chatSkinSendNow', 'chatSkinScroll', 'Date',
    rule + part('function chatOneTapFor(', '/* ── actions') + 'return chatSkinOneTap;')(prefs, el, { i18n: { getLocale: () => 'en', tIn: (l: string, k: string) => l + ':' + k } }, () => 't1', new Map([['t1', p]]),
    () => screen.working, () => screen.panel, () => screen.empty, () => { sent.push(cs.input.value); cs.input.value = ''; }, () => { /* */ }, { now: () => clock.now }) as (p: unknown) => void;
  return { rows, cs, p, screen, sent, prefs, node, clock, chips: (after = 600) => { paint(p); clock.now += after; return cs.oneTapEl.hidden ? [] : cs.oneTapEl.kids as ReturnType<typeof el>[]; } };
}
test('#222: two chips in the language of the question; a tap sends its words once', () => {
  const c = chat(), two = c.chips();
  assert.deepEqual(two.map((b) => b.text), ['es:chat.oneTap.yes', 'es:chat.oneTap.no']);
  assert.deepEqual(c.sent, [], 'nothing goes without a tap');
  two[0].click(); two[0].click(); two[1].click();
  assert.deepEqual(c.sent, ['es:chat.oneTap.yes']);
  assert.deepEqual(c.chips(), []);
  c.rows.push({ uuid: 'u2', role: 'user', text: 'yes', fromBus: false, node: c.node() }, { uuid: 'a2', role: 'assistant', text: 'Done. ¿Lo publico?', node: c.node() });
  assert.equal(c.chips().length, 2, 'the next question has its own');
});
test('#222: a tap in the first half second is not an answer', () => {
  const c = chat(), two = c.chips(499);
  two[0].click(); assert.deepEqual(c.sent, []);
  c.clock.now += 1; two[0].click(); assert.deepEqual(c.sent, ['es:chat.oneTap.yes']);
});
test('#222: no chips for another session, over a prompt, while it works, while the person writes, or when switched off', () => {
  const none: Record<string, (c: ReturnType<typeof chat>) => void> = {
    'a message from another session': (c) => { c.rows[0].fromBus = true; }, 'a sender not known yet': (c) => { c.rows[0].fromBus = undefined; },
    'two messages answered together, one from another session': (c) => { c.rows.unshift({ uuid: 'u0', role: 'user', text: 'x', fromBus: true, node: c.node() }); },
    'nothing before it': (c) => { c.rows.shift(); }, 'something after it': (c) => { c.rows.push({ uuid: 's1', role: 'system', text: 'Interrupted', node: c.node() }); },
    'a permission or another dialog': (c) => { c.cs.promptKind = 'permission'; }, 'a panel': (c) => { c.screen.panel = true; }, 'no empty prompt box on screen': (c) => { c.screen.empty = false; },
    'working': (c) => { c.screen.working = true; }, 'an open turn': (c) => { c.cs.turnOpen = true; }, 'a reply being written': (c) => { c.cs.stream = {}; }, 'a helper on screen': (c) => { c.cs.agentViewing = 'scout'; },
    'words in the box': (c) => { c.cs.input.value = 'n'; }, 'a queued message': (c) => { c.cs.queued.push({}); }, 'dictation': (c) => { c.cs.recording = true; },
    'the terminal view': (c) => { c.p.view = 'term'; }, 'an ended session': (c) => { c.p.exited = true; }, 'the setting': (c) => { c.prefs.oneTap = false; },
  };
  for (const [why, set] of Object.entries(none)) {
    const c = chat(); set(c); assert.deepEqual(c.chips(), [], why);
    const d = chat(), shown = d.chips(); set(d); shown[0].click(); assert.deepEqual(d.sent, [], why + ', since the chips were drawn');
  }
});
test('#222: every language has its answers, and the setting is on unless switched off', () => {
  const w = {} as { i18n: { tIn: (l: string, k: string) => string; setLocale: (l: string) => void } };
  new Function('window', fs.readFileSync('renderer/i18n.js', 'utf8'))(w);
  w.i18n.setLocale('fr');
  /* The plain word and nothing more: it answers "Should I stop here?" as well as "Shall I go on?". */
  assert.deepEqual(['en', 'es', 'pt-br', 'fr', 'el'].map((l) => w.i18n.tIn(l, 'chat.oneTap.yes') + '/' + w.i18n.tIn(l, 'chat.oneTap.no')), ['Yes/No', 'Sí/No', 'Sim/Não', 'Oui/Non', 'Ναι/Όχι']);
  assert.equal(new Set(['en', 'es', 'pt-br', 'fr', 'el'].map((l) => w.i18n.tIn(l, 'chat.oneTap.yes'))).size, 5);
  assert.match(fs.readFileSync('src/main/aios.ts', 'utf8'), /oneTapAnswers !== false/);
  assert.match(app, /rec\.fromBus = !!r;/, 'the sender lookup is what says a message is the person\'s own');
});
