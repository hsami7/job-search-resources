// iCalendar (.ics) export: follow-ups you owe and posting deadlines, as all-day events.
const esc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/[,;]/g, (c) => `\\${c}`);
const day = (iso) => String(iso).slice(0, 10).replace(/-/g, '');
const next = (iso) => { const d = new Date(`${String(iso).slice(0, 10)}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10).replace(/-/g, ''); };

export function buildIcs(jobs, { now = new Date() } = {}) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const events = [];
  for (const j of jobs) {
    const label = `${j.title}${j.company ? ` — ${j.company}` : ''}`;
    if (j.state === 'applied' && j.followUpAt) events.push({ uid: `${j.id}-followup`, date: j.followUpAt, summary: `Follow up: ${label}` });
    if (['new', 'saved'].includes(j.state) && j.deadline) events.push({ uid: `${j.id}-deadline`, date: j.deadline, summary: `Deadline: ${label}` });
  }
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//jobPilot//EN', 'CALSCALE:GREGORIAN'];
  for (const e of events) {
    lines.push('BEGIN:VEVENT', `UID:${e.uid}@jobpilot`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${day(e.date)}`, `DTEND;VALUE=DATE:${next(e.date)}`, `SUMMARY:${esc(e.summary)}`, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return `${lines.join('\r\n')}\r\n`;
}
