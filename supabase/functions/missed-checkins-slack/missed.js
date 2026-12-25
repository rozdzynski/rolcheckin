// Pure logic: which of yesterday's classes had no check-in. Shared by the edge function and the local tests.
export const EXCLUDE_TEAMS = ['roltv']; // RŌL TV filming isn't reported
const DAY_ABBRS = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const DAY_FULL = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const CLOSED = ['closure','holiday'];
const arr = t => { try { const a = JSON.parse(t || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
export function chicagoParts(d = new Date()) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(d).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}
export function addDays(ds, n) { const d = new Date(ds + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function isOnDay(schedule, dow) {
  const s = String(schedule || '').toLowerCase();
  if (!s) return false;
  if (s.includes('daily') || s.includes('every day')) return true;
  return s.includes(DAY_ABBRS[dow].toLowerCase()) || s.includes(DAY_FULL[dow].toLowerCase());
}
function timeOf(schedule) {
  const m = String(schedule || '').match(/(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m/i);
  if (!m) return { label: '', mins: 24 * 60 };
  let h = Number(m[1]) % 12; if (m[3].toLowerCase() === 'p') h += 12;
  const mm = Number(m[2] || 0);
  return { label: `${(h % 12) || 12}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`, mins: h * 60 + mm };
}
// A studio closure or holiday on the calendar closes the whole academy that day, whoever it was added for.
export function isClosedDay(day, timeOff) {
  return timeOff.some(t => CLOSED.includes(t.reason) && t.startDate <= day && t.endDate >= day);
}
export function missedFor(day, { classes, instructors, checkins, timeOff }) {
  if (isClosedDay(day, timeOff)) return [];
  const dow = new Date(day + 'T12:00:00Z').getUTCDay();
  const people = new Map(instructors.map(i => [String(i.id), i]));
  const checked = new Set(checkins.filter(c => !c.archived && c.date === day).map(c => String(c.classId)));
  const offOn = (id, reasons) => timeOff.some(t => t.instructorId === id && t.startDate <= day && t.endDate >= day && (reasons ? reasons.includes(t.reason) : !CLOSED.includes(t.reason)));
  const out = [];
  for (const c of classes) {
    if (c.archived || !c.schedule || EXCLUDE_TEAMS.includes(c.team) || !isOnDay(c.schedule, dow)) continue;
    const ids = arr(c.instructors).map(String);
    if (!ids.length || checked.has(String(c.id))) continue;
    if (ids.some(id => offOn(id, CLOSED))) continue; // studio closed / holiday
    const assigned = ids.map(id => people.get(id)).filter(i => i && !i.archived);
    // people marked "Leave out of missed check-in alerts" aren't listed; a class with only them is skipped
    const who = assigned.filter(i => !i.slackExclude);
    if (!who.length) continue;
    const t = timeOf(c.schedule);
    out.push({ name: c.name, team: c.team || '', time: t.label, mins: t.mins, who: who.map(i => i.name + (offOn(String(i.id)) ? ' (off)' : '')) });
  }
  return out.sort((a, b) => a.mins - b.mins || a.name.localeCompare(b.name));
}
export function slackText(day, list, appUrl) {
  const label = new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  const lines = list.map(x => `• ${x.time ? '*' + x.time + '* ' : ''}${x.name} — ${x.who.join(', ')}`);
  return `*Missed check-ins · ${label}*\n${list.length} class${list.length === 1 ? '' : 'es'} with no check-in:\n${lines.join('\n')}\n<${appUrl}|Open RŌL Check-In>`;
}

