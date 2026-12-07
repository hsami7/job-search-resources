// Every sentence the server writes for you (Inbox, push notifications,
// take-control instructions, application notes), in English and French.
// The language is your interface language at the moment the message is made.
import { getSetting } from './settings.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

const CATALOG = {
  en: {
    search_done: (p) => `Search "${p.query}": ${plural(p.found, 'result', 'results')}, ${p.created} new${p.started ? `, ${p.started} sent to the Writer` : ''}.`,
    search_failed: (p) => `Search "${p.query}" failed: ${p.error}`,
    search_queued: (p) => `Search "${p.query}" is queued; it starts when the current one finishes.`,
    daily_done: (p) => `Daily run: ${plural(p.found, 'result', 'results')}, ${p.created} new, ${p.started} sent to the Writer${p.due ? `, ${p.due} follow-ups due` : ''}${p.ready ? `. Waiting for your approval: ${p.ready}` : ''}${p.replies ? `. Replies to read: ${p.replies}` : ''}.`,
    daily_failed: (p) => `Daily run failed: ${p.error}`,
    injection_suspected: () => 'This posting contains text that tries to give instructions to the AI. Read the letter carefully before approving.',
    good_match: (p) => `New match ${p.score}/100: ${p.title}${p.company ? ` at ${p.company}` : ''}.`,
    ready: (p) => `Ready to approve: ${p.title} at ${p.company || 'unknown company'} (passed in round ${p.round}).${p.why ? ` Not auto-sent: ${p.why}` : ''}`,
    review_failed: (p) => `${p.title}: the reviewer rejected ${p.rounds} versions. Check its notes, edit the draft, or drop it.`,
    paused: (p) => `Paused: ${p.error}.`,
    app_failed: (p) => `Application failed: ${p.error}`,
    cap_reached: () => 'Daily application limit reached; sending waits until tomorrow.',
    send_interrupted: () => 'A send was interrupted by a restart. Check whether it went out before approving again.',
    site_again: (p) => `${p.name} searched again: ${plural(p.found, 'result', 'results')}, ${p.created} new.`,
    site_blocked: (p) => `${p.name} is blocked: ${p.error}`,
    site_failed: (p) => `${p.name} failed: ${p.error}`,
    posting_unreadable: (p) => `${p.title}: could not read the full posting (${p.error}); using the short text.`,
    tc_blocked: (p) => `${p.error}. Take control to sign in or pass the check yourself, then press Done; the site is searched again.`,
    tc_login: () => 'Sign in (and pass any check) yourself, then press Done. The session is kept for later searches.',
    note_closed: (p) => `This posting looks closed: ${p.reason}. Drop it, or press Write again / Approve once more to go on anyway.`,
    posting_closed: (p) => `${p.title}: looks closed (${p.reason}). Drop it, or write anyway.`,
    tc_manual: (p) => `${p.site} cannot be filled for you (it needs your own account or forbids automation). The page is open: apply yourself, then press "I submitted it".`,
    tc_form: (p) => `${plural(p.filled, 'field', 'fields')} filled.${p.missing ? ` Needs you: ${p.missing}.` : ''} Check the form, submit it yourself, then press "I submitted it".`,
    note_review_facts: () => 'Review and save your career facts first.',
    note_rounds: (p) => `Did not pass after ${p.rounds} rounds.`,
    note_form_timeout: () => 'The form session timed out; approve again to reopen it.',
    note_form_closed: () => 'Form closed without submitting.',
    note_form_restart: () => 'The form page closed when the app restarted; approve again to reopen it.',
    note_maybe_sent: () => 'The mail server did not answer in time, so it may already have left. Check your sent mail before approving again.',
    note_send_interrupted: () => 'Interrupted while sending. Check your sent mail or the site before approving again.',
    note_no_target: () => 'The posting has no apply link or email.',
    rc_no_email: () => 'no email address',
    rc_personal: (p) => `${p.email} is a personal mailbox, not the company's domain`,
    rc_same_domain: () => 'same domain as the posting',
    rc_company: () => 'the email domain matches the company name',
    rc_mismatch: (p) => `${p.email} does not match the company or the posting's site`,
    push_test: () => 'Notifications work on this device.',
  },
  fr: {
    search_done: (p) => `Recherche « ${p.query} » : ${plural(p.found, 'résultat', 'résultats')}, ${p.created} nouvelles${p.started ? `, ${p.started} envoyées au rédacteur` : ''}.`,
    search_failed: (p) => `La recherche « ${p.query} » a échoué : ${p.error}`,
    search_queued: (p) => `La recherche « ${p.query} » est en file ; elle démarre quand la recherche en cours se termine.`,
    daily_done: (p) => `Lancement quotidien : ${plural(p.found, 'résultat', 'résultats')}, ${p.created} nouvelles, ${p.started} envoyées au rédacteur${p.due ? `, ${p.due} relances à faire` : ''}${p.ready ? `. En attente de votre accord : ${p.ready}` : ''}${p.replies ? `. Réponses à lire : ${p.replies}` : ''}.`,
    daily_failed: (p) => `Le lancement quotidien a échoué : ${p.error}`,
    injection_suspected: () => 'Cette offre contient du texte qui tente de donner des instructions à l\'IA. Relisez la lettre avant d\'approuver.',
    good_match: (p) => `Nouvelle offre ${p.score}/100 : ${p.title}${p.company ? ` chez ${p.company}` : ''}.`,
    ready: (p) => `À valider : ${p.title} chez ${p.company || 'entreprise inconnue'} (validée au tour ${p.round}).${p.why ? ` Pas d'envoi auto : ${p.why}` : ''}`,
    review_failed: (p) => `${p.title} : le relecteur a refusé ${p.rounds} versions. Lisez ses notes, modifiez le brouillon ou abandonnez.`,
    paused: (p) => `En pause : ${p.error}.`,
    app_failed: (p) => `La candidature a échoué : ${p.error}`,
    cap_reached: () => "Limite quotidienne de candidatures atteinte ; l'envoi attend demain.",
    send_interrupted: () => "Un envoi a été interrompu par un redémarrage. Vérifiez s'il est parti avant de valider à nouveau.",
    site_again: (p) => `${p.name} relancé : ${plural(p.found, 'résultat', 'résultats')}, ${p.created} nouvelles.`,
    site_blocked: (p) => `${p.name} est bloqué : ${p.error}`,
    site_failed: (p) => `${p.name} a échoué : ${p.error}`,
    posting_unreadable: (p) => `${p.title} : impossible de lire l'offre complète (${p.error}) ; le texte court est utilisé.`,
    tc_blocked: (p) => `${p.error}. Prenez la main pour vous connecter ou passer la vérification vous-même, puis appuyez sur Terminé ; le site est relancé.`,
    tc_login: () => 'Connectez-vous (et passez toute vérification) vous-même, puis appuyez sur Terminé. La session est gardée pour les prochaines recherches.',
    note_closed: (p) => `Cette offre semble fermée : ${p.reason}. Abandonnez-la, ou appuyez de nouveau sur Réécrire / Valider pour continuer.`,
    posting_closed: (p) => `${p.title} : semble fermée (${p.reason}). Abandonnez ou écrivez quand même.`,
    tc_manual: (p) => `${p.site} ne peut pas être rempli pour vous (compte personnel requis ou automatisation interdite). La page est ouverte : postulez vous-même, puis appuyez sur « Je l'ai envoyée ».`,
    tc_form: (p) => `${plural(p.filled, 'champ rempli', 'champs remplis')}.${p.missing ? ` À compléter : ${p.missing}.` : ''} Vérifiez le formulaire, envoyez-le vous-même, puis appuyez sur « Je l'ai envoyée ».`,
    note_review_facts: () => "Vérifiez et enregistrez d'abord votre parcours.",
    note_rounds: (p) => `Non validée après ${p.rounds} tours.`,
    note_form_timeout: () => 'La session du formulaire a expiré ; validez à nouveau pour le rouvrir.',
    note_form_closed: () => 'Formulaire fermé sans envoi.',
    note_form_restart: () => "La page du formulaire s'est fermée au redémarrage ; validez à nouveau pour la rouvrir.",
    note_maybe_sent: () => "Le serveur de courrier n'a pas répondu à temps : l'e-mail est peut-être déjà parti. Vérifiez vos messages envoyés avant de valider à nouveau.",
    note_send_interrupted: () => "Envoi interrompu. Vérifiez vos e-mails envoyés ou le site avant de valider à nouveau.",
    note_no_target: () => "L'offre n'a ni lien ni e-mail pour postuler.",
    rc_no_email: () => "pas d'adresse e-mail",
    rc_personal: (p) => `${p.email} est une boîte personnelle, pas le domaine de l'entreprise`,
    rc_same_domain: () => "même domaine que l'offre",
    rc_company: () => "le domaine de l'e-mail correspond au nom de l'entreprise",
    rc_mismatch: (p) => `${p.email} ne correspond ni à l'entreprise ni au site de l'offre`,
    push_test: () => 'Les notifications fonctionnent sur cet appareil.',
  },
};

export function formatMessage(lang, code, params = {}) {
  const entry = CATALOG[lang]?.[code] ?? CATALOG.en[code];
  return entry ? entry(params) : code;
}

// msg(code, params) in the language currently chosen in Settings.
export function createMessages(db) {
  return (code, params) => formatMessage(db ? getSetting(db, 'language') : 'en', code, params);
}
