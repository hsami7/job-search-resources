// Import one posting from a link: JSON-LD JobPosting first (most career pages and
// boards publish it), then the page's own title tags. The AI is not involved.
import { upsertPosting } from './jobs.js';
import { fetchText, htmlToText, decodeEntities } from './sites/web.js';

const first = (v) => (Array.isArray(v) ? v[0] : v);
const plain = (html) => htmlToText(String(html ?? '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));

function* jsonLdNodes(html) {
  for (const m of html.matchAll(/<script[^>]+type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try { data = JSON.parse(m[1].trim()); } catch { continue; }
    const stack = [data];
    while (stack.length) {
      const node = stack.pop();
      if (Array.isArray(node)) stack.push(...node);
      else if (node && typeof node === 'object') {
        yield node;
        if (node['@graph']) stack.push(node['@graph']);
      }
    }
  }
}

export function parsePosting(html, url) {
  for (const node of jsonLdNodes(html)) {
    const type = [].concat(node['@type'] ?? []);
    if (!type.includes('JobPosting')) continue;
    const place = first(node.jobLocation)?.address ?? {};
    const pay = node.baseSalary?.value ?? {};
    return {
      title: decodeEntities(String(node.title ?? '')),
      company: decodeEntities(String(node.hiringOrganization?.name ?? '')),
      location: [place.addressLocality, place.addressCountry?.name ?? place.addressCountry].filter(Boolean).join(', '),
      contract: [].concat(node.employmentType ?? []).join(', '),
      remote: node.jobLocationType === 'TELECOMMUTE' ? 'Remote' : '',
      salary: pay.minValue || pay.value ? `${pay.minValue ?? pay.value}${pay.maxValue ? `-${pay.maxValue}` : ''} ${node.baseSalary?.currency ?? ''}`.trim() : '',
      description: plain(node.description),
      deadline: /^\d{4}-\d{2}-\d{2}/.test(String(node.validThrough ?? '')) ? String(node.validThrough).slice(0, 10) : '',
      applyEmail: (String(node.description ?? '').match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/) ?? [''])[0],
      url,
    };
  }
  const meta = (name) => (html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]+content=["']([^"']*)["']`, 'i')) ?? [])[1] ?? '';
  const title = decodeEntities(meta('og:title') || (html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) ?? [])[1]?.replace(/<[^>]+>/g, ' ') || (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) ?? [])[1] || '').replace(/\s+/g, ' ').trim();
  if (!title) return null;
  const text = htmlToText(html, url);
  return { title, company: decodeEntities(meta('og:site_name')), location: '', description: text, applyEmail: (text.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/) ?? [''])[0], url };
}

export async function importPosting(db, { url, facts, weights, fetchImpl }) {
  let target;
  try { target = new URL(String(url ?? '').trim()); } catch { return { error: 'invalid_url' }; }
  if (!/^https?:$/.test(target.protocol)) return { error: 'invalid_url' };
  let html;
  try { html = await fetchText(target.href, fetchImpl ? { fetchImpl } : {}); } catch (error) { return { error: 'import_failed', message: String(error?.message ?? error).slice(0, 200) }; }
  const posting = parsePosting(html, target.href);
  if (!posting?.title) return { error: 'import_failed', message: 'no job title found on that page' };
  const result = upsertPosting(db, 'import', posting, { facts, weights });
  return result ? { job: result.job, created: result.created } : { error: 'import_failed', message: 'no job title found on that page' };
}
