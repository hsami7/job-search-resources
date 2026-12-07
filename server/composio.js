// Composio bridge: Gmail through the `composio` CLI that is already logged in on
// this PC. The app never sees a Google token; Composio holds the OAuth grant.
// Tool slugs and argument names come from `composio tools info <slug>` (schema 20261125_00).
import { spawn } from 'node:child_process';

export const COMPOSIO_BIN = process.env.JOBPILOT_COMPOSIO_BIN ?? 'composio';

// Runs one tool. Arguments go through stdin (`-d -`), so a long letter never hits an argv limit.
export function runComposio(slug, args, { bin = COMPOSIO_BIN, timeoutMs = 120_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['execute', slug, '-d', '-'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`composio ${slug} timed out`)); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; if (out.length > 20_000_000) child.kill('SIGKILL'); });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(new Error(e.code === 'ENOENT' ? 'the composio CLI is not installed' : e.message)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      let json = null;
      try { json = JSON.parse(out); } catch { /* handled below */ }
      if (code !== 0 || !json) return reject(new Error(`composio ${slug} failed: ${(err || out).trim().slice(0, 400)}`));
      if (json.successful === false) return reject(new Error(`composio ${slug}: ${String(json.error ?? 'unsuccessful').slice(0, 400)}`));
      resolve(json);
    });
    child.stdin.end(JSON.stringify(args));
  });
}

// Pure: the first present key among candidates (response field names differ between tool versions).
export const pick = (obj, ...keys) => {
  for (const k of keys) if (obj && obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  return undefined;
};

export async function gmailSend(run, { to, subject, body, attachments = [], from }) {
  const res = await run('GMAIL_SEND_EMAIL', {
    recipient_email: to, subject, body, is_html: false, user_id: 'me',
    ...(from ? { from_email: from } : {}),
    ...(attachments.length ? { attachment: attachments } : {}),
  });
  const data = res.data?.response_data ?? res.data ?? {};
  return { messageId: String(pick(data, 'id', 'messageId', 'message_id') ?? ''), threadId: String(pick(data, 'threadId', 'thread_id') ?? '') };
}

export async function gmailFetch(run, { query, max = 50 }) {
  const res = await run('GMAIL_FETCH_EMAILS', { query, max_results: max, verbose: true, include_payload: true, user_id: 'me' });
  const data = res.data?.response_data ?? res.data ?? {};
  const list = pick(data, 'messages', 'emails', 'items') ?? [];
  return Array.isArray(list) ? list : [];
}

export const DEFAULT_RUN = runComposio;

// A fresh Gmail authorization link (they expire after a few minutes, so one is made per click).
export function composioLink({ bin = COMPOSIO_BIN, timeoutMs = 90_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['link', 'gmail', '--no-wait', '--no-browser'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('composio link timed out')); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(new Error(e.code === 'ENOENT' ? 'the composio CLI is not installed' : e.message)); });
    child.on('close', () => {
      clearTimeout(timer);
      try { resolve(linkUrl(out)); } catch (e) { reject(new Error(`${e.message}: ${(err || out).trim().slice(0, 300)}`)); }
    });
  });
}

// Pure: only an https link on composio.dev is ever handed to the browser.
export function linkUrl(output) {
  const json = JSON.parse(String(output).slice(String(output).indexOf('{')));
  const url = new URL(json.redirect_url);
  if (url.protocol !== 'https:' || !(url.hostname === 'composio.dev' || url.hostname.endsWith('.composio.dev'))) throw new Error('unexpected link address');
  return url.href;
}

// Is Gmail connected right now? A read-only profile call answers it.
export async function gmailStatus(run) {
  try {
    const res = await run('GMAIL_GET_PROFILE', {});
    const data = res.data?.response_data ?? res.data ?? {};
    return { connected: true, email: String(pick(data, 'emailAddress', 'email_address', 'email') ?? '') };
  } catch (error) {
    return { connected: false, detail: String(error?.message ?? error).slice(0, 200) };
  }
}
