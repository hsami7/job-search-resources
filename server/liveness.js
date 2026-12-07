// Is a posting still open? About one listing in six is already closed.
// true / false are certain; null means "could not tell" (blocked, offline), and the caller goes on.
import { fetchText, htmlToText } from './sites/web.js';
import { atsOf } from './agents/sender.js';

const CLOSED_TEXT = /no longer (available|accepting)|(position|job|role|posting|vacancy) (has been|is|was) (filled|closed|removed|expired)|this (job|position|posting) has (expired|been closed)|n['’]est plus (disponible|d['’]actualit[ée])|offre (expir[ée]e|pourvue|cl[ôo]tur[ée]e|n['’]est plus)|poste (pourvu|cl[ôo]tur[ée])|لم تعد (متاحة|متوفرة)/i;

export async function checkLive(url, { fetchImpl } = {}) {
  if (!/^https?:\/\//i.test(String(url ?? ''))) return { live: null };
  if (['linkedin', 'indeed'].includes(atsOf(url))) return { live: null }; // those pages are never fetched by the app
  const redirects = [];
  const seen = fetchImpl ? async (u, init) => { const res = await fetchImpl(u, init); redirects.push(res.headers.get('location') ?? ''); return res; } : undefined;
  let html;
  try {
    html = await fetchText(url, seen ? { fetchImpl: seen, checkAddress: false, timeoutMs: 20_000 } : { timeoutMs: 20_000 });
  } catch (error) {
    const m = String(error?.message ?? '');
    if (/answered (404|410)\b/.test(m)) return { live: false, reason: 'the page is gone (404)' };
    return { live: null };
  }
  if (redirects.some((l) => /[?&]error=true/.test(l))) return { live: false, reason: 'the company redirected the link to its job list' };
  const text = htmlToText(html);
  if (text.length < 4000 && CLOSED_TEXT.test(text)) return { live: false, reason: 'the page says the position is closed' };
  return { live: true };
}
