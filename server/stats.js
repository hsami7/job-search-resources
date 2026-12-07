// What is working: how many applications reached each stage, by site and by CV template.
const STAGES = ['applied', 'replied', 'interview', 'offer'];
// A rejected or unanswered job counts only if it was sent: follow_up_at is set the first time a job becomes "applied".
const reached = ({ state, sent }) => STAGES.includes(state) || (['rejected', 'ghosted'].includes(state) && Boolean(sent));
const SENT = "(j.follow_up_at IS NOT NULL OR EXISTS (SELECT 1 FROM applications x WHERE x.job_id = j.id AND x.status = 'sent')) AS sent";

// "Applied or beyond" means you sent it; a reply or interview counts for every earlier stage too.
function tally(rows) {
  const t = { applied: 0, replied: 0, interview: 0, offer: 0 };
  for (const row of rows) {
    const { state } = row;
    if (!reached(row)) continue;
    t.applied += 1;
    if (['replied', 'interview', 'offer'].includes(state)) t.replied += 1;
    if (['interview', 'offer'].includes(state)) t.interview += 1;
    if (state === 'offer') t.offer += 1;
  }
  return { ...t, replyRate: t.applied ? Math.round((t.replied / t.applied) * 100) : 0 };
}

export function funnel(db) {
  const states = Object.fromEntries(db.prepare('SELECT state, COUNT(*) AS n FROM jobs GROUP BY state').all().map((r) => [r.state, Number(r.n)]));
  const bySite = {};
  for (const r of db.prepare(`SELECT s.site_id AS k, j.state AS state, ${SENT} FROM jobs j JOIN job_sources s ON s.job_id = j.id`).all()) (bySite[r.k] ??= []).push(r);
  const byTemplate = {};
  for (const r of db.prepare(`SELECT COALESCE(a.template_id, 'unknown') AS k, j.state AS state, ${SENT} FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.status = 'sent' OR j.state != 'new'`).all()) (byTemplate[r.k] ??= []).push(r);
  const rank = (groups) => Object.entries(groups).map(([key, rows]) => ({ key, ...tally(rows) })).filter((x) => x.applied > 0).sort((a, b) => b.applied - a.applied);
  return { states, total: tally(db.prepare(`SELECT j.state AS state, ${SENT} FROM jobs j`).all()), bySite: rank(bySite), byTemplate: rank(byTemplate) };
}
