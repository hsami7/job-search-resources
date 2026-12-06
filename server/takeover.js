// "Take control": when a page needs a human (login, 2FA, CAPTCHA, a form
// question), the page is handed to you. The app streams that one browser tab
// to your phone or PC as JPEG frames (Chrome's screencast) over Server-Sent
// Events, and your taps, scrolls and typing are sent back to the same tab.
// Nothing is solved or clicked for you; the task waits until you press Done.
import { randomUUID } from 'node:crypto';
import { isPrivateHostLiteral } from './sites/web.js';

const KEYS = {
  Enter: 13, Backspace: 8, Tab: 9, Escape: 27, Delete: 46, Home: 36, End: 35, PageUp: 33, PageDown: 34,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
};
const RESULTS = new Set(['done', 'submitted', 'cancel', 'closed', 'timeout']);

export function createTakeover({ inbox, idleMs = 30 * 60_000, log = () => {} }) {
  const sessions = new Map();

  const view = (s) => ({
    id: s.id, kind: s.kind, title: s.title, reason: s.reason, status: s.status, actions: s.actions,
    url: safeUrl(s.page), siteId: s.siteId, applicationId: s.applicationId, createdAt: s.createdAt,
    viewport: s.meta ? { width: s.meta.deviceWidth, height: s.meta.deviceHeight } : null,
  });

  // Hand a live page to you. onFinish(result) runs when you press a button,
  // close the tab, or the session times out.
  function open({ page, kind, title, reason, siteId = null, applicationId = null, actions = ['done', 'cancel'], onFinish = async () => {}, notify = true, keepPage = false }) {
    const id = randomUUID();
    const s = {
      id, kind, title: String(title ?? '').slice(0, 200), reason: String(reason ?? '').slice(0, 1000), siteId, applicationId,
      actions, onFinish, keepPage, page, status: 'waiting', createdAt: new Date().toISOString(), clients: new Set(),
      cdp: null, meta: null, lastFrame: null, lastActive: Date.now(),
    };
    sessions.set(id, s);
    watch(s, page);
    if (notify) inbox.add({ kind: 'take_control', message: `${s.title}: ${s.reason}`, applicationId, takeoverId: id });
    return view(s);
  }

  function watch(s, page) {
    // Sign-in buttons often open a popup (Google, Microsoft SSO); follow it.
    page.on('popup', (popup) => { if (s.status === 'waiting') switchPage(s, popup).catch(() => {}); });
    page.on('close', () => {
      if (s.page !== page || s.status !== 'waiting') return;
      finish(s.id, 'closed').catch(() => {});
    });
  }

  async function switchPage(s, page) {
    await stopCast(s);
    s.page = page;
    watch(s, page);
    if (s.clients.size) await startCast(s);
    broadcast(s, 'info', view(s));
  }

  // One CDP session per page, even when callers race.
  function cdpOf(s) {
    s.cdpPromise ??= s.page.context().newCDPSession(s.page).then((cdp) => { s.cdp = cdp; return cdp; });
    return s.cdpPromise;
  }

  async function startCast(s) {
    const cdp = await cdpOf(s);
    if (s.casting) return;
    s.casting = true;
    s.onFrame = (frame) => {
      s.lastFrame = frame.data;
      s.meta = frame.metadata;
      broadcast(s, 'frame', { data: frame.data, width: frame.metadata.deviceWidth, height: frame.metadata.deviceHeight, url: safeUrl(s.page) });
      cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
    };
    cdp.on('Page.screencastFrame', s.onFrame);
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: 1280, maxHeight: 1600, everyNthFrame: 1 });
  }

  async function stopCast(s) {
    if (!s.cdp) return;
    if (s.casting) {
      s.cdp.off?.('Page.screencastFrame', s.onFrame);
      await s.cdp.send('Page.stopScreencast').catch(() => {});
    }
    await s.cdp.detach?.().catch(() => {});
    s.cdp = null;
    s.cdpPromise = null;
    s.casting = false;
  }

  function broadcast(s, event, data) {
    const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of s.clients) res.write(chunk);
  }

  // Server-Sent Events stream of frames for one session.
  async function stream(id, req, res) {
    const s = sessions.get(id);
    if (!s || s.status !== 'waiting') return false;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write(`event: info\ndata: ${JSON.stringify(view(s))}\n\n`);
    if (s.lastFrame && s.meta) res.write(`event: frame\ndata: ${JSON.stringify({ data: s.lastFrame, width: s.meta.deviceWidth, height: s.meta.deviceHeight, url: safeUrl(s.page) })}\n\n`);
    s.clients.add(res);
    s.lastActive = Date.now();
    const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
    req.on('close', () => {
      clearInterval(ping);
      s.clients.delete(res);
      if (!s.clients.size) stopCast(s).catch(() => {});
    });
    try {
      await startCast(s);
    } catch (error) {
      log({ level: 'warn', msg: 'screencast failed', error: String(error?.message ?? error) });
      broadcast(s, 'error', { message: 'Could not stream this page.' });
    }
    return true;
  }

  // Your input, in page coordinates (CSS pixels of the streamed viewport).
  // Applied strictly in arrival order per session.
  function input(id, ev = {}) {
    const s = sessions.get(id);
    if (!s || s.status !== 'waiting') return Promise.resolve({ error: 'not_found' });
    const run = (s.inputQueue ?? Promise.resolve()).then(() => applyInput(s, ev));
    s.inputQueue = run.catch(() => {});
    return run;
  }

  async function applyInput(s, ev) {
    if (s.status !== 'waiting') return { error: 'not_found' };
    s.lastActive = Date.now();
    const cdp = await cdpOf(s);
    const x = clamp(ev.x, 0, s.meta?.deviceWidth ?? 4000);
    const y = clamp(ev.y, 0, s.meta?.deviceHeight ?? 4000);
    const mouse = (type, extra = {}) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', ...extra });
    switch (ev.type) {
      case 'down': await mouse('mouseMoved'); await mouse('mousePressed', { clickCount: 1, buttons: 1 }); break;
      case 'move': await mouse('mouseMoved', { button: ev.pressed ? 'left' : 'none', buttons: ev.pressed ? 1 : 0 }); break;
      case 'up': await mouse('mouseReleased', { clickCount: 1, buttons: 0 }); break;
      case 'wheel': await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: clamp(ev.dx, -3000, 3000), deltaY: clamp(ev.dy, -3000, 3000) }); break;
      case 'text': if (ev.text) await cdp.send('Input.insertText', { text: String(ev.text).slice(0, 2000) }); break;
      case 'key': {
        const code = KEYS[ev.key];
        if (!code) return { error: 'unknown_key' };
        for (const type of ['rawKeyDown', 'keyUp']) {
          await cdp.send('Input.dispatchKeyEvent', { type, key: ev.key, code: ev.key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
        }
        if (ev.key === 'Enter') await cdp.send('Input.dispatchKeyEvent', { type: 'char', text: '\r', key: 'Enter' });
        break;
      }
      case 'viewport': await s.page.setViewportSize({ width: Math.round(clamp(ev.width, 320, 1600)), height: Math.round(clamp(ev.height, 400, 1600)) }); break;
      case 'back': await s.page.goBack({ timeout: 15_000 }).catch(() => {}); break;
      case 'reload': await s.page.reload({ timeout: 30_000 }).catch(() => {}); break;
      case 'goto': {
        if (!/^https?:\/\//i.test(String(ev.url ?? '')) || isPrivateHostLiteral(String(ev.url))) return { error: 'invalid_url' };
        await s.page.goto(String(ev.url), { timeout: 30_000 }).catch(() => {});
        break;
      }
      default: return { error: 'unknown_input' };
    }
    return { ok: true };
  }

  async function finish(id, result) {
    const s = sessions.get(id);
    if (!s || s.status !== 'waiting') return { error: 'not_found' };
    const outcome = RESULTS.has(result) ? result : 'done';
    s.status = outcome;
    broadcast(s, 'end', { result: outcome });
    for (const res of s.clients) res.end();
    s.clients.clear();
    await stopCast(s);
    inbox.closeTakeover(id, outcome);
    try {
      await s.onFinish(outcome, s.page);
    } catch (error) {
      log({ level: 'warn', msg: 'takeover onFinish failed', error: String(error?.message ?? error) });
    }
    if (!s.keepPage) await s.page.close().catch(() => {});
    // Keep the finished record briefly so a reconnecting phone sees the result.
    setTimeout(() => sessions.delete(id), 10 * 60_000).unref?.();
    return { result: outcome };
  }

  const sweep = setInterval(() => {
    for (const s of sessions.values()) {
      if (s.status === 'waiting' && !s.clients.size && Date.now() - s.lastActive > idleMs) finish(s.id, 'timeout').catch(() => {});
    }
  }, 60_000);
  sweep.unref?.();

  return {
    open, stream, input, finish,
    get: (id) => (sessions.has(id) ? view(sessions.get(id)) : null),
    list: () => [...sessions.values()].filter((s) => s.status === 'waiting').map(view),
  };
}

function clamp(v, min, max) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : min;
}

function safeUrl(page) {
  try { return page.url(); } catch { return ''; }
}
