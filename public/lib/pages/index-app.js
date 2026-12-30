const APP_VERSION = '1.2.37';
localStorage.setItem('wh_ver', APP_VERSION);

// ── HELPERS ─────────────────────────────────────────
const el = id => document.getElementById(id);

// ── SECURITY HELPERS ───────────────────────────────────
// Escape user-supplied text before inserting into innerHTML contexts.
function _escHtml(s) {
  if (!s && s !== 0) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ── STORAGE KEYS ───────────────────────────────────
const KEY = {
  cfg: 'wh_cfg',
  day: 'wh_day_',
  dismissed: 'wh_dismissed',
  session: 'wh_session',
  meta: 'wh_meta'
};

// ── DEVELOPER MODE › SAMPLE DATA ───────────────────
// A sandbox for screenshots and user-experience checks. While it's on, the app
// shows a typical user's last five weeks plus a session running since this
// morning. Every saved-data read and write (settings, days, session) goes to
// memory instead of this device's storage, and SbSync never touches the
// network: the real account and the data on this device stay exactly as they
// were. Starting, pausing, editing all work, and vanish on reload / turn-off.
const DEV_SAMPLE = (() => {
  try {
    return localStorage.getItem('wh_dev_on') === '1' && localStorage.getItem('wh_dev_sample') === '1';
  } catch {
    return false;
  }
})();
const _SANDBOX_PREFIXES = [KEY.cfg, KEY.day, KEY.session, KEY.meta, KEY.dismissed];
const _sandbox = DEV_SAMPLE ? new Map() : null;
const _inSandbox = k => !!_sandbox && _SANDBOX_PREFIXES.some(p => k.startsWith(p));

// A believable regular: starts within ~45 min of their shift, lands near the
// daily target (Fridays a little shorter), plus one holiday, one day of leave,
// one half day and one auto-stopped day across the five weeks. Seeded by date,
// so the same day always gets the same hours and screenshots are repeatable.
// Returns { days: { 'YYYY-MM-DD': log }, session } in the app's own formats.
function devSampleData(c, now, fmt) {
  const pad = n => String(n).padStart(2, '0');
  const key = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const rnd = (s, salt) => {
    let h = 2166136261;
    for (const ch of s + salt) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    return ((h >>> 0) % 10000) / 10000;
  };
  const m = String(c.shiftStart || '09:00 AM').match(/(\d+):(\d+)\s*(AM|PM)?/i) || [];
  let baseMin = (((+m[1] || 9) % 12) + (/pm/i.test(m[3] || '') ? 12 : 0)) * 60 + (+m[2] || 0);
  if (!m[3] && m[1]) baseMin = +m[1] * 60 + +m[2]; // 24h "09:00"
  const daily = (c.dailyH || 9) * 3600,
    workDays = c.workDays === 6 ? 6 : 5;
  const isWork = d => {
    const w = d.getDay();
    return w !== 0 && (w !== 6 || workDays === 6);
  };
  const mon0 = new Date(now);
  mon0.setHours(0, 0, 0, 0);
  mon0.setDate(mon0.getDate() - ((mon0.getDay() + 6) % 7) - 28); // Monday, four weeks before this one
  const at = (d, mins) => {
    const t = new Date(d);
    t.setHours(0, 0, 0, 0);
    t.setMinutes(Math.round(mins));
    return t;
  };
  const done = (d, start, secs, extra) => {
    const end = new Date(start.getTime() + secs * 1000);
    return {
      loginTime: `${start.getHours()}:${start.getMinutes()}:${start.getSeconds()}`,
      loginDisplay: fmt(start),
      checkoutTime: `${pad(end.getHours())}:${pad(end.getMinutes())}:${pad(end.getSeconds())}`,
      checkoutDisplay: fmt(end),
      hoursWorked: Math.round(secs / 0.36) / 10000,
      override: null,
      lastUpdated: end.toISOString(),
      sessionTag: 'realtime',
      ...extra
    };
  };
  const days = {};
  const todayK = key(now);
  for (let i = 0; i < 35; i++) {
    const d = new Date(mon0);
    d.setDate(mon0.getDate() + i);
    const k = key(d);
    if (k >= todayK) break;
    if (!isWork(d)) continue;
    const wk = Math.floor(i / 7),
      dow = i % 7; // dow 0 = Monday
    const start = at(d, baseMin - 15 + rnd(k, 's') * 50);
    if (wk === 1 && dow === 2) {
      days[k] = { override: 'holiday', lastUpdated: start.toISOString() };
      continue;
    }
    if (wk === 2 && dow === 4) {
      days[k] = { override: 'leave', lastUpdated: start.toISOString() };
      continue;
    }
    if (wk === 3 && dow === 3) {
      days[k] = done(d, start, daily / 2 + rnd(k, 'h') * 900, { override: 'halfday' });
      continue;
    }
    if (wk === 0 && dow === 1) {
      days[k] = done(d, start, daily + (c.autoStopBuf ?? 2) * 3600, { autostopped: true });
      continue;
    }
    const swing = dow === 4 ? -1800 + rnd(k, 'w') * 2400 : -2400 + rnd(k, 'w') * 4800; // Fri: −30…+10 min, else −40…+40
    days[k] = done(d, start, daily + swing);
  }
  // Today: a session already under way. Opened mid-shift it starts at the shift
  // start; opened early or very late it starts 5h 40m ago, so it always reads
  // "running" rather than "not started" or "auto-stopped".
  let session = null;
  if (isWork(now)) {
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const into = nowMin - baseMin;
    const startMin = into >= 60 && into <= 420 ? baseMin : Math.max(5, nowMin - 340);
    if (nowMin - startMin >= 10) {
      session = {
        loginISO: at(now, startMin).toISOString(),
        accSecs: 0,
        sessionDate: todayK,
        autoStopped: false,
        sessionTag: 'realtime'
      };
    }
  }
  return { days, session };
}

// ── STATE ──────────────────────────────────────────
let loginDate = null,
  ticker = null;
let dark = false,
  wasDone = false,
  notifSent = false;
let _devDateOverride = null; // dev mode: 'YYYY-MM-DD' string or null
let _previewStartAt = null; // Product Tour day-off preview: "leave by" counts from the shift start, not now
let wkMinimized = false,
  notifOpen = false;
let activeView = 'home';
let selectedDayKey = null; // null = today; or a date key for past days
let analyticsWeekOffset = 0; // 0 = current week, -1 = last week, …
let daySelectorWeekOffset = 0; // 0 = current week, -1 = last week, …
let autoStopped = false; // true after auto-stop fires
let _dayEditKey = null; // key being edited in day-edit modal
let _deCanDelete = false; // the day being edited has something saved to delete
let _deFuture = false; // Update Entry is planning a day that hasn't come yet: no times
let _isWkndNoteModal = false; // true when day-edit modal is open in weekend-note variant
let _sessionAccSecs = 0; // accumulated seconds from previous sessions today (for resume)
let _sessionCheckoutTime = null; // timestamp of last End Session (for resume label)

// ── RELATIVE TIME ──────────────────────────────────
function timeAgo(date) {
  if (!date) return '';
  const s = Math.floor((Date.now() - date.getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) {
    const m = Math.floor(s / 60);
    return `${m}m ago`;
  }
  if (s < 86400) {
    const h = Math.floor(s / 3600);
    return `${h}h ago`;
  }
  const d = Math.floor(s / 86400);
  return `${d} day${d > 1 ? 's' : ''} ago`;
}

// ── CONFIG ─────────────────────────────────────────
const CFG_DEF = {
  dailyH: 9,
  weeklyH: 45,
  weeklyOn: true,
  lateDays: [],
  earlyLeaveEntries: [],
  lateEntries: [],
  notifOn: false,
  notifTarget: true,
  notifKickstart: true,
  notifOvertime: true,
  name: '',
  position: '',
  targetDay: null,
  autoStopBuf: 2,
  tzOffset: 330,
  shiftType: 'morning',
  workDays: 5,
  recommendTimings: true,
  breakTime: true,
  use24h: false,
  tzName: '',
  dismissed: [],
  qsShortcut: { mod: 'ctrl', key: 's' }
};
function cfg() {
  const r = Store.getCfg();
  return r ? { ...CFG_DEF, ...r } : { ...CFG_DEF };
}

// saveCfg defined in persistence layer

function nowTz() {
  if (_devDateOverride) {
    const real = new Date();
    const [y, m, d] = _devDateOverride.split('-').map(Number);
    return new Date(y, m - 1, d, real.getHours(), real.getMinutes(), real.getSeconds(), real.getMilliseconds());
  }
  return new Date();
}

// ── DISMISSED NOTIFICATIONS ────────────────────────
// Dismissed IDs live inside cfg() and sync across devices via user_kv.
function getDismissed() {
  return cfg().dismissed ?? [];
}

// Migrate legacy wh_dismissed key (pre-sync era) into cfg() once, then delete it.
// Called once from init(); safe to call multiple times (no-op after first run).
function _migrateLegacyDismissed() {
  const legacy = Store.get(KEY.dismissed, null);
  if (!Array.isArray(legacy) || legacy.length === 0) return;
  const current = cfg().dismissed ?? [];
  const merged = pruneDismissed([...new Set([...current, ...legacy])]);
  saveCfg({ ...cfg(), dismissed: merged });
  Store.remove(KEY.dismissed); // wh_dismissed no longer needed
}
// Drop IDs whose date suffix is older than 14 days — keeps cfg blob small
function pruneDismissed(ids) {
  const cutoff = Date.now() - 14 * 86400000;
  return ids.filter(id => {
    const m = id.match(/(\d{4}-\d{2}-\d{2})$/);
    return !m || new Date(m[1]).getTime() >= cutoff;
  });
}
// Swiping away a sample notification is kept in memory, never in the synced settings.
let _devSamplePenalties = false; // Developer Mode › Sample Penalties (memory only)
const _sampleNotifDismissed = new Set();
// ── PENALTY CARD DISMISSALS ────────────────────────
// Kept on this device. One way only: dismissing a penalty on the card takes
// it out of the notification, but dismissing the notification never touches
// the card (user 2026-11-14), so a penalty can't vanish unseen.
let _penaltyData = [];
let _discardedPenalties = new Set(JSON.parse(localStorage.getItem('wh_discarded_penalties') || '[]'));
const _notifPenKeys = new Map(); // notification id → the penalty keys it covers (set by buildNotifs)
function _savePenDiscards() {
  localStorage.setItem('wh_discarded_penalties', JSON.stringify([..._discardedPenalties]));
}
function discardPenalty(key) {
  _discardedPenalties.add(key);
  _savePenDiscards();
  renderPenalties();
  renderNotifs(); // the notification drops that day (or goes, if it was the last)
}
function addDismissed(id) {
  if (id.startsWith('sample-notif-')) {
    _sampleNotifDismissed.add(id);
    return;
  }
  const d = getDismissed();
  if (d.includes(id)) return;
  saveCfg({ ...cfg(), dismissed: pruneDismissed([...d, id]) });
}

// ── DAY LOG ────────────────────────────────────────
const dateKey = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const todayKey = () => dateKey(nowTz());
function dayLog(k) {
  return Store.getDay(k);
}
// saveDayLog defined in persistence layer

// ── WEEK DAYS ──────────────────────────────────────
const ALL_DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function workDayNames() {
  return cfg().workDays === 6 ? ALL_DAY_NAMES : ALL_DAY_NAMES.slice(0, 5);
}
// Keep FULL_DAY_NAMES as a backward-compat alias (static 5-day — use workDayNames() for dynamic)
const FULL_DAY_NAMES = ALL_DAY_NAMES.slice(0, 5);
function week(offset) {
  offset = offset || 0;
  const t = new Date();
  t.setDate(t.getDate() + offset * 7);
  const dow = t.getDay();
  const mon = new Date(t);
  mon.setDate(t.getDate() + (dow === 0 ? -6 : 1 - dow));
  mon.setHours(0, 0, 0, 0);
  return workDayNames().map((n, i) => {
    const d = new Date(mon);
    d.setDate(mon.getDate() + i);
    return { key: dateKey(d), name: n, date: d };
  });
}
function weekRangeLabel(offset) {
  const wk = week(offset);
  const mon = wk[0].date,
    last = wk[wk.length - 1].date;
  return mon.getMonth() === last.getMonth()
    ? `${MONTHS[mon.getMonth()]} ${mon.getDate()} – ${last.getDate()}`
    : `${MONTHS[mon.getMonth()]} ${mon.getDate()} – ${MONTHS[last.getMonth()]} ${last.getDate()}`;
}
// True if a given date key falls on a non-working day (weekend).
function isWeekendKey(key) {
  const dow = new Date(key + 'T12:00').getDay(); // 0=Sun … 6=Sat
  if (dow === 0) return true; // Sunday is always off
  if (dow === 6 && (cfg().workDays || 5) < 6) return true; // Saturday off unless 6-day week
  return false;
}
// Full Monday–Sunday strip (7 days) with an isWeekend flag on each day.
// Used only by the day selector strip — week() stays work-days-only so all
// the weekly target / report math is unaffected.
const ALL7_DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
function weekStrip(offset) {
  offset = offset || 0;
  const t = new Date();
  t.setDate(t.getDate() + offset * 7);
  const dow = t.getDay();
  const mon = new Date(t);
  mon.setDate(t.getDate() + (dow === 0 ? -6 : 1 - dow));
  mon.setHours(0, 0, 0, 0);
  const workCount = cfg().workDays === 6 ? 6 : 5; // index >= workCount is a weekend day
  return ALL7_DAY_NAMES.map((n, i) => {
    const d = new Date(mon);
    d.setDate(mon.getDate() + i);
    return { key: dateKey(d), name: n, date: d, isWeekend: i >= workCount };
  });
}

// ── EFFECTIVE TARGET (carry-over) ──────────────────
// ── OVERRIDE-AWARE WEEKLY TARGET ───────────────────
// Returns the effective weekly target in seconds after deducting
// Holiday, On Leave (full day) and Half Day (half day) overrides.
function adjustedWeeklyTarget(wk) {
  const c = cfg();
  let deduct = 0;
  for (const d of wk) {
    const ov = _dayTypeOf(d.key);
    if (ov === 'holiday' || ov === 'leave') {
      deduct += c.dailyH * 3600; // full day removed
    } else if (ov === 'halfday') {
      deduct += (c.dailyH * 3600) / 2; // half day removed
    }
  }
  return Math.max(0, c.weeklyH * 3600 - deduct);
}
// A day's type: what's confirmed on it, or for a day still to come, what's planned.
function _dayTypeOf(dk) {
  const l = dayLog(dk);
  return l?.override || (dk > todayKey() ? l?.futurePlan : null) || null;
}

function effSecs() {
  // Per-day override — set from the Target chip on the Today card
  const _tk = todayKey(),
    _log = dayLog(_tk) || {};
  if (_log.todayTargetH != null) return _log.todayTargetH * 3600;
  // Half Day: worked out from the day type, which syncs. It used to be stored as a
  // number on this device only, so the first sync put the full target back.
  // autoHalf = marked by ending early, not chosen: the target stays what it was.
  if (_log.override === 'halfday' && !_log.autoHalf) return cfg().dailyH * 1800;
  return _weeklyEffSecs();
}

// Today's target from the week alone, ignoring a per-day override. The gap to
// the daily hours is banked overtime (Available Surplus), which a Half Day
// must not change.
function _weeklyEffSecs() {
  const c = cfg(),
    daily = c.dailyH * 3600;
  if (!c.weeklyOn || c.recommendTimings === false) return daily;
  const wk = week(),
    tk = todayKey();
  const target = adjustedWeeklyTarget(wk);
  let before = 0,
    rem = 0,
    pastToday = false;
  for (const d of wk) {
    const l = dayLog(d.key);
    if (d.key === tk) {
      pastToday = true;
    }
    if (!pastToday) {
      // Override days contributed their actual hoursWorked (0 or half) to 'before'
      if (l?.hoursWorked != null) before += l.hoursWorked * 3600;
    } else if (d.key !== tk) {
      // Future days: only count as remaining if not a full override (holiday/leave)
      const ov = _dayTypeOf(d.key);
      if (ov !== 'holiday' && ov !== 'leave') rem++;
    }
  }
  rem++; // include today itself
  if (!rem) return daily;
  const left = target - before;
  if (left <= 0) return 0;
  // What's owed is spread over the days left, but one day never asks for more
  // than a normal day plus the auto-stop buffer (9h + 2h by default). Without
  // this, missed days landed on the last day of the week: "Recommended 27h 24m".
  // Anything beyond the cap stays a shortfall (Penalties), not a target.
  const cap = daily + (c.autoStopBuf ?? 2) * 3600;
  return Math.min(cap, Math.max(0, left / rem));
}

// ── FORMAT UTILS ───────────────────────────────────
const p2 = n => String(n).padStart(2, '0');
function clockHms(d) {
  let h = d.getHours(),
    m = d.getMinutes(),
    s = d.getSeconds();
  if (cfg().use24h) return `${p2(h)}:${p2(m)}:${p2(s)}`;
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${p2(h)}:${p2(m)}:${p2(s)} ${ap}`;
}
function short(d) {
  let h = d.getHours(),
    m = d.getMinutes();
  if (cfg().use24h) return `${p2(h)}:${p2(m)}`;
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${p2(h)}:${p2(m)} ${ap}`;
}
function dur(secs) {
  const s = Math.abs(secs),
    h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60);
  return `${h}h ${p2(m)}m`;
}
// Like dur() but omits the hours component when h === 0 (e.g. "23m" instead of "0h 23m")
function durWorked(secs) {
  const s = Math.max(0, secs),
    h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60);
  return h === 0 ? `${m}m` : `${h}h ${p2(m)}m`;
}
// Fills the auto-stop info bar: "Stopped at 8:15 PM" over a line that
// names the buffer, e.g. "You reached your target plus the 2h buffer."
function _showAutostopBar(timeText) {
  const bufH = cfg().autoStopBuf ?? 2;
  const buf = durWorked(bufH * 3600).replace(' 00m', '');
  el('autostopTitle').textContent = timeText ? `Stopped at ${timeText}` : 'Stopped automatically';
  el('autostopMsg').textContent = `You reached your target plus the ${buf} buffer.`;
  el('autostopBanner').classList.add('show');
}
// Returns "Overtime" in daily mode, "Surplus" in weekly/recommend-timings mode
function _surplusLabel() {
  return cfg().weeklyOn ? 'Surplus' : 'Overtime';
}

// ── TIME PARSER ────────────────────────────────────
function parse(raw) {
  const s = raw.trim().toUpperCase().replace(/\s+/g, ' ');
  let m;
  m = s.match(/^(\d{1,2}):(\d{2}):(\d{2})\s*(AM|PM)?$/);
  if (m) return bld(m[1], m[2], m[3], m[4]);
  m = s.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/);
  if (m) return bld(m[1], m[2], '0', m[3]);
  m = s.match(/^(\d{2})(\d{2})\s*(AM|PM)?$/);
  if (m) return bld(m[1], m[2], '0', m[3]);
  m = s.match(/^(\d)(\d{2})\s*(AM|PM)?$/);
  if (m) return bld(m[1], m[2], '0', m[3]);
  m = s.match(/^(\d{1,2})\s*(AM|PM)?$/);
  if (m) return bld(m[1], '0', '0', m[2]);
  return null;
}
function bld(H, M, S, ap) {
  let h = +H,
    m = +M,
    s = +(S || 0);
  if (isNaN(h) || isNaN(m) || isNaN(s)) return null;
  if (ap) {
    if (ap === 'PM' && h !== 12) h += 12;
    if (ap === 'AM' && h === 12) h = 0;
  }
  if (h > 23 || m > 59 || s > 59) return null;
  const d = new Date();
  d.setHours(h, m, s, 0);
  return d;
}
function shiftDefaultAP() {
  const p = parse(cfg().shiftStart || '09:00 AM');
  return p && p.getHours() >= 12 ? 'PM' : 'AM';
}
function parseLogin(raw) {
  const s = raw.trim().toUpperCase().replace(/\s+/g, ' ');
  if (s.includes('AM') || s.includes('PM')) return parse(raw);
  const dNoAP = parse(raw);
  if (!dNoAP) return null;
  const h = dNoAP.getHours(),
    m = dNoAP.getMinutes();
  if (h === 0 || h > 12) return dNoAP; // midnight or unambiguous 24h
  // Build AM and PM candidates and pick the one in the past closest to now
  const now = new Date();
  const dAM = new Date();
  dAM.setHours(h === 12 ? 0 : h, m, 0, 0);
  const dPM = new Date();
  dPM.setHours(h === 12 ? 12 : h + 12, m, 0, 0);
  const amPast = dAM <= now,
    pmPast = dPM <= now;
  if (amPast && pmPast) return dAM > dPM ? dAM : dPM; // both past → more recent
  if (amPast) return dAM;
  if (pmPast) return dPM;
  return shiftDefaultAP() === 'PM' ? dPM : dAM; // both future → fall back to shift
}

// ── NOTIFY (in-tab fallback) ────────────────────────
function notify(s) {
  if (!cfg().notifOn) return;
  // Web Push handles the real notification via service worker.
  // This fallback fires only if the tab is open and SW isn't active.
  if ('Notification' in window && Notification.permission === 'granted' && !notifSent) {
    const _isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
    const _title = _isIOS ? '' : 'Time to go!';
    const _body = _isIOS ? `Time to go! — ${dur(s)} logged. Tap to check out.` : `${dur(s)} logged. Tap to check out.`;
    const n = new Notification(_title, { body: _body });
    n.onclick = () => {
      window.focus();
      if (loginDate) checkout();
    };
    notifSent = true;
  }
}

// ── NOTIFICATION ENGINE (browser-native, no external scheduler) ───
// Scheduling uses client-side setTimeout + SW showNotification().
// Works globally — no QStash/region dependency.
// Notifications fire as long as the browser is open (which it must
// be anyway for tracking). SW keeps them native even when tab is hidden.

let _swReg = null;
let _notifTimers = []; // active setTimeout IDs

const _NOTIF_MSGS = {
  kickstart: {
    title: 'Almost done',
    body: 'Start wrapping up.',
    tag: 'kickstart'
  },
  target: {
    title: 'Done for today',
    body: 'You can leave now.',
    tag: 'target'
  },
  overtime: {
    title: 'Still working',
    body: 'Your hours are complete.',
    tag: 'overtime',
    requireInteraction: true
  },
  forgotStop: {
    title: 'Still there?',
    body: 'Time to head out.',
    tag: 'forgotStop',
    requireInteraction: true
  },
  earlyLeave: {
    title: 'Done early',
    body: 'You can leave anytime.',
    tag: 'earlyLeave'
  },
  morningReminder: {
    title: 'Good morning',
    body: "Start when you're ready.",
    tag: 'morningReminder'
  }
};

async function initServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  try {
    _swReg = await navigator.serviceWorker.register('/sw.js');
  } catch (e) {
    console.warn('[5pm] SW register failed:', e);
  }
}

async function requestPushPermission() {
  if (!('Notification' in window)) return false;
  if (Notification.permission === 'denied') return false;
  const perm = await Notification.requestPermission();
  return perm === 'granted';
}

async function _fireNotif(type) {
  const msg = _NOTIF_MSGS[type];
  if (msg) return _fireNotifMsg(msg);
}
async function _fireNotifMsg(msg) {
  if (!msg) return;
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  // On iOS, Safari appends "from [App]" as a subtitle under the title, creating
  // a 3-line notification. Fold the title into the body so iOS stays at 2 lines.
  const _isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
  const displayTitle = _isIOS ? '' : msg.title;
  const displayBody = _isIOS ? `${msg.title} — ${msg.body}` : msg.body;
  const opts = {
    body: displayBody,
    tag: msg.tag,
    icon: '/apple-touch-icon.png',
    requireInteraction: !!msg.requireInteraction
  };
  // Path 1 — Notification constructor.
  // Instant and reliable on Chrome/Firefox/Safari desktop (both browser tab
  // and PWA). Chrome Android doesn't support it at all (throws TypeError),
  // which lets us fall through to the SW path below.
  try {
    const n = new Notification(displayTitle, opts);
    n.onclick = () => window.focus();
    return;
  } catch (err1) {
    // Expected on Chrome Android — fall through to SW path.
    // On desktop this should never fire; log it so we can debug if it does.
    if (!(err1 instanceof TypeError)) {
      console.warn('[notif] Notification constructor failed unexpectedly:', err1);
    }
  }
  // Path 2 — SW showNotification.
  // Required on Chrome Android (new Notification() unavailable there).
  // Also acts as fallback on any desktop browser that rejects the constructor.
  // serviceWorker.ready waits for the SW to fully activate on first visit.
  if ('serviceWorker' in navigator) {
    try {
      const reg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((_, rej) => setTimeout(() => rej(new Error('sw timeout')), 4000))
      ]);
      await reg.showNotification(displayTitle, opts);
    } catch (err2) {
      // Both paths failed — nothing we can do silently, but log it so issues
      // are visible in DevTools rather than disappearing without a trace.
      console.warn('[notif] SW showNotification failed:', err2);
    }
  }
}

function scheduleNotifications(loginTimestamp) {
  const c = cfg();
  cancelScheduledNotifications(); // clear any previous timers
  _payrollSchedule(loginTimestamp); // Penalty Reminders' target moment (#41)
  _rateSchedule(loginTimestamp); // its own timer: runs even with notifications off
  if (!c.notifOn || Notification.permission !== 'granted') return;

  const targetSecs = effSecs();
  // Time already worked today (before a pause) counts toward the target, so
  // the reminders count from where the day effectively began.
  const baseMs = new Date(loginTimestamp).getTime() - _sessionAccSecs * 1000;
  const now = Date.now();

  const jobs = [
    { type: 'kickstart', offsetSecs: targetSecs - 300, enabled: c.notifKickstart !== false },
    { type: 'target', offsetSecs: targetSecs, enabled: c.notifTarget !== false },
    { type: 'overtime', offsetSecs: targetSecs + 300, enabled: c.notifOvertime !== false },
    // 90 min past target — nudge to log out if still tracking
    { type: 'forgotStop', offsetSecs: targetSecs + 5400, enabled: true }
  ];

  for (const job of jobs) {
    if (!job.enabled) continue;
    const delay = baseMs + job.offsetSecs * 1000 - now;
    if (delay < 0) continue; // already passed
    _notifTimers.push(setTimeout(() => _fireNotif(job.type), delay));
  }
}

function cancelScheduledNotifications() {
  _notifTimers.forEach(id => clearTimeout(id));
  _notifTimers = [];
  if (_rateTimer) {
    clearTimeout(_rateTimer);
    _rateTimer = null;
  }
  if (_payTimer) {
    clearTimeout(_payTimer);
    _payTimer = null;
  }
}
let _payTimer = null;
function _payrollSchedule(loginTimestamp) {
  if (_payTimer) clearTimeout(_payTimer);
  const at = new Date(loginTimestamp).getTime() - _sessionAccSecs * 1000 + effSecs() * 1000;
  const delay = at - Date.now();
  if (delay > 0)
    _payTimer = setTimeout(() => {
      _payTimer = null;
      _payrollCheck('target');
    }, delay);
}

// ── MICROSOFT STORE RATING (Store app only) ─────────────────────────────
// Opens Microsoft's own "Rate and review" dialog (stars + review are its UI;
// 5pm adds nothing in front of it). Only in the Microsoft Store package:
// never on the web or in the standalone installer build.
//  Try 1: at the "Almost done" moment (target − 5 min) of a session, even
//         with the Wrap-Up Reminder notification off.
//  Try 2: the next time 5pm opens, if try 1 didn't end in a submitted rating.
//  Then never again, whatever happened. A submitted rating ends it at once.
// State is per device (localStorage). Spec: user, 2026-11-12.
const RATE_KEY = 'wh_store_rate';
let _rateTimer = null;
function _rateState() {
  try {
    return JSON.parse(localStorage.getItem(RATE_KEY)) || {};
  } catch {
    return {};
  }
}
function _rateSave(st) {
  try {
    localStorage.setItem(RATE_KEY, JSON.stringify(st));
  } catch {}
}
function _rateDue(st, at) {
  if (st.done || (st.tries || 0) >= 2) return false;
  return at === 'session' ? !st.tries : st.tries === 1;
}
async function _rateAsk(at) {
  if (!window.__TAURI__ || DEV_SAMPLE || !_rateDue(_rateState(), at)) return;
  try {
    if (!(await window.__TAURI__.core.invoke('is_store_app'))) return;
  } catch {
    return;
  }
  // The dialog belongs to the 5pm window: wait until it's on screen (not in the tray).
  if (document.visibilityState !== 'visible') {
    document.addEventListener('visibilitychange', function again() {
      if (document.visibilityState !== 'visible') return;
      document.removeEventListener('visibilitychange', again);
      _rateAsk(at);
    });
    return;
  }
  _queueModal(async () => {
    const st = _rateState();
    if (!_rateDue(st, at)) return;
    st.tries = (st.tries || 0) + 1;
    _rateSave(st); // counted before asking, so a crash can't re-ask forever
    _nativeModalOpen = true; // other modals wait while Microsoft's dialog is up
    let status = 'error';
    try {
      status = await window.__TAURI__.core.invoke('store_rate_and_review');
    } catch {}
    _nativeModalOpen = false;
    if (status === 'succeeded') {
      st.done = true;
      _rateSave(st);
    }
  });
}
function _rateSchedule(loginTimestamp) {
  if (_rateTimer) {
    clearTimeout(_rateTimer);
    _rateTimer = null;
  }
  if (!window.__TAURI__ || !_rateDue(_rateState(), 'session')) return;
  const targetSecs = effSecs();
  if (!(targetSecs > 300)) return;
  const baseMs = new Date(loginTimestamp).getTime() - _sessionAccSecs * 1000;
  const delay = baseMs + (targetSecs - 300) * 1000 - Date.now();
  if (delay < 0) return; // already past "Almost done": wait for the next session
  _rateTimer = setTimeout(() => {
    _rateTimer = null;
    _rateAsk('session');
  }, delay);
}

// ── SLEEP / WAKE ──────────────────────────────────────────────────────────
// Worked time is always recomputed from timestamps, so sleeping cannot make
// it drift. Scheduled alerts are the exception: a setTimeout sleeps with the
// machine and then fires late. Detect the jump and rebuild the schedule from
// the login time, which drops any alert whose moment has already passed.
(function watchForWake() {
  const TICK = 30000;
  const DRIFT_LIMIT = 120000; // treat a two minute gap as a sleep, not lag
  let expected = Date.now() + TICK;

  setInterval(() => {
    const now = Date.now();
    const drift = now - expected;
    expected = now + TICK;
    if (drift < DRIFT_LIMIT) return;
    if (!loginDate) return;

    cancelScheduledNotifications();
    scheduleNotifications(loginDate.toISOString());
    render();
  }, TICK);
})();

// ── MORNING REMINDER ───────────────────────────────────────────────────────
// Fires once per day at 9am if the user hasn't logged in yet that day.
// Skips weekends and respects notification permission.
function testNotif(type) {
  if (Notification.permission !== 'granted') {
    document.getElementById('notifTestPermWarn').style.display = '';
    return;
  }
  document.getElementById('notifTestPermWarn').style.display = 'none';
  _fireNotif(type);
}

function scheduleMorningReminder() {
  if (!cfg().notifOn || Notification.permission !== 'granted') return;
  const c = cfg();
  const todayStr = todayKey();
  const sentKey = 'wh_morning_sent_' + todayStr;
  if (localStorage.getItem(sentKey)) return; // already sent today
  if (dayLog(todayStr)?.loginTime) return; // already logged in today
  const now = new Date();
  const dow = now.getDay();
  if (dow === 0 || dow === 6) return; // skip weekends
  // Fire 30 min after shift start (fallback: 9:00 AM → fires at 9:30 AM)
  const shiftStr = c.shiftStart || '09:00 AM';
  const sm = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(shiftStr);
  const shiftDate = new Date(now);
  if (sm) {
    let h = parseInt(sm[1], 10);
    const m = parseInt(sm[2], 10);
    if (sm[3].toUpperCase() === 'PM' && h !== 12) h += 12;
    if (sm[3].toUpperCase() === 'AM' && h === 12) h = 0;
    shiftDate.setHours(h, m, 0, 0);
  } else {
    shiftDate.setHours(9, 0, 0, 0);
  }
  const triggerAt = new Date(shiftDate.getTime() + 30 * 60 * 1000);
  const delay = triggerAt.getTime() - now.getTime();
  if (delay <= 0) return; // window already passed
  const id = setTimeout(() => {
    // Re-check at fire time — user may have logged in since scheduling
    if (!dayLog(todayKey())?.loginTime && Notification.permission === 'granted') {
      _fireNotif('morningReminder');
      localStorage.setItem(sentKey, '1');
    }
  }, delay);
  _notifTimers.push(id);
}

async function onNotifToggleChange() {
  autoSaveSettings();
  const sub = el('notifSubGroup');
  const isOn = el('inpNotifOn').checked;
  if (sub) {
    if (isOn) {
      sub.style.pointerEvents = '';
      sub.style.maxHeight = sub.scrollHeight + 200 + 'px';
      sub.style.opacity = '1';
      sub.style.marginTop = '16px';
    } else {
      sub.style.pointerEvents = 'none';
      sub.style.maxHeight = '0';
      sub.style.opacity = '0';
      sub.style.marginTop = '0';
    }
  }
  if (isOn) {
    const granted = await requestPushPermission();
    if (granted && loginDate) scheduleNotifications(loginDate.toISOString());
  } else {
    cancelScheduledNotifications();
  }
}

// ── CHECKOUT ───────────────────────────────────────
function tomorrowInsight() {
  const c = cfg();
  if (!c.weeklyOn) return null;
  const wk = week(),
    tk = todayKey();
  const todayIdx = wk.findIndex(d => d.key === tk);
  if (todayIdx < 0 || todayIdx >= wk.length - 1) return null;
  const daysLeft = wk.length - todayIdx - 1;
  let totalWorked = 0;
  for (const d of wk) {
    const l = dayLog(d.key);
    if (l?.hoursWorked != null) totalWorked += l.hoursWorked * 3600;
  }
  const weeklyTarget = adjustedWeeklyTarget(wk);
  const remaining = weeklyTarget - totalWorked;
  if (remaining <= 0) {
    return `You've already hit your weekly target! Feel free to leave early ${daysLeft === 1 ? 'tomorrow' : 'this week'}.`;
  }
  const perDay = remaining / daysLeft;
  const savings = c.dailyH * 3600 - perDay;
  if (savings >= 1800) {
    const label = daysLeft === 1 ? 'tomorrow' : 'each remaining day';
    return `Only ${dur(perDay)} needed ${label} — ${dur(savings)} less than usual. You're ahead of schedule.`;
  }
  return null;
}

// End of the day, after End (approved 2026-11-13): the same "day done" moment
// as Done for the day, for everyone. A full day gets the drawn check; a short
// one a calm moon and how much is left to make up.
let _skipDaySummary = false; // Done for the day already celebrated this End
function showCheckoutModal(punchInStr, checkoutTime, workedSecs) {
  if (_skipDaySummary) {
    _skipDaySummary = false;
    clearLogin();
    return;
  }
  const checkInStr = typeof punchInStr === 'string' ? punchInStr : short(punchInStr);
  const eff = effSecs(),
    full = !(eff > 0) || workedSecs >= eff;
  const hero = el('coHero');
  hero.className = 'am-hero' + (full ? ' ok pop' : '');
  hero.innerHTML = full
    ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="am-check" d="M5 12.5l4.5 4.5L19 7.5"/></svg>'
    : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>';
  el('coTitle').textContent = full ? `That's your ${durWorked(workedSecs)}.` : `That's ${durWorked(workedSecs)} today.`;
  el('coDesc').textContent = full
    ? "Every hour's in. The rest of the day is yours."
    : `${durWorked(_minsGap(eff, workedSecs) || 60)} short. It can be made up later this week.`; // rounded up, so worked + short = target
  el('coStart').textContent = checkInStr;
  el('coLeft').textContent = short(checkoutTime);
  el('coTotal').textContent = durWorked(workedSecs); // today's hours: a daily modal, not the week
  const insight = tomorrowInsight();
  el('coInsight').style.display = insight ? '' : 'none';
  if (insight) el('coInsightText').textContent = insight;
  el('checkoutOverlay').classList.add('open');
}
function closeCheckoutModal() {
  el('checkoutOverlay').classList.remove('open');
  clearLogin();
}

// ── END SHIFT: finalises the day, shows insights modal ──────────────────
function checkout(at) {
  if (!loginDate) return;
  cancelScheduledNotifications(); // cancel pending push notifications
  if (ticker) {
    clearInterval(ticker);
    ticker = null;
  }
  // End now, or at a given time (#73: when another device went quiet), never before the start.
  const now = at instanceof Date && !isNaN(at) ? new Date(Math.max(+at, +loginDate)) : new Date();
  const tk = todayKey(),
    ex = dayLog(tk) || {};
  const sessionSecs = Math.floor((now - loginDate) / 1000);
  const totalSecs = _sessionAccSecs + sessionSecs; // all sessions today
  // Fire "early leave" notification if target met before 4pm
  const targetSecs = effSecs();
  if (totalSecs >= targetSecs && now.getHours() < 16 && cfg().notifOn && Notification.permission === 'granted') {
    _fireNotif('earlyLeave');
  }
  // After a pause, the day keeps its first start (the resume time used to replace it).
  const _firstStart =
    _sessionAccSecs > 0 && ex.loginTime
      ? ex.loginTime
      : `${loginDate.getHours()}:${loginDate.getMinutes()}:${loginDate.getSeconds()}`;
  // Priority push — bypass dirty queue so other devices see the session end immediately.
  // Fire-and-forget: if it fails, _markDirty ensures a retry via the normal queue.
  {
    const _pk = tk;
    const _pe_snap = {
      ...ex,
      loginTime: _firstStart,
      pausedAt: undefined,
      checkoutTime: `${p2(now.getHours())}:${p2(now.getMinutes())}:${p2(now.getSeconds())}`,
      checkoutDisplay: short(now),
      hoursWorked: (_sessionAccSecs + sessionSecs) / 3600,
      lastUpdated: now.toISOString(),
      sessionTag: ex.sessionTag || 'realtime'
    };
    SbSync.pushDay(_pk, _pe_snap).then(ok => {
      if (!ok) _markDirty(_pk);
    });
  }
  const punchInDisplay = ex.loginDisplay || short(loginDate); // first login of the day
  _sessionEnding = true;
  saveDayLogAndSync(tk, {
    ...ex,
    loginTime: _firstStart,
    loginDisplay: ex.loginDisplay || short(loginDate),
    pausedAt: undefined,
    checkoutTime: `${p2(now.getHours())}:${p2(now.getMinutes())}:${p2(now.getSeconds())}`,
    checkoutDisplay: short(now),
    hoursWorked: totalSecs / 3600,
    lastUpdated: now.toISOString(),
    endPending: true, // until the cloud has this end (pushDay clears it)
    sessionTag: ex.sessionTag || 'realtime'
  });
  _sessionEnding = false;
  // The session is over now, not when the summary sheet closes: closing 5pm with the
  // sheet still open used to bring the session back on the next launch.
  Store.clearSession();
  _stopCheckpoint();
  _releaseRun();
  persist();
  // Daily Report only when Recommend Timings is ON — rec-off users see the
  // Daily Target Reached modal instead (which already has the key info).
  const firstLoginStr = ex.loginDisplay || short(loginDate);
  showCheckoutModal(firstLoginStr, now, totalSecs);
  // Friday nudge — remind to check weekly report (once per week)
  const _dow = new Date().getDay();
  const _isFriday = _dow === 5 || (cfg().workDays >= 6 && _dow === 6);
  if (_isFriday) {
    const _fKey = 'wh_report_nudge_' + currentWeekId();
    if (!localStorage.getItem(_fKey)) {
      localStorage.setItem(_fKey, '1');
      setTimeout(
        () => showToast('Check your weekly report', 'info', '', { label: 'Check', onClick: () => openWeekReport() }),
        2500
      );
    }
  }
  // Reset state — clearLogin() is called inside closeCheckoutModal (rec-on),
  // or directly here (rec-off, no modal).
  if (cfg().recommendTimings === false) {
    _sessionAccSecs = 0;
    _sessionCheckoutTime = null;
    loginDate = null;
    autoStopped = false;
    setCalcBtnState('start');
    el('shiftInputRow').classList.remove('active-state', 'hidden');
    el('shiftActiveLabel').textContent = '—';
    renderEmptyState();
  } else {
    // clearLogin() called inside closeCheckoutModal
    _sessionAccSecs = 0;
    _sessionCheckoutTime = null;
    loginDate = null;
    autoStopped = false;
    setCalcBtnState('start');
    el('shiftInputRow').classList.remove('active-state', 'hidden');
  }
}

// ── END SESSION: pauses mid-day, keeps hours, shows Resume ───────────────
function endSession() {
  if (!loginDate) return;
  setTimeout(() => _payrollCheck('end'), 0); // Penalty Reminders (#41), once the day is saved
  if (ticker) {
    clearInterval(ticker);
    ticker = null;
  }
  _stopCheckpoint();
  const now = new Date();
  const tk = todayKey(),
    ex = dayLog(tk) || {};
  const sessionSecs = Math.floor((now - loginDate) / 1000);
  _sessionAccSecs += sessionSecs;
  _sessionCheckoutTime = now;
  const _esEntry = {
    ...ex,
    loginTime: ex.loginTime || `${loginDate.getHours()}:${loginDate.getMinutes()}:${loginDate.getSeconds()}`,
    loginDisplay: ex.loginDisplay || short(loginDate),
    checkoutDisplay: short(now),
    checkoutTime: undefined, // a pause, not an end
    pausedAt: now.toISOString(), // the exact moment, for the cloud and other devices
    hoursWorked: _sessionAccSecs / 3600,
    lastUpdated: now.toISOString(),
    endPending: true,
    sessionTag: ex.sessionTag || 'realtime',
    sessionDate: tk
  };
  // Same guard as End: the save syncs at once, and the sync's live rewrite
  // would add this session again on top of the total just saved (Pause
  // stored double the hours until the next tick; bug in 1.2.31 and earlier).
  _sessionEnding = true;
  try {
    saveDayLogAndSync(tk, _esEntry);
  } finally {
    _sessionEnding = false;
  }
  // Priority push — bypass dirty queue so other devices see the end immediately.
  {
    const _pk = tk,
      _pe = _esEntry;
    SbSync.pushDay(_pk, _pe).then(ok => {
      if (!ok) _markDirty(_pk);
    });
  }
  Store.clearSession();
  _releaseRun();
  loginDate = null;
  autoStopped = false;
  setCalcBtnState('start');
  el('shiftInputRow').classList.remove('active-state', 'hidden');
  el('shiftActiveLabel').textContent = '—';
  el('autostopBanner').classList.remove('show');
  renderEmptyState();
}

// ── HEADER CLOCK ───────────────────────────────────
const FULL_DAYS_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
];

// ── Clock timezone ────────────────────────────────
// Returns a Date whose LOCAL fields read as the wall-clock time in `tzName`.
// Everything downstream uses getHours()/getMinutes(), so shifting the fields is
// all that's needed — no instant is being changed, only how it's read.
function _tzNow(tzName, base) {
  const now = base || new Date();
  if (!tzName) return now;
  try {
    const p = new Intl.DateTimeFormat('en-US', {
      timeZone: tzName,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    })
      .formatToParts(now)
      .reduce((a, x) => ((a[x.type] = x.value), a), {});
    // hour12:false yields "24" for midnight in some engines — normalise to 0.
    return new Date(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second, now.getMilliseconds());
  } catch {
    return now;
  } // unknown/unsupported zone — fall back to device time
}

function _clockNow() {
  return _tzNow((cfg().tzName || '').trim(), nowTz());
}

// 5pm left open past midnight: start the new day the way a fresh launch does. The
// card stayed on yesterday, and today's planned Half Day / Leave / Holiday (and a
// clean start without yesterday's paused hours) waited for a restart.
let _dayShown = dateKey(new Date());
function _newDayCheck() {
  const real = dateKey(new Date());
  if (_devDateOverride || real === _dayShown) return;
  _dayShown = real;
  if (!_dropStaleLive() && !loginDate) {
    _sessionAccSecs = 0;
    _sessionCheckoutTime = null;
    autoStopped = false;
    wasDone = false;
    notifSent = false;
    Store.clearSession();
    setCalcBtnState('start');
    el('shiftActiveLabel').textContent = '—';
    el('autostopBanner').classList.remove('show');
  }
  _promotePlan();
  _dtConfirmClose();
  selectDay(todayKey());
  _queueWkRebuild();
  _refreshFromCloud(true);
}

function tickHeader() {
  _newDayCheck();
  _paintTodayHead();
  if (el('futureTip')?.classList.contains('show')) _syncFutureTip();
}

// ── ICON CONSTANTS ─────────────────────────────────
const ICON_RABBIT = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle"><path d="M13 16a3 3 0 0 1 2.24 5"/><path d="M18 12h.01"/><path d="M18 21h-8a4 4 0 0 1-4-4 7 7 0 0 1 7-7h.2L9.6 6.4a1 1 0 1 1 3.448-1.206 1 1 0 0 1-.948 1.206"/><path d="M6.67 15.3A.944.944 0 0 0 6 16a1 1 0 0 0 1 1"/></svg>`;
const ICON_SNAIL = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle"><path d="M2 13a6 6 0 1 0 12 0 4 4 0 1 0-8 0 2 2 0 0 0 4 0"/><circle cx="10" cy="13" r="8"/><path d="M2 21h12c4.4 0 8-3.6 8-8V7l-4-4H6L2 7v10"/><path d="M6 12h4"/></svg>`;

// ── NOTIFICATION SYSTEM ────────────────────────────
function buildNotifs() {
  const c = cfg(),
    wk = week(),
    tk = todayKey();
  const dismissed = getDismissed();
  const notifs = [];
  _notifPenKeys.clear();
  const dow = new Date().getDay();
  const eff = effSecs();
  const diff = eff - c.dailyH * 3600;

  // Penalties: exactly what the Penalty card lists (renderPenalties fills
  // _penaltyData), minus anything dismissed there. Daily mode lists short
  // days, weekly mode lists finished weeks that came up short. One
  // notification covers them all; dismissing it clears them on the card.
  const penVisible = _penaltyData.filter(p => !p.sample && !_discardedPenalties.has(p.key));
  if (penVisible.length) {
    const keys = penVisible.map(p => p.key).sort();
    const id = `penalty-${keys[keys.length - 1]}`; // a newer penalty gets a new notification
    if (!dismissed.includes(id)) {
      const dayStr = p => `${FULL_DAYS_EN[p.date.getDay()]} ${p.date.getDate()} ${MONTHS[p.date.getMonth()]}`;
      const one = penVisible[0];
      const text =
        penVisible.length > 1
          ? `${penVisible.length} Penalties Found`
          : one.type === 'weekly'
            ? `Weekly Penalty Found: ${one.rangeStr}`
            : `1 Penalty Found on ${dayStr(one)}`;
      const n = penVisible.length,
        md = d => `${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}`,
        dd = d => `${FULL_DAYS_EN[d.getDay()].slice(0, 3)}, ${md(d)}`;
      const latest = penVisible.reduce((a, p) => (p.key > a.key ? p : a), penVisible[0]);
      const pv =
        one.type === 'weekly' && n === 1
          ? `The week of ${one.rangeStr} came up short.`
          : n === 1
            ? `${dd(one.date)} was short.`
            : n === 2
              ? `${dd(penVisible[0].date)} and ${dd(penVisible[1].date)} were short.`
              : `${n} short days to resolve.`;
      notifs.push({
        id,
        type: 'warn',
        text,
        title: `Resolve ${n} ${n === 1 ? 'Penalty' : 'Penalties'}`,
        pv,
        more: `${pv} Fix your hours or draft an email to your manager.`,
        time: md(latest.date),
        cta: 'Review',
        ctaWeekKey: ''
      });
      _notifPenKeys.set(id, keys);
    }
  }

  // Penalty Reminders (#41): the latest reminder of this cycle waits here
  // until it's dismissed or nothing is left to resolve.
  if (c.penaltyReminders !== false && penVisible.length) {
    const sent = c.payrollNudges || {},
      cyc = _statsPeriod('cycle', nowTz(), _salaryCycleStart(c), _salaryCycleEnd(c), _salaryCycleLen(c));
    const day = Object.keys(sent)
      .sort()
      .reverse()
      .find(k => k >= dateKey(cyc.from) && k <= tk);
    const id = day && `payroll-${day}`;
    if (day && !dismissed.includes(id)) {
      const dd = new Date(day + 'T00:00');
      notifs.push({
        id,
        type: 'warn',
        text: `${sent[day].title}: ${sent[day].body}`,
        title: sent[day].title,
        pv: sent[day].body,
        time: day === tk ? 'Today' : `${MONTHS[dd.getMonth()].slice(0, 3)} ${dd.getDate()}`,
        cta: 'Review',
        ctaWeekKey: ''
      });
    }
  }

  // Backup codes left, after a sign-in with a backup code (#8).
  {
    let n = null;
    try {
      n = localStorage.getItem('wh_backup_left');
    } catch (_) {}
    const bn = n != null ? _bkNotice(+n) : null;
    if (bn && !dismissed.includes(bn.id)) notifs.push(bn);
  }

  // Developer Mode › Sample Penalties: one notification per sample penalty,
  // each opening its own Email Draft. Memory only, like the samples.
  for (const p of _samplePenalties()) {
    const id = `sample-notif-${p.key}`;
    if (_sampleNotifDismissed.has(id) || _discardedPenalties.has(p.key)) continue;
    _notifPenKeys.set(id, [p.key]);
    const text =
      p.type === 'weekly'
        ? `Weekly Penalty Found: ${p.rangeStr} · Sample`
        : `1 Penalty Found on ${FULL_DAYS_EN[p.date.getDay()]} ${p.date.getDate()} ${MONTHS[p.date.getMonth()]} · Sample`;
    notifs.push({
      id,
      type: 'warn',
      text,
      title: 'Resolve 1 Penalty · Sample',
      pv: text.replace(' · Sample', '') + '.',
      time: `${MONTHS[p.date.getMonth()].slice(0, 3)} ${p.date.getDate()}`,
      cta: 'Check',
      ctaWeekKey: 'pen:' + p.key
    });
  }

  if (c.weeklyOn && diff < -300) {
    const id = `surplus-${tk}`;
    if (!dismissed.includes(id)) {
      notifs.push({
        id,
        type: 'ok',
        text: 'You can leave early today.',
        title: 'You Can Leave Early Today',
        pv: `You're ${dur(Math.abs(diff))} ahead this week.`,
        more: `Your week is ahead of target, so today needs ${dur(Math.abs(diff))} less.`,
        time: 'Today',
        surplus: dur(Math.abs(diff))
      });
    }
  }

  if (dow === 4 && c.weeklyOn) {
    const id = `thu-${tk}`;
    if (!dismissed.includes(id)) {
      if (diff <= 0)
        notifs.push({
          id,
          type: 'ok',
          text: "You're on track — you can leave early tomorrow.",
          title: 'Leave Early Tomorrow',
          pv: "You're on track this week.",
          time: 'Today'
        });
      else if (diff > 300)
        notifs.push({
          id,
          type: 'info',
          text: 'Stick it out today! Finish strong so you can leave early tomorrow.',
          title: 'Finish Strong Today',
          pv: 'A full day today means you can leave early tomorrow.',
          time: 'Today'
        });
    }
  }

  return notifs;
}

// ── Notification center (#59, approved 2026-11-15; adapted from uiarc notification-center) ──
// All | Unread, a read state per notification (synced in cfg like dismissals),
// rows that open in place (opening one reads it, like Mail), Clear Read at the
// top, Mark All as Read at the bottom. Touch still swipes a row away.
let _ncView = 'all',
  _ncOpen = null;
function _ncRead() {
  return new Set(cfg().notifRead ?? []);
}
function _ncSetRead(ids, on) {
  const s = _ncRead();
  ids.forEach(id => (on ? s.add(id) : s.delete(id)));
  saveCfg({ ...cfg(), notifRead: pruneDismissed([...s]).slice(-80) });
}
// Rows close their own height on the way out, so the list shrinks with them.
function _ncCollapse(ids, then) {
  const rows = ids.map(id => el('ni-' + id)).filter(Boolean);
  if (!rows.length) return then();
  rows.forEach((r, i) =>
    setTimeout(
      () => {
        r.style.height = r.offsetHeight + 'px';
        void r.offsetHeight;
        r.classList.add('nc-out');
      },
      Math.min(i * 40, 200)
    )
  );
  setTimeout(then, 340 + Math.min(rows.length * 40, 200));
}
function renderNotifs() {
  const notifs = buildNotifs(),
    read = _ncRead();
  const list = el('notifList');
  const un = notifs.filter(n => !read.has(n.id)).length,
    rd = notifs.length - un;
  // The bell's dot means something is unread.
  const hasBadge = un > 0;
  const _setBadge = id => {
    const b = el(id);
    if (!b) return;
    const wasShown = b.classList.contains('badge-show');
    if (hasBadge && !wasShown) {
      b.classList.remove('badge-hide');
      b.classList.add('badge-show');
    } else if (!hasBadge && wasShown) {
      b.classList.remove('badge-show');
      b.classList.add('badge-hide');
      b.addEventListener('animationend', () => b.classList.remove('badge-hide'), { once: true });
    }
  };
  _setBadge('notifBadge');
  _setBadge('mobNotifBadge');
  el('notifBtn').classList.toggle('has-notifs', hasBadge);
  el('mobNotifBtn')?.classList.toggle('has-notifs', hasBadge);
  el('notifBtn').setAttribute('aria-label', `Notifications${un ? `, ${un} unread` : ''}`);

  // Toolbar + footer.
  if (el('ncUnN')) el('ncUnN').textContent = un || '';
  document
    .querySelectorAll('#ncView [data-view]')
    .forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === _ncView)));
  requestAnimationFrame(_ncPill);
  const clr = el('notifClearRead');
  if (clr) {
    clr.classList.toggle('nc-gone', !rd);
    clr.tabIndex = rd ? 0 : -1;
    clr.setAttribute('aria-hidden', String(!rd));
  }
  if (el('ncFoot')) el('ncFoot').hidden = !un;

  const shown = _ncView === 'unread' ? notifs.filter(n => !read.has(n.id)) : notifs;
  if (!shown.length) {
    list.innerHTML =
      _ncView === 'unread' && notifs.length
        ? `<div class="nc-empty"><strong>Nothing unread</strong><p>You've seen every notification.</p><button type="button" class="nc-link" data-nc="all">Show All</button></div>`
        : `<div class="nc-empty"><strong>All clear</strong><p>New notifications will show up here.</p></div>`;
    return;
  }

  const warnSvg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>`;
  const okSvg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></svg>`;
  const infoSvg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>`;
  const check = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;
  const dot = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="1"/></svg>`;
  // Lucide mail-open (mark read) and mail-dot (mark unread) for the swipe actions.
  const mailOpen = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.2 8.4c.5.38.8.97.8 1.6v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V10a2 2 0 0 1 .8-1.6l8-6a2 2 0 0 1 2.4 0l8 6Z"/><path d="m22 10-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 10"/></svg>`;
  const mailDot = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.674 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-4.675"/><path d="m2 7 9 5.701a2 2 0 0 0 2 0l1.084-.686"/><circle cx="19" cy="7" r="3"/></svg>`;
  const x = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>`;

  list.innerHTML = shown
    .map(n => {
      const icon = n.type === 'warn' ? warnSvg : n.type === 'ok' ? okSvg : infoSvg;
      const safeId = _escHtml(n.id || ''),
        isRead = read.has(n.id),
        open = _ncOpen === n.id;
      const title = n.title || n.text,
        pv = n.pv || '',
        more = n.more || pv;
      // #8 swipe actions: right = Read/Unread, left = Dismiss. Both sit under the row, full height.
      return `<div class="nc-sw" id="ni-${safeId}" role="listitem">
          <div class="nc-lay lead" aria-hidden="true"><span class="nc-gl">${isRead ? mailDot + 'Unread' : mailOpen + 'Read'}</span></div>
          <button type="button" class="nc-lay trail" tabindex="-1" aria-label="Dismiss ${_escHtml(title)}"><span class="nc-gl">${x}Dismiss</span></button>
          <div class="notif-item nc-row${isRead ? ' read' : ''}" data-id="${safeId}">
          <div class="notif-icon ${n.type}">${icon}</div>
          <button type="button" class="nc-tog" aria-label="${_escHtml(title)}${isRead ? '' : ', unread'}. Show Dismiss">
            <span class="nc-t"><strong>${_escHtml(title)}</strong><span class="nc-dot" aria-hidden="true"></span></span>
            <span class="nc-pv">${_escHtml(pv)}</span>
          </button>
          <time class="nc-time">${_escHtml(n.time || '')}</time>
        </div></div>`;
    })
    .join('');
}
// All | Unread: one fill glides between the two.
function _ncPill() {
  const on = document.querySelector(`#ncView [data-view="${_ncView}"]`),
    pill = el('ncPill');
  if (!on || !pill || !on.offsetWidth) return;
  pill.style.width = on.offsetWidth + 'px';
  pill.style.transform = `translateX(${on.offsetLeft}px)`;
}
function _ncInit() {
  const list = el('notifList');
  if (!list || list.dataset.ncInit) return;
  list.dataset.ncInit = '1';
  list.setAttribute('role', 'list');
  list.addEventListener('click', e => {
    if (e.target.closest('[data-nc="all"]')) {
      _ncView = 'all';
      renderNotifs();
      return;
    }
    const row = e.target.closest('.nc-row');
    if (!row) return;
    const id = row.dataset.id,
      isRead = _ncRead().has(id);
    const a = e.target.closest('[data-nc]');
    if (a?.dataset.nc === 'read') {
      if (!isRead && _ncView === 'unread') {
        _ncOpen = null;
        _ncSetRead([id], true);
        _ncCollapse([id], renderNotifs);
        return;
      }
      _ncSetRead([id], !isRead);
      renderNotifs();
      return;
    }
    if (a?.dataset.nc === 'dismiss') {
      if (_ncOpen === id) _ncOpen = null;
      _ncCollapse([id], () => {
        addDismissed(id);
        renderNotifs();
      });
      return;
    }
    if (e.target.closest('.nc-pri')) {
      if (!isRead) _ncSetRead([id], true);
      return;
    } // the CTA's own handler opens it
    if (e.target.closest('.nc-tog')) {
      // A tap no longer expands the row: it slides it left a little to show Dismiss.
      const sw = row.closest('.nc-sw');
      if (!sw) return;
      if (_ncSwOpen && _ncSwOpen !== sw) _ncSwClose(_ncSwOpen);
      _ncSwSet(sw, -_NC_ACT, true);
      _ncSwOpen = sw;
      const lay = sw.querySelector('.nc-lay.trail');
      if (lay) {
        lay.tabIndex = 0;
        if (e.detail === 0) setTimeout(() => lay.focus({ preventScroll: true }), 60);
      } // keyboard: Enter, then Enter again dismisses
    }
  });
  el('ncView')?.addEventListener('click', e => {
    const b = e.target.closest('[data-view]');
    if (!b || b.dataset.view === _ncView) return;
    _ncView = b.dataset.view;
    _ncOpen = null;
    renderNotifs();
  });
  el('notifMarkAll')?.addEventListener('click', () => {
    const read = _ncRead(),
      ids = buildNotifs()
        .map(n => n.id)
        .filter(id => !read.has(id));
    _ncOpen = null;
    _ncSetRead(ids, true);
    if (_ncView === 'unread') _ncCollapse(ids, renderNotifs);
    else renderNotifs();
  });
  el('notifClearRead')?.addEventListener('click', () => {
    const read = _ncRead(),
      ids = buildNotifs()
        .map(n => n.id)
        .filter(id => read.has(id));
    if (!ids.length) return;
    _ncOpen = null;
    _ncCollapse(ids, () => {
      ids.forEach(addDismissed);
      renderNotifs();
    });
  });
}

// #8 Swipe actions (uiarc swipe-actions): drag a row with a finger or the mouse.
// Right = Mark as Read / Unread (the row springs back). Left = Dismiss: a short swipe
// leaves the Dismiss button showing, past half the row or a flick dismisses it.
// One row open at a time; tap elsewhere or Esc puts it away. The same actions are in
// each opened row, so keyboards never need the gesture.
let _notifSwipe = null,
  _ncSwOpen = null,
  _ncSwJustDragged = false;
const _NC_ACT = 76,
  _NC_SLOP = 8;
const _ncRubber = (o, d) => (1 - 1 / ((o * 0.55) / d + 1)) * d;
function _ncSwSet(sw, x, anim) {
  const row = sw?.querySelector('.nc-row');
  if (!row) return;
  row.style.transition = anim ? 'transform .42s cubic-bezier(.16,1,.3,1), background .12s' : 'background .12s';
  row.style.transform = x ? `translateX(${x}px)` : '';
  sw._x = x;
  sw.classList.toggle('sw-lead', x > 0);
  sw.classList.toggle('sw-trail', x < 0);
}
function _ncSwClose(sw) {
  if (!sw) return;
  _ncSwSet(sw, 0, true);
  sw.classList.remove('sw-commit');
  const lay = sw.querySelector('.nc-lay.trail');
  if (lay) lay.tabIndex = -1;
  if (_ncSwOpen === sw) _ncSwOpen = null;
}
function _ncSwDismiss(sw) {
  const id = sw.querySelector('.nc-row')?.dataset.id;
  if (!id || sw.dataset.dismissing) return;
  sw.dataset.dismissing = '1';
  const row = sw.querySelector('.nc-row');
  row.style.transition = 'transform .26s cubic-bezier(.4,0,1,1)';
  row.style.transform = 'translateX(-110%)';
  if (_ncOpen === id) _ncOpen = null;
  setTimeout(
    () =>
      _ncCollapse([id], () => {
        addDismissed(id);
        renderNotifs();
      }),
    200
  );
}
function _ncSwRead(sw) {
  const id = sw.querySelector('.nc-row')?.dataset.id;
  if (!id) return;
  const isRead = _ncRead().has(id);
  _ncSwClose(sw);
  setTimeout(() => {
    if (!isRead && _ncView === 'unread') {
      _ncSetRead([id], true);
      _ncCollapse([id], renderNotifs);
      return;
    }
    _ncSetRead([id], !isRead);
    renderNotifs();
  }, 260);
}
function _initNotifSwipe() {
  const list = el('notifList');
  if (!list || list.dataset.swipeInit) return;
  list.dataset.swipeInit = '1'; // delegated once, survives list re-renders

  list.addEventListener('pointerdown', e => {
    const sw = e.target.closest('.nc-sw');
    if (!sw || sw.dataset.dismissing || e.button > 0) return;
    if (e.target.closest('.nc-lay.trail') && _ncSwOpen === sw) return; // tap on the revealed Dismiss
    if (e.target.closest('.nc-acts, .nc-pri')) return; // buttons inside an opened row
    if (_ncSwOpen && _ncSwOpen !== sw) _ncSwClose(_ncSwOpen);
    _notifSwipe = {
      sw,
      id: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      o: sw._x || 0,
      axis: null,
      w: sw.offsetWidth || 320,
      s: [[e.timeStamp, e.clientX]]
    };
  });
  list.addEventListener('pointermove', e => {
    const d = _notifSwipe;
    if (!d || e.pointerId !== d.id) return;
    const dx = e.clientX - d.x0,
      dy = e.clientY - d.y0;
    if (!d.axis) {
      if (Math.abs(dx) < _NC_SLOP && Math.abs(dy) < _NC_SLOP) return;
      if (Math.abs(dy) >= Math.abs(dx)) {
        _notifSwipe = null;
        return;
      } // let the list scroll
      d.axis = 'x';
      d.sw.classList.add('swiping');
      try {
        d.sw.setPointerCapture(e.pointerId);
      } catch (_) {}
    }
    let x = d.o + dx;
    if (x > _NC_ACT) x = _NC_ACT + _ncRubber(x - _NC_ACT, d.w);
    if (x < -d.w * 0.5) x = -d.w * 0.5 - _ncRubber(-x - d.w * 0.5, d.w);
    d.sw.classList.toggle('sw-commit', x < -d.w * 0.5 || x >= _NC_ACT * 0.6);
    _ncSwSet(d.sw, x, false);
    d.s.push([e.timeStamp, e.clientX]);
    if (d.s.length > 5) d.s.shift();
    e.preventDefault();
  });
  const end = e => {
    const d = _notifSwipe;
    if (!d || e.pointerId !== d.id) return;
    _notifSwipe = null;
    if (d.axis !== 'x') return;
    d.sw.classList.remove('swiping', 'sw-commit');
    _ncSwJustDragged = true;
    setTimeout(() => {
      _ncSwJustDragged = false;
    }, 0);
    const s = d.s,
      v = s.length > 1 ? ((s[s.length - 1][1] - s[0][1]) / Math.max(1, s[s.length - 1][0] - s[0][0])) * 1000 : 0;
    const x = d.sw._x || 0,
      proj = x + v * 0.1;
    if (proj <= -d.w * 0.5 || (v < -900 && x < 0)) {
      _ncSwDismiss(d.sw);
      return;
    }
    if (x >= _NC_ACT * 0.6 || (v > 900 && x > 0)) {
      _ncSwRead(d.sw);
      return;
    }
    if (proj < -_NC_ACT * 0.5) {
      _ncSwSet(d.sw, -_NC_ACT, true);
      _ncSwOpen = d.sw;
      return;
    }
    _ncSwClose(d.sw);
  };
  list.addEventListener('pointerup', end);
  list.addEventListener('pointercancel', end);
  // A drag never also opens the row; a tap on the revealed Dismiss dismisses.
  list.addEventListener(
    'click',
    e => {
      if (_ncSwJustDragged) {
        e.stopPropagation();
        e.preventDefault();
        return;
      }
      const lay = e.target.closest('.nc-lay.trail');
      if (lay) {
        e.stopPropagation();
        _ncSwDismiss(lay.closest('.nc-sw'));
        return;
      }
      if (_ncSwOpen && _ncSwOpen.contains(e.target)) {
        e.stopPropagation();
        _ncSwClose(_ncSwOpen);
      }
    },
    true
  );
  document.addEventListener(
    'pointerdown',
    e => {
      if (_ncSwOpen && !_ncSwOpen.contains(e.target)) _ncSwClose(_ncSwOpen);
    },
    true
  );
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && _ncSwOpen) _ncSwClose(_ncSwOpen);
  });
}

// Penalty notification tapped: open the email draft when the week has one
// penalty, otherwise bring Your Penalties into view to pick one. The
// notification stays until it's swiped away.
function handleNotifCta(id, weekKey) {
  closeNotifPanel();
  if (weekKey === 'mfa:low') {
    switchTab('settings');
    openMfaLow();
    return;
  } // Home notice: backup codes left
  switchTab('analytics'); // one-page layout: Home, with Penalties freshly rendered
  // A sample notification names its penalty directly.
  if (weekKey.startsWith('pen:')) {
    _acOpenDispute(weekKey.slice(4));
    return;
  }
  // Several penalties: take them to the Penalty card.
  if (!weekKey) {
    el('penaltiesList')?.closest('.analytics-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  const end = new Date(weekKey + 'T00:00');
  end.setDate(end.getDate() + 6);
  const endKey = dateKey(end);
  const hits = _penaltyData.filter(
    p =>
      !_discardedPenalties.has(p.key) && (p.type === 'weekly' ? p.key === weekKey : p.key >= weekKey && p.key <= endKey)
  );
  if (hits.length === 1) {
    _acOpenDispute(hits[0].key);
    return;
  }
  el('penaltiesList')?.closest('.analytics-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function toggleNotifPanel() {
  notifOpen = !notifOpen;
  el('notifPanel').className = 'notif-panel ' + (notifOpen ? 'open' : 'hidden');
  el('notifBtn').classList.toggle('notif-active', notifOpen);
  el('notifScrim')?.classList.toggle('open', notifOpen);
  if (notifOpen) {
    renderNotifs();
    _initNotifSwipe();
  }
}

// Outside click (the scrim) and Escape both dismiss the panel.
function closeNotifPanel() {
  if (!notifOpen) return;
  notifOpen = false;
  el('notifPanel').className = 'notif-panel hidden';
  el('notifBtn').classList.remove('notif-active');
  el('notifScrim')?.classList.remove('open');
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeNotifPanel();
});
el('notifCloseBtn')?.addEventListener('click', closeNotifPanel);
_ncInit();

// ── TARGET HTML ────────────────────────────────────
// Derive a human-readable login time from a stored day log (works even when
// loginDate is null — e.g. after session ends and loginDate is cleared).
function _loginDisplayFromLog(log) {
  if (!log) return '—';
  if (log.loginDisplay) return log.loginDisplay; // already formatted
  if (!log.loginTime) return '—'; // no data
  const p = log.loginTime.split(':').map(Number); // "H:M:S" → [H, M, S]
  const d = new Date();
  d.setHours(p[0] || 0, p[1] || 0, p[2] || 0, 0);
  return short(d);
}

// The exit-side mirror of _loginDisplayFromLog. Days synced before the exit
// time was stored properly can arrive with no checkoutDisplay at all. Rather
// than render a bare dash, fall back to the stored checkoutTime, and failing
// that to login + hoursWorked, which is what the server row was derived from
// anyway. Login already had this fallback; exit never did, which is why a day
// could show its start but not its end.
// Seconds only when you typed them into Update Entry yourself (log.withSecs);
// otherwise hh:mm, like everywhere else (user, 2026-11-20).
function _logHms(log, which) {
  if (!log) return '';
  const fmt = log.withSecs ? clockHms : short;
  const at = hms => {
    const p = String(hms).split(':').map(Number);
    const d = new Date();
    d.setHours(p[0] || 0, p[1] || 0, p[2] || 0, 0);
    return d;
  };
  if (which === 'start') return log.loginTime ? fmt(at(log.loginTime)) : log.loginDisplay || '';
  if (log.checkoutTime) return fmt(at(log.checkoutTime));
  if (log.loginTime && log.hoursWorked)
    return fmt(new Date(at(log.loginTime).getTime() + Math.round(log.hoursWorked * 3600) * 1000));
  return log.checkoutDisplay || '';
}
function _checkoutDisplayFromLog(log) {
  if (!log) return '—';
  if (log.checkoutDisplay) return log.checkoutDisplay;
  const atToday = hms => {
    const p = String(hms).split(':').map(Number);
    const d = new Date();
    d.setHours(p[0] || 0, p[1] || 0, p[2] || 0, 0);
    return d;
  };
  if (log.checkoutTime) return short(atToday(log.checkoutTime));
  if (log.loginTime && log.hoursWorked) {
    return short(new Date(atToday(log.loginTime).getTime() + Math.round(log.hoursWorked * 3600000)));
  }
  return '—';
}

// ── TIME PICKER HELPER ────────────────────────────
function openTimePicker(pickerId, textId) {
  const picker = el(pickerId),
    txtEl = el(textId);
  if (!picker) return;
  // Pre-fill picker from text field
  const parsed = parse(txtEl.value.trim());
  if (parsed) {
    picker.value = `${p2(parsed.getHours())}:${p2(parsed.getMinutes())}`;
  }
  picker.style.pointerEvents = 'all';
  picker.showPicker ? picker.showPicker() : picker.click();
  picker.oninput = picker.onchange = () => {
    if (!picker.value) return;
    const [hh, mm] = picker.value.split(':').map(Number);
    const d = new Date();
    d.setHours(hh, mm, 0, 0);
    txtEl.value = short(d);
    picker.style.pointerEvents = 'none';
    // Fire change event so settings auto-save if needed
    txtEl.dispatchEvent(new Event('change', { bubbles: true }));
  };
}

// ── WHEEL TIME PICKER ────────────────────────────────
let _tpTargetId = null,
  _tpCallback = null,
  _tpClearFn = null;
let _tpDurationMode = false; // true when picker is collecting a duration (h + m), not a clock time
let _tpTabMode = false; // true when picker has Login/Logout tabs
let _tpActiveTab = 'login'; // 'login' | 'logout'
let _tpLoginState = { h: 11, m: 0, ap: 0 };
let _tpLogoutState = { h: 11, m: 0, ap: 1 };
let _tpHIdx = 11,
  _tpMIdx = 0,
  _tpApIdx = 0;
let _tp24Active = false; // true when the open picker is a 24h clock-time picker
const TP_HOURS = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'];
const TP_HOURS24 = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0')); // '00'..'23'
const TP_MINS = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));
const TP_AMPM = ['AM', 'PM'];
const TP_ITEM_H = 34; // must match .tp-wheel-item height in CSS

// Hours array for the current picker — 00–23 in active 24h clock mode, else 01–12
function _tpHoursArr() {
  return _tp24Active ? TP_HOURS24 : TP_HOURS;
}
function _tpUse24() {
  return cfg().use24h === true;
}

function _tpWheelItems(wheelId) {
  return wheelId === 'tpWheelH' ? _tpHoursArr() : wheelId === 'tpWheelM' ? TP_MINS : TP_AMPM;
}

function _tpPopulateWheel(id, items, selectedIdx) {
  const wheel = el(id);
  if (!wheel) return;
  wheel.innerHTML = items
    .map((it, i) => `<div class="tp-wheel-item${i === selectedIdx ? ' active' : ''}" data-idx="${i}">${it}</div>`)
    .join('');
  // Center the selected item once the modal is laid out
  requestAnimationFrame(() => {
    wheel.scrollTop = selectedIdx * TP_ITEM_H;
  });
}

// ── Week picker ──────────────────────────────────────────────────────────
let _wpYear = 0,
  _wpMonth = 0,
  _wpContext = null; // null = overview, 'analytics' = dashboard

// Calendar popover: anchored under its trigger and kept on screen with
// Floating UI's flip and shift, so a trigger near the edge of a phone
// can't push it off. Shared by every place that opens the calendar.
function _wpPlace(btn) {
  const overlay = el('wpPickerOverlay'),
    F = window.FloatingUIDOM;
  if (!btn) return;
  if (!F) {
    const r = btn.getBoundingClientRect();
    overlay.style.top = r.bottom + 6 + 'px';
    overlay.style.left = Math.max(8, Math.min(r.left, innerWidth - overlay.offsetWidth - 8)) + 'px';
    return;
  }
  F.computePosition(btn, overlay, {
    placement: 'bottom-start',
    strategy: 'fixed',
    middleware: [F.offset(6), F.flip({ padding: 8 }), F.shift({ padding: 8 })]
  }).then(p => {
    overlay.style.left = p.x + 'px';
    overlay.style.top = p.y + 'px';
  });
}
function _wpOutsideClick(e) {
  const overlay = el('wpPickerOverlay');
  const isTrigger =
    el('thisWeekLabel')?.contains(e.target) ||
    el('wkNavLabelBtn')?.contains(e.target) ||
    el('devDatePickerBtn')?.contains(e.target);
  if (overlay && !overlay.contains(e.target) && !isTrigger) {
    closeWeekPicker();
  } else if (overlay && overlay.classList.contains('open')) {
    // Re-register for next click outside
    setTimeout(() => {
      document.addEventListener('click', _wpOutsideClick, { once: true, capture: true });
    }, 0);
  }
}
function closeWeekPicker() {
  el('wpPickerOverlay').classList.remove('open');
  el('thisWeekLabel')?.classList.remove('picker-open');
  el('wkNavLabelBtn')?.classList.remove('picker-open');
  el('devDatePickerBtn')?.classList.remove('picker-open');
  _wpContext = null;
}

function _wpPrevMonth() {
  _wpMonth--;
  if (_wpMonth < 0) {
    _wpMonth = 11;
    _wpYear--;
  }
  _wpRenderCal();
}
function _wpNextMonth() {
  _wpMonth++;
  if (_wpMonth > 11) {
    _wpMonth = 0;
    _wpYear++;
  }
  _wpRenderCal();
}

function _wpRenderCal() {
  el('wpPickerMonth').textContent = `${MONTHS[_wpMonth]} ${_wpYear}`;
  const _jtBtn = el('wpJumpTodayBtn');
  if (_jtBtn)
    _jtBtn.disabled =
      _wpContext === 'devDate'
        ? !_devDateOverride
        : _wpContext === 'analytics'
          ? // The week card is browsing by week, so "Today" is only pointless on the current week
            // (it used to read the day selector's selection and stay disabled in past weeks).
            analyticsWeekOffset === 0
          : !selectedDayKey ||
            selectedDayKey === '__wknd__' ||
            (selectedDayKey === todayKey() && daySelectorWeekOffset === 0);
  const grid = el('wpPickerGrid');
  if (!grid) return;
  grid.innerHTML = '';

  const today = todayKey();
  // Monday of currently selected week
  const selMonKey =
    _wpContext === 'analytics' ? week(analyticsWeekOffset)[0]?.key : week(daySelectorWeekOffset)[0]?.key;

  // Find the Monday on or before the 1st of the month
  const firstOfMonth = new Date(_wpYear, _wpMonth, 1);
  const dow = firstOfMonth.getDay(); // 0=Sun
  const startMon = new Date(firstOfMonth);
  startMon.setDate(1 - ((dow + 6) % 7));

  for (let w = 0; w < 6; w++) {
    const monDate = new Date(startMon);
    monDate.setDate(startMon.getDate() + w * 7);

    // Skip rows entirely outside the month (check full Mon–Sun span)
    const sunDate = new Date(monDate);
    sunDate.setDate(monDate.getDate() + 6);
    if (w > 0 && monDate.getMonth() !== _wpMonth && sunDate.getMonth() !== _wpMonth) break;

    const row = document.createElement('div');
    row.className = 'wp-picker-week';

    for (let d = 0; d < 7; d++) {
      const cellDate = new Date(monDate);
      cellDate.setDate(monDate.getDate() + d);
      const cellKey = `${cellDate.getFullYear()}-${p2(cellDate.getMonth() + 1)}-${p2(cellDate.getDate())}`;
      const inMonth = cellDate.getMonth() === _wpMonth;
      const isSel =
        _wpContext === 'devDate'
          ? cellKey === (_devDateOverride || todayKey())
          : cellKey === (selectedDayKey || todayKey());
      const log = dayLog(cellKey);
      const isOffDay = isWeekendKey(cellKey) || log?.override === 'holiday' || log?.override === 'leave';

      const cell = document.createElement('div');
      cell.className =
        'wp-picker-day' + (inMonth ? '' : ' wp-out') + (isOffDay ? ' wp-wknd' : '') + (isSel ? ' wp-sel' : '');
      cell.textContent = cellDate.getDate();
      cell.onclick = e => {
        e.stopPropagation();
        _wpSelectDay(cellKey);
      };
      row.appendChild(cell);
    }
    grid.appendChild(row);
  }
}

function _wpJumpToday() {
  clearDevDateOverride();
  closeWeekPicker();
}

function _wpSelectDay(dayKey) {
  if (!dayKey) return;
  if (_wpContext === 'devDate') {
    setDevDateOverride(dayKey);
    closeWeekPicker();
    return;
  }
}
// ─────────────────────────────────────────────────────────────────────────

// ── Segmented time input logic ────────────────────────────────────────────
let _tpSegSyncing = false;

function _tpSegClear() {
  const input = el('tpFreeInput'),
    inp = el('tc-r7m2');
  if (_loginTf) _loginTf.reset();
  else if (input) input.value = '';
  if (inp) inp.value = '';
}
function _tpSegInit() {
  const input = el('tpFreeInput'),
    hidden = el('tc-r7m2');
  if (!input) return;

  // Same smart field as the "Already working?" sheet (digits only, AM/PM from the
  // time now); it keeps #tc-r7m2 in step with an exact time for calculate().
  _loginTf = _timeInput(input, el('tpAp'), { onUpdate: _loginTfSync, onEnter: () => calculate() });

  // Wheel picker result → fill the field (AM/PM already resolved by the picker)
  if (hidden) {
    hidden.addEventListener('change', () => {
      if (!hidden.value) return;
      const p = parse(hidden.value.trim());
      if (p) _loginTf.fill(p.getHours() * 60 + p.getMinutes());
    });
  }
}
// ─────────────────────────────────────────────────────────────────────────

function _tpStoreIdx(wheelId, idx) {
  if (wheelId === 'tpWheelH') _tpHIdx = idx;
  else if (wheelId === 'tpWheelM') _tpMIdx = idx;
  else if (wheelId === 'tpWheelAp') _tpApIdx = idx;
  _tpLive();
}

// As the wheels turn: Set names the exact time, and one line says what it
// means: the leave time for a start, today's hours for an end.
function _tpLive() {
  const set = el('tpSetBtn'),
    live = el('tpLive');
  if (!set || !live) return;
  if (_tpDurationMode) {
    set.textContent = 'Set';
    live.textContent = '';
    return;
  }
  const toDate = (h, m, ap) => {
    const d = new Date();
    d.setHours(_tp24Active ? h : ((h + 1) % 12) + (ap ? 12 : 0), m, 0, 0);
    return d;
  };
  const d = toDate(_tpHIdx, _tpMIdx, _tpApIdx);
  set.textContent = 'Set ' + short(d);
  const startPick = _tpTabMode ? _tpActiveTab === 'login' : _tpTargetId === 'tc-r7m2';
  const future = startPick ? _futureStartMsg(d) : null;
  set.disabled = !!future;
  if (future) {
    live.textContent = future;
  } else if (startPick) {
    const eff = effSecs();
    live.innerHTML = eff > 0 ? `You can leave at <b>${short(new Date(d.getTime() + eff * 1000))}</b>` : '';
  } else if (_tpTabMode && _tpActiveTab === 'logout') {
    const s = toDate(_tpLoginState.h, _tpLoginState.m, _tpLoginState.ap);
    let secs = Math.floor((d - s) / 1000);
    if (secs < 0) secs += 86400;
    live.innerHTML = `That makes today <b>${durWorked(secs)}</b>`;
  } else live.textContent = '';
}

// Reliable wheel scroller. Mouse/trackpad: intercept the wheel and move
// exactly ONE item per notch (native wheel delta is ~100px ≈ 3 items, which
// is what caused the "scrolls 3 at a time" jump). Touch/drag: let native CSS
// scroll-snap stop on each item, then read the nearest index once it settles.
function _tpInitWheels() {
  ['tpWheelH', 'tpWheelM', 'tpWheelAp'].forEach(wheelId => {
    const wheel = el(wheelId);
    if (!wheel) return;
    let _settleTimer,
      _targetIdx = 0,
      _lastWheel = 0,
      _cooldown = false;

    const itemCount = () => _tpWheelItems(wheelId).length;
    const clampIdx = i => Math.max(0, Math.min(itemCount() - 1, i));
    const nearestIdx = () => clampIdx(Math.round(wheel.scrollTop / TP_ITEM_H));
    const highlight = idx => {
      wheel
        .querySelectorAll('.tp-wheel-item')
        .forEach(item => item.classList.toggle('active', +item.dataset.idx === idx));
    };
    const apply = (idx, smooth) => {
      idx = clampIdx(idx);
      _targetIdx = idx;
      highlight(idx);
      wheel.scrollTo({ top: idx * TP_ITEM_H, behavior: smooth ? 'smooth' : 'auto' });
      _tpStoreIdx(wheelId, idx);
    };

    // Mouse / trackpad — one item per notch, with a short cooldown so a fast
    // trackpad flick steps at a controlled pace instead of flying past values.
    wheel.addEventListener(
      'wheel',
      e => {
        e.preventDefault();
        if (_cooldown) return;
        const now = Date.now();
        // Resync to actual position when starting a fresh gesture (e.g. after a
        // tap-scroll or re-opening the picker repositioned the wheel).
        if (now - _lastWheel > 200) _targetIdx = nearestIdx();
        _lastWheel = now;
        apply(_targetIdx + (e.deltaY > 0 ? 1 : -1), true);
        _cooldown = true;
        setTimeout(() => {
          _cooldown = false;
        }, 60);
      },
      { passive: false }
    );

    // Touch / native scroll — snap handles stepping; read & store on settle.
    wheel.addEventListener(
      'scroll',
      () => {
        highlight(nearestIdx());
        clearTimeout(_settleTimer);
        _settleTimer = setTimeout(() => {
          const idx = nearestIdx();
          _targetIdx = idx;
          highlight(idx);
          if (Math.abs(wheel.scrollTop - idx * TP_ITEM_H) > 1) {
            wheel.scrollTo({ top: idx * TP_ITEM_H, behavior: 'smooth' });
          }
          _tpStoreIdx(wheelId, idx);
        }, 90);
      },
      { passive: true }
    );

    // Tap a value to select it directly
    wheel.addEventListener('click', e => {
      const item = e.target.closest('.tp-wheel-item');
      if (!item) return;
      apply(+item.dataset.idx, true);
    });
  });
}

function openTpModal(targetInputId, event, title, onConfirm, onClear) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  _tpTargetId = targetInputId;
  _tpCallback = onConfirm || null;
  _tpClearFn = onClear || null;
  const cancelBtn = el('tpCancelBtn');
  if (cancelBtn) cancelBtn.textContent = onClear ? 'Clear' : 'Cancel';
  const modal = el('tpModal');
  if (!modal) return;

  const titleEl = el('tpModalTitle');
  if (titleEl) titleEl.textContent = title || 'Set Time';

  // 24h clock mode → 00–23 hours, AM/PM wheel hidden
  _tp24Active = _tpUse24();
  modal.classList.toggle('tp-24h', _tp24Active);

  // Pre-fill from current field value. The login field is empty while a
  // session runs (it only shows "Update Login Time"), so start the wheels on
  // today's actual start rather than 12:00 AM.
  const inp = el(targetInputId);
  if (inp) {
    const typed = (inp.value || '').trim();
    const parsed = parse(typed || (targetInputId === 'tc-r7m2' && loginDate ? _dayStartDisplay() : ''));
    if (parsed) {
      const h = parsed.getHours(),
        m = parsed.getMinutes();
      if (_tp24Active) {
        _tpHIdx = h;
        _tpApIdx = 0;
      } else {
        _tpApIdx = h >= 12 ? 1 : 0;
        _tpHIdx = (h % 12 || 12) - 1;
      }
      _tpMIdx = m;
    } else {
      _tpHIdx = _tp24Active ? 9 : 11;
      _tpMIdx = 0;
      _tpApIdx = 0;
    }
  }

  // Position
  const _isLoginInput = targetInputId === 'tc-r7m2';
  const refEl = _isLoginInput
    ? el('shiftInputRow') || event?.target?.closest('button,.rc-io-box,[data-tpid]') || event?.target
    : event?.target?.closest('button,.rc-io-box,[data-tpid]') || event?.target || el(targetInputId);
  const refRect = refEl?.getBoundingClientRect();
  if (refRect) {
    // Measure the real picker (open but hidden) so it can never run off the screen.
    modal.style.visibility = 'hidden';
    modal.classList.add('open');
    const _box = modal.getBoundingClientRect();
    modal.classList.remove('open');
    modal.style.visibility = '';
    const GAP = 12,
      mW = Math.max(216, Math.ceil(_box.width)),
      mH = Math.max(200, Math.ceil(_box.height)),
      pad = 8;
    // Login input: prefer above; everything else: prefer below
    let top = _isLoginInput ? refRect.top - mH - GAP : refRect.bottom + GAP;
    // Login field: a dropdown from the field's own left edge, not centred on
    // the whole row (which put it in the middle of the card).
    // Near the right edge (the Update Entry panel), line the picker's right edge up with the button.
    let left = _isLoginInput ? refRect.left : refRect.left + refRect.width / 2 - mW / 2;
    if (!_isLoginInput && left + mW > window.innerWidth - pad) left = refRect.right - mW;
    if (top < pad) top = refRect.bottom + GAP; // fallback below if above clips
    if (top + mH > window.innerHeight - pad) top = Math.max(pad, refRect.top - mH - GAP);
    if (left + mW > window.innerWidth - pad) left = window.innerWidth - mW - pad;
    if (left < pad) left = pad;
    modal.style.top = top + 'px';
    modal.style.left = left + 'px';
  }
  modal.classList.add('open');

  // Populate wheels after modal is visible
  _tpPopulateWheel('tpWheelH', _tpHoursArr(), _tpHIdx);
  _tpPopulateWheel('tpWheelM', TP_MINS, _tpMIdx);
  _tpPopulateWheel('tpWheelAp', TP_AMPM, _tpApIdx);
  _tpLive();

  setTimeout(() => document.addEventListener('mousedown', _tpOutsideClick), 10);
}

// Switches between Login and Logout tabs in tab-mode picker
function _tpSwitchTab(tab) {
  if (!_tpTabMode || _tpActiveTab === tab) return;
  // Save current tab's wheel state
  if (_tpActiveTab === 'login') {
    _tpLoginState = { h: _tpHIdx, m: _tpMIdx, ap: _tpApIdx };
  } else {
    _tpLogoutState = { h: _tpHIdx, m: _tpMIdx, ap: _tpApIdx };
  }
  _tpActiveTab = tab;
  // Load the other tab's state
  const st = tab === 'login' ? _tpLoginState : _tpLogoutState;
  _tpHIdx = st.h;
  _tpMIdx = st.m;
  _tpApIdx = st.ap;
  // Update tab buttons + title
  el('tpTabLogin')?.classList.toggle('active', tab === 'login');
  el('tpTabLogout')?.classList.toggle('active', tab === 'logout');
  const titleEl = el('tpModalTitle');
  if (titleEl) titleEl.textContent = tab === 'login' ? 'Started at' : 'Left at';
  // Re-populate wheels
  _tpPopulateWheel('tpWheelH', _tpHoursArr(), _tpHIdx);
  _tpPopulateWheel('tpWheelM', TP_MINS, _tpMIdx);
  _tpPopulateWheel('tpWheelAp', TP_AMPM, _tpApIdx);
  _tpLive();
}

// ── Day type menu (#61, approved 2026-11-19) ──
// The button in the Today card's header shows today's type; it opens a menu:
// Full Day · Half Day (halves today's target at once) · Leave Office · Holiday
// (both ask for a note inside the card first). A day off can't be set once
// today has hours: end or clear them first.
const _TD_PLAN_LABELS = { fullday: 'Full Day', halfday: 'Half Day', leave: 'Leave Office', holiday: 'Holiday' };
function _tdCurrentPlan() {
  const ov = dayLog(todayKey())?.override;
  return ov === 'halfday' || ov === 'leave' || ov === 'holiday' ? ov : 'fullday';
}
// Today already has hours: a running or paused session, or hours saved for today.
function _tdHasHours() {
  const l = dayLog(todayKey()) || {};
  return (
    !!loginDate || _sessionAccSecs > 0 || (l.hoursWorked > 0 && l.override !== 'leave' && l.override !== 'holiday')
  );
}
// What each menu item says under its name, or why it's off. Pure, for tests.
function _tdItemState(type, current, hasHours) {
  const off = (type === 'leave' || type === 'holiday') && type !== current && hasHours;
  const sub = off
    ? "End or clear today's hours first"
    : type === 'halfday'
      ? "Halves today's target"
      : type === 'leave' || type === 'holiday'
        ? 'Asks for a note first'
        : '';
  return { off, sub };
}
// The button follows today's type: its icon, colour and name.
function _tdSyncPlan() {
  const plan = _tdCurrentPlan(),
    btn = el('rcInfoBtn');
  if (!btn || btn.dataset.plan === plan) return;
  const t = DAY_TYPES[plan];
  btn.dataset.plan = plan;
  btn.style.setProperty('--dt', t.tone ? `var(--${t.tone})` : 'var(--muted-fg)');
  el('rcDayTypeIcon').innerHTML = wkSvg(t.icon);
  el('rcDayTypeLabel').textContent = _TD_PLAN_LABELS[plan];
  btn.setAttribute('aria-label', 'Today is a ' + _TD_PLAN_LABELS[plan] + '. Change');
}
function _tdMenuOpen() {
  return el('dtMenu')?.classList.contains('open');
}
function _tdCloseMenu(focusBtn) {
  el('dtMenu')?.classList.remove('open');
  el('rcInfoBtn')?.setAttribute('aria-expanded', 'false');
  if (focusBtn) el('rcInfoBtn')?.focus();
}
function _tdToggle(event) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  if (_tdMenuOpen()) {
    _tdCloseMenu();
    return;
  }
  const cur = _tdCurrentPlan(),
    has = _tdHasHours(),
    menu = el('dtMenu');
  menu.innerHTML = Object.keys(_TD_PLAN_LABELS)
    .map(k => {
      const s = _tdItemState(k, cur, has),
        t = DAY_TYPES[k];
      return (
        `<button type="button" class="ac-mi dt-mi" role="menuitemradio" aria-checked="${k === cur}" data-plan="${k}"${s.off ? ` disabled aria-disabled="true" title="${s.sub}"` : ''} style="--dt:${t.tone ? `var(--${t.tone})` : 'var(--muted-fg)'}">` +
        `<i class="dt-mi-ic">${wkSvg(t.icon)}</i><span><b>${_TD_PLAN_LABELS[k]}</b></span><i class="dt-mi-ck">${wkSvg('check')}</i></button>`
      );
    })
    .join('');
  menu.classList.add('open');
  el('rcInfoBtn').setAttribute('aria-expanded', 'true');
  menu.querySelector('.ac-mi:not([disabled])')?.focus();
}
// Today's log as a Full Day or a Half Day (effSecs works the target out from the type).
// The plan made ahead goes too: left behind, it turned the day back at the next launch.
function _withDayType(log, type) {
  const { override: _o, autoHalf: _a, todayTargetH: _t, futurePlan: _p, futureReason, ...u } = log || {};
  if (type === 'halfday') u.override = 'halfday';
  if (futureReason && !u.note) u.note = futureReason;
  u.lastUpdated = new Date().toISOString();
  return u;
}
// A plan made ahead for today becomes today's type, once. Hours that were filled in
// before the day began (Plan Your Week used to credit a half day early) aren't real.
function _promotePlan() {
  const tk = todayKey(),
    l = dayLog(tk);
  if (!l) return l;
  const planned = SbSync._OVERRIDES.has(l.futurePlan);
  const early =
    !l.loginTime && l.hoursWorked > 0 && !!l.lastUpdated && dateKey(new Date(l.lastUpdated)) < tk && !_devDateOverride;
  if (!planned && !early) return l;
  const u = { ...l };
  if (planned) {
    if (!u.override) {
      u.override = u.futurePlan;
      if (u.futureReason && !u.note) u.note = u.futureReason;
    }
    delete u.futurePlan;
    delete u.futureReason;
  }
  if (early) u.hoursWorked = 0;
  saveDayLog(tk, u);
  return u;
}
// Full Day / Half Day apply at once. Leaving a day off for Full Day / Half Day clears it too.
function _tdApply(type) {
  const tk = todayKey();
  saveDayLogAndSync(tk, _withDayType(dayLog(tk), type));
  if (loginDate) scheduleNotifications(loginDate.toISOString()); // alerts follow the new target
  _tdSyncPlan();
  selectDay(tk);
  showToast(
    type === 'halfday' ? `Half Day. Today's target is ${durWorked(cfg().dailyH * 1800)}.` : 'Full Day',
    'success'
  );
}
(function _tdMenuInit() {
  const menu = el('dtMenu');
  if (!menu) return;
  menu.addEventListener('click', e => {
    const b = e.target.closest('.dt-mi');
    if (!b || b.disabled) return;
    const k = b.dataset.plan;
    _tdCloseMenu(e.detail === 0); // focus back only for keyboard picks
    if (k === _tdCurrentPlan()) return;
    if (k === 'leave' || k === 'holiday') _dtConfirmOpen(k);
    else {
      _dtConfirmClose();
      _tdApply(k);
    }
  });
  menu.addEventListener('keydown', e => {
    const items = [...menu.querySelectorAll('.ac-mi:not([disabled])')],
      i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
    }
    if (e.key === 'Escape') _tdCloseMenu(true);
  });
  document.addEventListener('click', e => {
    if (_tdMenuOpen() && !e.target.closest('#dtWrap')) _tdCloseMenu();
  });
})();

// Leave Office / Holiday: a confirm inside the Today card with a required note.
// It replaces the tracker until it's confirmed or cancelled.
function _dtConfirmOpen(type) {
  const box = el('dtConfirm'),
    t = DAY_TYPES[type],
    leave = type === 'leave';
  box.style.setProperty('--dt', `var(--${t.tone})`);
  el('dtcIcon').innerHTML = wkSvg(t.icon);
  el('dtcTitle').textContent = leave ? 'Take today off?' : 'Mark today as a holiday?';
  el('dtcNoteLabel').textContent = leave ? 'Reason' : 'Which holiday?';
  const note = el('dtcNote');
  note.placeholder = leave ? "e.g. Doctor's appointment" : 'e.g. Diwali';
  note.value = '';
  el('dtcOk').textContent = leave ? 'Take Leave' : 'Mark Holiday';
  el('dtcOk').disabled = true;
  box.dataset.type = type;
  box.hidden = false;
  el('resultCard').classList.add('dt-confirming');
  setTimeout(() => note.focus(), 60);
}
function _dtConfirmClose() {
  const box = el('dtConfirm');
  if (!box || box.hidden) return;
  box.hidden = true;
  el('resultCard').classList.remove('dt-confirming');
}
function _dtConfirmSave() {
  const type = el('dtConfirm').dataset.type,
    note = el('dtcNote').value.trim();
  if (!note || _tdHasHours()) return;
  const tk = todayKey(),
    ex = _withDayType(dayLog(tk), 'fullday'); // drops the old type and any plan made ahead
  _setNoteDirty(tk);
  saveDayLogAndSync(tk, {
    ...ex,
    hoursWorked: 0,
    override: type,
    note,
    sessionTag: 'edited',
    lastUpdated: new Date().toISOString()
  });
  _dtConfirmClose();
  _tdSyncPlan();
  selectDay(tk);
  renderHistory();
  renderPenalties();
  showToast(type === 'leave' ? 'Today is a day off' : 'Today is a holiday', 'success');
}
(function _dtConfirmInit() {
  const note = el('dtcNote');
  if (!note) return;
  note.addEventListener('input', () => {
    el('dtcOk').disabled = !note.value.trim();
  });
  note.addEventListener('keydown', e => {
    if (e.key === 'Escape') _dtConfirmClose();
    if (e.key === 'Enter' && !e.shiftKey && note.value.trim()) {
      e.preventDefault();
      _dtConfirmSave();
    }
  });
  el('dtcCancel').addEventListener('click', _dtConfirmClose);
  el('dtcOk').addEventListener('click', _dtConfirmSave);
})();

// Animated times ("8h 25m", "25m") use NumberFlow, a library built for
// this: digits roll, the width eases, and a group keeps hours and minutes
// moving together. Minutes' tens digit tops out at 5, so they roll like a
// clock. Anything that isn't a time ("Yes"), or before the library has
// loaded, is plain text.
const _odoMin = t => {
  const m = /^(?:(\d+)h)?\s*(?:(\d+)m)?$/.exec((t || '').trim());
  return m && (m[1] || m[2]) ? +(m[1] || 0) * 60 + +(m[2] || 0) : null;
};

function _odoSet(elm, text) {
  elm.dataset.odo = text;
  const min = _odoMin(text);
  if (min == null || !customElements.get('number-flow')) {
    elm.textContent = text;
    elm._nf = null;
    return;
  }
  const withH = /h/.test(text);
  if (!elm._nf || elm._nf.withH !== withH) {
    elm.innerHTML =
      '<number-flow-group>' +
      (withH ? '<number-flow></number-flow>' : '') +
      '<number-flow></number-flow></number-flow-group>';
    const flows = elm.querySelectorAll('number-flow'),
      m = flows[flows.length - 1];
    m.numberSuffix = 'm';
    if (withH) {
      flows[0].numberSuffix = 'h';
      m.format = { minimumIntegerDigits: 2 };
      m.digits = { 1: { max: 5 } };
    }
    elm._nf = { withH, h: withH ? flows[0] : null, m };
  }
  if (withH) {
    elm._nf.h.update(Math.floor(min / 60));
    elm._nf.m.update(min % 60);
  } else elm._nf.m.update(min);
}

function _tpOutsideClick(e) {
  const modal = el('tpModal');
  if (modal && modal.classList.contains('open') && !modal.contains(e.target)) {
    closeTpModal();
  } else if (modal?.contains(e.target)) {
    setTimeout(() => document.addEventListener('mousedown', _tpOutsideClick), 10);
  }
  document.removeEventListener('mousedown', _tpOutsideClick);
}

function closeTpModal() {
  _tpDurationMode = false;
  _tpTabMode = false;
  _tp24Active = false;
  _tpActiveTab = 'login';
  el('tpModal')?.classList.remove('open', 'tp-duration-mode', 'tab-mode', 'tp-24h');
  document.removeEventListener('mousedown', _tpOutsideClick);
  _tpTargetId = null;
  _tpCallback = null;
  _tpClearFn = null;
  const cancelBtn = el('tpCancelBtn');
  if (cancelBtn) cancelBtn.textContent = 'Cancel';
  const tabBar = el('tpTabBar');
  if (tabBar) tabBar.style.display = 'none';
  el('tpTabLogin')?.classList.remove('active');
  el('tpTabLogout')?.classList.remove('active');
}

function cancelOrClearTpModal() {
  if (_tpClearFn) {
    const fn = _tpClearFn;
    closeTpModal();
    fn();
  } else closeTpModal();
}

function confirmTpModal() {
  if (el('tpSetBtn')?.disabled) return; // a start later than now (see _tpLive)
  // Tab mode: Login + Logout tabs → update login time + derive new target
  if (_tpTabMode) {
    // Flush current tab's wheel state
    if (_tpActiveTab === 'login') _tpLoginState = { h: _tpHIdx, m: _tpMIdx, ap: _tpApIdx };
    else _tpLogoutState = { h: _tpHIdx, m: _tpMIdx, ap: _tpApIdx };

    function _stateToDate(st) {
      let h24;
      if (_tp24Active) {
        h24 = st.h;
      } else {
        const h = st.h + 1,
          ap = TP_AMPM[st.ap];
        h24 = ap === 'PM' ? (h === 12 ? 12 : h + 12) : h === 12 ? 0 : h;
      }
      const d = new Date();
      d.setHours(h24, st.m, 0, 0);
      return d;
    }
    const newLogin = _stateToDate(_tpLoginState);
    const newLogout = _stateToDate(_tpLogoutState);
    // A start later than now can't be set from either tab.
    if (_futureStartMsg(newLogin)) {
      _tpSwitchTab('login');
      return;
    }

    // Handle overnight (logout < login → add one day to logout)
    if (newLogout <= newLogin) newLogout.setDate(newLogout.getDate() + 1);

    const diffSecs = (newLogout - newLogin) / 1000;
    const tk = todayKey(),
      ex = dayLog(tk) || {};

    if (loginDate) {
      // The corrected start moves the hours with it (see _moveDayStart).
      _moveDayStart(newLogin);
      saveDayLog(tk, {
        ...ex,
        todayTargetH: diffSecs / 3600,
        loginTime: `${newLogin.getHours()}:${newLogin.getMinutes()}:${newLogin.getSeconds()}`,
        loginDisplay: short(newLogin),
        sessionTag: 'edited',
        lastUpdated: new Date().toISOString()
      });
      const lbl = el('shiftActiveLabel');
      if (lbl) lbl.textContent = `Started at ${short(newLogin)}`;
      persistSession();
    }
    closeTpModal();
    if (loginDate) render();
    else renderEmptyState();
    return;
  }

  // Duration mode: save H + M as today's target hours, skip clock-time logic
  if (_tpDurationMode) {
    const h = _tpHIdx + 1; // 1–12 hours
    const m = _tpMIdx; // 0–59 minutes
    const tk = todayKey(),
      ex = dayLog(tk) || {};
    saveDayLog(tk, { ...ex, todayTargetH: h + m / 60 });
    closeTpModal();
    if (loginDate) render();
    else renderEmptyState();
    return;
  }
  if (!_tpTargetId) {
    closeTpModal();
    return;
  }
  const inp = el(_tpTargetId);
  if (inp) {
    let h24;
    if (_tp24Active) {
      h24 = _tpHIdx;
    } else {
      const h = _tpHIdx + 1,
        ap = TP_AMPM[_tpApIdx];
      h24 = ap === 'PM' ? (h === 12 ? 12 : h + 12) : h === 12 ? 0 : h;
    }
    const d = new Date();
    d.setHours(h24, _tpMIdx, 0, 0);
    inp.value = short(d);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const cb = _tpCallback;
  closeTpModal();
  if (cb) cb();
}

function saveInTimeEdit() {
  const inp = el('inTimeEditInput');
  if (!inp) return;
  const parsed = parse(inp.value.trim());
  if (!parsed) {
    inp.style.borderColor = 'var(--destructive)';
    return;
  }
  if (parsed > new Date()) {
    inp.style.borderColor = 'var(--destructive)';
    return;
  }
  inp.style.borderColor = '';
  const wrap = el('inTimeEditWrap');
  if (wrap) wrap.classList.remove('open');
  _fixStartTime(parsed);
}
// Corrects the start of the session that's running: the hours move with it (see
// _moveDayStart), the day is saved as edited and synced. Used by Update Login Time
// (typed, or picked on the wheel) while a session runs, never to start a new one.
function _fixStartTime(at) {
  if (!loginDate || !at || isNaN(at)) return false;
  _moveDayStart(at);
  const tk = todayKey(),
    ex = dayLog(tk) || {};
  saveDayLog(tk, {
    ...ex,
    loginTime: `${at.getHours()}:${at.getMinutes()}:${at.getSeconds()}`,
    loginDisplay: short(at),
    sessionTag: 'edited',
    lastUpdated: new Date().toISOString()
  });
  el('shiftActiveLabel').textContent = `Started at ${short(at)}`;
  persistSession();
  _tpSegClear();
  render();
  _syncNow();
  return true;
}

function saveOutTargetEdit() {
  const inp = el('outTargetEditInput');
  if (!inp) return;
  const raw = inp.value.trim();
  if (!raw) {
    clearOutTarget();
    return;
  }
  const parsed = parse(raw);
  if (!parsed) {
    inp.style.borderColor = 'var(--destructive)';
    return;
  }
  inp.style.borderColor = '';
  const tk = todayKey(),
    ex = dayLog(tk) || {};
  saveDayLog(tk, { ...ex, earlyLeaveTarget: short(parsed) });
  const wrap = el('outTargetEditWrap');
  if (wrap) wrap.classList.remove('open');
  if (loginDate) render();
  else renderEmptyState();
}

function clearOutTarget() {
  const tk = todayKey(),
    ex = dayLog(tk) || {};
  const updated = { ...ex };
  delete updated.earlyLeaveTarget;
  saveDayLog(tk, updated);
  const wrap = el('outTargetEditWrap');
  if (wrap) wrap.classList.remove('open');
  if (loginDate) render();
  else renderEmptyState();
}

// ── TOASTS (#70, uiarc "toast-stack") ─────────────
// Bottom centre. The newest toast is in front; up to 3 older ones tuck behind it
// (14px peek, 5% smaller per step). Hovering or focusing the stack fans it out and
// pauses every timer. Swipe a toast sideways or press × to dismiss it.
const _TS = { items: [], open: false, PEEK: 14, GAP: 12, STEP: 0.05, MAX: 3, inited: false };
const _TS_COLOR = {
  success: 'var(--success)',
  info: 'var(--blue)',
  warning: 'var(--warning)',
  error: 'var(--destructive)'
};
const _TS_ICON = {
  success: '<circle cx="12" cy="12" r="9"/><path class="ts-check" d="m8.5 12.5 2.5 2.5 4.5-5"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
  warning:
    '<path d="m21.7 18-8-14a2 2 0 0 0-3.4 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3Z"/><path d="M12 9v4M12 17h.01"/>',
  error: '<circle cx="12" cy="12" r="9"/><path d="m15 9-6 6M9 9l6 6"/>'
};
const _tsSvg = p =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
function _tsLayout() {
  const list = el('toastList');
  if (!list) return;
  const { items, open, PEEK, GAP, STEP, MAX } = _TS;
  const hs = items.map(it => it.ct.offsetHeight + 2),
    front = hs[0] || 0;
  let acc = 0;
  items.forEach((it, k) => {
    const vis = k < MAX,
      d = Math.min(k, MAX);
    it.li.dataset.front = String(k === 0);
    it.li.dataset.open = String(open);
    it.li.style.zIndex = String(100 - k);
    it.li.style.pointerEvents = vis ? '' : 'none';
    it.li.style.opacity = vis ? '' : '0';
    if (open) {
      it.li.style.transform = `translateY(${-acc}px)`;
      it.card.style.height = hs[k] + 'px';
      acc += hs[k] + GAP;
    } else {
      it.li.style.transform = `translateY(${-PEEK * d}px) scale(${1 - STEP * d})`;
      it.card.style.height = front + 'px';
    }
  });
  list.style.height = !items.length
    ? '0px'
    : open
      ? acc - GAP + 'px'
      : front + PEEK * (Math.min(items.length, MAX) - 1) + 'px';
}
function _tsArm(it) {
  clearTimeout(it.timer);
  if (_TS.open || it.ms === Infinity) return;
  it.timer = setTimeout(() => _tsDrop(it), it.ms);
}
function _tsDrop(it, swiped) {
  clearTimeout(it.timer);
  const k = _TS.items.indexOf(it);
  if (k < 0) return;
  _TS.items.splice(k, 1);
  if (!swiped) it.li.classList.add('leave');
  setTimeout(() => it.li.remove(), 260);
  if (!_TS.items.length) _TS.open = false;
  _tsLayout();
}
// Sideways swipe: past 80px or a flick dismisses; a short one springs back.
function _tsSwipe(it) {
  const n = it.card;
  let x0 = null,
    dx = 0,
    t0 = 0;
  n.addEventListener('pointerdown', e => {
    if (e.target.closest('button')) return;
    x0 = e.clientX;
    dx = 0;
    t0 = performance.now();
    n.setPointerCapture(e.pointerId);
    n.style.transition = 'none';
  });
  n.addEventListener('pointermove', e => {
    if (x0 == null) return;
    dx = e.clientX - x0;
    n.style.transform = `translateX(${dx}px)`;
    n.style.opacity = String(Math.max(0, 1 - Math.abs(dx) / 280));
  });
  const end = () => {
    if (x0 == null) return;
    const v = (Math.abs(dx) / Math.max(1, performance.now() - t0)) * 1000;
    x0 = null;
    n.style.transition = '';
    if (Math.abs(dx) > 80 || v > 480) {
      n.style.transform = `translateX(${Math.sign(dx || 1) * 420}px)`;
      n.style.opacity = '0';
      setTimeout(() => _tsDrop(it, true), 220);
    } else {
      n.style.transform = '';
      n.style.opacity = '';
    }
  };
  n.addEventListener('pointerup', end);
  n.addEventListener('pointercancel', end);
}
function _tsInit() {
  const list = el('toastList');
  if (!list || _TS.inited) return list;
  _TS.inited = true;
  const fan = o => {
    if (_TS.open === o) return;
    _TS.open = o;
    _TS.items.forEach(_tsArm);
    _tsLayout();
  };
  list.addEventListener('pointerenter', e => {
    if (e.pointerType === 'mouse') fan(true);
  });
  list.addEventListener('pointerleave', e => {
    if (e.pointerType === 'mouse') fan(false);
  });
  list.addEventListener('focusin', () => fan(true));
  list.addEventListener('focusout', e => {
    if (!list.contains(e.relatedTarget)) fan(false);
  });
  return list;
}
// { type: success | info | warning | error | none, title, desc, action: {label, onClick} | null, ms }
function _tsPush({ type = 'info', title, desc = '', action = null, ms }) {
  const list = _tsInit();
  if (!list) return;
  const li = document.createElement('li');
  li.className = 'ts-item enter';
  li.setAttribute('role', type === 'error' ? 'alert' : 'status');
  const card = document.createElement('div');
  card.className = 'ts-card';
  const ct = document.createElement('div');
  ct.className = 'ts-ct';
  if (_TS_ICON[type]) {
    li.style.setProperty('--c', _TS_COLOR[type]);
    const ic = document.createElement('span');
    ic.className = 'ts-ic';
    ic.innerHTML = _tsSvg(_TS_ICON[type]);
    ct.appendChild(ic);
  }
  const copy = document.createElement('div');
  copy.className = 'ts-copy';
  const t = document.createElement('span');
  t.className = 'ts-t';
  t.textContent = title;
  copy.appendChild(t);
  if (desc) {
    const d = document.createElement('span');
    d.className = 'ts-d';
    d.textContent = desc;
    copy.appendChild(d);
  }
  ct.appendChild(copy);
  const it = {
    li,
    card,
    ct,
    timer: 0,
    ms: ms ?? (type === 'error' || type === 'warning' ? 1.6 : 1) * (action ? 6000 : 4500)
  };
  if (action?.label) {
    const a = document.createElement('button');
    a.type = 'button';
    a.className = 'ts-act';
    a.textContent = action.label;
    a.onclick = () => {
      try {
        action.onClick?.();
      } finally {
        _tsDrop(it);
      }
    };
    ct.appendChild(a);
  }
  const x = document.createElement('button');
  x.type = 'button';
  x.className = 'ts-x';
  x.setAttribute('aria-label', 'Dismiss');
  x.innerHTML = _tsSvg('<path d="M18 6 6 18M6 6l12 12"/>');
  x.onclick = () => _tsDrop(it);
  ct.appendChild(x);
  card.appendChild(ct);
  li.appendChild(card);
  list.appendChild(li);
  _TS.items.unshift(it);
  // Beyond the 3 on show plus one waiting, the oldest goes.
  while (_TS.items.length > _TS.MAX + 1) _tsDrop(_TS.items[_TS.items.length - 1]);
  _tsSwipe(it);
  _tsLayout();
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      li.classList.remove('enter');
      _tsLayout();
    })
  );
  _tsArm(it);
}
// showToast(title, type, desc, action)
//   type:   success | info | warning | error | none (no icon)
//   action: {label, onClick} → an action pill (runs onClick, then dismisses);
//           undefined / null → none (every toast has its own × to dismiss)
function showToast(title, type = 'info', desc = '', action) {
  _tsPush({ type, title, desc, action: action?.label ? action : null });
}

// ── STAY HINT (Recommended action for target day) ──
function buildStayHint() {
  const c = cfg();
  if (!c.recommendTimings) return null;
  if (!c.weeklyOn || !loginDate) return null;
  const wk = week(),
    tk = todayKey();
  const todayIdx = wk.findIndex(d => d.key === tk);
  if (c.targetDay == null) return null; // no early leave day set
  const targetIdx = c.targetDay - 1; // targetDay 1=Mon … 5=Fri → index 0-4
  if (todayIdx < 0 || todayIdx >= targetIdx) return null;

  // How many days between today and targetDay (inclusive of targetDay but not today)
  const daysToTarget = targetIdx - todayIdx;
  // Total worked so far this week (excluding today)
  let workedBefore = 0;
  for (let i = 0; i < todayIdx; i++) {
    const l = dayLog(wk[i].key);
    if (l?.hoursWorked != null) workedBefore += l.hoursWorked * 3600;
  }
  const weeklyTarget = adjustedWeeklyTarget(wk);
  // If you stay till X today, tomorrow through (targetDay - 1) you need Y each day, and targetDay you need Z (ideal: dailyH or less)
  // Simplest: what do you need to work today so that targetDay requires only c.dailyH * 3600 * 0.5 (half day)?
  // Actually: recommend how long to stay today so that you can leave at a good time on targetDay
  // "You should stay till X today to leave early on {targetDay}"
  // If you work `eff` today, the remaining for next (daysToTarget) days = weeklyTarget - workedBefore - eff*today
  // For simplicity, compute what "leave time" today gives you a surplus that reduces targetDay to half-day:
  const targetDayTarget = c.dailyH * 3600 * 0.5; // target to leave by noon on targetDay
  // Required total for today + days between = weeklyTarget - workedBefore - targetDayTarget
  const requiredTotal = weeklyTarget - workedBefore - targetDayTarget;
  const daysInBetween = daysToTarget - 1; // days between today and targetDay
  const todayRequired = requiredTotal - daysInBetween * c.dailyH * 3600;
  if (todayRequired <= 0 || todayRequired > 24 * 3600) return null;
  // Only show hint if required stay is within dailyH + 1h
  if (todayRequired > (c.dailyH + 1) * 3600) return null;

  const leaveTimeToday = _leaveAt(todayRequired);
  if (leaveTimeToday < new Date()) return null; // already past that time

  const targetDayName = wk[targetIdx]?.name || 'your target day';
  // Compute what time they'd leave on targetDay if they stay till leaveTimeToday today
  const targetDayLeaveTime = new Date(loginDate.getTime() + targetDayTarget + daysInBetween * c.dailyH * 3600 * 0);
  // Simpler: if you leave at leaveTimeToday, on targetDay you need targetDayTarget from their normal start
  const normalStart = new Date(loginDate);
  normalStart.setHours(9, 0, 0, 0); // assume 9 AM start on target day
  const targetDayLeave = new Date(normalStart.getTime() + targetDayTarget);
  return `Stay till ${short(leaveTimeToday)} today · leave at ${short(targetDayLeave)} on ${targetDayName}.`;
}

// ── TODAY DATE CHIP ───────────────────────────────

// Dismisses the skeleton shimmer the first time real content is available.
function _hideSkeleton() {
  const skel = el('resultSkeleton');
  if (skel && !skel.classList.contains('hidden')) skel.classList.add('hidden');
}

// ── TODAY CARD: PAIR TABS + PROGRESS BAR ──────────
// Clock (times) or Hours (progress): opens on Clock, remembers the last view.
let _rcCurrentPair = (() => {
  try {
    return localStorage.getItem('wh_rc_view') === 'progress' ? 'progress' : 'times';
  } catch {
    return 'times';
  }
})();
// Overtime overlay reveal — armed becomes true ~650ms after the target is first
// reached, on its own timer rather than the 1s render tick, so the pause before
// it appears feels deliberate. Resets whenever the day isn't in the done state.
let _otOverlayArmed = false;
let _otOverlayTimer = null;
function _otOverlayReset() {
  _otOverlayArmed = false;
  if (_otOverlayTimer) {
    clearTimeout(_otOverlayTimer);
    _otOverlayTimer = null;
  }
}
// Cached values set each render so pair-switch can re-display without a full re-render
let _rcCache = {
  loginStr: '—',
  logoutStr: '—',
  elapsedStr: '0m',
  rightStr: '—',
  rightClass: '',
  pct: 0,
  barClass: '',
  descLeft: '',
  descRightTimes: '',
  descRightProgress: ''
};

function _rcSwitchPair(pair, btn) {
  _rcCurrentPair = pair;
  try {
    localStorage.setItem('wh_rc_view', pair);
  } catch {}
  _rcMarkPairTab();
  const c = _rcCache;
  const _body = el('rcBody');
  if (c.notStarted) {
    if (_body) {
      _body.classList.toggle('ns-times', pair === 'times');
      _body.classList.toggle('ns-progress', pair !== 'times');
    }
    return;
  }
  _rcPaintKpis(c);
}
function _rcMarkPairTab() {
  document
    .querySelectorAll('.rc-pair-tab')
    .forEach((t, i) => t.classList.toggle('rc-pair-tab-active', (i === 0) === (_rcCurrentPair === 'times')));
}
// Today card (approved 2026-11-14). The two numbers are facts, one role each:
// Clock = Started | Done at (when the target lands), Hours = Worked (live) |
// Target. The centre chip is the same on both tabs and always answers "how
// far from the target": "3h 12m left" before it, hidden at it, "41m over" after.
// The gap between two durations in the whole minutes the card shows, so
// Worked + left (or Target + over) always adds up to what's on screen, even
// when a Smart Timings target carries stray seconds (10h 10m 50s).
function _minsGap(a, b) {
  return Math.max(0, Math.floor(a / 60) - Math.floor(b / 60)) * 60;
}
// The chip counts by the second, as hh:mm:ss (user, 2026-11-19): "03:12:45 left",
// hidden for the first minute past the target, then "00:41:10 over".
function _hms(secs) {
  const s = Math.max(0, Math.floor(secs));
  return `${p2(Math.floor(s / 3600))}:${p2(Math.floor((s % 3600) / 60))}:${p2(s % 60)}`;
}
function _rcChip(worked, eff) {
  if (!(eff > 0)) return null;
  const rem = Math.ceil(eff - worked);
  if (rem > 0) return { text: _hms(rem) + ' left', over: false, hms: _hms(rem) };
  return -rem < 60 ? null : { text: _hms(-rem) + ' over', over: true, hms: _hms(-rem) };
}
// When the target lands. Past midnight it says so in the caption, not the number.
function _rcDoneAt(at, now = new Date()) {
  return { str: short(at), tomorrow: at > now && at.toDateString() !== now.toDateString() };
}
// "Target" when it's the number you set (or set for today); "Today's target"
// when Smart Timings changed it to keep the week on track.
function _rcTargetCap(eff) {
  const c = cfg(),
    l = dayLog(todayKey()) || {},
    daily = c.dailyH * 3600;
  const own = l.todayTargetH != null ? l.todayTargetH * 3600 : l.override === 'halfday' ? daily / 2 : daily;
  return Math.abs(eff - own) > 30 ? "Today's target" : 'Target';
}
function _rcPaintKpis(c) {
  const live = c.paused ? '' : '<i class="rc-live" aria-hidden="true"></i>';
  el('rcWorked').style.color = 'var(--foreground)';
  el('rcTarget').style.color = '';
  el('rcTarget').title = '';
  if (_rcCurrentPair === 'times') {
    _stopAnim('rcWorked');
    el('rcWorked').classList.remove('rc-long');
    el('rcWorked').textContent = c.loginStr;
    el('rcWorkedCap').textContent = 'Started';
    _stopAnim('rcTarget');
    el('rcTarget').textContent = c.doneAtStr;
    el('rcTargetCap').textContent = c.doneAtTomorrow ? 'Done at · tomorrow' : 'Done at';
  } else {
    el('rcWorked').classList.toggle('rc-long', (c.workedSecs || 0) >= 36000);
    // Coming from the Clock tab the number is a time: show the hours at once
    // (no count-up from zero); later minute changes still animate.
    if (el('rcWorked').dataset.animVal === undefined) {
      el('rcWorked').textContent = c.elapsedStr;
      el('rcWorked').dataset.animVal = c.elapsedStr;
    } else animateDuration('rcWorked', c.elapsedStr);
    el('rcWorkedCap').textContent = 'Worked';
    _stopAnim('rcTarget');
    el('rcTarget').textContent = c.targetStr;
    el('rcTargetCap').textContent = c.targetCap || 'Target';
  }
  _rcSetLead(c, live);
  el('rcKpiGroup')?.classList.toggle('rc-over', !!c.chipOver);
}
// The done banner: after the target, with a coloured icon per moment. Dismissed
// (× or swipe) it stays away until the next moment (done → late → overtime → ended).
const _DONE_ICONS = {
  check: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  clock: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2M9 2h6"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>'
};
let _doneDismissed = null; // `${day}|${moment}` the user swiped away
function _showDoneBanner(moment, tone, icon, title, sub) {
  const b = el('doneBanner');
  if (!b) return;
  if (_doneDismissed === todayKey() + '|' + moment) {
    b.classList.remove('show');
    _doneHint(false);
    return;
  }
  const fresh = b.dataset.moment !== moment || !b.classList.contains('show');
  b.dataset.moment = moment;
  b.dataset.tone = tone;
  if (fresh) {
    el('doneIcon').innerHTML =
      `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${_DONE_ICONS[icon]}</svg>`;
    b.classList.remove('leaving');
    b.style.transform = '';
    b.style.opacity = '';
  }
  el('doneMsg').textContent = title;
  el('doneSub').textContent = sub || '';
  b.classList.add('show');
  _doneHint(true);
}
function _hideDoneBanner() {
  el('doneBanner')?.classList.remove('show');
  _doneHint(false);
}
// "Swipe to dismiss" shows under the first banner on a touch screen, once per device.
function _doneHint(on) {
  const h = el('doneHint');
  if (!h) return;
  let seen = false;
  try {
    seen = localStorage.getItem('wh_swipe_hint') === '1';
  } catch {}
  const show = on && !seen && window.matchMedia('(pointer: coarse)').matches;
  h.classList.toggle('show', show);
  if (show) {
    try {
      localStorage.setItem('wh_swipe_hint', '1');
    } catch {}
  } else if (!on) h.classList.remove('show');
}
function _dismissDoneBanner(dir) {
  const b = el('doneBanner');
  if (!b || !b.classList.contains('show')) return;
  _doneDismissed = todayKey() + '|' + b.dataset.moment;
  b.classList.add('leaving');
  b.style.transform = `translateX(${(dir || 1) * 110}%)`;
  el('doneHint')?.classList.remove('show');
  setTimeout(() => {
    b.classList.remove('show', 'leaving');
    b.style.transform = '';
  }, 340);
}
el('doneDismiss')?.addEventListener('click', () => _dismissDoneBanner(1));
(() => {
  // touch: swipe the banner sideways to dismiss
  const b = el('doneBanner');
  if (!b) return;
  let x0 = null,
    dx = 0;
  b.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' || e.target.closest('.ib-x')) return;
    x0 = e.clientX;
    dx = 0;
    b.classList.add('swiping');
  });
  b.addEventListener('pointermove', e => {
    if (x0 === null) return;
    dx = e.clientX - x0;
    b.style.transform = `translateX(${dx}px)`;
    b.style.opacity = String(1 - Math.min(Math.abs(dx) / b.offsetWidth, 0.8));
  });
  const end = () => {
    if (x0 === null) return;
    x0 = null;
    b.classList.remove('swiping');
    if (Math.abs(dx) > b.offsetWidth * 0.3) _dismissDoneBanner(Math.sign(dx));
    else {
      b.style.transform = '';
      b.style.opacity = '';
    }
  };
  b.addEventListener('pointerup', end);
  b.addEventListener('pointercancel', end);
})();

// otFrac: overtime progress toward Auto Stop (0..1), rendered as a translucent
// overlay INSIDE the existing bar — the base fill/color is untouched by it.
function _rcSetProgress(pct, barClass, otFrac) {
  const fill = el('rcProgressFill');
  const otFill = el('rcProgressFillOt');
  if (!fill) return;
  const w = _pbWidth(pct, _rcCache?.effSecs);
  if (fill.style.width !== w) fill.style.width = w;
  const cls = 'rc-progress-fill' + (barClass ? ' ' + barClass : '');
  if (fill.className !== cls) fill.className = cls;
  if (otFill) otFill.style.width = Math.min(Math.max(otFrac || 0, 0), 1) * 100 + '%';
}

// Fill width, snapped to whole minutes of the target (#44: the bar moves once a
// minute, never every frame), as a CSS width.
function _pbWidth(pct, effSecs) {
  let p = Math.min(Math.max(pct || 0, 0), 1);
  if (effSecs > 0 && p < 1) p = (Math.floor((p * effSecs) / 60) * 60) / effSecs;
  return +(p * 100).toFixed(3) + '%';
}
// Hover tooltip on the bar (#44): the point under the pointer, snapped to 5
// minutes, as the time you reach it ("By 4:05 PM" ahead, "10:50 AM" behind)
// and "7h 00m done · 78%". startMs = when the day's clock started (virtual
// start, so pauses are already left out).
function _pbTipText(frac, effSecs, workedSecs, startMs) {
  const f = Math.min(Math.max(frac, 0), 1);
  const effMins = Math.round(effSecs / 60),
    mins = Math.round((f * effMins) / 5) * 5;
  const when = short(new Date(startMs + mins * 60000));
  const ahead = mins * 60 > workedSecs;
  return {
    title: ahead ? 'By ' + when : when,
    sub: `${Math.floor(mins / 60)}h ${p2(mins % 60)}m done · ${effMins ? Math.round((mins / effMins) * 100) : 0}%`,
    frac: effMins ? mins / effMins : 0
  };
}
(function _pbHover() {
  const track = el('rcProgressTrack'),
    group = el('rcKpiGroup'),
    tip = el('pbTip'),
    guide = el('pbGuide');
  if (!track || !group || !tip || !guide) return;
  const show = e => {
    const c = _rcCache;
    if (!(c?.effSecs > 0) || group.classList.contains('rc-finished')) return;
    const r = track.getBoundingClientRect(),
      g = group.getBoundingClientRect();
    const t = _pbTipText(
      (e.clientX - r.left) / r.width,
      c.effSecs,
      c.workedSecs || 0,
      c.startMs || Date.now() - (c.workedSecs || 0) * 1000
    );
    const x = r.left - g.left + t.frac * r.width,
      top = r.top - g.top;
    guide.style.left = x + 'px';
    guide.style.top = top - 3 + 'px';
    guide.style.height = r.height + 6 + 'px';
    // Keep the tooltip inside the bar's width; its arrow keeps pointing at the guide.
    const half = 64,
      tl = Math.min(Math.max(x, r.left - g.left + half), r.right - g.left - half);
    tip.style.left = tl + 'px';
    tip.style.top = top - 12 + 'px';
    tip.style.setProperty('--ax', `calc(50% + ${x - tl}px)`);
    tip.innerHTML = `<b>${t.title}</b><span>${t.sub}</span>`;
    group.classList.add('pb-hover');
  };
  const hide = () => group.classList.remove('pb-hover');
  track.addEventListener('pointermove', show);
  track.addEventListener('pointerdown', show);
  track.addEventListener('pointerleave', e => {
    if (e.pointerType === 'mouse') hide();
  });
  track.addEventListener('pointerup', e => {
    if (e.pointerType !== 'mouse') setTimeout(hide, 1200);
  });
  track.addEventListener('pointercancel', hide);
})();

// The headline (#68, uiarc "countdown"): hours : minutes : seconds on digit wheels that
// roll down the short way and fade at the edge. No caption while counting down; in the
// first minute after the target it morphs into "Time to head out" with a live mark;
// after that the same digits count up in amber, "over your target".
const _CD_NAMES = ['Hours', 'Minutes', 'Seconds'];
let _cdWheels = null;
function _cdWheel(base) {
  const w = document.createElement('span');
  w.className = 'cd-wheel';
  w.innerHTML =
    '<span class="cd-sizer">0</span>' +
    Array.from({ length: base }, (_, d) => `<span class="cd-g">${d}</span>`).join('');
  const gs = [...w.querySelectorAll('.cd-g')];
  let pos = 0,
    digit = 0,
    raf = 0;
  const paint = p =>
    gs.forEach((g, d) => {
      const off = ((((d - p) % base) + base * 1.5) % base) - base / 2,
        a = Math.abs(off);
      g.style.visibility = a >= 1 ? 'hidden' : 'visible';
      g.style.transform = `translateY(${off}em)`;
      g.style.opacity = Math.max(0, 1 - a);
      g.style.filter = a < 0.02 || a >= 1 ? 'none' : `blur(${(a * 2).toFixed(2)}px)`;
    });
  paint(0);
  return {
    el: w,
    set(next, first) {
      if (next === digit) return;
      const up = (next - digit + base) % base,
        down = base - up,
        from = pos,
        to = pos + (down <= up ? -down : up);
      digit = next;
      pos = to;
      cancelAnimationFrame(raf);
      if (matchMedia('(prefers-reduced-motion: reduce)').matches || document.hidden) {
        paint(to);
        return;
      }
      const t0 = performance.now(),
        dur = first ? 700 : 420;
      const ease = t => 1 - Math.pow(1 - t, 3) + Math.sin(t * Math.PI) * 0.04; // quick out, soft settle
      const step = now => {
        const t = Math.min(1, (now - t0) / dur);
        paint(from + (to - from) * ease(t));
        if (t < 1) raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    }
  };
}
function _cdSet(hms) {
  const box = el('rcLeadNum');
  if (!box) return;
  const first = !_cdWheels;
  if (first) {
    box.innerHTML = _CD_NAMES
      .map(
        (n, i) =>
          `${i ? '<span class="cd-colon">:</span>' : ''}<span class="cd-group"><span class="cd-num"></span><span class="cd-name">${n}</span></span>`
      )
      .join('');
    _cdWheels = [...box.querySelectorAll('.cd-num')].map((num, i) => {
      const pair = [_cdWheel(i === 0 ? 10 : 6), _cdWheel(10)];
      pair.forEach(w => num.appendChild(w.el));
      return pair;
    });
  }
  String(hms)
    .split(':')
    .slice(0, 3)
    .forEach((part, i) => {
      const t = part.padStart(2, '0').slice(-2);
      _cdWheels[i][0].set(+t[0], first);
      _cdWheels[i][1].set(+t[1], first);
    });
}
function _rcSetLead(c, live) {
  const box = el('rcLead');
  if (!box) return;
  // The first minute past the target: the digits give way to "Time to head out".
  const headOut = !c.chipHms && !!loginDate && !c.paused && !!c.isDone;
  if (!c.chipHms && !headOut) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.classList.toggle('over', !!c.chipOver);
  box.classList.toggle('complete', headOut);
  if (c.chipHms) _cdSet(c.chipHms);
  else if (!_cdWheels) _cdSet('00:00:00'); // opened in that minute: the hidden digits still hold the line's height
  const sr = c.chipHms ? `${c.chipHms} ${c.chipOver ? 'over your target' : 'left'}` : 'Time to head out';
  box.setAttribute('aria-label', sr);
  const cap = c.chipOver ? (live || '') + 'over your target' : '';
  if (box._cap !== cap) {
    el('rcLeadCap').innerHTML = cap;
    box._cap = cap;
  }
}

// "9h remaining" / "4h 12m remaining" / "48m remaining" — no leading 0h, no trailing 00m.
// Uses floor (not round) throughout so the minute component can never carry to 60.
function _rcRemainingFmt(secs) {
  const s = Math.max(0, Math.floor(secs));
  if (s < 60) return `${s}s`;
  const h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60);
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

// Not started → Running (#61): the drawing lifts out (a copy fades up and away),
// the card glides from its old height to the new one, and the new parts rise in.
function _rcHandOff(apply) {
  const card = el('resultCard'),
    es = el('rcEmptyState');
  const shown = es && es.style.display !== 'none' && es.offsetParent;
  if (!card || !shown || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    apply();
    return;
  }
  const h0 = card.offsetHeight,
    r = es.getBoundingClientRect(),
    c = card.getBoundingClientRect();
  const ghost = es.cloneNode(true);
  ghost.removeAttribute('id');
  ghost.classList.add('es-ghost');
  ghost.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
  Object.assign(ghost.style, {
    position: 'absolute',
    left: r.left - c.left + 'px',
    top: r.top - c.top + 'px',
    width: r.width + 'px',
    margin: '0',
    pointerEvents: 'none'
  });
  ghost.setAttribute('aria-hidden', 'true');
  apply();
  ghost.classList.add('rc-ghost-out');
  card.appendChild(ghost);
  setTimeout(() => ghost.remove(), 160);
  const kg = el('rcKpiGroup'),
    tabs = el('rcPairTabsRow');
  [kg, tabs].forEach(x => x?.classList.add('rc-enter'));
  setTimeout(() => [kg, tabs].forEach(x => x?.classList.remove('rc-enter')), 600);
  const h1 = card.offsetHeight;
  if (Math.abs(h1 - h0) > 2) {
    card.style.overflow = 'hidden';
    const a = card.animate([{ height: h0 + 'px' }, { height: h1 + 'px' }], {
      duration: 320,
      easing: 'cubic-bezier(.32,.72,0,1)'
    });
    a.onfinish = a.oncancel = () => {
      card.style.overflow = '';
    };
  }
}

function _rcShowPastMode(show) {
  if (show) {
    el('rcBody')?.classList.remove('ns-times', 'ns-progress');
    el('rcBody')?.classList.add('past-day');
    const _es = el('rcEmptyState');
    if (_es) _es.style.display = 'none';
  } else {
    el('rcBody')?.classList.remove('past-day');
    const _kg = el('rcKpiGroup');
    if (_kg) _kg.style.display = '';
    const _es = el('rcEmptyState');
    if (_es) _es.style.display = 'none';
  }
  ['rcPairTabsRow', 'rcProgressTrack', 'rcLead'].forEach(id => {
    const e = el(id);
    if (e) e.style.display = show ? 'none' : '';
  });
  const _pt = el('rcPairTabs');
  if (_pt) _pt.style.visibility = '';
}

// Not started, or the day is over: Time/Progress has nothing to switch, so
// only the tabs hide. The row stays for the day-type button (Plan Your Day).
function _rcHidePairTabs() {
  const row = el('rcPairTabsRow');
  if (row) row.style.display = '';
  const tabs = el('rcPairTabs');
  if (tabs) tabs.style.visibility = 'hidden';
}

// ── EMPTY STATE ────────────────────────────────────
function renderEmptyState() {
  _tdSyncPlan(); // the day-type button follows today's type
  // Async sync callbacks (pullAll / pullSettings) fire regardless of which day is
  // selected — bail out when the user is browsing a past or future day so we don't
  // clobber their view or reset selectedDayKey back to today.
  if (selectedDayKey && selectedDayKey !== todayKey()) return;
  _hideSkeleton();
  // Weekend override — show last-week summary card instead of the normal empty state
  const wknd = _weekendMode();
  // Weekday Holiday / Leave: the day-off card instead of the tracker. Half Day keeps the
  // tracker with its halved target (#61).
  const _todayOv = !loginDate && !wknd ? dayLog(todayKey())?.override || null : null;
  const _isPlannedDay = _todayOv === 'holiday' || _todayOv === 'leave';
  el('rcBody')?.classList.toggle('weekend-mode', wknd || _isPlannedDay);
  if (wknd) {
    // Coming back from a past/future day leaves #rcBody.past-day set, which forces
    // align-items:center — that shrinks #weekendView to its content width and
    // centers it instead of stretching full-width, squeezing the card from both
    // sides. Must be cleared here since this branch returns before the shared
    // _rcShowPastMode(false) call below ever runs.
    _rcShowPastMode(false);
    selectedDayKey = todayKey();
    _hideDoneBanner();
    renderWeekendState(todayKey(), 'weekend');
    return;
  }
  if (_isPlannedDay) {
    _rcShowPastMode(false); // same past-day-class leak as the weekend branch above
    selectedDayKey = todayKey();
    _hideDoneBanner();
    _setShiftCtaVisible(false);
    el('resultCard').style.display = '';
    renderWeekendState(todayKey(), _todayOv);
    return;
  }
  _rcShowPastMode(false);
  el('rcBody')?.classList.remove('ns-times', 'ns-progress');
  const eff = effSecs();
  const _tkE = todayKey(),
    _logE = dayLog(_tkE) || {};

  // If session was ended today (no active session but hours logged), show them
  const endedSecs =
    _sessionAccSecs > 0
      ? _sessionAccSecs
      : _logE.hoursWorked && _logE.checkoutDisplay
        ? Math.round(_logE.hoursWorked * 3600)
        : 0;

  // Paused (Pause saves no checkoutTime; End and auto-stop do): the card stays,
  // frozen at the pause. Done at is when the target would land on resuming now-ish;
  // it updates on Resume. No "Done for today", no verdict.
  if (endedSecs > 0 && !loginDate && _logE.checkoutDisplay && !_logE.checkoutTime && !_logE.autostopped) {
    const pauseAt = _logE.lastUpdated ? new Date(_logE.lastUpdated) : new Date();
    const doneAt = _rcDoneAt(new Date(pauseAt.getTime() + Math.max(0, eff - endedSecs) * 1000));
    const chip = _rcChip(endedSecs, eff);
    el('rcToday').innerHTML = '';
    el('rcToday').style.display = 'none';
    const _kg = el('rcKpiGroup');
    if (_kg) {
      _kg.style.display = '';
      _kg.classList.add('rc-paused');
    }
    const _pt = el('rcPairTabs');
    if (_pt) _pt.style.visibility = '';
    ['rcPairTabsRow', 'rcProgressTrack', 'rcLead'].forEach(id => {
      const e = el(id);
      if (e) e.style.display = '';
    });
    _rcCache = {
      loginStr: _loginDisplayFromLog(_logE) || '—',
      elapsedStr: durWorked(endedSecs),
      workedSecs: endedSecs,
      doneAtStr: doneAt.str,
      doneAtTomorrow: doneAt.tomorrow,
      targetStr: eff > 0 ? durWorked(eff) : '—',
      targetCap: _rcTargetCap(eff),
      chip: chip?.text || '',
      chipHms: chip?.hms || '',
      chipOver: !!chip?.over,
      paused: true,
      pct: eff > 0 ? endedSecs / eff : 1,
      isDone: eff > 0 && endedSecs >= eff,
      effSecs: eff
    };
    _rcMarkPairTab();
    _rcPaintKpis(_rcCache);
    _rcSetProgress(_rcCache.pct, '', 0);
    _kg?.classList.toggle('rc-finished', _rcCache.isDone);
    el('stayHint').style.display = 'none';
    el('otBanner').classList.remove('show');
    _hideDoneBanner();
    if (!autoStopped) el('autostopBanner').classList.remove('show');
    return;
  }
  el('rcKpiGroup')?.classList.remove('rc-paused');

  if (endedSecs > 0) {
    // The day is over — target reached or not, and however it ended (user hit End,
    // checked out, paused, or auto-stopped). Live KPIs and a progress bar describe
    // an in-flight session, so none of that is actionable any more. Replace the
    // whole tracker with the same static summary a past day shows: times worked,
    // duration, how it landed against target, and a way to correct it.
    const _loginStr = _loginDisplayFromLog(_logE) || '—';
    const _logoutStr = _checkoutDisplayFromLog(_logE);
    _rcHidePairTabs();
    const _kpiGroupE = el('rcKpiGroup');
    if (_kpiGroupE) _kpiGroupE.style.display = 'none';
    // eff === 0 means the weekly target was already met, so there's no meaningful
    // per-day target to compare against — pass null to suppress the verdict line.
    el('rcToday').style.display = '';
    el('rcToday').innerHTML = _endedDayCardHtml({
      key: todayKey(),
      type: _logE.override === 'halfday' ? 'halfday' : 'fullday',
      worked: endedSecs,
      target: eff > 0 ? eff : null,
      login: _loginStr,
      out: _logoutStr
    });
    _bindEndedCard(el('rcToday'), todayKey());
    el('stayHint').style.display = 'none';
    el('otBanner').classList.remove('show');
    el('rcKpiGroup')?.classList.remove('rc-finished');
    if (_logE.checkoutDisplay) _showDoneBanner('ended', 'violet', 'moon', 'Done for today', 'See you tomorrow');
    else _hideDoneBanner();
    // Keep the auto-stop banner up — it's the only thing explaining why the day
    // ended on its own. (Previously cleared unconditionally here, which meant the
    // banner init/doAutoStop had just shown was wiped on the very next render.)
    if (!autoStopped) el('autostopBanner').classList.remove('show');
    return;
  }

  // Not started — calm empty state instead of KPIs/progress bar. Current Time now
  // lives in the persistent header clock, so no in-card clock is needed here.
  const _projFrom = _previewStartAt ? _previewStartAt.getTime() : Date.now();
  const _projLogout = eff > 0 ? short(new Date(_projFrom + eff * 1000)) : '—';
  _rcCache = {
    loginStr: '—',
    logoutStr: _projLogout,
    elapsedStr: '0m',
    rightStr: dur(eff),
    rightClass: 'muted',
    pct: 0,
    barClass: '',
    descLeft: '',
    descRightTimes: '',
    descRightProgress: '',
    notStarted: true
  };
  const _body = el('rcBody');
  if (_body) _body.classList.remove('ns-times', 'ns-progress');
  _rcHidePairTabs();
  const _kpiGroup = el('rcKpiGroup');
  if (_kpiGroup) _kpiGroup.style.display = 'none';
  const _emptyEl = el('rcEmptyState');
  if (_emptyEl) {
    _emptyEl.style.display = 'flex';
    const _leaveTimeEl = el('rcEmptyLeaveTime');
    if (_leaveTimeEl) _leaveTimeEl.textContent = _projLogout;
  }
  el('rcToday').innerHTML = '';
  el('rcToday').style.display = 'none';
  el('stayHint').style.display = 'none';
  el('otBanner').classList.remove('show');
  _hideDoneBanner();
  el('autostopBanner').classList.remove('show');
}

_rcMarkPairTab(); // the remembered view's tab

// ── WEEKEND STATE ─────────────────────────────────
function isWeekend() {
  const dow = nowTz().getDay(); // 0=Sun, 6=Sat
  if (dow === 0) return true;
  if (dow === 6 && (cfg().workDays || 5) < 6) return true;
  return false;
}

function _wkndDayData(lastWk) {
  const c = cfg(),
    dailySecs = c.dailyH * 3600,
    tk = todayKey();
  return lastWk.map(d => {
    // Future days and today-before-any-work must read as empty — never show stale Supabase data
    const isFuture = d.key > tk;
    const isUnworkedToday = d.key === tk && !loginDate && !dayLog(tk)?.checkoutDisplay;
    const log = isFuture || isUnworkedToday ? {} : dayLog(d.key) || {};
    const ov = log.override;
    const worked = (log.hoursWorked || 0) * 3600;
    const target = ov === 'halfday' ? dailySecs / 2 : dailySecs;
    const diff = worked - target;
    const hasLog = log.hoursWorked != null && (log.hoursWorked > 0 || ov === 'holiday' || ov === 'leave');

    let attendance = '—';
    if (ov === 'leave') attendance = 'Leave';
    else if (ov === 'holiday') attendance = 'Holiday';
    else if (ov === 'halfday') attendance = 'Half Day';
    else if (hasLog) attendance = 'Full Day';

    const skipPenalty = ov === 'holiday' || ov === 'leave';
    let penalty = '—';
    if (!skipPenalty && hasLog) penalty = diff < -300 ? '−' + dur(Math.abs(diff)) : '—';

    let surplus = '—';
    if (!skipPenalty && hasLog && diff > 60) surplus = '+' + dur(diff);

    return {
      day: d.name,
      entry: log.loginDisplay || '—',
      exit: _checkoutDisplayFromLog(log),
      attendance,
      penalty,
      totalHours: hasLog && !skipPenalty ? dur(worked) : '—',
      surplus,
      worked: !skipPenalty && hasLog ? worked : 0,
      surplusSecs: !skipPenalty && hasLog && diff > 60 ? diff : 0,
      isPenalty: !skipPenalty && hasLog && diff < -300,
      // Raw values for the Stats table (sorting, chips). The text fields above stay as they were.
      date: d.date,
      diffSecs: !skipPenalty && hasLog ? diff : 0,
      autostopped: !!log.autostopped && hasLog,
      missing: !isFuture && d.key < tk && !hasLog && !ov
    };
  });
}

// ── Badge helpers ────────────────────────────────────────────────────────
// SVG icons for each badge type (22×22, using design token colours)
const _BADGE_ICONS = {
  shield: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M12 3L4 7v5c0 5.25 3.5 9.74 8 10.74C16.5 21.74 20 17.25 20 12V7L12 3z" fill="var(--blue-bg)" stroke="var(--blue)" stroke-width="1.8" stroke-linejoin="round"/></svg>`,
  lock: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none"><rect x="5" y="11" width="14" height="10" rx="2" fill="var(--success-bg)" stroke="var(--success)" stroke-width="1.8"/><path d="M8 11V7a4 4 0 0 1 8 0v4" stroke="var(--success)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  sparkle: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none"><polygon points="12,2 14.4,8.8 21,9.3 16.2,13.7 17.6,20.3 12,16.9 6.4,20.3 7.8,13.7 3,9.3 9.6,8.8" fill="var(--warning-bg)" stroke="var(--warning)" stroke-width="1.8" stroke-linejoin="round"/></svg>`,
  zap: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none"><polygon points="13,2 4,14 11,14 10,22 20,10 13,10" fill="var(--warning-bg)" stroke="var(--warning)" stroke-width="1.8" stroke-linejoin="round"/></svg>`,
  target: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" fill="var(--blue-bg)" stroke="var(--blue)" stroke-width="1.8"/><circle cx="12" cy="12" r="4.5" stroke="var(--blue)" stroke-width="1.5" fill="none"/><circle cx="12" cy="12" r="1.5" fill="var(--blue)"/></svg>`,
  droplet: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M12 2C8.5 7.5 5 11 5 15a7 7 0 0 0 14 0c0-4-3.5-7.5-7-13z" fill="var(--blue-bg)" stroke="var(--blue)" stroke-width="1.8" stroke-linejoin="round"/></svg>`,
  scale: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none"><line x1="12" y1="3" x2="12" y2="21" stroke="var(--muted-fg)" stroke-width="1.8" stroke-linecap="round"/><path d="M5 7l4 9H1L5 7z" fill="var(--muted)" stroke="var(--muted-fg)" stroke-width="1.6" stroke-linejoin="round"/><path d="M19 7l4 9h-8l4-9z" fill="var(--muted)" stroke="var(--muted-fg)" stroke-width="1.6" stroke-linejoin="round"/><line x1="3" y1="7" x2="21" y2="7" stroke="var(--muted-fg)" stroke-width="1.6" stroke-linecap="round"/></svg>`,
  trending: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none"><polyline points="22,6 13,15 8.5,10.5 2,17" stroke="var(--success)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><polyline points="17,6 22,6 22,11" stroke="var(--success)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`
};

function _computeWeekBadge(rows, totalSurplusSecs) {
  const penaltyDays = rows.filter(r => r.isPenalty).length;
  const daysWorked = rows.filter(r => r.worked > 0).length;
  const fri = rows[4];
  const friFree = fri && (fri.attendance === 'Leave' || fri.attendance === 'Holiday');

  if (friFree && penaltyDays === 0 && daysWorked >= 3)
    return { icon: _BADGE_ICONS.shield, title: 'Friday Saver', subtitle: 'Protected your Friday leave' };
  if (daysWorked >= 4 && penaltyDays === 0 && totalSurplusSecs > 900)
    return { icon: _BADGE_ICONS.lock, title: 'Locked In', subtitle: 'Hit targets every day this week' };
  if (penaltyDays === 0 && daysWorked >= 3)
    return { icon: _BADGE_ICONS.sparkle, title: 'Clean Week', subtitle: 'No penalties this week' };
  if (totalSurplusSecs > 5400 && penaltyDays <= 1)
    return { icon: _BADGE_ICONS.zap, title: 'Early Exit', subtitle: 'Surplus hours banked smartly' };
  if (penaltyDays === 0 && daysWorked >= 2)
    return { icon: _BADGE_ICONS.target, title: 'On Time', subtitle: 'Consistent schedule this week' };
  if (totalSurplusSecs === 0 && daysWorked >= 3)
    return { icon: _BADGE_ICONS.droplet, title: 'Zero Spill', subtitle: 'No overtime this week' };
  if (daysWorked >= 3 && penaltyDays <= 1)
    return { icon: _BADGE_ICONS.scale, title: 'Balanced', subtitle: 'Stable hours across the week' };
  if (daysWorked > 0) return { icon: _BADGE_ICONS.trending, title: 'Recovering', subtitle: 'Getting back on track' };
  return null; // no data — hide card
}

function _badgeDayCircle(row, dailySecs) {
  const { day, worked, isPenalty, attendance, totalHours } = row;
  const isLeave = attendance === 'Leave' || attendance === 'Holiday';
  const isHalfDay = attendance === 'Half Day';
  const hasWork = worked > 0;
  const CX = 16,
    CY = 16,
    R = 12,
    SW = 2.5;
  const circ = 2 * Math.PI * R; // ~75.4

  let inner = '';
  if (isLeave) {
    inner =
      `<circle cx="${CX}" cy="${CY}" r="${R}" fill="var(--blue-bg)" stroke="var(--blue)" stroke-width="1.5"/>` +
      `<path d="M${CX - 4} ${CY}h8" stroke="var(--blue)" stroke-width="1.8" stroke-linecap="round"/>`;
  } else if (hasWork && !isPenalty) {
    inner =
      `<circle cx="${CX}" cy="${CY}" r="${R}" fill="var(--success-bg)" stroke="var(--success)" stroke-width="1.5"/>` +
      `<path d="M11 16.5l3 3 7-7" stroke="var(--success)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`;
  } else if (hasWork && isPenalty) {
    const pct = Math.min(0.97, worked / dailySecs);
    inner =
      `<circle cx="${CX}" cy="${CY}" r="${R}" fill="none" stroke="var(--border)" stroke-width="${SW}"/>` +
      `<circle cx="${CX}" cy="${CY}" r="${R}" fill="none" stroke="var(--warning)" stroke-width="${SW}"` +
      ` stroke-dasharray="${(pct * circ).toFixed(1)} ${circ.toFixed(1)}" stroke-linecap="round"` +
      ` transform="rotate(-90 ${CX} ${CY})"/>`;
  } else if (isHalfDay) {
    inner =
      `<circle cx="${CX}" cy="${CY}" r="${R}" fill="none" stroke="var(--border)" stroke-width="${SW}"/>` +
      `<circle cx="${CX}" cy="${CY}" r="${R}" fill="none" stroke="var(--muted-fg)" stroke-width="${SW}"` +
      ` stroke-dasharray="${(0.5 * circ).toFixed(1)} ${circ.toFixed(1)}" stroke-linecap="round"` +
      ` transform="rotate(-90 ${CX} ${CY})"/>`;
  } else {
    inner = `<circle cx="${CX}" cy="${CY}" r="${R}" fill="none" stroke="var(--border)" stroke-width="${SW}"/>`;
  }
  const hrs = totalHours && totalHours !== '—' ? totalHours : '–';
  return (
    `<div class="badge-day">` +
    `<div class="badge-day-name">${day.slice(0, 3)}</div>` +
    `<svg width="32" height="32" viewBox="0 0 32 32" fill="none">${inner}</svg>` +
    `<div class="badge-day-hrs">${hrs}</div>` +
    `</div>`
  );
}
// ─────────────────────────────────────────────────────────────────────────

// Note-field title per info type (Weekend / Holiday / Leave).
function _infoNoteTitle(type) {
  if (type === 'holiday') return 'What was it?';
  if (type === 'leave') return 'What made you take a leave?';
  if (type === 'halfday') return 'Any notes?';
  return "What're your plans?"; // weekend
}
// Auto-grow the note field: one line by default, up to 5 lines, then scroll.
function _wkndNoteAutoGrow(ta) {
  if (!ta) return;
  const cs = getComputedStyle(ta);
  const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
  const padV = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
  const bordV = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
  const maxH = Math.round(lh * 5 + padV + bordV); // cap at ~5 lines
  ta.style.height = 'auto';
  const needed = ta.scrollHeight + bordV; // scrollHeight is content+padding; add border (border-box)
  ta.style.height = Math.min(needed, maxH) + 'px';
  ta.style.overflowY = needed > maxH ? 'auto' : 'hidden';
}
// Enter submits the note; Shift+Enter inserts a line break.
function _wkndNoteKey(e, ta) {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    _submitWkndNote();
  }
}
function _submitWkndNote() {
  const noteEl = el('wkndNote');
  if (!noteEl) return;
  const val = noteEl.value.trim();
  if (!val) {
    noteEl.focus();
    return;
  }
  const key = noteEl.dataset.key;
  saveWkndNote(val);
  // Fade the input out, then render the dashed card with a fade-in
  const noteWrap = el('wkndNoteWrap');
  const showCard = () => {
    renderWeekendState(key, 'weekend');
    const card = el('wkndOverrideInfoCard');
    if (card) {
      card.classList.remove('wknd-swap-in');
      void card.offsetWidth;
      card.classList.add('wknd-swap-in');
    }
  };
  if (noteWrap) {
    noteWrap.classList.add('wknd-swap-out');
    setTimeout(() => {
      noteWrap.classList.remove('wknd-swap-out');
      showCard();
    }, 160);
  } else {
    showCard();
  }
}
function _editWkndNote(key) {
  openDayEditModal(key, true, true);
}
// Week offset of a date key relative to the current week (0 = this week).
function _weekOffsetForKey(key) {
  const d = new Date(key + 'T12:00');
  const dow = d.getDay();
  const mon = new Date(d);
  mon.setDate(d.getDate() + (dow === 0 ? -6 : 1 - dow));
  mon.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayDow = today.getDay();
  const thisMon = new Date(today);
  thisMon.setDate(today.getDate() + (todayDow === 0 ? -6 : 1 - todayDow));
  return Math.round((mon - thisMon) / (7 * 86400000));
}
// Title + subtitle per info type and tense (past / present / future).
function _infoTitles(type, when) {
  const sunday = (cfg().workDays || 5) >= 6; // 6-day week → only Sunday is off
  if (type === 'holiday') {
    return { title: 'Holiday', sub: 'No work on this day.' };
  }
  if (type === 'leave') {
    return { title: 'On Leave', sub: 'A full day off.' };
  }
  if (type === 'halfday') {
    return { title: 'Half Day', sub: 'Working a partial day.' };
  }
  // weekend
  return { title: sunday ? 'Sunday' : 'Weekend', sub: "You're done with the week." };
}
function saveWkndNote(val) {
  const k = el('wkndNote')?.dataset.key;
  if (!k) return;
  const log = dayLog(k) || {};
  const v = (val || '').trim();
  if (v === (log.note || '')) return; // no change → skip write/sync
  const ts = new Date().toISOString();
  _setNoteDirty(k); // guard against pullAll race before push lands
  if (v) {
    saveDayLogAndSync(k, { ...log, note: v, lastUpdated: ts });
  } else {
    const u = { ...log };
    delete u.note;
    u.lastUpdated = ts;
    saveDayLogAndSync(k, u);
  }
}

function renderWeekendState(key, type) {
  type = type || 'weekend';
  const tk = todayKey();
  const isWkndSlot = !key || key === '__wknd__';
  const noteKey = isWkndSlot ? tk : key;
  // Tense: a whole weekend (both Sat & Sun) shares the current week's tense, so
  // "tomorrow's Sunday" reads as the current weekend, not an upcoming one. Holiday
  // and Leave stay day-based (each is a single specific day).
  let when;
  if (isWkndSlot) {
    when = 'present';
  } else if (type === 'weekend') {
    const woff = _weekOffsetForKey(key);
    when = woff < 0 ? 'past' : woff > 0 ? 'future' : 'present';
  } else {
    when = key < tk ? 'past' : key > tk ? 'future' : 'present';
  }

  // ── Title / subtitle / note (varies by Weekend vs Holiday vs Leave) ──
  const ti = _infoTitles(type, when);
  if (el('wkndPageTitle')) el('wkndPageTitle').textContent = ti.title;
  if (el('wkndPageSubtitle')) el('wkndPageSubtitle').textContent = ti.sub;
  if (el('wkndNoteTitle')) el('wkndNoteTitle').textContent = _infoNoteTitle(type);
  // ── Info card + note ────────────────────────────────────────────────
  const _infoCard = el('wkndOverrideInfoCard');
  const _isOverride = type !== 'weekend';
  // Weekend with a saved note shows a dashed card like holiday/leave
  const _hasWkndNote = !_isOverride && !!dayLog(noteKey)?.note?.trim();

  // Note textarea: hidden for overrides or when weekend note already saved
  const _noteWrap = el('wkndNoteWrap');
  if (_noteWrap) _noteWrap.style.display = _isOverride || _hasWkndNote ? 'none' : '';

  // Override mode: note textarea fills remaining card height — skip auto-grow
  const _wkndView = el('weekendView');
  if (_wkndView) _wkndView.classList.toggle('override-mode', type !== 'weekend');
  const noteEl = el('wkndNote');
  if (noteEl) {
    noteEl.dataset.key = noteKey;
    noteEl.value = dayLog(noteKey)?.note || '';
    if (type === 'weekend') _wkndNoteAutoGrow(noteEl);
    else noteEl.style.height = ''; // let flex handle height
  }

  // Subtitle: hidden for overrides and for weekends with a saved note
  const _subtitleEl = el('wkndPageSubtitle');
  if (_subtitleEl) _subtitleEl.style.display = _isOverride || _hasWkndNote ? 'none' : '';

  // Title: "Weekend" when note card is showing, otherwise normal greeting
  if (el('wkndPageTitle')) el('wkndPageTitle').textContent = _hasWkndNote ? 'Weekend' : ti.title;

  // Timing line (halfday only)
  const _timingEl = el('wkndCardTiming');
  if (_timingEl) {
    if (_isOverride && type === 'halfday') {
      const _ld = dayLog(key);
      const _sd = getShiftDefaults();
      const _login = _ld?.loginDisplay || _sd.start || '';
      const _logout = _ld?.checkoutDisplay || _sd.end || '';
      const _t = [_login, _logout].filter(Boolean).join(' → ');
      _timingEl.textContent = _t;
      _timingEl.style.display = _t ? '' : 'none';
    } else {
      _timingEl.style.display = 'none';
    }
  }

  // Note text inside card (for override types and weekends with a saved note)
  const _cardNoteEl = el('wkndCardNote');
  if (_cardNoteEl) {
    const _noteText = _isOverride ? dayLog(key)?.note || '' : dayLog(noteKey)?.note?.trim() || '';
    if (_hasWkndNote) {
      _cardNoteEl.textContent = _noteText;
      _cardNoteEl.style.display = '';
    } else if (_isOverride && _noteText) {
      _cardNoteEl.textContent = _noteText;
      _cardNoteEl.style.color = '';
      _cardNoteEl.style.opacity = '';
      _cardNoteEl.style.display = '';
    } else if (_isOverride) {
      _cardNoteEl.innerHTML = `<span style="display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--muted-fg);opacity:.55;cursor:pointer" data-on-mouseover="h745d1ed038" data-on-mouseout="h9ca1463baf"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>add description</span>`;
      const _ph = _cardNoteEl.querySelector('span');
      if (_ph)
        _ph.onclick = e => {
          e.stopPropagation();
          openDayEditModal(key, true);
        };
      _cardNoteEl.style.color = '';
      _cardNoteEl.style.opacity = '';
      _cardNoteEl.style.display = '';
    } else {
      _cardNoteEl.style.display = 'none';
    }
  }

  // Dashed + clickable for overrides and weekends with a saved note
  const _showDashedCard = _isOverride || _hasWkndNote;
  if (_infoCard) {
    _infoCard.classList.toggle('override-info-editable', _showDashedCard);
    _infoCard.style.padding = _showDashedCard ? '' : '8px 0 18px';
    _infoCard.onclick = _isOverride ? () => openDayEditModal(key) : _hasWkndNote ? () => _editWkndNote(noteKey) : null;
  }

  // Stats + badge only shown on actual weekend days, not on weekday overrides
  const _isWeekendType = type === 'weekend';
  const statsSection = el('wkndStatsSection');
  if (statsSection) statsSection.style.display = _isWeekendType ? '' : 'none';
  // Weekend summary on: View Stats shows below the Home card (#50).
  el('weekendView')?.classList.toggle('ws-on', _isWeekendType);

  // For Holiday / Leave: hide WH stat rows (rc-numbers, progress bar, IO cards).
  // Half Day keeps them visible — user may still work a partial day.
  const _hideStats = type === 'holiday' || type === 'leave';
  ['rcNumbers', 'rcToday', 'stayHint', 'otBanner', 'doneBanner', 'autostopBanner'].forEach(id => {
    const _e = el(id);
    if (_e) _e.style.display = _hideStats ? 'none' : '';
  });
  // Also hide the rc-numbers wrapper (uses class, not id)
  const _rcNum = document.querySelector('.rc-numbers');
  if (_rcNum) _rcNum.style.display = _hideStats ? 'none' : '';

  const badgeCard = el('wkndBadgeCard');
  if (!_isWeekendType) {
    if (badgeCard) badgeCard.style.display = 'none';
  } else {
    const wk = week(daySelectorWeekOffset);
    const mon = wk[0].date,
      fri = wk[wk.length - 1].date;
    const rows = _wkndDayData(wk);
    const totalSurplus = rows.reduce((s, r) => s + r.surplusSecs, 0);

    const badge = _computeWeekBadge(rows, totalSurplus);
    if (badge && badgeCard) {
      el('wkndBadgeIcon').innerHTML = badge.icon;
      el('wkndBadgeTitle').textContent = badge.title;
      el('wkndBadgeSubtitle').textContent = badge.subtitle;
      const c = cfg(),
        dailySecs = c.dailyH * 3600;
      const daysEl = el('wkndBadgeDays');
      if (daysEl) daysEl.innerHTML = rows.map(r => _badgeDayCircle(r, dailySecs)).join('');
      badgeCard.style.display = '';
    } else if (badgeCard) {
      badgeCard.style.display = 'none';
    }
  }
  // Weekends: the summary card replaces the title, note field and rings
  // (approved 2026-11-14). Holiday / Leave / Half Day keep the view above.
  const _sum = el('wkndSum');
  const _edLog = dayLog(key) || {};
  const _edCard =
    !_isWeekendType &&
    !!key &&
    key !== '__wknd__' &&
    key <= tk &&
    (type !== 'halfday' || key < tk || !!_edLog.checkoutDisplay);
  if (_sum && _edCard) {
    const _w = _edLog.hoursWorked != null ? Math.round(_edLog.hoursWorked * 3600) : 0;
    _sum.style.display = '';
    _sum.innerHTML = _endedDayCardHtml({
      key,
      type,
      worked: _w,
      target: type === 'halfday' ? cfg().dailyH * 1800 : null,
      login: _w ? _loginDisplayFromLog(_edLog) : '',
      out: _w ? _checkoutDisplayFromLog(_edLog) : '',
      note: (_edLog.note || '').trim()
    });
    _bindEndedCard(_sum, key);
    if (_infoCard) _infoCard.style.display = 'none';
    ['rcNumbers', 'rcToday', 'stayHint', 'otBanner'].forEach(id => {
      const _e = el(id);
      if (_e) _e.style.display = 'none';
    });
    const _rn = document.querySelector('.rc-numbers');
    if (_rn) _rn.style.display = 'none';
  } else if (_sum) {
    _sum.style.display = _isWeekendType ? '' : 'none';
    if (_isWeekendType) {
      if (_infoCard) _infoCard.style.display = 'none';
      if (_noteWrap) _noteWrap.style.display = 'none';
      if (badgeCard) badgeCard.style.display = 'none';
      _renderWkndSummary(noteKey, ti, when);
    } else if (_infoCard) _infoCard.style.display = '';
  }
}

// ── WEEKEND SUMMARY CARD (approved 2026-11-14) ──────────────────────────
// One hero, the week's total; a chip against the week's target; tiny bars,
// one per work day (hover / drag / arrow keys roll the caption to that day,
// tap opens it); the weekend note. View Stats stays the existing button below.
let _wkndNoteEditing = false;
const _WKND_SVG = d =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const _WKND_ICON = {
  armchair:
    '<path d="M19 9V6a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v3"/><path d="M3 16a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5a2 2 0 0 0-4 0v1.5a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5V11a2 2 0 0 0-4 0z"/><path d="M5 18v2M19 18v2"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  note: '<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z"/><path d="M9 13h6M9 17h3"/>'
};
// The week's total against its target, in the chip's words.
const _wsGap = secs => wkSigned(secs).slice(1); // "58mins", "1h 13mins", "1min"
function _wkndWeekChip(totalSecs, targetSecs) {
  if (!(targetSecs > 0)) return null;
  // Just the gap, in the week card's words (user, 2026-11-14): "58mins short",
  // "1h 13mins short", "32mins over", or "On target".
  const diff = totalSecs - targetSecs;
  if (diff < -300) return { text: `${_wsGap(_minsGap(targetSecs, totalSecs))} short`, tone: '' };
  if (diff <= 300) return { text: 'On target', tone: 'ok' };
  return { text: `${_wsGap(_minsGap(totalSecs, targetSecs))} over`, tone: 'ok' };
}
// A finger landing anywhere outside a chart puts it back to its resting view.
// One listener per chart; it removes itself once the chart is replaced.
function _chartTapAway(chart, cb) {
  const h = e => {
    if (!chart.isConnected) {
      document.removeEventListener('pointerdown', h, true);
      return;
    }
    if (e.pointerType !== 'mouse' && !chart.contains(e.target)) cb();
  };
  document.addEventListener('pointerdown', h, true);
}
// Saturday / Sunday of the same week that aren't workdays but have hours logged
// (up to today). Pure, so it can be tested.
function _wkndExtraDays(base, tk) {
  if (!base.length) return [];
  const mon = base[0].date,
    have = new Set(base.map(d => d.key)),
    out = [];
  for (const i of [5, 6]) {
    const d = new Date(mon);
    d.setDate(mon.getDate() + i);
    const key = dateKey(d);
    if (have.has(key) || key > tk) continue;
    if ((dayLog(key)?.hoursWorked || 0) > 0) out.push({ key, name: FULL_DAYS_EN[d.getDay()], date: d, extra: true });
  }
  return out;
}
// Longest day / Average / Shortest day for the weekend card (#74): only days with
// hours count (not Leave, Holiday, no entry or a worked weekend day), and the row
// shows only when it says something: 2+ such days, 30+ minutes between longest and shortest.
function _wkndKpis(secs, skip) {
  const w = secs.map((s, i) => ({ s, i })).filter(x => x.s > 0 && !skip[x.i]);
  if (w.length < 2) return null;
  let max = w[0],
    min = w[0];
  for (const x of w) {
    if (x.s > max.s) max = x;
    if (x.s < min.s) min = x;
  }
  if (max.s - min.s < 1800) return null;
  return { max, min, avg: Math.round(w.reduce((a, x) => a + x.s, 0) / w.length), n: w.length };
}
function _renderWkndSummary(noteKey, ti, when) {
  const box = el('wkndSum');
  if (!box) return;
  // The week's workdays, plus any weekend day (outside the work week) that has
  // hours: worked anyway, it gets its own bar and counts in the total as extra.
  // The weekly target stays the workdays' target.
  const base = week(daySelectorWeekOffset),
    tk = todayKey();
  const wk = [...base, ..._wkndExtraDays(base, tk)],
    rows = _wkndDayData(wk);
  const c = cfg(),
    daily = c.dailyH * 3600;
  const secs = wk.map(d => (d.key > tk ? 0 : Math.round((dayLog(d.key)?.hoursWorked || 0) * 3600)));
  const total = secs.reduce((a, b) => a + b, 0);
  const weekChip = _wkndWeekChip(total, adjustedWeeklyTarget(base));
  const FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const mon = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  // Plot: the dashed line marks this week's longest day (not a fixed target or a
  // limit, user 2026-11-14); bars scale so that day sits just under the top.
  const best = Math.max(0, ...secs);
  const top = best > 0 ? best * 1.12 : daily;
  const bars = rows
    .map((r, i) => {
      // Leave / Holiday: a striped bar at about a half day's height (marks the day
      // off without competing with worked days). No entry: only the baseline.
      const att = r.attendance,
        rest = att === 'Leave' || att === 'Holiday',
        off = !rest && secs[i] === 0;
      const cls = rest ? 'rest' : off ? 'off' : '';
      const h = rest
        ? Math.min(100, Math.round((daily / 2 / top) * 100))
        : off
          ? 0
          : Math.max(6, Math.round((secs[i] / top) * 100));
      const hatch = rest ? '<svg class="ws-hatch" aria-hidden="true"><rect width="100%" height="100%"/></svg>' : '';
      return `<span class="ws-bar ${cls}" data-i="${i}" tabindex="0" role="img" style="--h:${h}%;--d:${i * 60}ms"><i>${hatch}</i><b class="ws-l" aria-hidden="true">${FULL[wk[i].date.getDay()][0]}</b></span>`;
    })
    .join('');
  const note = dayLog(noteKey)?.note?.trim() || '';
  const noteHtml = _wkndNoteEditing
    ? `<div class="ws-edit"><textarea class="ws-ta" rows="2" maxlength="240" placeholder="${_infoNoteTitle('weekend')}" aria-label="Weekend note"></textarea><div class="ws-acts"><button type="button" class="btn-secondary" data-ws="cancel">Cancel</button><button type="button" class="btn btn-primary" data-ws="save">Save</button></div></div>`
    : `<button type="button" class="ws-note${note ? ' has' : ''}" data-ws="note">${_WKND_SVG(note ? _WKND_ICON.note : _WKND_ICON.plus)}<span></span></button>`;
  const chipHtml = (text, tone, check) =>
    `<span class="rc-desc-chip pill${tone ? ' ' + tone : ''} ws-chip">${check ? _WKND_SVG(_WKND_ICON.check) : ''}${text}</span>`;
  const weekRow = weekChip ? chipHtml(weekChip.text, weekChip.tone, weekChip.tone === 'ok') : '';
  const kpi = _wkndKpis(
    secs,
    rows.map((r, i) => r.attendance === 'Leave' || r.attendance === 'Holiday' || !!wk[i].extra)
  );
  const kpiHtml = kpi
    ? `<div class="sx-kpis ws-kpis">${[
        ['max', 'Longest day', kpi.max.s],
        ['avg', 'Average', kpi.avg],
        ['min', 'Shortest day', kpi.min.s]
      ]
        .map(
          ([k, l, v]) =>
            `<div class="sx-kp" data-k="${k}" tabindex="0"><span>${l}</span><b>${_rcRemainingFmt(v)}</b></div>`
        )
        .join('')}</div>`
    : '';
  box.innerHTML = `<div class="ws-card">
          <div class="ws-cap">This week</div>
          <div class="ws-sumrow"><div class="ws-total"></div><div class="ws-vary" aria-live="polite">${weekRow}</div></div>
          <div class="ws-chart">
            <div class="ws-plot">
              <span class="ws-grid" style="bottom:50%"></span>
              ${best > 0 ? `<span class="ws-target" style="bottom:${Math.round((best / top) * 100)}%"><em>${_rcRemainingFmt(best)}</em></span>` : ''}
              <div class="ws-bars" role="group" aria-label="Hours by day">${bars}</div>
            </div>
          </div>
          ${kpiHtml}
          ${noteHtml}
        </div>`;
  // The variable row: the week's verdict, or, while a bar is hovered, that
  // day's type chip and its own verdict (no date: the bar and strip say which).
  const vary = box.querySelector('.ws-vary'),
    barsEl = box.querySelector('.ws-bars');
  // The big number: the week's total, or the hovered day's hours, rolling
  // between them with NumberFlow (the Today panel's rolling numbers).
  const hero = box.querySelector('.ws-total');
  const heroSecs = total;
  // Always "Xh YYm" (even "0h 00m"): NumberFlow rolls between numbers of the
  // same shape, so a day off rolls down to zero instead of snapping.
  const heroText = v => {
    const m = Math.floor(v / 60);
    return `${Math.floor(m / 60)}h ${p2(m % 60)}m`;
  };
  const rollTo = v => {
    if (v === hero._secs) return;
    hero._secs = v;
    _odoSet(hero, heroText(v));
  };
  hero._nf = null;
  rollTo(total);
  _loadLib('numberflow').then(
    () => {
      if (!hero._nf) _odoSet(hero, heroText(hero._secs));
    },
    () => {}
  );
  const TYPE = { 'Half Day': ['Half Day', 'teal'], 'Leave': ['On Leave', 'blue'], 'Holiday': ['Holiday', 'orchid'] };
  const noteBtn = box.querySelector('[data-ws="note"]');
  const paintNote = (text, has) => {
    if (!noteBtn) return;
    noteBtn.classList.toggle('has', has);
    noteBtn.innerHTML = _WKND_SVG(has ? _WKND_ICON.note : _WKND_ICON.plus) + '<span></span>';
    noteBtn.querySelector('span').textContent = text;
  };
  const cap = box.querySelector('.ws-cap');
  const rest = () => {
    vary.innerHTML = weekRow;
    if (cap) cap.textContent = 'This week';
    paintNote(note || _infoNoteTitle('weekend'), !!note);
    rollTo(heroSecs);
    barsEl.querySelectorAll('.ws-bar').forEach(b => b.classList.remove('hot'));
    _wsLine(best);
  };
  // The dashed line: the longest day by default; a KPI moves it to its own value.
  const tgtEl = box.querySelector('.ws-target');
  const _wsLine = v => {
    if (!tgtEl || !v) return;
    tgtEl.style.bottom = `${Math.round((v / top) * 100)}%`;
    tgtEl.querySelector('em').textContent = _rcRemainingFmt(v);
  };
  const show = i => {
    const r = rows[i],
      att = r.attendance,
      log = dayLog(wk[i].key) || {};
    const [label, tone] = wk[i].extra ? ['Weekend', ''] : TYPE[att] || [secs[i] ? 'Full Day' : 'No entry', ''];
    const typeChip = `<span class="dt-chip"${tone ? ` style="--dt:var(--${tone})"` : ''}>${label}</span>`;
    // Start and end of that day, when it has both.
    const inT = secs[i] ? _loginDisplayFromLog(log) : '',
      outT = secs[i] ? _checkoutDisplayFromLog(log) : '';
    const times = inT && outT && outT !== '—' ? chipHtml(`${inT} – ${outT}`, '') : '';
    let verdict = '';
    if (wk[i].extra) verdict = chipHtml('All extra', '');
    else if (att === 'Leave' || att === 'Holiday') verdict = chipHtml('No hours', '');
    else if (secs[i]) {
      const tgt = att === 'Half Day' ? daily / 2 : daily,
        d = secs[i] - tgt;
      verdict =
        Math.abs(d) <= 300
          ? chipHtml('On target', 'ok', true)
          : d < 0
            ? chipHtml(`${_wsGap(_minsGap(tgt, secs[i]))} short`, '')
            : chipHtml(`${_wsGap(_minsGap(secs[i], tgt))} over`, 'warn');
    }
    vary.innerHTML = typeChip + times + verdict;
    if (cap) cap.textContent = `${FULL[wk[i].date.getDay()]}, ${mon(wk[i].date)}`;
    rollTo(secs[i]);
    // That day's note, if it has one; otherwise the weekend note stays.
    const dn = (log.note || '').trim();
    if (dn) paintNote(dn, true);
    else paintNote(note || _infoNoteTitle('weekend'), !!note);
    barsEl.querySelectorAll('.ws-bar').forEach((b, j) => b.classList.toggle('hot', j === i));
  };
  barsEl.querySelectorAll('.ws-bar').forEach(b => {
    const i = +b.dataset.i,
      d = wk[i].date;
    b.setAttribute('aria-label', `${FULL[d.getDay()]}, ${mon(d)}: ${secs[i] ? durWorked(secs[i]) : 'no hours'}`);
    b.addEventListener('mouseenter', () => show(i));
    b.addEventListener('focus', () => show(i));
    b.addEventListener('keydown', e => {
      const all = [...barsEl.querySelectorAll('.ws-bar')];
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        all[Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowRight' ? 1 : -1)))].focus();
      }
      if (e.key === 'Escape') {
        b.blur();
        rest();
      }
    });
  });
  barsEl.addEventListener('mouseleave', () => {
    if (!barsEl.contains(document.activeElement)) rest();
  });
  // Longest / Shortest light up their day; Average shows the line at the average.
  box.querySelectorAll('.ws-kpis .sx-kp').forEach(k => {
    const on = () => {
      if (k.dataset.k === 'avg') {
        rest();
        if (cap) cap.textContent = `Average of ${kpi.n} days`;
        rollTo(kpi.avg);
        _wsLine(kpi.avg);
      } else {
        const x = kpi[k.dataset.k];
        show(x.i);
        if (cap)
          cap.textContent = `${k.dataset.k === 'max' ? 'Longest' : 'Shortest'} day · ${FULL[wk[x.i].date.getDay()]}`;
        _wsLine(x.s);
      }
    };
    k.addEventListener('mouseenter', on);
    k.addEventListener('focus', on);
    k.addEventListener('mouseleave', rest);
    k.addEventListener('blur', rest);
  });
  barsEl.addEventListener('focusout', e => {
    if (!barsEl.contains(e.relatedTarget)) rest();
  });
  // Touch: a sideways drag scrubs; lifting the finger puts the week back.
  // Touch: a tap (or a sideways drag) picks a day and it STAYS picked. Tap the
  // same bar again, or anywhere outside the chart, to put the week back.
  let picked = -1,
    moved = false;
  const touchAt = x => {
    const r = barsEl.getBoundingClientRect();
    return Math.max(0, Math.min(rows.length - 1, Math.floor(((x - r.left) / r.width) * rows.length)));
  };
  barsEl.addEventListener(
    'touchstart',
    () => {
      moved = false;
    },
    { passive: true }
  );
  barsEl.addEventListener(
    'touchmove',
    e => {
      moved = true;
      picked = touchAt(e.touches[0].clientX);
      show(picked);
    },
    { passive: true }
  );
  barsEl.addEventListener('touchend', e => {
    if (moved) return;
    const i = touchAt(e.changedTouches[0].clientX);
    if (i === picked) {
      picked = -1;
      rest();
    } else {
      picked = i;
      show(i);
    }
    e.preventDefault(); // no emulated mouse events after the tap
  });
  _chartTapAway(barsEl, () => {
    if (picked >= 0) {
      picked = -1;
      rest();
    }
  });
  requestAnimationFrame(() => requestAnimationFrame(() => barsEl.classList.add('grown')));
  // Note: tap the box to write; Save keeps it, Cancel leaves it as it was.
  const nb = box.querySelector('[data-ws="note"]');
  if (nb) {
    nb.querySelector('span').textContent = note || _infoNoteTitle('weekend');
    nb.addEventListener('click', () => {
      _wkndNoteEditing = true;
      _renderWkndSummary(noteKey, ti, when);
    });
  }
  const ta = box.querySelector('.ws-ta');
  if (ta) {
    ta.value = note;
    setTimeout(() => {
      _wkndNoteAutoGrow(ta);
      ta.focus();
    }, 30);
    ta.addEventListener('input', () => _wkndNoteAutoGrow(ta)); // grows to 5 lines, then scrolls
    const done = save => {
      if (save) {
        if (el('wkndNote')) el('wkndNote').dataset.key = noteKey;
        saveWkndNote(ta.value);
      }
      _wkndNoteEditing = false;
      _renderWkndSummary(noteKey, ti, when);
    };
    box.querySelector('[data-ws="save"]').addEventListener('click', () => done(true));
    box.querySelector('[data-ws="cancel"]').addEventListener('click', () => done(false));
    ta.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        done(true);
      }
      if (e.key === 'Escape') done(false);
    });
  }
}

// ── STATISTICS CARD (#7, approved 2026-11-14) ───────────────────────────
// Always at the bottom of Home. Week | Month, a period row, the daily
// average as the headline, the bars (same chart language as the weekend
// card), and Longest day / Average / Shortest day under the chart.
// Adapted from uiarc bar-chart (scrub the plot, the headline is the
// readout), segmented-control (gliding selection) and dropdown-menu.
let _sxRange = 'week',
  _sxWeek = 0,
  _sxPer = 'cycle',
  _sxMenu = false;
const _SX_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const _SX_DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const _sxMd = d => `${_SX_MON[d.getMonth()]} ${d.getDate()}`;
// The salary cycle's first day of the month (1–28). Day 1 = calendar month.
function _salaryCycleStart(c) {
  const s = +(c || cfg()).salaryCycleStart,
    max = _salaryCycleLen(c) ? 31 : 28;
  return s >= 1 && s <= max ? Math.floor(s) : 1;
}
// A custom cycle's length in days (#58: a picked date + 30 days), or 0 for a month-based cycle.
function _salaryCycleLen(c) {
  const n = +(c || cfg()).salaryCycleLen;
  return n >= 7 && n <= 62 ? Math.floor(n) : 0;
}
// The cycle's last day of the month (1–31). Default: the day before the start
// (the last day of the month when the cycle starts on the 1st).
function _salaryCycleEnd(c) {
  const s = _salaryCycleStart(c),
    e = +(c || cfg()).salaryCycleEnd;
  return e >= 1 && e <= 31 ? Math.floor(e) : s === 1 ? 31 : s - 1;
}
// The Month tab's three periods around `now`: { from, to, name, sub }.
function _statsPeriod(kind, now, startDay, endDay, len) {
  const y = now.getFullYear(),
    m = now.getMonth(),
    d0 = new Date(y, m, now.getDate());
  let from, to, name;
  if (kind === 'last30') {
    from = new Date(y, m, now.getDate() - 29);
    to = d0;
    name = 'Last 30 Days';
  } else if (kind === 'month') {
    from = new Date(y, m, 1);
    to = new Date(y, m + 1, 0);
    name = 'This Month';
  } else if (len > 0) {
    // Custom (#58): starts on startDay each month (clamped to short months) and runs `len` days.
    const at = (yy, mm) => new Date(yy, mm, Math.min(startDay, new Date(yy, mm + 1, 0).getDate()));
    from = at(y, m);
    if (from > d0) from = at(y, m - 1);
    to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + len - 1);
    if (to < d0) {
      from = new Date(to.getFullYear(), to.getMonth(), to.getDate() + 1);
      to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + len - 1);
    }
    name = 'Salary Cycle';
  } else {
    const s = startDay >= 1 && startDay <= 28 ? startDay : 1;
    from = now.getDate() >= s ? new Date(y, m, s) : new Date(y, m - 1, s);
    // Ends on endDay of the same month (cycle from the 1st) or of the next
    // month, clamped to that month's length.
    const e = endDay >= 1 && endDay <= 31 ? endDay : s === 1 ? 31 : s - 1,
      mo = from.getMonth() + (s === 1 ? 0 : 1);
    to = new Date(from.getFullYear(), mo, Math.min(e, new Date(from.getFullYear(), mo + 1, 0).getDate()));
    name = 'Salary Cycle';
  }
  return { from, to, name, sub: `${_sxMd(from)} – ${_sxMd(to)}` };
}
// One bar per work day. kind: work | half | leave | holiday | none | later
// ("later" = still ahead, or today while it's still going).
function _statsRows(dates) {
  const tk = todayKey(),
    daily = cfg().dailyH * 3600;
  return dates.map(d => {
    const key = dateKey(d),
      log = dayLog(key) || {},
      ov = log.override;
    const secs = Math.round((log.hoursWorked || 0) * 3600);
    const ended = !loginDate && _checkoutDisplayFromLog(log) !== '—';
    if (key > tk || (key === tk && !ended && ov !== 'leave' && ov !== 'holiday'))
      return { key, date: d, kind: 'later', secs: 0, tgt: daily };
    if (ov === 'leave' || ov === 'holiday') return { key, date: d, kind: ov, secs, tgt: 0, log };
    if (!secs) return { key, date: d, kind: 'none', secs: 0, tgt: daily, log };
    return {
      key,
      date: d,
      kind: ov === 'halfday' ? 'half' : 'work',
      secs,
      tgt: ov === 'halfday' ? daily / 2 : daily,
      log
    };
  });
}
// Longest / average / shortest over worked days only (leave, holiday and
// no-entry days don't count). null when nothing was worked.
function _statsSummary(rows) {
  const w = rows.map((r, i) => ({ r, i })).filter(x => (x.r.kind === 'work' || x.r.kind === 'half') && x.r.secs > 0);
  if (!w.length) return null;
  let iMax = w[0].i,
    iMin = w[0].i;
  for (const x of w) {
    if (x.r.secs > rows[iMax].secs) iMax = x.i;
    if (x.r.secs < rows[iMin].secs) iMin = x.i;
  }
  const sum = w.reduce((a, x) => a + x.r.secs, 0),
    tgt = w.reduce((a, x) => a + x.r.tgt, 0);
  return {
    n: w.length,
    avg: Math.round(sum / w.length),
    avgTgt: Math.round(tgt / w.length),
    max: rows[iMax].secs,
    iMax,
    min: rows[iMin].secs,
    iMin
  };
}
// Month date labels (same rule for every period and Mon–Sat): the first bar,
// each month change, the last bar and each Monday, in that priority; drop any
// that would sit closer than `gap` px to one already placed.
function _statsDateLabels(dates, width, gap = 52) {
  const n = dates.length;
  if (!n) return [];
  const slot = width / n,
    cand = [];
  dates.forEach((d, i) => {
    const mo = i > 0 && d.getMonth() !== dates[i - 1].getMonth();
    const pr = i === 0 ? 0 : mo ? 1 : i === n - 1 ? 2 : d.getDay() === 1 ? 3 : -1;
    if (pr >= 0) cand.push({ i, pr, mo: i === 0 || mo, cx: (i + 0.5) * slot });
  });
  cand.sort((a, b) => a.pr - b.pr || a.i - b.i);
  const placed = [];
  for (const c of cand) if (placed.every(q => Math.abs(q.cx - c.cx) >= gap)) placed.push(c);
  return placed.sort((a, b) => a.i - b.i);
}
// A day's (or the average's) gap to its target, in the week card's words.
function _statsVerdict(secs, tgt) {
  if (!(tgt > 0)) return null;
  const d = secs - tgt;
  if (Math.abs(d) <= 300) return { text: 'On target', tone: 'ok' };
  return d < 0
    ? { text: `${_wsGap(_minsGap(tgt, secs))} short`, tone: '' }
    : { text: `${_wsGap(_minsGap(secs, tgt))} over`, tone: 'warn' };
}
// ── PAYROLL (#41, approved 2026-11-14; picker redesigned as #58, 2026-11-15) ──
// Settings › General › Payroll: the Salary Cycle (uiarc date-range-picker
// with presets) and Penalty Reminders.
const _ord = n =>
  n +
  (n % 10 === 1 && n % 100 !== 11
    ? 'st'
    : n % 10 === 2 && n % 100 !== 12
      ? 'nd'
      : n % 10 === 3 && n % 100 !== 13
        ? 'rd'
        : 'th');
// Presets: the day of the month a cycle starts on. Custom = any picked date
// + 30 days (the picked date is day 1).
const _SC_PRESETS = [
  [1, 'Start of the Month'],
  [5, '5th Day'],
  [7, '7th Day']
];
const _SC_CUSTOM_LEN = 30;
// The cycle that contains `now` for a preset start day: the 1st runs to the
// month's end, any other day to the day before it next month.
function _scPresetRange(day, now) {
  const y = now.getFullYear(),
    m = now.getMonth();
  const from = now.getDate() >= day ? new Date(y, m, day) : new Date(y, m - 1, day);
  const to =
    day === 1
      ? new Date(from.getFullYear(), from.getMonth() + 1, 0)
      : new Date(from.getFullYear(), from.getMonth() + 1, day - 1);
  return { from, to };
}
// A custom cycle: `len` days from the picked date.
function _scCustomRange(from, len = _SC_CUSTOM_LEN) {
  return { from, to: new Date(from.getFullYear(), from.getMonth(), from.getDate() + len - 1) };
}
// Which preset a saved cycle is (its start day), or 0 for Custom.
function _scPresetOf(start, end, len) {
  return !len && _SC_PRESETS.some(([d]) => d === start) && end === (start === 1 ? 31 : start - 1) ? start : 0;
}
// The row value: the preset's name, or "Custom · Nov 12".
function _cycleValue(start, end, len, from) {
  const p = _scPresetOf(start, end, len);
  if (p) return _SC_PRESETS.find(([d]) => d === p)[1];
  return from ? `Custom · ${_SX_MON[from.getMonth()]} ${from.getDate()}` : `${_ord(start)} – ${_ord(end)}`;
}
const _scDays = (a, b) =>
  Math.round(
    (new Date(b.getFullYear(), b.getMonth(), b.getDate()) - new Date(a.getFullYear(), a.getMonth(), a.getDate())) /
      864e5
  ) + 1;
function _scLabel(d) {
  return `${_SX_MON[d.getMonth()]} ${d.getDate()}`;
}
const _cycleNow = (c, now = nowTz()) =>
  _statsPeriod('cycle', now, _salaryCycleStart(c), _salaryCycleEnd(c), _salaryCycleLen(c));

function renderPayrollRow() {
  const c = cfg(),
    p = _cycleNow(c);
  if (el('scValue'))
    el('scValue').textContent = _cycleValue(_salaryCycleStart(c), _salaryCycleEnd(c), _salaryCycleLen(c), p.from);
  if (el('scTip'))
    el('scTip').textContent =
      `This cycle runs ${_scLabel(p.from)} to ${_scLabel(p.to)}. The Action Center's This Month follows it, and 5pm reminds you to resolve penalties before it closes.`;
  if (el('inpPenRemind')) el('inpPenRemind').checked = c.penaltyReminders !== false;
}

// ── Salary Cycle picker (#58) ──
// Desktop: a panel that grows out of the row. Phones: a bottom sheet with
// the presets as chips and one month at a time.
let _sc = null; // { from, to, preset (start day, or 0 = Custom), view }
function openSalaryCycle() {
  const c = cfg(),
    p = _cycleNow(c);
  _sc = {
    from: p.from,
    to: p.to,
    preset: _scPresetOf(_salaryCycleStart(c), _salaryCycleEnd(c), _salaryCycleLen(c)),
    view: new Date(p.from.getFullYear(), p.from.getMonth(), 1)
  };
  _scRender();
  const ov = el('salaryOverlay'),
    dlg = ov.querySelector('.dialog'),
    row = el('scRow');
  // Desktop: anchored under the row, right-aligned to it; above it when there's no room below.
  const pop = window.innerWidth > 640 && row;
  ov.classList.toggle('sc-pop', !!pop);
  if (pop) {
    const r = row.getBoundingClientRect(),
      w = Math.min(720, window.innerWidth - 24);
    dlg.style.width = w + 'px';
    dlg.style.left = Math.max(12, Math.min(r.right - w, window.innerWidth - w - 12)) + 'px';
    const h = dlg.offsetHeight || 420,
      below = window.innerHeight - r.bottom - 12;
    dlg.style.top = (below >= h + 8 ? r.bottom + 8 : Math.max(12, r.top - h - 8)) + 'px';
  } else {
    dlg.style.width = dlg.style.left = dlg.style.top = '';
  }
  ov.classList.add('open');
  row?.setAttribute('aria-expanded', 'true');
  requestAnimationFrame(() => el('scRail')?.querySelector('[aria-pressed="true"]')?.focus({ focusVisible: false }));
}
function closeSalaryCycle() {
  el('salaryOverlay')?.classList.remove('open');
  el('scRow')?.setAttribute('aria-expanded', 'false');
  _sc = null;
}
function _scSetPreset(day) {
  if (day) {
    const r = _scPresetRange(day, nowTz());
    _sc.from = r.from;
    _sc.to = r.to;
  } else {
    _sc.to = _scCustomRange(_sc.from).to;
  }
  _sc.preset = day;
  _sc.view = new Date(_sc.from.getFullYear(), _sc.from.getMonth(), 1);
  _scRender();
}
// Tapping a date always makes a Custom cycle: that date + 30 days.
function _scPick(d) {
  const r = _scCustomRange(d);
  _sc.from = r.from;
  _sc.to = r.to;
  _sc.preset = 0;
  _scRender();
}
function _scRender() {
  if (!_sc) return;
  el('scRail').innerHTML =
    _SC_PRESETS
      .map(
        ([d, n]) =>
          `<button type="button" class="sc-preset" data-preset="${d}" aria-pressed="${_sc.preset === d}">${n}</button>`
      )
      .join('') +
    `<button type="button" class="sc-preset" data-preset="0" aria-pressed="${!_sc.preset}">Custom</button>`;
  const box = el('scCal'),
    tk = todayKey(),
    WD = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
  const month = off => {
    const m0 = new Date(_sc.view.getFullYear(), _sc.view.getMonth() + off, 1),
      y = m0.getFullYear(),
      m = m0.getMonth();
    const lead = (m0.getDay() + 6) % 7,
      len = new Date(y, m + 1, 0).getDate();
    let cells = '';
    for (let i = 0; i < lead; i++) cells += '<span class="sc-c sc-pad"></span>';
    for (let d = 1; d <= len; d++) {
      const dt = new Date(y, m, d),
        k = dateKey(dt),
        col = (lead + d - 1) % 7;
      const isS = +dt === +_sc.from,
        isE = +dt === +_sc.to,
        inR = dt >= _sc.from && dt <= _sc.to;
      // The range is one soft pill per week row: it rounds at each row's ends and the month's ends.
      const cls = [
        'sc-c',
        inR && 'in',
        isS && 'start',
        isE && 'end',
        inR && (col === 0 || d === 1) && 'rs',
        inR && (col === 6 || d === len) && 're',
        k === tk && 'today'
      ]
        .filter(Boolean)
        .join(' ');
      cells += `<button type="button" class="${cls}" data-d="${k}" aria-label="${dt.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}"${isS || isE ? ' aria-pressed="true"' : ''}><span>${d}</span></button>`;
    }
    return `<div class="sc-month"><div class="sc-mt">${m0.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</div>
          <div class="sc-grid">${WD.map(w => `<span class="sc-wd">${w}</span>`).join('')}${cells}</div></div>`;
  };
  const nav = d =>
    `<button type="button" class="sc-nav ${d}" data-nav="${d === 'prev' ? -1 : 1}" aria-label="${d === 'prev' ? 'Previous month' : 'Next month'}">${_WKND_SVG(d === 'prev' ? '<path d="m15 18-6-6 6-6"/>' : '<path d="m9 18 6-6-6-6"/>')}</button>`;
  box.innerHTML = nav('prev') + nav('next') + `<div class="sc-months">${month(0)}${month(1)}</div>`;
  el('scSumMain').textContent = `${_scLabel(_sc.from)} – ${_scLabel(_sc.to)} · ${_scDays(_sc.from, _sc.to)} days`;
}
function _scSave() {
  if (!_sc) return;
  const d = _sc.preset;
  saveCfg({
    ...cfg(),
    salaryCycleStart: d || _sc.from.getDate(),
    salaryCycleEnd: d ? (d === 1 ? 31 : d - 1) : null,
    salaryCycleLen: d ? null : _SC_CUSTOM_LEN
  });
  closeSalaryCycle();
  renderPayrollRow();
  renderPenalties();
  showToast('Salary Cycle Saved', 'success');
}
function _scInit() {
  const ov = el('salaryOverlay');
  if (!ov) return;
  el('scRow')?.addEventListener('click', openSalaryCycle);
  el('scRow')?.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openSalaryCycle();
    }
  });
  el('scRail').addEventListener('click', e => {
    const b = e.target.closest('[data-preset]');
    if (b) _scSetPreset(+b.dataset.preset);
  });
  el('scCal').addEventListener('click', e => {
    const n = e.target.closest('[data-nav]');
    if (n) {
      _sc.view = new Date(_sc.view.getFullYear(), _sc.view.getMonth() + +n.dataset.nav, 1);
      _scRender();
      return;
    }
    const b = e.target.closest('[data-d]');
    if (b) _scPick(new Date(b.dataset.d + 'T00:00'));
  });
  el('scSave').addEventListener('click', _scSave);
  el('scCancel').addEventListener('click', closeSalaryCycle);
  ov.addEventListener('click', e => {
    if (e.target === ov) closeSalaryCycle();
  });
  window.Sheet?.attach(ov.querySelector('.dialog'), {
    close: closeSalaryCycle,
    isOpen: () => ov.classList.contains('open') && !ov.classList.contains('sc-pop')
  });
  el('inpPenRemind')?.addEventListener('change', e => {
    saveCfg({ ...cfg(), penaltyReminders: e.target.checked });
    renderNotifs();
  });
  // The info button sits inside the row's <label>: a tap opens its tooltip, never flips the switch.
  const info = el('scInfo');
  info?.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    info.parentElement.classList.toggle('open');
  });
  document.addEventListener(
    'pointerdown',
    e => {
      if (!e.target.closest('.info-wrap')) info?.parentElement.classList.remove('open');
    },
    true
  );
  renderPayrollRow();
}

// ── Penalty Reminders: the smart ladder ──
// Gates: reminders on, the last 7 days of the cycle, at least one open
// penalty, a weekday, at most one a day. Never at the start of the day or
// mid-session: only right after saving a future day off, at the target, or
// at End. First match wins. Pure, so it can be tested.
//   ctx: { on, open, today, close (cycle's last day), sentToday, weekday,
//          offDate (a future day just saved as leave/holiday),
//          tomorrowOff, halfDay, shortDay, lastWeekday }
function _payrollNudge(ev, x) {
  const day = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const left = Math.round((day(x.close) - day(x.today)) / 864e5);
  if (!x.on || !(x.open > 0) || x.sentToday || !x.weekday || left < 0 || left > 6) return null;
  const n = x.open === 1 ? '1 penalty' : `${x.open} penalties`;
  const closes = `Salary cycle closes ${_SX_MON[x.close.getMonth()]} ${x.close.getDate()}.`;
  const wd = d => FULL_DAYS_EN[d.getDay()];
  if (ev === 'dayoff' && x.offDate && day(x.offDate) > day(x.today))
    return { rung: 1, title: 'Before Your Day Off', body: `Resolve ${n} before ${wd(x.offDate)}. ${closes}` };
  if (ev !== 'target' && ev !== 'end') return null;
  if (x.tomorrowOff) return { rung: 2, title: 'Off Tomorrow', body: `Resolve ${n} before you go.` };
  if (x.halfDay) return { rung: 3, title: 'Half Day Done', body: `A good moment to resolve ${n}. ${closes}` };
  if (ev === 'target' && x.shortDay)
    return { rung: 4, title: 'Done Early Today', body: `Use the extra time to resolve ${n}.` };
  if (x.lastWeekday)
    return {
      rung: 5,
      title: left === 1 ? 'Salary Cycle Closes Tomorrow' : `Salary Cycle Closes ${wd(x.close)}`,
      body: `Resolve ${n} so your attendance is right.`
    };
  return null;
}
function _payrollCheck(ev, offKey) {
  try {
    const c = cfg(),
      tk = todayKey(),
      today = new Date(tk + 'T12:00');
    const p = _statsPeriod('cycle', nowTz(), _salaryCycleStart(c), _salaryCycleEnd(c), _salaryCycleLen(c));
    const fromK = dateKey(p.from),
      toK = dateKey(p.to);
    const open = _penaltyData.filter(
      r => !r.sample && !_discardedPenalties.has(r.key) && r.key >= fromK && r.key <= toK
    ).length;
    // The next work day after today (Friday → Monday).
    const next = new Date(today);
    do {
      next.setDate(next.getDate() + 1);
    } while (isWeekendKey(dateKey(next)));
    const nl = dayLog(dateKey(next)) || {},
      tl = dayLog(tk) || {};
    const off = v => v === 'leave' || v === 'holiday';
    const msg = _payrollNudge(ev, {
      on: c.penaltyReminders !== false,
      open,
      today,
      close: p.to,
      sentToday: !!(c.payrollNudges || {})[tk],
      weekday: !isWeekendKey(tk),
      offDate: offKey ? new Date(offKey + 'T12:00') : null,
      tomorrowOff: off(nl.override) || off(nl.futurePlan),
      halfDay: tl.override === 'halfday' || tl.futurePlan === 'halfday',
      shortDay: effSecs() < c.dailyH * 3600 - 300,
      lastWeekday: next > p.to
    });
    if (!msg) return null;
    // One a day, in synced settings (last 10 kept), so other devices don't repeat it.
    const log = { ...(c.payrollNudges || {}), [tk]: { title: msg.title, body: msg.body } };
    const keys = Object.keys(log).sort();
    while (keys.length > 10) delete log[keys.shift()];
    saveCfg({ ...cfg(), payrollNudges: log });
    _fireNotifMsg({ title: msg.title, body: msg.body, tag: 'payroll' });
    renderNotifs();
    return msg;
  } catch (e) {
    return null;
  }
}

function _statsDates() {
  if (_sxRange === 'week') return week(_sxWeek).map(d => d.date);
  const p = _statsPeriod(_sxPer, nowTz(), _salaryCycleStart(), _salaryCycleEnd(), _salaryCycleLen()),
    out = [],
    tk = todayKey();
  for (const d = new Date(p.from); d <= p.to; d.setDate(d.getDate() + 1)) {
    const k = dateKey(d);
    if (k > tk) break;
    if (!isWeekendKey(k)) out.push(new Date(d));
  }
  return out;
}
const _SX_I = {
  l: '<path d="m15 18-6-6 6-6"/>',
  r: '<path d="m9 18 6-6-6-6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  check: '<path d="M20 6 9 17l-5-5"/>'
};
function renderStats() {
  const box = el('sxCard');
  if (!box) return;
  const dates = _statsDates(),
    rows = _statsRows(dates),
    sum = _statsSummary(rows);
  const wk = _sxRange === 'week',
    cs = _salaryCycleStart(),
    ce = _salaryCycleEnd(),
    cl = _salaryCycleLen();
  const hm = v => {
    const m = Math.floor(v / 60);
    return `${Math.floor(m / 60)}h ${p2(m % 60)}m`;
  };
  const top = Math.max(sum ? sum.max : 0, cfg().dailyH * 3600) * 1.12;
  const pct = v => Math.max(0, Math.min(100, (v / top) * 100));
  const daily = cfg().dailyH * 3600;
  const svg = d => _WKND_SVG(d);
  // Period row: ‹ This Week › on Week, a period menu on Month.
  let per;
  if (wk) {
    const lbl = _sxWeek === 0 ? 'This Week' : _sxWeek === -1 ? 'Last Week' : `Week of ${_sxMd(dates[0])}`;
    per = `<button type="button" class="sx-nav" data-sx="prev" aria-label="Previous week"${_sxWeek <= -26 ? ' aria-disabled="true"' : ''}>${svg(_SX_I.l)}</button>
          <span class="sx-pl">${lbl}</span>
          <button type="button" class="sx-nav" data-sx="next" aria-label="Next week"${_sxWeek >= 0 ? ' aria-disabled="true"' : ''}>${svg(_SX_I.r)}</button>
          <span class="sx-pr">${_sxMd(dates[0])} – ${dates[dates.length - 1].getMonth() === dates[0].getMonth() ? dates[dates.length - 1].getDate() : _sxMd(dates[dates.length - 1])}</span>`;
  } else {
    const now = nowTz(),
      cur = _statsPeriod(_sxPer, now, cs, ce, cl);
    const items = ['cycle', 'last30', 'month']
      .map(k => {
        const p = _statsPeriod(k, now, cs, ce, cl);
        return `<button type="button" class="sx-mi" role="menuitemradio" aria-checked="${k === _sxPer}" data-p="${k}"><span><b>${p.name}</b><span>${_sxMd(p.from)} to ${_sxMd(p.to)}</span></span>${k === _sxPer ? svg(_SX_I.check) : '<i></i>'}</button>`;
      })
      .join('');
    per = `<div class="sx-pm"><button type="button" class="sx-pb" data-sx="menu" aria-haspopup="menu" aria-expanded="${_sxMenu}" data-state="${_sxMenu ? 'open' : 'closed'}"><span>${cur.name}</span>${svg(_SX_I.down)}</button>
          <div class="sx-menu${_sxMenu ? ' open' : ''}" role="menu" aria-label="Period">${items}</div></div>
          <span class="sx-pr">${cur.sub}</span>`;
  }
  const bars = rows
    .map((r, i) => {
      const rest = r.kind === 'leave' || r.kind === 'holiday',
        off = r.kind === 'none' || r.kind === 'later';
      const h = rest ? pct(daily / 2) : off ? 0 : Math.max(4, pct(r.secs));
      const hatch = rest ? '<svg class="ws-hatch" aria-hidden="true"><rect width="100%" height="100%"/></svg>' : '';
      const d = r.date,
        said = rest ? (r.kind === 'leave' ? 'On Leave' : 'Holiday') : r.secs ? durWorked(r.secs) : 'no hours';
      return `<span class="ws-bar ${rest ? 'rest' : off ? 'off' : ''}" data-i="${i}" tabindex="${i === 0 ? 0 : -1}" role="img" aria-label="${_SX_DAY[d.getDay()]}, ${_sxMd(d)}: ${said}" style="--h:${h.toFixed(1)}%;--d:${Math.min(i, 22) * (wk ? 60 : 18)}ms"><i>${hatch}</i></span>`;
    })
    .join('');
  const kpi = (k, label, v) =>
    `<div class="sx-kp" data-k="${k}"><span>${label}</span><b>${sum ? hm(v) : '–'}</b></div>`;
  box.innerHTML = `<div class="sx-hd"><span class="sx-title">Statistics</span>
          <div class="sx-seg" role="group" aria-label="Range"><span class="sx-gl" aria-hidden="true"></span>
            <button type="button" data-r="week" aria-pressed="${wk}">Week</button><button type="button" data-r="month" aria-pressed="${!wk}">Month</button></div></div>
        <div class="sx-per">${per}</div>
        <p class="sx-lab">Daily average</p>
        <div class="ws-total sx-total"></div>
        <div class="ws-vary sx-vary" aria-live="polite"></div>
        <div class="ws-chart sx-chart">
          <div class="ws-plot sx-plot">
            <div class="ws-bars sx-bars${wk ? '' : ' month'}" role="group" aria-label="Hours by day">${bars}</div>
            ${sum ? ['max', 'avg', 'min'].map(k => `<span class="sx-ref" data-k="${k}" style="bottom:${pct(sum[k]).toFixed(1)}%"></span>`).join('') : ''}
          </div>
          <div class="sx-let${wk ? '' : ' dates'}"></div>
        </div>
        <div class="sx-kpis">${kpi('max', 'Longest day', sum && sum.max)}${kpi('avg', 'Average', sum && sum.avg)}${kpi('min', 'Shortest day', sum && sum.min)}</div>`;
  // Segmented control: the selection glides to the picked range.
  const seg = box.querySelector('.sx-seg'),
    gl = seg.querySelector('.sx-gl');
  const glide = () => {
    const b = seg.querySelector('[aria-pressed="true"]');
    if (!b) return;
    gl.style.width = b.offsetWidth + 'px';
    gl.style.transform = `translateX(${b.offsetLeft}px)`;
  };
  if (box._sxGl) {
    gl.style.transition = 'none';
    gl.style.width = box._sxGl.w;
    gl.style.transform = box._sxGl.t;
    gl.offsetWidth;
    gl.style.transition = '';
  }
  requestAnimationFrame(() => {
    glide();
    box._sxGl = { w: gl.style.width, t: gl.style.transform };
  });
  // Axis: letters on Week (#48: Statistics keeps its letter row), dates on Month.
  const let_ = box.querySelector('.sx-let'),
    barsEl = box.querySelector('.sx-bars');
  const drawAxis = () => {
    if (wk) {
      let_.innerHTML = rows.map(r => `<span>${_SX_DAY[r.date.getDay()][0]}</span>`).join('');
      return;
    }
    const W = barsEl.clientWidth,
      n = rows.length;
    let_.innerHTML = _statsDateLabels(dates, W)
      .map(c => {
        const edge = n > 1 && c.i === 0 ? ' edge-l' : n > 1 && c.i === n - 1 ? ' edge-r' : '';
        const left = edge === ' edge-l' ? 0 : edge === ' edge-r' ? W : c.cx;
        return `<span class="${c.mo ? 'mo' : ''}${edge}" style="left:${left.toFixed(1)}px">${_sxMd(dates[c.i])}</span>`;
      })
      .join('');
  };
  drawAxis();
  if (!wk && !barsEl.clientWidth) requestAnimationFrame(drawAxis);
  // Headline: the daily average at rest, the hovered day while scrubbing.
  const lab = box.querySelector('.sx-lab'),
    hero = box.querySelector('.sx-total'),
    vary = box.querySelector('.sx-vary');
  const chip = (v, check) =>
    v
      ? `<span class="rc-desc-chip pill${v.tone ? ' ' + v.tone : ''} ws-chip">${check && v.tone === 'ok' ? svg(_SX_I.check) : ''}${v.text}</span>`
      : '';
  const roll = text => _odoSet(hero, text);
  hero._nf = null;
  const TYPE = {
    half: ['Half Day', 'teal'],
    leave: ['On Leave', 'blue'],
    holiday: ['Holiday', 'orchid'],
    work: ['Full Day', '']
  };
  const refs = [...box.querySelectorAll('.sx-ref')];
  const rest = () => {
    lab.textContent = 'Daily average';
    roll(sum ? hm(sum.avg) : '0h 00m');
    vary.innerHTML = sum ? chip(_statsVerdict(sum.avg, sum.avgTgt), true) : `<span class="dt-chip">No hours yet</span>`;
    barsEl.querySelectorAll('.ws-bar').forEach(b => b.classList.remove('hot'));
    let_.querySelectorAll('span').forEach(s => s.classList.remove('h'));
  };
  const show = i => {
    const r = rows[i];
    if (!r) return;
    lab.textContent = `${_SX_DAY[r.date.getDay()]}, ${_sxMd(r.date)}`;
    roll(hm(r.kind === 'leave' || r.kind === 'holiday' ? 0 : r.secs));
    const [label, tone] = TYPE[r.kind] || [
      r.kind === 'later' ? (r.key === todayKey() ? 'Today' : 'Coming up') : 'No entry',
      ''
    ];
    const type = `<span class="dt-chip"${tone ? ` style="--dt:var(--${tone})"` : ''}>${label}</span>`;
    vary.innerHTML =
      type +
      (r.kind === 'leave' || r.kind === 'holiday'
        ? chip({ text: 'No hours', tone: '' })
        : r.secs
          ? chip(_statsVerdict(r.secs, r.tgt), true)
          : '');
    barsEl.querySelectorAll('.ws-bar').forEach((b, j) => b.classList.toggle('hot', j === i));
    if (wk) let_.querySelectorAll('span').forEach((s, j) => s.classList.toggle('h', j === i));
  };
  rest();
  _loadLib('numberflow').then(
    () => {
      if (!hero._nf && hero.isConnected) _odoSet(hero, hero.dataset.odo || '0h 00m');
    },
    () => {}
  );
  // Scrub: one handler over the plot (uiarc bar-chart's scrubber): pointer
  // x picks the bar, gaps included; vertical swipes still scroll the page.
  const at = x => {
    const b = barsEl.getBoundingClientRect();
    return Math.max(0, Math.min(rows.length - 1, Math.floor(((x - b.left) / b.width) * rows.length)));
  };
  let touchT = 0;
  barsEl.addEventListener('pointermove', e => {
    clearTimeout(touchT);
    show(at(e.clientX));
  });
  barsEl.addEventListener('pointerdown', e => {
    clearTimeout(touchT);
    show(at(e.clientX));
  });
  // Touch: the tapped day stays until the same bar is tapped again or the finger lands outside the chart.
  let sxPicked = -1;
  barsEl.addEventListener('pointerup', e => {
    if (e.pointerType === 'mouse') return;
    const i = at(e.clientX);
    if (i === sxPicked) {
      sxPicked = -1;
      rest();
    } else sxPicked = i;
  });
  _chartTapAway(barsEl, () => {
    if (sxPicked >= 0) {
      sxPicked = -1;
      rest();
    }
  });
  barsEl.addEventListener('pointerleave', e => {
    if (e.pointerType === 'mouse' && !barsEl.contains(document.activeElement)) rest();
  });
  barsEl.addEventListener('focusin', e => {
    const b = e.target.closest('.ws-bar');
    if (b) show(+b.dataset.i);
  });
  barsEl.addEventListener('focusout', e => {
    if (!barsEl.contains(e.relatedTarget)) rest();
  });
  barsEl.addEventListener('keydown', e => {
    const all = [...barsEl.querySelectorAll('.ws-bar')],
      cur = all.indexOf(document.activeElement);
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const n = Math.max(0, Math.min(all.length - 1, cur + (e.key === 'ArrowRight' ? 1 : -1)));
      all.forEach((b, j) => (b.tabIndex = j === n ? 0 : -1));
      all[n].focus();
    }
    if (e.key === 'Escape') {
      document.activeElement.blur();
      rest();
    }
  });
  // KPIs: hover only (no active state). Longest / Shortest highlight their
  // day and show a dashed line at its height; Average shows the line.
  box.querySelectorAll('.sx-kp').forEach(k => {
    k.addEventListener('pointerenter', () => {
      if (!sum) return;
      refs.forEach(r => r.classList.toggle('on', r.dataset.k === k.dataset.k));
      if (k.dataset.k === 'avg') rest();
      else show(sum[k.dataset.k === 'max' ? 'iMax' : 'iMin']);
    });
    k.addEventListener('pointerleave', () => {
      refs.forEach(r => r.classList.remove('on'));
      rest();
    });
  });
  requestAnimationFrame(() => requestAnimationFrame(() => barsEl.classList.add('grown')));
  // Controls
  seg.querySelectorAll('button').forEach(b =>
    b.addEventListener('click', () => {
      if (b.dataset.r === _sxRange) return;
      _sxRange = b.dataset.r;
      _sxMenu = false;
      try {
        localStorage.setItem('wh_sx_range', _sxRange);
      } catch (e) {}
      renderStats();
    })
  );
  box.querySelectorAll('.sx-nav').forEach(b =>
    b.addEventListener('click', () => {
      if (b.getAttribute('aria-disabled') === 'true') return;
      _sxWeek += b.dataset.sx === 'prev' ? -1 : 1;
      renderStats();
      box.querySelector(`[data-sx="${b.dataset.sx}"]`)?.focus();
    })
  );
  const pb = box.querySelector('.sx-pb');
  if (pb) {
    const menu = box.querySelector('.sx-menu'),
      items = [...menu.querySelectorAll('.sx-mi')];
    const setOpen = open => {
      _sxMenu = open;
      menu.classList.toggle('open', open);
      pb.setAttribute('aria-expanded', open);
      pb.dataset.state = open ? 'open' : 'closed';
      if (open) (items.find(i => i.getAttribute('aria-checked') === 'true') || items[0]).focus();
    };
    pb.addEventListener('click', e => {
      e.stopPropagation();
      setOpen(!_sxMenu);
    });
    items.forEach(it =>
      it.addEventListener('click', () => {
        _sxPer = it.dataset.p;
        _sxMenu = false;
        try {
          localStorage.setItem('wh_sx_per', _sxPer);
        } catch (e) {}
        renderStats();
        box.querySelector('.sx-pb')?.focus();
      })
    );
    menu.addEventListener('keydown', e => {
      const i = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
      }
      if (e.key === 'Escape' || e.key === 'Tab') {
        setOpen(false);
        pb.focus();
      }
    });
    if (!box._sxDoc) {
      box._sxDoc = true;
      document.addEventListener('click', e => {
        if (_sxMenu && !e.target.closest('.sx-pm')) {
          _sxMenu = false;
          const m = el('sxCard')?.querySelector('.sx-menu');
          m?.classList.remove('open');
          const b = el('sxCard')?.querySelector('.sx-pb');
          if (b) {
            b.setAttribute('aria-expanded', 'false');
            b.dataset.state = 'closed';
          }
        }
      });
    }
  }
  if (!box._sxRs) {
    box._sxRs = true;
    let t = 0;
    window.addEventListener('resize', () => {
      clearTimeout(t);
      t = setTimeout(() => {
        if (_sxRange === 'month') renderStats();
      }, 150);
    });
  }
}
try {
  const r = localStorage.getItem('wh_sx_range'),
    p = localStorage.getItem('wh_sx_per');
  if (r === 'week' || r === 'month') _sxRange = r;
  if (p === 'cycle' || p === 'last30' || p === 'month') _sxPer = p;
} catch (e) {}

// ── REPORT (Weekly / Monthly) ────────────────────────────────────────────
let _reportMode = 'week'; // 'week' | 'month'
let _reportWeekOffset = 0;
let _reportMonthOffset = 0;

const _DAY_ABBR = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// Working days in the last 30 calendar days, ending today (inclusive).
// Date numbers are zero-padded so they line up in the same column.
function last30WorkDays() {
  const now = new Date();
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const start = new Date(end);
  start.setDate(end.getDate() - 29); // 30 days inclusive
  const workCount = cfg().workDays === 6 ? 6 : 5;
  const out = [];
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const dow = d.getDay();
    if (dow < 1 || dow > workCount) continue; // skip weekends / off-days
    const date = new Date(d);
    // Number first + zero-padded → dates line up in one column when scanning
    out.push({ key: dateKey(date), name: `${String(date.getDate()).padStart(2, '0')} ${_DAY_ABBR[dow]}`, date });
  }
  return out;
}

// Split a chronological day list into per-calendar-month groups (order preserved).
function _groupByMonth(daysArr) {
  const groups = [];
  let cur = null;
  for (const d of daysArr) {
    const y = d.date.getFullYear(),
      m = d.date.getMonth();
    if (!cur || cur.year !== y || cur.month !== m) {
      cur = { year: y, month: m, label: `${MONTHS[m]} ${y}`, days: [] };
      groups.push(cur);
    }
    cur.days.push(d);
  }
  return groups;
}

// Build report rows for any list of days; future days are blanked out.
function _buildReportRows(daysArr) {
  const tk = todayKey();
  const raw = _wkndDayData(daysArr);
  return raw.map((r, i) => {
    if (daysArr[i] && daysArr[i].key > tk) {
      return {
        ...r,
        entry: '—',
        exit: '—',
        attendance: '—',
        penalty: '—',
        totalHours: '—',
        surplus: '—',
        worked: 0,
        surplusSecs: 0,
        isPenalty: false
      };
    }
    return r;
  });
}

// Resolve the current report context (days, labels, file name) for the active mode.
function _reportContext() {
  if (_reportMode === 'month') {
    const daysArr = last30WorkDays();
    const now = new Date();
    const start = daysArr.length ? daysArr[0].date : now;
    const end = daysArr.length ? daysArr[daysArr.length - 1].date : now;
    const sameMonth = start.getMonth() === end.getMonth() && start.getFullYear() === end.getFullYear();
    const label = sameMonth
      ? `${MONTHS[start.getMonth()].slice(0, 3)} ${start.getDate()} – ${end.getDate()}, ${end.getFullYear()}`
      : `${MONTHS[start.getMonth()].slice(0, 3)} ${start.getDate()} – ${MONTHS[end.getMonth()].slice(0, 3)} ${end.getDate()}, ${end.getFullYear()}`;
    return {
      daysArr,
      grouped: true,
      label,
      pdfRange: label,
      pdfPeriod: '30 DAYS',
      totalLabel: 'Total Work Hours',
      fileBase: `30day-report-${dateKey(end)}`
    };
  }
  const wk = week(_reportWeekOffset);
  const mon = wk[0].date,
    fri = wk[wk.length - 1].date;
  return {
    daysArr: wk,
    grouped: false,
    label:
      mon.getMonth() === fri.getMonth()
        ? `${MONTHS[mon.getMonth()].slice(0, 3)} ${mon.getDate()} – ${fri.getDate()}, ${fri.getFullYear()}`
        : `${MONTHS[mon.getMonth()].slice(0, 3)} ${mon.getDate()} – ${MONTHS[fri.getMonth()].slice(0, 3)} ${fri.getDate()}, ${fri.getFullYear()}`,
    pdfRange: `${MONTHS[mon.getMonth()]} ${mon.getDate()} – ${MONTHS[fri.getMonth()]} ${fri.getDate()}, ${fri.getFullYear()}`,
    pdfPeriod: '7 DAYS',
    totalLabel: 'Weekly Work Hours',
    fileBase: `week-report-${mon.getFullYear()}-${String(mon.getMonth() + 1).padStart(2, '0')}-${String(mon.getDate()).padStart(2, '0')}`
  };
}

// ── Stats table (uiarc sortable data table) ───────────────────────────────
// Click a header to sort: numbers go largest first → smallest first → off,
// text A→Z → Z→A → off. Chips use the week card's colours.
let _rptSort = { key: null, dir: 'asc' };
const _RPT_COLS = [
  { key: 'day', label: 'Day' },
  { key: 'time', label: 'Time' },
  { key: 'att', label: 'Attendance' },
  { key: 'pen', label: 'Penalty', num: true },
  { key: 'hrs', label: 'Hours', num: true },
  { key: 'sur', label: null, num: true } // "Surplus" or "Overtime"
];
const _rptFirstDir = key => (key === 'pen' || key === 'hrs' || key === 'sur' ? 'desc' : 'asc');
// One header click: first press sorts, second flips, third clears.
function rptNextSort(cur, key) {
  if (cur.key !== key) return { key, dir: _rptFirstDir(key) };
  if (cur.dir === _rptFirstDir(key)) return { key, dir: cur.dir === 'asc' ? 'desc' : 'asc' };
  return { key: null, dir: 'asc' };
}
// Attendance label + tone, matching the week card's day types.
function rptAttendance(r) {
  if (r.attendance === 'Holiday') return ['Holiday', 'orchid'];
  if (r.attendance === 'Leave') return ['On leave', 'blue'];
  if (r.attendance === 'Half Day') return ['Half day', 'teal'];
  if (r.autostopped) return ['Auto-stopped', 'warning'];
  if (r.attendance === 'Full Day') return ['Full day', 'muted-fg'];
  if (r.missing) return ['Missing', 'destructive'];
  return null;
}
function _rptTimeMins(t) {
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)?/i.exec(t || '');
  if (!m) return Infinity;
  let h = +m[1] % 12;
  if ((m[3] || '').toUpperCase() === 'PM') h += 12;
  return h * 60 + +m[2];
}
// Returns row indexes in display order for the given sort.
function rptOrder(rows, sort) {
  const idx = rows.map((_, i) => i);
  if (!sort.key) return idx;
  const val = i => {
    const r = rows[i];
    switch (sort.key) {
      case 'day':
        return i;
      case 'time':
        return r.entry && r.entry !== '—' ? _rptTimeMins(r.entry) : Infinity;
      case 'att': {
        const a = rptAttendance(r);
        return a ? a[0] : '\uffff';
      }
      case 'pen':
        return r.isPenalty ? -r.diffSecs : 0;
      case 'hrs':
        return r.worked || 0;
      case 'sur':
        return r.surplusSecs || 0;
    }
    return 0;
  };
  const sign = sort.dir === 'asc' ? 1 : -1;
  return idx.sort((a, b) => {
    const x = val(a),
      y = val(b);
    return x < y ? -sign : x > y ? sign : a - b; // ties stay in date order
  });
}

function _renderReport(animate) {
  const ctx = _reportContext();
  const daysArr = ctx.daysArr,
    tk = todayKey();
  el('weekReportRange').textContent = ctx.label;
  const rows = _buildReportRows(daysArr);
  const totalWorked = rows.reduce((s, r) => s + r.worked, 0);
  const totalSurplus = rows.reduce((s, r) => s + r.surplusSecs, 0);
  const totalPenalty = rows.reduce((s, r) => s + (r.isPenalty ? -r.diffSecs : 0), 0);
  const sort = _rptSort,
    sorted = k => (sort.key === k ? ' data-sorted' : '');
  const arrow =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>';

  let html =
    '<thead><tr>' +
    _RPT_COLS
      .map(c => {
        const label = c.label || _surplusLabel();
        const on = sort.key === c.key;
        return (
          `<th${c.num ? ' data-num' : ''}${on ? ` data-sorted data-dir="${sort.dir}"` : ''} aria-sort="${on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}">` +
          `<button type="button" class="rpt-sort" data-key="${c.key}">${label}<span class="rpt-arrow">${arrow}</span></button></th>`
        );
      })
      .join('') +
    '</tr></thead><tbody>';

  let curMonthKey = null,
    n = 0;
  for (const i of rptOrder(rows, sort)) {
    const r = rows[i];
    const dDate = r.date || daysArr[i]?.date;
    // Month sub-headings only in the 30-day view, and only in date order.
    if (ctx.grouped && !sort.key && dDate) {
      const mk = `${dDate.getFullYear()}-${dDate.getMonth()}`;
      if (mk !== curMonthKey) {
        curMonthKey = mk;
        html += `<tr class="rpt-sub"><td colspan="6">${MONTHS[dDate.getMonth()]} ${dDate.getFullYear()}</td></tr>`;
      }
    }
    const isFuture = daysArr[i] && daysArr[i].key > tk;
    const att = isFuture ? null : rptAttendance(r);
    // Times come from saved entries (also from restored backups), so escape them.
    const time =
      r.entry && r.entry !== '—'
        ? `${_escHtml(r.entry)} – ${r.exit && r.exit !== '—' ? _escHtml(r.exit) : 'now'}`
        : '—';
    const none = '<span class="rpt-none">—</span>';
    html +=
      `<tr class="${isFuture ? 'is-future' : ''}" style="--n:${Math.min(n++, 14)}">` +
      `<td class="rpt-day"${sorted('day')}><b>${dDate ? _DAY_ABBR[dDate.getDay()] : r.day.slice(0, 3)}</b>${dDate ? `<span>${MONTHS[dDate.getMonth()].slice(0, 3)} ${dDate.getDate()}</span>` : ''}</td>` +
      `<td class="rpt-dim"${sorted('time')}>${time}</td>` +
      `<td${sorted('att')}>${att ? `<span class="rpt-att" style="--k:var(--${att[1]})">${att[0]}</span>` : none}</td>` +
      `<td data-num${sorted('pen')}>${r.isPenalty ? `<span class="wk-chip is-short">${wkSigned(r.diffSecs)}</span>` : none}</td>` +
      `<td data-num${sorted('hrs')}>${r.worked ? r.totalHours : none}</td>` +
      `<td data-num${sorted('sur')}>${r.surplusSecs > 0 ? `<span class="wk-chip is-over">${wkSigned(r.surplusSecs)}</span>` : none}</td></tr>`;
  }
  html +=
    `</tbody><tfoot><tr><td colspan="3">${ctx.grouped ? '30-day total' : 'Week total'}</td>` +
    `<td data-num>${totalPenalty ? `<span class="rpt-tot-short">${wkSigned(-totalPenalty)}</span>` : '<span class="rpt-none">—</span>'}</td>` +
    `<td data-num>${totalWorked > 0 ? dur(totalWorked) : '—'}</td>` +
    `<td data-num>${totalSurplus > 0 ? `<span class="rpt-tot-over">${wkSigned(totalSurplus)}</span>` : '<span class="rpt-none">—</span>'}</td></tr></tfoot>`;

  const table = el('weekReportTable');
  table.innerHTML = html;
  table.classList.remove('is-anim');
  if (animate) {
    void table.offsetWidth;
    table.classList.add('is-anim');
  }
  const count = el('wrCount');
  if (count) {
    const col = _RPT_COLS.find(c => c.key === sort.key);
    count.textContent =
      `${rows.length} workday${rows.length === 1 ? '' : 's'} in this report` +
      (col ? ` · sorted by ${(col.label || _surplusLabel()).toLowerCase()}` : '');
  }
}

// Animate the report dialog's height between the old and new content sizes.
function _animateReportResize(renderFn) {
  const dialog = el('weekReportOverlay')?.querySelector('.dialog');
  if (!dialog || !dialog.offsetHeight) {
    renderFn();
    return;
  } // hidden → no animation
  const startH = dialog.offsetHeight;
  renderFn();
  const endH = dialog.offsetHeight;
  if (startH === endH) return;
  dialog.style.height = startH + 'px';
  dialog.getBoundingClientRect(); // force reflow before transition
  dialog.style.transition = 'height .3s cubic-bezier(.4,0,.2,1)';
  dialog.style.height = endH + 'px';
  const done = () => {
    dialog.style.height = '';
    dialog.style.transition = '';
    dialog.removeEventListener('transitionend', done);
  };
  dialog.addEventListener('transitionend', done);
  setTimeout(done, 360); // fallback if transitionend doesn't fire
}

function _reportSetMode(mode) {
  _reportMode = mode;
  _rptSort = { key: null, dir: 'asc' }; // each tab opens in date order
  el('reportTabWeek')?.classList.toggle('active', mode === 'week');
  el('reportTabMonth')?.classList.toggle('active', mode === 'month');
  _animateReportResize(_renderReport);
}

function openWeekReport(weekOffset) {
  _flushLiveLog(); // today's row reads the saved entry
  _rptSort = { key: null, dir: 'asc' };
  _reportWeekOffset = typeof weekOffset === 'number' ? weekOffset : daySelectorWeekOffset;
  // Default the Monthly tab to the month containing this week's Monday.
  const wkMon = week(_reportWeekOffset)[0].date,
    now = new Date();
  _reportMonthOffset = (wkMon.getFullYear() - now.getFullYear()) * 12 + (wkMon.getMonth() - now.getMonth());
  _reportSetMode('week');
  el('weekReportOverlay').classList.add('open');
}

// Header clicks sort the Stats table (one listener; the table is re-rendered).
el('weekReportTable')?.addEventListener('click', e => {
  const b = e.target.closest('.rpt-sort');
  if (!b) return;
  _rptSort = rptNextSort(_rptSort, b.dataset.key);
  _renderReport(true);
  el('weekReportTable').querySelector(`.rpt-sort[data-key="${b.dataset.key}"]`)?.focus();
});

function closeWeekReport() {
  el('weekReportOverlay').classList.remove('open');
}

// Helper: load the app logo as a PNG data-URL for jsPDF.
// Draws /icons/brand-light.svg onto an offscreen canvas; calls back with data-URL or null.
function _loadLogoDataUrl(cb) {
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const SIZE = 96; // render 2× for crispness
        const cvs = document.createElement('canvas');
        cvs.width = SIZE;
        cvs.height = SIZE;
        cvs.getContext('2d').drawImage(img, 0, 0, SIZE, SIZE);
        cb(cvs.toDataURL('image/png'));
      } catch (e) {
        cb(null);
      }
    };
    img.onerror = () => cb(null);
    img.src = window.location.origin + '/icons/brand-light.svg';
  } catch (e) {
    cb(null);
  }
}

// Export shows its state: "Exporting…" with the button disabled (no
// duplicate files from repeat clicks), then where the file went, or an error
// with Try Again.
function _wrExportBusy(on) {
  const b = el('wrExportBtn'),
    l = el('wrExportLabel');
  if (b) b.disabled = on;
  if (l) l.textContent = on ? 'Exporting…' : 'Export';
}
// Libraries only some screens need load the first time they're used, not
// at every launch (PDF export ~400 KB, the QR code for Contribute).
const _LIBS = {
  jspdf: [
    'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js',
    'sha384-JcnsjUPPylna1s1fvi1u12X5qjY5OL56iySh75FdtrwhO/SWXgMjoVqcKyIIWOLk'
  ],
  autotable: [
    'https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js',
    'sha384-fCAW/rDWORTbQXSiB7mOg0QtQ5c+r0f544y6XoKjuVva0nMBlCpNUjiFeG5iMdS3'
  ],
  qrcode: [
    'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js',
    'sha384-3zSEDfvllQohrq0PHL1fOXJuC/jSOO34H46t6UQfobFOmxE5BpjjaIJY5F2/bMnU'
  ],
  // Animated numbers in the Today panel. Self-hosted: not on cdnjs.
  numberflow: ['/lib/number-flow.js', 'sha384-d4/hV2Pkt2cXP6Fyw/mOb61kYflG2P8BKKaVCQQUt7AS20L71HVbcHmbN2sJxJld']
};
const _libLoads = {};
function _loadLib(name) {
  return (
    _libLoads[name] ||
    (_libLoads[name] = new Promise((resolve, reject) => {
      const [src, integrity] = _LIBS[name],
        sc = document.createElement('script');
      sc.src = src;
      sc.integrity = integrity;
      sc.crossOrigin = 'anonymous';
      sc.onload = resolve;
      sc.onerror = () => {
        delete _libLoads[name];
        sc.remove();
        reject(new Error("Couldn't load the export tools. Check your connection."));
      };
      document.head.appendChild(sc);
    }))
  );
}

function downloadWeekReport() {
  if (el('wrExportBtn')?.disabled) return;
  _wrExportBusy(true);
  const failed = e => {
    _wrExportBusy(false);
    showToast("Couldn't Export Report", 'error', (e && e.message) || 'Please try again.', {
      label: 'Try Again',
      onClick: downloadWeekReport
    });
  };
  // AutoTable extends jsPDF, so it loads second.
  _loadLib('jspdf')
    .then(() => _loadLib('autotable'))
    .then(() => {
      try {
        _downloadWeekReport(failed);
      } catch (e) {
        failed(e);
      }
    }, failed);
}
function _downloadWeekReport(failed) {
  const ctx = _reportContext();
  const c = cfg();
  const showSurplus = c.recommendTimings !== false; // Surplus column only when Recommend Timings on
  const surplusColIdx = showSurplus ? 6 : -1;
  const pdfSurpHdr = c.weeklyOn ? 'Surplus' : 'Over Time';

  const head = ['Day', 'Login', 'Logout', 'Attendance', 'Penalty', 'Total Hours'];
  if (showSurplus) head.push(pdfSurpHdr);

  // One consistent dash for every empty cell; also swap the U+2212 minus
  // (which the PDF's Helvetica can't render) for a plain hyphen.
  const DASH = '–';
  const norm = v => {
    if (v == null || v === '' || v === '—' || v === '–' || v === '-' || v === '−' || v === 'None') return DASH;
    return String(v).replace(/−/g, '-');
  };

  // Tables: 30-day → one per month (title = month, no year); week → single table.
  const tables = ctx.grouped
    ? _groupByMonth(ctx.daysArr).map(g => ({
        title: MONTHS[g.month],
        count: g.days.length,
        rows: _buildReportRows(g.days)
      }))
    : (() => {
        const d0 = ctx.daysArr[0]?.date,
          dN = ctx.daysArr[ctx.daysArr.length - 1]?.date;
        let title = d0 ? MONTHS[d0.getMonth()] : '';
        if (d0 && dN && d0.getMonth() !== dN.getMonth()) title = `${MONTHS[d0.getMonth()]} – ${MONTHS[dN.getMonth()]}`;
        return [{ title, count: ctx.daysArr.length, rows: _buildReportRows(ctx.daysArr) }];
      })();

  _loadLogoDataUrl(logoDataUrl => {
    try {
      const { jsPDF } = window.jspdf;
      const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      const pageW = doc.internal.pageSize.getWidth(); // 210 mm
      const pageH = doc.internal.pageSize.getHeight(); // 297 mm
      const margin = 18;

      // ════ PAGE HEADER — Logo (left) · Duration (right) ════
      const LOGO_SIZE = 13,
        logoY = 15;
      if (logoDataUrl) {
        doc.addImage(logoDataUrl, 'PNG', margin, logoY, LOGO_SIZE, LOGO_SIZE);
      } else {
        doc.setFontSize(18);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(17, 24, 39);
        doc.text('5pm', margin, logoY + 10);
      }
      doc.setFontSize(7.5);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(156, 163, 175);
      doc.text('DURATION', pageW - margin, logoY + 4, { align: 'right' });
      doc.setFontSize(11);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(17, 24, 39);
      doc.text(ctx.pdfRange, pageW - margin, logoY + 11, { align: 'right' });

      // Divider under the page header
      const divY = logoY + LOGO_SIZE + 4;
      doc.setDrawColor(229, 231, 235);
      doc.setLineWidth(0.4);
      doc.line(margin, divY, pageW - margin, divY);

      let cursorY = divY + 9;

      tables.forEach((t, ti) => {
        if (ti > 0) cursorY += 5;
        // Keep the table header with its table — start a new page if it would
        // be orphaned near the bottom (heading + column row + a couple rows).
        if (cursorY + 34 > pageH - margin) {
          doc.addPage();
          cursorY = margin + 2;
        }

        // ════ TABLE HEADER — Month/Week (left) · Days Count (right) ════
        doc.setFontSize(11);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(17, 24, 39);
        doc.text(t.title, margin, cursorY);
        doc.setFontSize(9);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(107, 114, 128);
        doc.text(`${t.count} ${t.count === 1 ? 'Day' : 'Days'}`, pageW - margin, cursorY, { align: 'right' });
        cursorY += 3;

        // ════ TABLE — all dates data ════
        const gRows = t.rows;
        const gWorked = gRows.reduce((s, r) => s + r.worked, 0);
        const gSurplus = gRows.reduce((s, r) => s + r.surplusSecs, 0);

        const body = gRows.map(r => {
          const row = [
            norm(r.day),
            norm(r.entry),
            norm(r.exit),
            norm(r.attendance),
            norm(r.penalty),
            norm(r.totalHours)
          ];
          if (showSurplus) row.push(norm(r.surplus));
          return row;
        });
        const totRow = ['Total', '', '', '', '', gWorked > 0 ? dur(gWorked) : DASH];
        if (showSurplus) totRow.push(gSurplus > 0 ? '+' + dur(gSurplus) : DASH);
        body.push(totRow);
        const tIdx = body.length - 1;

        doc.autoTable({
          startY: cursorY,
          margin: { left: margin, right: margin },
          theme: 'grid',
          head: [head],
          body,
          styles: {
            font: 'helvetica',
            fontSize: 10,
            cellPadding: { top: 4, bottom: 4, left: 5, right: 5 },
            valign: 'middle',
            textColor: [17, 24, 39],
            lineColor: [226, 232, 240],
            lineWidth: 0.2
          },
          headStyles: {
            fillColor: [249, 250, 251],
            textColor: [107, 114, 128],
            fontStyle: 'normal',
            fontSize: 8,
            lineColor: [226, 232, 240],
            lineWidth: 0.2
          },
          alternateRowStyles: { fillColor: [252, 252, 253] },
          didParseCell(data) {
            if (data.section !== 'body') return;
            if (data.row.index === tIdx) {
              data.cell.styles.fontStyle = 'bold';
              data.cell.styles.fontSize = 10;
              data.cell.styles.fillColor = [249, 250, 251];
              data.cell.styles.textColor = [17, 24, 39];
              if (data.column.index === surplusColIdx && gSurplus > 0) data.cell.styles.textColor = [22, 163, 74];
            } else {
              const r = gRows[data.row.index];
              if (data.column.index === 0) data.cell.styles.textColor = [17, 24, 39];
              if (data.column.index === 4 && r?.isPenalty) data.cell.styles.textColor = [220, 38, 38];
              if (data.column.index === surplusColIdx && r?.surplusSecs > 0) data.cell.styles.textColor = [22, 163, 74];
            }
          }
        });
        cursorY = doc.lastAutoTable.finalY + 6;
      });

      doc.save(`${ctx.fileBase}.pdf`);
      _wrExportBusy(false);
      showToast('Report Exported', 'success', `Saved to your Downloads folder as ${ctx.fileBase}.pdf.`);
    } catch (e) {
      failed(e);
    }
  });
}

// ── AUTO-STOP ─────────────────────────────────────
// Worked seconds at which the running session auto-stops: the daily target
// plus the buffer. A session resumed after already passing that (the user
// chose to carry on after an auto-stop) gets a fresh buffer counted from the
// resume instead. Without it, Resume re-stopped the session a second later,
// so it looked like the button did nothing. _sessionAccSecs is the time
// before the running segment; it survives a reload (persistSession) and other
// devices rebuild it from the day's log (_resumeFromLog).
function _autoStopAtSecs() {
  const c = cfg(),
    buf = (c.autoStopBuf ?? 2) * 3600,
    base = c.dailyH * 3600 + buf;
  // At least an hour after a resume, even if the buffer is set to 0.
  return _sessionAccSecs >= base ? _sessionAccSecs + Math.max(buf, 3600) : base;
}

function doAutoStop() {
  if (!loginDate || autoStopped) return;
  autoStopped = true;
  if (ticker) {
    clearInterval(ticker);
    ticker = null;
  }
  _stopCheckpoint();
  const now = new Date();
  const tk = todayKey(),
    ex = dayLog(tk) || {};
  const sessionSecs = Math.floor((now - loginDate) / 1000);
  const worked = _sessionAccSecs + sessionSecs;
  _sessionEnding = true;
  saveDayLogAndSync(tk, {
    ...ex,
    loginTime: ex.loginTime || `${loginDate.getHours()}:${loginDate.getMinutes()}:${loginDate.getSeconds()}`,
    loginDisplay: ex.loginDisplay || short(loginDate),
    pausedAt: undefined,
    checkoutTime: `${p2(now.getHours())}:${p2(now.getMinutes())}:${p2(now.getSeconds())}`,
    checkoutDisplay: short(now),
    hoursWorked: worked / 3600,
    autostopped: true,
    lastUpdated: now.toISOString(),
    endPending: true,
    sessionTag: 'autostopped'
  });
  _sessionEnding = false;
  // The session is genuinely over, so settle the bookkeeping the same way
  // endSession() does: park the full total in _sessionAccSecs and drop loginDate.
  // Without this a later render() would add elapsed-since-login on top of the
  // accumulated total and double-count the day.
  _sessionAccSecs = worked;
  Store.clearSession();
  _releaseRun();
  loginDate = null;
  setCalcBtnState('ended');
  el('shiftInputRow').classList.remove('active-state');
  _showAutostopBar(short(now));
  renderEmptyState(); // swap the live tracker for the day summary right away
}

// ── ANIMATED NUMBER TICKER (react-animated-numbers style, 1.5× speed) ──
const _animState = {};

// ── P6 Text swap (blur + translateY exit → enter) ───────
function swapText(elId, newText, styleObj) {
  const elem = typeof elId === 'string' ? el(elId) : elId;
  if (!elem) return;
  if (elem.textContent === newText) {
    if (styleObj) Object.assign(elem.style, styleObj);
    return;
  }
  elem.classList.add('p6-text', 'is-exit');
  setTimeout(() => {
    elem.textContent = newText;
    if (styleObj) Object.assign(elem.style, styleObj);
    elem.classList.remove('is-exit');
    elem.classList.add('is-enter-start');
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        elem.classList.remove('is-enter-start');
      })
    );
  }, 150);
}

// ── P9 Number pop-in (first-time value reveal) ──────────
function _p9Pop(elId) {
  const elem = typeof elId === 'string' ? el(elId) : elId;
  if (!elem) return;
  elem.classList.remove('p9-popping');
  void elem.offsetWidth; // reflow to restart animation
  elem.classList.add('p9-popping');
  elem.addEventListener('animationend', () => elem.classList.remove('p9-popping'), { once: true });
}

// Stop a running count-up so plain text written next isn't overwritten by it.
function _stopAnim(elId) {
  if (_animState[elId]) {
    cancelAnimationFrame(_animState[elId]);
    _animState[elId] = 0;
  }
  const e = el(elId);
  if (e) delete e.dataset.animVal;
}

// Animate the big hour display (parses "Xh YYm" format)
function animateDuration(elId, newText) {
  const elem = el(elId);
  if (!elem) return;
  const old = elem.dataset.animVal;
  if (old === newText) return;
  // P9 pop-in: trigger when transitioning from a blank/dash state to a real value
  const wasBlank = !old || old === '—' || old === '';
  elem.dataset.animVal = newText;
  if (wasBlank) {
    _p9Pop(elem);
  }
  const parseHM = s => {
    const m = s.match(/(\d+)h\s*(\d+)m/);
    return m ? parseInt(m[1]) * 60 + parseInt(m[2]) : null;
  };
  const newMins = parseHM(newText),
    oldMins = parseHM(old || '0h 00m');
  if (newMins === null || oldMins === null) {
    elem.textContent = newText;
    return;
  }
  const DURATION = 200;
  const start = performance.now();
  if (_animState[elId]) cancelAnimationFrame(_animState[elId]);
  function tick(now) {
    const t = Math.min((now - start) / DURATION, 1);
    const ease = 1 - Math.pow(1 - t, 3);
    const cur = Math.round(oldMins + (newMins - oldMins) * ease);
    const h = Math.floor(cur / 60),
      m = cur % 60;
    elem.textContent = `${h}h ${String(m).padStart(2, '0')}m`;
    if (t < 1) _animState[elId] = requestAnimationFrame(tick);
    else elem.textContent = newText;
  }
  _animState[elId] = requestAnimationFrame(tick);
}

// ── MAIN DISPLAY LOOP ──────────────────────────────
// When today's work is done: the running segment's start plus what is left
// of the target. Time from earlier segments (pause/resume parks it in
// _sessionAccSecs) already counts, so it is not loginDate + the full target.
function _leaveAt(target = effSecs()) {
  return new Date(loginDate.getTime() + (target - _sessionAccSecs) * 1000);
}
// Start of the day as shown: the first start, not the latest resume.
// Today's start time corrected while a session runs (Update Entry, or the
// Log In / Log Out picker). The hours move with it: an hour earlier is an hour
// more worked, and the bar, leave time and alerts follow. These paths used to
// keep the hours fixed, so a corrected start changed nothing on screen.
// Before any pause the day's start is loginDate itself. After one, it's the
// logged first start, and earlier segments live in _sessionAccSecs, so the
// difference goes there (and only moves loginDate if it runs past them).
function _moveDayStart(newStart) {
  if (!loginDate || !newStart || isNaN(newStart)) return;
  const now = Date.now();
  if (_sessionAccSecs === 0) {
    loginDate = new Date(Math.min(+newStart, now));
  } else {
    const pts = String(dayLog(todayKey())?.loginTime || '')
      .split(':')
      .map(Number);
    let oldStart = loginDate;
    if (pts.length >= 2 && !isNaN(pts[0]) && !isNaN(pts[1])) {
      oldStart = new Date();
      oldStart.setHours(pts[0], pts[1], pts[2] || 0, 0);
    }
    const acc = _sessionAccSecs + Math.round((oldStart - newStart) / 1000); // + = started earlier
    if (acc >= 0) _sessionAccSecs = acc;
    else {
      _sessionAccSecs = 0;
      loginDate = new Date(Math.min(loginDate.getTime() - acc * 1000, now));
    }
  }
  wasDone = false;
  notifSent = false;
  persistSession();
  scheduleNotifications(loginDate.toISOString());
}

function _dayStartDisplay() {
  const ex = dayLog(todayKey());
  return _sessionAccSecs > 0 && ex?.loginDisplay ? ex.loginDisplay : short(loginDate);
}

// Today's running entry. render() writes it every 30s; _flushLiveLog()
// writes it now, before anything reads or sends it (View Stats, a cloud
// flush, the window hiding or closing). Marked dirty without starting the
// idle-sync timer, so it goes up with the 10-minute checkpoint and the
// hide/close flushes, as it did when it was written every second.
let _liveLogSavedAt = 0;
// Only the device that runs the session saves it. A device that just shows it used to
// save it too, every 30 s, and its "still running" copy undid an End made elsewhere.
// It does save once when you change something about today on it (that day is unsent).
// _liveHoldUntil: after a launch or a sleep, nothing is saved until the cloud has been
// asked whether the session ended meanwhile (20 s at most, so offline still saves).
let _liveHoldUntil = Date.now() + 20000;
let _lastTickAt = 0;
function _canWriteLive() {
  if (Date.now() < _liveHoldUntil) return false;
  return DEV_SAMPLE || _runHere() || _dirtyDays.has(todayKey());
}
function _writeLiveLog(snapshot, worked) {
  // A running session has no end yet: drop any end time left by an earlier
  // pause. Kept, it read as "ended on another device" on the next refresh
  // (a relaunch after an update, a tab switch) and stopped the session.
  const now = new Date(),
    tk = todayKey();
  const {
    checkoutDisplay: _oldEnd,
    checkoutTime: _oldEndTime,
    pausedAt: _oldPause,
    endPending: _oldPending,
    ...ex
  } = dayLog(tk) || {};
  // After a resume, keep the day's first start; only a fresh day takes this segment's.
  const keepStart = _sessionAccSecs > 0 && ex.loginDisplay;
  Store.setDay(tk, {
    ...ex,
    loginTime:
      keepStart && ex.loginTime
        ? ex.loginTime
        : `${snapshot.getHours()}:${snapshot.getMinutes()}:${snapshot.getSeconds()}`,
    loginDisplay: keepStart ? ex.loginDisplay : short(snapshot),
    hoursWorked: worked / 3600,
    lastUpdated: now.toISOString(),
    // A running session is never auto-stopped. Resuming after an auto-stop
    // left these set, and other devices refuse to pick up an auto-stopped day.
    autostopped: false,
    sessionTag: ex.sessionTag && ex.sessionTag !== 'autostopped' ? ex.sessionTag : 'realtime'
  });
  persist();
  if (!_applyingRemote) _dirtyDays.add(tk);
  _liveLogSavedAt = now.getTime();
}
// A session never runs past its own day. A device that kept yesterday's
// session in memory (phone app in the background, a tab left open, a PC
// woken from sleep) used to carry on ticking after midnight and write it
// into today's row, so every other device resumed it as today's session.
// Drops that live session here; _closeStaleDays() then gives its day an end.
function _dropStaleLive() {
  if (!loginDate || _devDateOverride || dateKey(loginDate) >= todayKey()) return false;
  const wasViewing = selectedDayKey === dateKey(loginDate);
  cancelScheduledNotifications();
  if (ticker) {
    clearInterval(ticker);
    ticker = null;
  }
  _stopCheckpoint();
  loginDate = null;
  autoStopped = false;
  wasDone = false;
  notifSent = false;
  _sessionAccSecs = 0;
  Store.clearSession();
  setCalcBtnState('start');
  el('shiftInputRow').classList.remove('active-state', 'hidden');
  el('shiftActiveLabel').textContent = '—';
  el('autostopBanner').classList.remove('show');
  if (wasViewing) selectDay(todayKey());
  else renderEmptyState();
  return true;
}

// Best guess at when a day's work stopped, for a day with a start and no end:
// the last moment its session was seen running (lastUpdated, if it falls on
// that day), else start + hours worked. null when the day has no start.
function _estimateDayEnd(dk, log) {
  if (!log?.loginTime) return null;
  const pts = log.loginTime.split(':').map(Number);
  const start = new Date(dk + 'T00:00:00');
  start.setHours(pts[0] || 0, pts[1] || 0, pts[2] || 0, 0);
  const dayEnd = new Date(dk + 'T23:59:59');
  const seen = log.lastUpdated ? new Date(log.lastUpdated) : null;
  const end =
    seen && seen >= start && seen <= dayEnd
      ? seen
      : new Date(Math.min(start.getTime() + (log.hoursWorked || 0) * 3600000, dayEnd.getTime()));
  return { start, end };
}

// Past days that still have a start and no end: a session left running
// when the PC shut down, or ended on a device that never synced it. Close
// each at the last moment it was seen running, on every device, so none of
// them can pick it up again. Runs after a pull so it works on merged data.
function _closeStaleDays() {
  const tk = todayKey();
  let closed = false;
  for (const [dk, log] of Object.entries(Store.allDays())) {
    if (dk >= tk || !log?.loginTime || log.checkoutDisplay || log.checkoutTime || log.autostopped) continue;
    const { end } = _estimateDayEnd(dk, log);
    saveDayLog(dk, {
      ...log,
      checkoutDisplay: short(end),
      checkoutTime: `${p2(end.getHours())}:${p2(end.getMinutes())}:${p2(end.getSeconds())}`,
      lastUpdated: new Date().toISOString()
    });
    closed = true;
  }
  if (closed) {
    _syncNow();
    renderHistory();
  }
}

// True only while End or auto-stop saves the finished day. The save syncs at
// once, and the sync's first step rewrites today as still running (loginDate
// is still set at that moment), which stripped the end time and the
// auto-stopped flag the instant they were saved (bug in 1.2.29 and earlier).
let _sessionEnding = false;
function _flushLiveLog() {
  if (_sessionEnding || autoStopped) return;
  if (loginDate && !_dropStaleLive() && _canWriteLive())
    _writeLiveLog(loginDate, Math.max(0, Math.floor((Date.now() - loginDate) / 1000)) + _sessionAccSecs);
}

function render() {
  _paintElsewhere();
  if (!loginDate) return;
  if (_dropStaleLive()) {
    _refreshFromCloud(true);
    return;
  }
  // No tick for a while: this device slept, or the phone put 5pm away. Ask the cloud
  // before saving anything, in case the session was ended somewhere else meanwhile.
  const _gap = _lastTickAt ? Date.now() - _lastTickAt : 0;
  _lastTickAt = Date.now();
  if (_gap > 90000 && !DEV_SAMPLE) {
    _liveHoldUntil = Date.now() + 20000;
    if (Date.now() - _lastPullAt > 5000) _refreshFromCloud(true); // coming back may have asked already
  }
  _tdSyncPlan();
  _hideSkeleton();
  // The Dashboard's live row ticks regardless of which day Home is showing,
  // so this sits above the past/future early-return below.
  if (el('wkRows')?.offsetParent) _tickWkLiveRow(); // the week card is on screen (Home in the new shell)
  el('rcBody')?.classList.remove('weekend-mode', 'ns-times', 'ns-progress', 'past-day');
  const c = cfg();
  const now = new Date(),
    eff = effSecs();
  const _loginSnapshot = loginDate; // survives the target-reached pause nulling loginDate mid-tick
  const worked = Math.max(0, Math.floor((now - loginDate) / 1000)) + _sessionAccSecs;
  swapText('rcElapsedLabel', 'Elapsed');
  if (Math.floor(Date.now() / 1000) % 30 === 0) persistSession(); // every 30s
  const isDone = eff > 0 && worked >= eff;
  const leaveDate = _leaveAt(eff);
  const OT_QUIPS = [
    'ARE YOU INSANE!',
    'WHY? GOD WHY!',
    'GO HOME!!',
    'SIR, PLEASE.',
    'LEAVE. NOW.',
    'SERIOUSLY??',
    "IT'S OVER!!"
  ];

  el('autostopBanner').classList.remove('show');
  // ── Auto-stop check ──
  const autoStopAt = _autoStopAtSecs();
  if (!autoStopped && worked >= autoStopAt && Date.now() >= _liveHoldUntil) {
    doAutoStop();
    return;
  }

  _rcShowPastMode(false);
  const _loginStr = _dayStartDisplay();
  const _logoutStr = short(leaveDate);
  const _elapsedStr = durWorked(worked);
  let _rightStr, _rightClass, _barClass, _descRightTimes, _descRightProgress;

  el('otBanner').classList.remove('show'); // never show — overtime shown inline
  let _otFrac = 0;
  if (!isDone && eff > 0) {
    const rem = eff - worked;
    const remText = rem < 60 ? `${Math.max(0, rem)}s` : dur(rem);
    _rightStr = remText;
    _rightClass = '';
    _barClass = 'running';
    // Time tab keeps the countdown chip; Progress tab shows the leave-by clock time
    // instead, since the leave time is already the Time tab's own right KPI.
    _descRightTimes = _descRightProgress = _rcChip(worked, eff)?.text || ''; // one chip, both tabs
    _otOverlayReset();
  } else if (isDone) {
    const ot = worked - eff;
    _rightStr = ot < 60 ? '+0m' : '+' + dur(ot);
    _rightClass = ot < 60 ? 'muted' : 'warn';
    // Bar keeps its existing color/appearance at 100% — the overtime overlay
    // (rendered separately below) is what signals "target reached", not a
    // base-color change.
    _barClass = 'running';
    // No "Done for today" chip here — the doneBanner below the input ("You're
    // done. Head out!") already says that; this row only earns its keep once
    // there's a number worth reporting.
    _descRightTimes = _descRightProgress = _rcChip(worked, eff)?.text || ''; // hidden at the target, "41m over" after
    // Delay the overlay's first appearance ~650ms so it reads as a deliberate
    // reveal rather than snapping in the instant the target's crossed.
    if (!_otOverlayArmed && !_otOverlayTimer) {
      _otOverlayTimer = setTimeout(() => {
        _otOverlayArmed = true;
        _otOverlayTimer = null;
        if (loginDate) render();
      }, 650);
    }
    if (_otOverlayArmed) {
      // Overtime's share of the Auto Stop window — 0 the instant target is hit,
      // 1 exactly at Auto Stop (autoStopAt - eff is that window's length).
      const _otWindow = autoStopAt - eff;
      _otFrac = _otWindow > 0 ? ot / _otWindow : 1;
    }
  } else {
    _rightStr = '—';
    _rightClass = 'muted';
    _barClass = 'running';
    _descRightTimes = _descRightProgress = '';
    _otOverlayReset();
  }

  // Cache for pair-switching without full re-render
  const _chip = _rcChip(worked, eff),
    _doneAt = _rcDoneAt(leaveDate, now);
  el('rcKpiGroup')?.classList.remove('rc-paused');
  _rcCache = {
    loginStr: _loginStr,
    logoutStr: _logoutStr,
    elapsedStr: _elapsedStr,
    doneAtStr: _doneAt.str,
    doneAtTomorrow: _doneAt.tomorrow,
    targetCap: _rcTargetCap(eff),
    chip: _chip?.text || '',
    chipHms: _chip?.hms || '',
    chipOver: !!_chip?.over,
    workedSecs: worked,
    paused: false,
    rightStr: _rightStr,
    rightClass: _rightClass,
    pct: eff > 0 ? worked / eff : 1,
    barClass: _barClass,
    descLeft: _loginStr + ' → ' + _logoutStr,
    descRightTimes: _descRightTimes,
    descRightProgress: _descRightProgress,
    nowStr: short(now),
    targetStr: eff > 0 ? durWorked(eff) : '—',
    chipTimes: _descRightTimes,
    chipProgress: _descRightProgress,
    isDone: isDone,
    effSecs: eff,
    startMs: now.getTime() - worked * 1000
  };

  // (No hover tooltip on the right KPI: it repeated the chip.)

  _rcPaintKpis(_rcCache);
  el('rcKpiGroup')?.classList.toggle('rc-finished', isDone && eff > 0);

  _rcSetProgress(eff > 0 ? worked / eff : 1, _barClass, _otFrac);
  // "Leave at" badge: prefer personal Out Time target if set
  const _tkNow = todayKey(),
    _logNow = dayLog(_tkNow) || {};
  const _earlyTarget = _logNow.earlyLeaveTarget;

  el('rcToday').innerHTML = '';
  el('rcToday').style.display = 'none';

  // Stay hint
  const hint = buildStayHint();
  if (hint) {
    el('stayHintText').textContent = hint;
    el('stayHint').style.display = 'flex';
  } else {
    el('stayHint').style.display = 'none';
  }

  if (eff === 0) {
    _showDoneBanner('week', 'success', 'check', 'Weekly target already met', 'Anything today is extra.');
  } else if (isDone) {
    const ot = worked - eff;
    if (ot <= 60) _showDoneBanner('done', 'success', 'check', "You're done. Head out!", 'Nicely on time');
    else _showDoneBanner('late', 'warning', 'clock', 'Time to head out', '');
    notify(eff);
    // Switch button to End once target is reached (only when still tracking)
    const _cbtn = el('calcBtn');
    if (_cbtn && _cbtn.dataset.state === 'running') setCalcBtnState('done');
  } else {
    _hideDoneBanner();
  }

  // Split button stays in its current running/ended state — End Session is in the dropdown
  // Guard: never show the target modal for an auto-stopped session — the ASR modal
  // already handles it, and render() is still called while loginDate is set for display.
  // (Not while waiting for the cloud after a launch or a sleep: the day may be over.)
  if (isDone && !wasDone && !autoStopped && !_dtrSeen(todayKey()) && Date.now() >= _liveHoldUntil) {
    wasDone = true;
    _dtrMarkSeen(todayKey());
    // When Recommend Timings is OFF, pause the session and show the target modal.
    // The counter stops — gap while modal is open is not counted as work time.
    // Done for the day, once, for everyone. With Recommend Timings off the
    // session pauses at the target (as before); otherwise it keeps running.
    const _workedNow = worked;
    if (cfg().recommendTimings === false) {
      if (ticker) {
        clearInterval(ticker);
        ticker = null;
      }
      // Freeze accumulated seconds at the exact moment target was reached
      _sessionAccSecs += Math.floor((now - loginDate) / 1000);
      loginDate = null; // session paused
      persistSession(); // clears the stored session so a reload can't resurrect the pre-pause loginDate
    }
    _queueModal(() => {
      if (!dayLog(todayKey())?.checkoutTime && !autoStopped) _openDayDone(_workedNow);
    });
  } else if (!isDone) wasDone = false;

  // Saved every 30s, not every second (the screen still ticks from
  // loginDate); at once if the target-reached pause just stopped the clock.
  if ((!loginDate || now - _liveLogSavedAt >= 30000) && _canWriteLive()) _writeLiveLog(_loginSnapshot, worked);

  // Update day-selector dots live (week card is in analytics)
}

// Today card header (#61): "Good morning, Roshan!" (no name when none is set)
// and today's date, "Wednesday, 19 Nov". Pure text so it can be tested.
function _todayHeadText(d, name) {
  const hr = d.getHours(),
    first = (name || '').trim().split(/\s+/)[0];
  const greet = hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';
  return {
    title: first ? `${greet}, ${first}!` : `${greet}!`,
    date: `${FULL_DAYS_EN[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}`
  };
}
function _paintTodayHead() {
  const t = _todayHeadText(nowTz(), cfg().name);
  // Weekends: no day-type menu; the day's scene sets the greeting (#74).
  const wk = _weekendMode();
  const sc = wk ? _weekendScene(nowTz(), !isWeekend()) : null;
  const copy = sc ? _wscCopy(sc) : null;
  if (copy) t.title = copy.t;
  _paintWeekendScene(sc);
  const dsc = el('tdDesc');
  if (dsc) {
    dsc.hidden = !copy;
    if (copy && dsc.textContent !== copy.s) dsc.textContent = copy.s;
  }
  document.querySelector('.td-hd')?.classList.toggle('td-wknd', wk);
  if (wk && _tdMenuOpen()) _tdCloseMenu();
  const g = el('tdGreet'),
    dt = el('tdDate');
  if (g && g.textContent !== t.title) g.textContent = t.title;
  if (dt && dt.textContent !== t.date) dt.textContent = t.date;
}
// ── WEEKEND SCENES (#74, approved 2026-11-22) ─────────────────────────────
// On a weekend, and on the last working day once the day is done, the top of the
// Today card becomes a quiet scene that fades into the card (CSS and inline SVG
// only). The scene follows the time of day; the greeting is picked at random each
// time 5pm is opened. Nothing is saved or synced.
var _WSC_IDS = ['gh', 'ml', 'dl', 'cw', 'pv', 'rv'];
// When each scene can show: lwd = also on the last working day; b = times of day.
var _WSC_WHEN = {
  gh: { lwd: true, b: ['morning', 'afternoon', 'evening'] },
  ml: { lwd: true, b: ['night'] },
  dl: { lwd: false, b: ['morning'] },
  cw: { lwd: true, b: ['night'] },
  pv: { lwd: false, b: ['morning', 'afternoon', 'evening'] },
  rv: { lwd: false, b: ['morning', 'afternoon', 'evening'] }
};
// The user's words (2026-11-22). No names in the titles (user 2026-11-22).
var _WSC_COPY = {
  gh: {
    t: ['Happy Weekend!', 'Hello, Weekend!', 'Enjoy Your Weekend!'],
    s: [
      'Let the day end on a golden note.',
      'The world can wait, watch a sunset.',
      'Find a little me time for yourself.'
    ]
  },
  ml: {
    t: ['Sleep In.', 'Good Night.', 'Take It Easy.'],
    s: ['Nothing to chase. Nowhere to be.', 'Let tomorrow take care of itself.', 'Tonight, even time can slow down.']
  },
  dl: {
    t: ['Slow Morning.', 'Take Your Time.', 'Rise Easy.'],
    s: ['No rush! Begin your day slowly.', "It's okay to skip the alarm sometimes.", "Relax! You ain't Peter Parker."]
  },
  cw: {
    t: ['Good Night.', 'Good Evening.', 'Enjoy Your Night.'],
    s: ['Any plans for a dinner date?', 'The city never sleeps. You can.', 'Boredom gets you ideas. Sleep!']
  },
  pv: {
    t: ['Staying In!', 'Enjoy the View.', 'A Little Time In!'],
    s: [
      'Get comfy & do nothing at all.',
      'Sometimes, staying in is the best plan.',
      'Let the world rush, you do your thing.'
    ]
  },
  rv: {
    t: ['Happy Weekend!', 'Hello.', 'Take It All In.'],
    s: [
      'Watching skyscrapers? Good plan.',
      'Somewhere between the sky and the city.',
      'No plans. Just a little perspective.'
    ]
  }
};
// Morning 5:00–11:59 · afternoon 12:00–15:59 · evening 16:00–18:59 · night 19:00–4:59.
var _WSC_TIMES = ['morning', 'afternoon', 'evening', 'night'];
function _wscBucket(h) {
  return h >= 5 && h < 12 ? 'morning' : h < 16 && h >= 12 ? 'afternoon' : h >= 16 && h < 19 ? 'evening' : 'night';
}
// The scene for this moment: the ones allowed now (time of day, weekend or last working
// day), then one of them by the date, so it holds steady through each part of the day.
// On the last working day the card turns over only once the day is done, so only
// evening and night apply; a half day done earlier counts as evening (user 2026-11-22).
var _WSC_LWD_TIMES = ['evening', 'night'];
function _weekendScene(d, lwd) {
  const now = _wscBucket(d.getHours()),
    bucket = lwd && !_WSC_LWD_TIMES.includes(now) ? 'evening' : now;
  const ok = _WSC_IDS.filter(id => _WSC_WHEN[id].b.includes(bucket) && (!lwd || _WSC_WHEN[id].lwd));
  const day = Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5);
  return ok[(day * 7 + _WSC_TIMES.indexOf(bucket)) % ok.length];
}
// A title and a line for a scene, picked at random once per opening of 5pm.
var _wscPicks = {};
function _wscCopy(id, rnd = Math.random) {
  if (!_wscPicks[id]) _wscPicks[id] = [Math.floor(rnd() * 3), Math.floor(rnd() * 3)];
  const [ti, si] = _wscPicks[id];
  return { t: _WSC_COPY[id].t[ti], s: _WSC_COPY[id].s[si] };
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) _wscPicks = {}; // opened again: a fresh greeting
});
// Last working day of the week (Friday, or Saturday on a 6-day week).
function _isLastWorkday(key) {
  const d = new Date(key + 'T12:00');
  d.setDate(d.getDate() + 1);
  return !isWeekendKey(key) && isWeekendKey(dateKey(d));
}
// On the last working day the weekend card takes over once the day is done: the
// session has ended and either the target was met or it ran past the shift.
function _lwdDone() {
  const tk = todayKey();
  if (_sessionOpen() || !_isLastWorkday(tk)) return false;
  const log = dayLog(tk) || {};
  if (!(log.checkoutTime || log.checkoutDisplay) || log.override === 'holiday' || log.override === 'leave')
    return false;
  const c = cfg(),
    target = c.dailyH * 3600 * (log.override === 'halfday' ? 0.5 : 1);
  if ((log.hoursWorked || 0) * 3600 >= target - 60) return true;
  const end = parse(c.shiftEnd || ''),
    out = log.checkoutTime ? log.checkoutTime.split(':').map(Number) : null;
  return !!(end && out && out[0] * 60 + out[1] >= end.getHours() * 60 + end.getMinutes());
}
// A session is open while it runs or sits paused (hours, no end time, not auto-stopped).
function _sessionOpen() {
  if (loginDate) return true;
  const tk = todayKey(),
    log = dayLog(tk);
  return !!(log && log.sessionDate === tk && !log.checkoutTime && (log.hoursWorked || 0) > 0 && !log.autostopped);
}
// Weekend card for today: a weekend day with no session open, or a finished last working
// day. The scenes never show during a working session (user 2026-11-22).
function _weekendMode() {
  return (isWeekend() && !_sessionOpen()) || _lwdDone();
}
// Tiny gusts of wind: short curls drawn in and out at random spots and times (user
// 2026-11-22: not straight lines, not across the whole sky, invisible now and then).
function _wscGusts(n, x0, y0, w, h) {
  const SHAPES = [
    'M0 6 C8 0 16 12 26 6 S42 0 52 5',
    'M0 4 C10 10 18 0 28 5 C36 9 44 2 50 6',
    'M0 8 C10 8 16 0 24 2 C32 4 30 12 22 10'
  ];
  let g = '';
  for (let i = 0; i < n; i++) {
    const x = (x0 + Math.random() * w).toFixed(0),
      y = (y0 + Math.random() * h).toFixed(0),
      s = (0.6 + Math.random() * 0.7).toFixed(2);
    g += `<g transform="translate(${x} ${y}) scale(${s})"><path class="gust" pathLength="100" d="${SHAPES[i % 3]}" style="--d:${(7 + Math.random() * 8).toFixed(1)}s;animation-delay:${(-Math.random() * 14).toFixed(1)}s"/></g>`;
  }
  return g;
}
var _WSC_BIRD =
  '<svg viewBox="0 0 24 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M1 6q5-5 11 1q6-6 11-1"/></svg>';
// Moonlit's corner: a tiny shelter, a satellite dish and a mast light, all in shadow.
var _WSC_OUTPOST =
  '<svg class="outpost" viewBox="0 0 44 26" aria-hidden="true"><path d="M3 26V16.5L9.5 12l6.5 4.5V26Z"/><rect x="24" y="13" width="1.4" height="13"/><path d="M18 7.6C18.6 13.4 23.8 16.6 30 15Z"/><path d="M24 11.2 20.6 8.4" stroke-width="1"/><rect x="36" y="6.5" width="1" height="19.5"/><circle class="olt" cx="36.5" cy="5.6" r="1.1"/></svg>';
var _wscHills = (a, b) =>
  `<svg class="sil" viewBox="0 0 500 70" preserveAspectRatio="none" style="height:70px;top:64px"><path d="M0 50 Q80 10 160 38 T320 30 T500 40 V70 H0Z" fill="var(${a})"/><path d="M0 62 Q110 30 220 52 T500 50 V70 H0Z" fill="var(${b})"/></svg>`;
// A large window that runs off the top and right edges: only its left edge, the cross
// bars and the sill show, and the view fills the rest (user 2026-11-22).
var _wscWindow = (cid, gid, inside, plant) =>
  `<svg class="full" viewBox="0 0 400 204" preserveAspectRatio="xMaxYMin meet" style="height:200px"><defs><clipPath id="${cid}"><rect x="168" y="-20" width="260" height="172"/></clipPath><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--sky1)"/><stop offset="1" stop-color="var(--sky2)"/></linearGradient></defs><g clip-path="url(#${cid})"><rect x="168" y="-20" width="260" height="172" fill="url(#${gid})"/>${inside}</g><path class="frame" d="M168 -20 V152"/><line class="mull" x1="290" y1="-20" x2="290" y2="152"/><line class="mull" x1="168" y1="56" x2="428" y2="56"/><rect class="sill" x="158" y="150" width="270" height="10" rx="2"/>${plant}</svg>`;
function _wscPark() {
  // Stars (dark) and slow clouds (light) in the sky.
  let sky = '';
  [
    [182, 6],
    [204, 22],
    [226, 4],
    [250, 30],
    [272, 12],
    [306, 8],
    [330, 26],
    [352, 4],
    [374, 18],
    [396, 34],
    [214, 40],
    [318, 42],
    [388, 2]
  ].forEach(
    ([x, y], i) =>
      (sky += `<circle class="star" cx="${x}" cy="${y}" r="${i % 3 ? 0.9 : 1.3}" style="animation-delay:${-i * 0.7}s"/>`)
  );
  sky +=
    '<ellipse class="cloud" cx="236" cy="16" rx="26" ry="7"/><ellipse class="cloud" cx="252" cy="12" rx="16" ry="7"/><ellipse class="cloud" cx="352" cy="30" rx="30" ry="7"/><ellipse class="cloud" cx="372" cy="25" rx="16" ry="6"/>';
  // The far side of the park: a row of buildings with lit windows.
  const bl = [
    [168, 70, 22],
    [192, 58, 18],
    [212, 74, 26],
    [240, 50, 20],
    [262, 66, 24],
    [288, 46, 22],
    [312, 62, 26],
    [340, 54, 20],
    [362, 70, 24],
    [388, 60, 40]
  ];
  let city = '',
    k = 0;
  bl.forEach(([x, y, w]) => {
    city += `<rect class="bld" x="${x}" y="${y}" width="${w}" height="${112 - y}"/>`;
    for (let yy = y + 5; yy < 104; yy += 7)
      for (let xx = x + 4; xx < x + w - 3; xx += 6) {
        k++;
        if ((k * 7 + yy) % 5 < 2)
          city += `<rect class="bwin${k % 23 === 0 ? ' blink' : ''}" x="${xx}" y="${yy}" width="2.4" height="3"/>`;
      }
  });
  const park =
    '<rect x="168" y="104" width="260" height="48" fill="var(--grass)"/><path d="M222 152 C244 128 304 118 428 114 V124 C330 128 266 138 244 152Z" fill="var(--path)"/><g class="canopy"><ellipse cx="200" cy="104" rx="26" ry="21" fill="var(--tree1)"/><ellipse cx="220" cy="95" rx="21" ry="18" fill="var(--tree2)"/></g><g class="canopy k2"><ellipse cx="326" cy="100" rx="28" ry="22" fill="var(--tree1)"/><ellipse cx="348" cy="91" rx="22" ry="18" fill="var(--tree2)"/><ellipse cx="384" cy="104" rx="22" ry="19" fill="var(--tree1)"/></g><circle class="glow" cx="270" cy="116" r="15"/><rect x="269" y="116" width="2" height="26" fill="var(--city)"/><circle class="lamp" cx="270" cy="116" r="2.6"/>';
  return (
    _wscWindow(
      'wscPw',
      'wscPs',
      sky +
        city +
        park +
        _wscGusts(6, 176, 6, 200, 70) +
        '<ellipse class="leafy" cx="196" cy="88" rx="2.4" ry="1.2"/><ellipse class="leafy" cx="240" cy="78" rx="2.2" ry="1.1" style="animation-delay:-1.6s"/><ellipse class="leafy" cx="300" cy="94" rx="2.4" ry="1.2" style="animation-delay:-3.2s"/><ellipse class="leafy" cx="184" cy="70" rx="2" ry="1" style="animation-delay:-4.8s"/>',
      '<path d="M190 150 l4 -16 h18 l4 16Z" fill="var(--pot)"/><path d="M203 134 C194 120 188 116 184 118 C190 122 196 128 201 135Z M203 134 C208 118 216 112 222 114 C216 120 210 126 205 135Z M203 134 C202 120 204 110 207 106 C208 116 206 126 204 135Z" fill="var(--leaf)"/>'
    ) + '<div class="grain"></div>'
  );
}
function _wscRooftops() {
  const back = 'M168 104 h38 l10 -8 h26 v-14 h6 v14 h30 l12 -10 h28 v10 h40 v-20 h8 v20 h62',
    front = 'M168 124 h48 l20 -16 l20 16 h24 v-6 h10 v6 h40 l14 -10 h86';
  const inside =
    // The sun low behind the roofs, its glow spilling over them.
    '<circle class="halo" cx="368" cy="104" r="40"/><circle class="sunc" cx="368" cy="106" r="15"/>' +
    `<path class="roof2" d="${back} V152 H168Z"/>` +
    '<g class="roof2"><rect x="300" y="56" width="22" height="20" rx="2"/><rect x="302" y="76" width="2" height="10"/><rect x="318" y="76" width="2" height="10"/><path d="M298 56 L311 48 L324 56Z"/></g>' +
    `<path class="rim" d="${back}"/><path class="rim" d="M298 56 L311 48 L324 56 M322 57 V75"/>` +
    `<path class="roof" d="${front} V152 H168Z"/><rect class="roof" x="252" y="94" width="8" height="16"/>` +
    '<rect class="rwin" x="184" y="132" width="5" height="6"/><rect class="rwin" x="196" y="132" width="5" height="6" opacity=".6"/><rect class="rwin" x="296" y="132" width="5" height="6"/><rect class="rwin" x="352" y="128" width="5" height="6"/><rect class="rwin" x="364" y="128" width="5" height="6" opacity=".7"/>' +
    // The air: chimney smoke drifting downwind and a few streaks of wind.
    '<circle class="puff" cx="256" cy="88" r="5"/><circle class="puff" cx="256" cy="88" r="5" style="animation-delay:-2s"/><circle class="puff" cx="256" cy="88" r="5" style="animation-delay:-4s"/>' +
    _wscGusts(6, 176, 6, 200, 60);
  return (
    _wscWindow(
      'wscRw',
      'wscRs',
      inside,
      '<path d="M360 150 l3 -12 h16 l3 12Z" fill="var(--pot)"/><path d="M371 138 C364 126 358 124 355 126 C360 129 365 133 369 139Z M371 138 C375 124 381 120 386 122 C381 126 376 132 373 139Z" fill="var(--leaf)"/>'
    ) + '<div class="grain"></div>'
  );
}
// City of Stars: not every roof is flat. Spires, a setback, antennas with beacons,
// a crane on a building going up, and two neon signs.
var _WSC_CITY_TOPS =
  '<path class="spire" d="M120 70 L137 56 L154 70Z"/><rect class="spire" x="326" y="64" width="22" height="10"/>' +
  '<path class="crane" d="M137 56 V44 M337 64 V50 M282 56 V42 M214 62 V22 M196 24 H266 M214 22 L232 24 M214 22 L200 24 M256 24 V44"/>' +
  '<rect x="198" y="25" width="7" height="4" fill="var(--crane)"/><rect x="252" y="44" width="8" height="5" fill="var(--crane)"/>' +
  '<circle class="bcn" cx="137" cy="44" r="1.6"/><circle class="bcn k2" cx="337" cy="50" r="1.6"/><circle class="bcn" cx="282" cy="42" r="1.4"/><circle class="bcn k2" cx="266" cy="24" r="1.4"/>' +
  '<rect class="neon" x="161" y="100" width="16" height="2.5" rx="1" fill="#ff5fa2"/><rect class="neon k2" x="284" y="110" width="14" height="2.5" rx="1" fill="#5fd8ff"/>';
var _WSC_HTML = {
  gh: () =>
    `<div class="blob b1"></div><div class="blob b2"></div><div class="blob b3"></div><div class="sun"></div>${_wscHills('--hill1', '--hill2')}<svg class="full gusts" viewBox="0 0 400 140" preserveAspectRatio="xMidYMid slice">${_wscGusts(8, 10, 12, 360, 70)}</svg><span class="bird">${_WSC_BIRD}</span><span class="bird k2">${_WSC_BIRD}</span><div class="grain"></div>`,
  ml: () => {
    let s = '';
    [
      [6, 16],
      [12, 50],
      [20, 30],
      [29, 10],
      [36, 62],
      [44, 22],
      [55, 46],
      [61, 12],
      [68, 70],
      [76, 38],
      [86, 16],
      [92, 60],
      [24, 76],
      [50, 6],
      [82, 84],
      [40, 90]
    ].forEach(
      ([x, y], i) =>
        (s += `<span class="star" style="left:${x}%;top:${y}px;animation-delay:${(i * 0.37) % 5}s"></span>`)
    );
    return `${s}<span class="shoot"></span><div class="moon"></div><div class="blob b1"></div><div class="blob b2"></div><span class="plane"></span>${_wscHills('--hill1', '--hill2')}${_WSC_OUTPOST}<div class="grain"></div>`;
  },
  dl: () => {
    let l = '';
    [
      [30, 14, 30],
      [84, 2, -20],
      [136, 22, 12],
      [52, 52, -38],
      [112, 64, 26],
      [170, 40, -12],
      [150, 96, 42],
      [86, 104, -26],
      [190, 8, 16],
      [24, 92, 22]
    ].forEach(([x, y, r]) => (l += `<i style="left:${x}px;top:${y}px;transform:rotate(${r}deg)"></i>`));
    l +=
      '<b style="left:40px;top:0;width:200px;transform:rotate(28deg)"></b><b style="left:120px;top:0;width:150px;transform:rotate(62deg)"></b>';
    const half = l.indexOf('<i', l.split('<i').slice(0, 6).join('<i').length);
    let m = '';
    [
      [62, 40],
      [70, 76],
      [78, 30],
      [86, 96],
      [66, 110],
      [92, 58],
      [74, 120],
      [58, 88],
      [88, 18],
      [80, 66]
    ].forEach(
      ([x, y], i) => (m += `<span class="mote" style="left:${x}%;top:${y}px;animation-delay:${-i * 1.1}s"></span>`)
    );
    // A dark red cup of coffee in the shade, bottom left, steam curling up (user 2026-11-22).
    const cup =
      '<svg class="cup" viewBox="0 0 56 64" aria-hidden="true"><path class="steam" pathLength="100" d="M20 30 C16 24 24 20 20 13 C17 8 21 4 20 1"/><path class="steam k2" pathLength="100" d="M27 30 C31 23 23 19 27 12 C30 7 26 4 27 1"/><path class="steam k3" pathLength="100" d="M34 30 C30 25 37 21 34 15"/><ellipse cx="25" cy="60" rx="20" ry="3" fill="var(--cup-sh)"/><ellipse cx="25" cy="56" rx="17" ry="3.2" fill="var(--cup2)"/><path d="M12 34 h26 v13 a7 7 0 0 1 -7 7 h-12 a7 7 0 0 1 -7 -7z" fill="var(--cup)"/><path d="M38 37 h3 a5 5 0 0 1 0 10 h-3" fill="none" stroke="var(--cup)" stroke-width="3"/><path d="M14 36 v10" stroke="var(--cup-hi)" stroke-width="1.4" stroke-linecap="round"/><ellipse cx="25" cy="34" rx="13" ry="2.2" fill="var(--coffee)"/></svg>';
    return `<div class="shaft"></div><div class="pane"></div><div class="pane h"></div><div class="leaves">${l.slice(0, half)}</div><div class="leaves k2">${l.slice(half)}</div>${m}${cup}<div class="grain"></div>`;
  },
  cw: () => {
    // Two rows of buildings; lit windows on the near row, two of them switching.
    const near = [
      [0, 96, 44],
      [46, 80, 30],
      [78, 104, 40],
      [120, 70, 34],
      [156, 90, 46],
      [204, 62, 30],
      [236, 84, 40],
      [278, 100, 36],
      [316, 74, 42],
      [360, 92, 40]
    ];
    const far = [
      [20, 78, 40],
      [70, 66, 36],
      [140, 58, 44],
      [200, 72, 38],
      [262, 56, 40],
      [330, 64, 44]
    ];
    const b =
      far.map(([x, y, w]) => `<rect class="city2" x="${x}" y="${y}" width="${w}" height="${140 - y}"/>`).join('') +
      near.map(([x, y, w]) => `<rect class="city" x="${x}" y="${y}" width="${w}" height="${150 - y}"/>`).join('');
    let wins = '',
      k = 0;
    near.forEach(([x, y, w]) => {
      for (let yy = y + 8; yy < 146; yy += 10)
        for (let xx = x + 5; xx < x + w - 5; xx += 8) {
          k++;
          const r = (Math.sin(k * 12.9898) * 43758.5453) % 1,
            blink = k === 23 || k === 71 || k % 11 === 0;
          if (Math.abs(r) > 0.72 || blink)
            wins += `<rect class="win${blink ? ' blink' : ''}" style="--t:${blink ? 5 + (k % 9) : 0}s" x="${xx}" y="${yy}" width="3" height="4"/>`;
        }
    });
    let st = '';
    [
      [8, 12, 0],
      [16, 40, 1],
      [24, 22, 0],
      [33, 8, 0],
      [41, 50, 0],
      [48, 18, 1],
      [56, 34, 0],
      [63, 6, 0],
      [71, 44, 0],
      [78, 20, 1],
      [86, 10, 0],
      [93, 38, 0],
      [12, 62, 0],
      [37, 30, 0],
      [66, 58, 0],
      [89, 64, 0],
      [52, 70, 0],
      [28, 76, 0]
    ].forEach(
      ([x, y, big], i) =>
        (st += `<span class="star${big ? ' big' : ''}" style="left:${x}%;top:${y}px;animation-delay:${(-i * 0.61) % 4.5}s"></span>`)
    );
    return `${st}<div class="haze"></div><svg class="full" viewBox="0 0 400 204" preserveAspectRatio="xMidYMax slice"><g transform="translate(0 24)">${b}${wins}${_WSC_CITY_TOPS}</g></svg><span class="plane"></span><div class="grain"></div>`;
  },
  pv: () => _wscPark(),
  rv: () => _wscRooftops()
};
var _wscIO = null,
  _wscSeen = false;
// Puts the day's scene in the Today card (or takes it out). Rebuilt only when the scene changes.
function _paintWeekendScene(id) {
  const card = el('homeCard');
  if (!card) return;
  let box = card.querySelector(':scope > .wsc');
  for (const c of [...card.classList]) if (c.startsWith('sc-') && c !== 'sc-' + id) card.classList.remove(c);
  if (!id) {
    box?.remove();
    card.classList.remove('has-scene');
    _wscSeen = true;
    return;
  }
  const arriving = !box && _wscSeen;
  _wscSeen = true;
  card.classList.add('has-scene', 'sc-' + id);
  if (arriving) {
    // The weekend just began (the last working day ended, or midnight): a slow, soft arrival.
    card.classList.remove('wk-arrive');
    void card.offsetWidth;
    card.classList.add('wk-arrive');
    setTimeout(() => card.classList.remove('wk-arrive'), 1600);
  }
  if (box?.dataset.id === id) return;
  if (!box) {
    box = document.createElement('div');
    box.className = 'wsc';
    box.setAttribute('aria-hidden', 'true');
    card.prepend(box);
  }
  box.dataset.id = id;
  box.innerHTML = _WSC_HTML[id]();
  // Hold still while the card is scrolled away.
  if (!_wscIO && 'IntersectionObserver' in window) {
    _wscIO = new IntersectionObserver(es =>
      es.forEach(e => card.querySelector(':scope > .wsc')?.classList.toggle('still', !e.isIntersecting))
    );
    _wscIO.observe(card);
  }
}
// ── RUNNING ON ANOTHER DEVICE (#73, approved 2026-11-22) ─────────────────
// The device that started today's session checks in every 5 minutes (devices
// map: run = today, s = now). Another device showing the same session reads
// that: "On Office PC · checked in 3 min ago", and once the device has been
// quiet for 15 minutes (shut down, asleep, offline), a card offers to end the
// day at its last check-in. Nothing ever ends on its own.
var _RUN_KEY = 'wh_run_here',
  _BEAT_MS = 5 * 60 * 1000,
  _QUIET_MS = 15 * 60 * 1000;
var _beatAt = 0,
  _beatWas = false,
  _else = null,
  _elseAt = 0,
  _elseKept = '',
  _elseKey = null; // null = repaint next time (an empty key means "hidden")
function _runHere() {
  try {
    return localStorage.getItem(_RUN_KEY) === todayKey();
  } catch {
    return false;
  }
}
// Called when a session is started or resumed on this device (not when it's picked up from another one).
// Starting or continuing is the one thing that may reopen a day that was ended, so the
// next save takes over from any end in the cloud. Kept across a restart (started offline,
// closed, opened again), and cleared once that save has landed or the session is over.
var _CLAIM_KEY = 'wh_claim_run',
  _claimAt = 0, // the server's time of this device's last save of today
  _noRunner = 0;
function _claiming() {
  try {
    return localStorage.getItem(_CLAIM_KEY) === todayKey();
  } catch {
    return false;
  }
}
function _setClaim(on) {
  try {
    if (on) localStorage.setItem(_CLAIM_KEY, todayKey());
    else localStorage.removeItem(_CLAIM_KEY);
  } catch {
    /* private mode */
  }
}
function _markRunHere() {
  _setClaim(true);
  _liveHoldUntil = 0;
  _lastTickAt = 0;
  _adoptRun();
}
function _adoptRun() {
  try {
    localStorage.setItem(_RUN_KEY, todayKey());
  } catch {
    /* private mode: this device just won't check in */
  }
  _noRunner = 0;
  _beatAt = 0;
  _runBeat();
}
// The session is over: this device no longer runs it.
function _releaseRun() {
  _setClaim(false);
  try {
    localStorage.removeItem(_RUN_KEY);
  } catch {
    /* private mode */
  }
}
function _runBeat() {
  if (DEV_SAMPLE || !navigator.onLine) return;
  const on = !!loginDate && !autoStopped && _runHere();
  if (on) {
    if (Date.now() - _beatAt < _BEAT_MS - 5000) return;
    _beatAt = Date.now();
    _beatWas = true;
    Devices.beat(todayKey()).catch(() => (_beatAt = 0));
  } else if (_beatWas) {
    // Paused, ended or auto-stopped: say once that nothing runs here any more.
    _beatWas = false;
    _beatAt = 0;
    Devices.beat(null).catch(() => {});
  }
}
// The other device running today's session, by its latest check-in (pure, tested).
function _runnerFrom(map, me, tk) {
  let best = null;
  for (const [id, d] of Object.entries(map || {})) {
    if (id === me || !d || d.r || d.run !== tk || !d.s) continue;
    const t = Date.parse(d.s);
    if (!isNaN(t) && (!best || t > best.seen)) best = { name: d.n || 'Another device', seen: t, app: d.a === 1 };
  }
  return best;
}
function _elseAgo(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 2) return 'just now';
  if (m < 60) return `${m} min ago`;
  return `${Math.floor(m / 60)}h ${p2(m % 60)}m ago`;
}
async function _elsePoll(force) {
  if (DEV_SAMPLE || !loginDate || autoStopped || _runHere() || document.hidden) return;
  if (!force && Date.now() - _elseAt < 2 * 60 * 1000) return;
  _elseAt = Date.now();
  try {
    const { map } = await Devices._read();
    _else = _runnerFrom(map, _deviceId(), todayKey());
    // Nobody has checked in for this session three times in a row (its device was signed
    // out, or runs an old version): save it from here, so its hours keep up.
    _noRunner = _else ? 0 : _noRunner + 1;
    if (_noRunner >= 3 && loginDate && !autoStopped) _adoptRun();
  } catch {
    /* keep the last answer */
  }
  _paintElsewhere();
}
var _RE_OFF =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77.04"/></svg>';
// End today at the quiet device's last check-in (the card's or the sheet's End at ...).
function _endAtCheckIn() {
  if (!_else) return;
  const at = new Date(_else.seen);
  _else = null;
  checkout(at); // the normal End, at the last check-in
  showToast('Session Ended', 'success', `Today ended at ${short(at)}.`);
}
// The other device, once it has gone quiet (no check-in for 15 min) while today's
// session still runs; null otherwise.
function _elseQuiet() {
  const show = !!loginDate && !autoStopped && !_runHere() && !!_else;
  // Only the Windows app can go quiet (#76): a phone stops checking in when it's locked.
  return show && _else.app && Date.now() - _else.seen >= _QUIET_MS ? _else : null;
}
// Runs with every render; touches the page only when what it says changes.
// One sheet, one decision (#75, approved 2026-11-23): the card always says where the
// session is; it asks (Keep Running / End at ...) only while no sheet is up. While
// Daily Target Reached is open, that sheet asks and the card shows just the status.
function _paintElsewhere() {
  const slot = el('reSlot'),
    box = el('reBox');
  if (!slot || !box) return;
  const show = !!loginDate && !autoStopped && !_runHere() && !!_else;
  const quiet = !!_elseQuiet();
  const sheetUp = !!el('dailyTargetReachedOverlay')?.classList.contains('open');
  const ask = quiet && _elseKept !== String(_else.seen) && !sheetUp;
  const key = !show
    ? ''
    : ask
      ? `q${_else.seen}`
      : quiet
        ? `s${_else.seen}`
        : _else.app
          ? `l${_else.name}|${_elseAgo(Date.now() - _else.seen)}`
          : `p${_else.name}|${_else.seen}`;
  if (key === _elseKey) return;
  _elseKey = key;
  slot.classList.toggle('open', show);
  if (!show) return;
  const at = short(new Date(_else.seen));
  if (ask) {
    box.innerHTML = `<div class="re-card" role="group" aria-labelledby="reT"><div class="re-h"><span class="re-ic">${_RE_OFF}</span><div><p class="re-t" id="reT"></p><p class="re-d">If you left work then, end today at that time.</p></div></div><div class="re-a"><button type="button" class="btn-secondary" data-re="keep">Keep Running</button><button type="button" class="btn btn-primary" data-re="end"></button></div></div>`;
    box.querySelector('#reT').textContent = `${_else.name} went quiet at ${at}`;
    box.querySelector('[data-re="end"]').textContent = `End at ${at}`;
  } else {
    box.innerHTML = `<p class="re-line${quiet ? ' quiet' : _else.app ? '' : ' away'}"><span class="re-dot" aria-hidden="true"></span><span class="re-txt"></span></p>`;
    // A phone or browser running the session: just where it started and when it was last seen.
    box.querySelector('.re-txt').textContent = quiet
      ? `${_else.name} went quiet at ${at}`
      : _else.app
        ? `On ${_else.name} · checked in ${_elseAgo(Date.now() - _else.seen)}`
        : `Started on ${_else.name} · last seen ${at}`;
  }
}
document.addEventListener('click', e => {
  const b = e.target.closest('#reBox [data-re]');
  if (!b || !_else) return;
  if (b.dataset.re === 'keep') {
    // Hidden until that device checks in again and then goes quiet again.
    _elseKept = String(_else.seen);
  } else _endAtCheckIn();
  // Repaint for sure: the card closes (End) or turns back into the check-in line (Keep).
  // An empty key used to match "hidden" and skip the repaint, so nothing seemed to happen.
  _elseKey = null;
  _paintElsewhere();
});
setInterval(() => {
  _runBeat();
  _elsePoll();
}, 60 * 1000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) _elsePoll(true);
});
// Windows app: the shutdown hook calls this so the last check-in and any unsent
// change go out before Windows closes 5pm (#73 A). Ends nothing.
window.__beforeShutdown = () => {
  _beatAt = 0;
  _runBeat();
  _flushSync({ silent: true });
};
function _setShiftCtaVisible(v) {
  const s = el('todayLoginSection');
  if (!s) return;
  s.classList.toggle('cta-hidden', !v);
}

// The Home card is about today only (#61): every call shows today, whatever
// day it names. Past and future days are opened from the week card instead.
function selectDay() {
  const key = todayKey();
  selectedDayKey = key;
  el('rcBody')?.classList.remove('weekend-mode');
  el('weekendView')?.classList.remove('override-mode');
  // renderWeekendState hides these for Holiday / Leave; start from a clean card.
  const _rcNumEl = document.querySelector('.rc-numbers');
  if (_rcNumEl) _rcNumEl.style.display = '';
  ['rcToday', 'stayHint', 'otBanner', 'doneBanner', 'autostopBanner'].forEach(id => {
    const _e = el(id);
    if (_e) _e.style.display = '';
  });
  _paintTodayHead();
  el('wkndBadgeCard').style.display = 'none';
  el('resultCard').style.display = '';
  _hideSkeleton();
  // Weekend, or today marked Holiday / Leave / Half Day → the info card.
  // A running session always gets the tracking view, weekend or not.
  const _ov = dayLog(key)?.override;
  const _infoType = loginDate
    ? null
    : isWeekendKey(key) || _lwdDone()
      ? 'weekend'
      : _ov === 'holiday'
        ? 'holiday'
        : _ov === 'leave'
          ? 'leave'
          : null; // Half Day = the tracker, target halved
  if (_infoType) {
    _rcShowPastMode(false);
    _setShiftCtaVisible(false);
    el('rcBody')?.classList.add('weekend-mode');
    renderWeekendState(key, _infoType);
    return;
  }
  _rcShowPastMode(false);
  _setShiftCtaVisible(true);
  if (loginDate) render();
  else renderEmptyState();
}

// How an ended day landed, in the chip's words (approved 2026-11-14, option A):
// "2h 15m short of your 9h" (grey) · "41m over your 9h" (amber) · "Right on
// target" (green, within 5 minutes either way). Naming the target says what
// it was measured against: today's target after End, the daily one on past days.
function _dayVerdictText(workedSecs, targetSecs) {
  if (workedSecs == null || !(targetSecs > 0)) return null;
  const diff = workedSecs - targetSecs,
    of = _rcRemainingFmt(targetSecs);
  if (Math.abs(diff) <= 300) return { text: 'Right on target', tone: 'ok' };
  return diff < 0
    ? { text: `${_rcRemainingFmt(_minsGap(targetSecs, workedSecs))} short of your ${of}`, tone: 'short' }
    : { text: `${_rcRemainingFmt(_minsGap(workedSecs, targetSecs))} over your ${of}`, tone: 'over' };
}
function _dayVerdictHtml(workedSecs, targetSecs) {
  const v = _dayVerdictText(workedSecs, targetSecs);
  if (!v) return '';
  // The same chip as the Today card's centre chip ("3h 12m left" / "41m over").
  const tone = v.tone === 'ok' ? ' ok' : v.tone === 'over' ? ' warn' : '';
  const check =
    v.tone === 'ok'
      ? '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>'
      : '';
  return `<span class="rc-desc-chip pill${tone}" style="gap:4px">${check}${v.text}</span>`;
}
// ── ENDED-DAY SUMMARY CARD (#31, approved 2026-11-14) ──
// Today after End / auto-stop and every past day. One card: day-type label
// top-left, pencil top-right (Edit Day); the Total; how it landed; Started /
// Left at rows; on Half Day / Leave / Holiday the day's note (or "Add a note").
// o = { key, type: fullday|halfday|leave|holiday|noentry, worked, target, login, out, note }
function _endedDayCardHtml(o) {
  const t =
    o.type === 'noentry' ? { label: 'No entry', icon: 'noentry', tone: '' } : DAY_TYPES[o.type] || DAY_TYPES.fullday;
  const off = o.type === 'leave' || o.type === 'holiday';
  const hm = s => {
    const m = Math.floor(s / 60);
    return `${Math.floor(m / 60)}h ${p2(m % 60)}m`;
  };
  const pill = `<span class="dt-pill ed-pill"${t.tone ? ` style="--dt:var(--${t.tone})"` : ''}>${wkSvg(t.icon)}${t.label}</span>`;
  const editBtn =
    o.type === 'noentry'
      ? `<button type="button" class="btn-icon ed-edit" data-ed="edit" aria-label="Add entry" title="Add entry">${wkSvg('plus')}</button>`
      : `<button type="button" class="btn-icon ed-edit" data-ed="edit" aria-label="Edit day" title="Edit day">${wkSvg('pencil')}</button>`;
  let hero = '',
    line = '';
  if (o.type === 'noentry') {
    line = '<p class="ed-sub">Nothing was logged on this day.</p>';
  } else if (off && !(o.worked > 0)) {
    hero = '<div class="ed-title">Day off</div>';
    line = `<p class="ed-sub">${o.key === todayKey() ? 'No hours today.' : 'No hours this day.'} Your week adjusts.</p>`;
  } else {
    hero = `<div class="ed-total">${hm(o.worked || 0)}</div>`;
    line = off
      ? '<div class="ed-chips"><span class="rc-desc-chip pill ed-extra">All extra, on top of your week</span></div>'
      : (() => {
          const v = _dayVerdictHtml(o.worked, o.target);
          return v ? `<div class="ed-chips">${v}</div>` : '';
        })();
  }
  const rows =
    o.worked > 0 && o.login && o.login !== '—'
      ? `<div class="ed-rows"><div class="ed-row">${wkSvg('sunrise')}<span>Started</span><b>${_escHtml(o.login)}</b></div>` +
        (o.out && o.out !== '—'
          ? `<div class="ed-row">${wkSvg('halfday')}<span>Left at</span><b>${_escHtml(o.out)}</b></div>`
          : '') +
        '</div>'
      : '';
  // Note box only on Half Day / Leave / Holiday; full days and missing days have none.
  const note =
    o.type === 'halfday' || off
      ? o.note
        ? `<button type="button" class="ed-note has" data-ed="note">${wkSvg('note')}<span>${_escHtml(o.note)}</span></button>`
        : `<button type="button" class="ed-note" data-ed="note">${wkSvg('plus')}<span>Add a note</span></button>`
      : '';
  return `<div class="ed-card"><div class="ed-head">${pill}${editBtn}</div>${hero}${line}${rows}${note}</div>`;
}
// Wires the card's pencil / note box (no inline handlers: CSP).
function _bindEndedCard(box, key) {
  box.querySelector('[data-ed="edit"]')?.addEventListener('click', () => openDayEditModal(key));
  box.querySelector('[data-ed="note"]')?.addEventListener('click', () => openDayEditModal(key, true));
}

// ── WEEK CARD ───────────────────────────────────────
// One row per work day: date tile · what kind of day it was · ± vs target · hours.
// The footer shows time "In hand" (banked from finished days) and when the
// weekly target will be reached at the current pace ("On track for").

// Signed difference for the ± chips: "+2mins", "−30mins", "+2h 05mins", "+1min".
function wkSigned(secs) {
  const sign = secs >= 0 ? '+' : '−';
  const totalMin = Math.round(Math.abs(secs) / 60);
  const h = Math.floor(totalMin / 60),
    m = totalMin % 60;
  const mins = m === 1 ? '1min' : `${h ? p2(m) : m}mins`;
  return sign + (h ? `${h}h${m ? ' ' + mins : ''}` : mins);
}
// The same difference in words, for screen readers.
function wkSpoken(secs) {
  const totalMin = Math.round(Math.abs(secs) / 60);
  const h = Math.floor(totalMin / 60),
    m = totalMin % 60;
  const parts = [];
  if (h) parts.push(h + (h === 1 ? ' hour' : ' hours'));
  if (m) parts.push(m + (m === 1 ? ' minute' : ' minutes'));
  return parts.join(' ') + (secs >= 0 ? ' overtime' : ' remaining');
}

// Lucide icons (MIT) used by the week card. Size comes from CSS.
const WK_ICON = {
  holiday:
    '<path d="M5.8 11.3 2 22l10.7-3.79"/><path d="M4 3h.01"/><path d="M22 8h.01"/><path d="M15 2h.01"/><path d="M22 20h.01"/><path d="m22 2-2.24.75a2.9 2.9 0 0 0-1.96 3.12c.1.86-.57 1.63-1.45 1.63h-.38c-.86 0-1.6.6-1.76 1.44L14 10"/><path d="m22 13-.82-.33c-.86-.34-1.82.2-1.98 1.11c-.11.7-.72 1.22-1.43 1.22H17"/><path d="m11 2 .33.82c.34.86-.2 1.82-1.11 1.98C9.52 4.9 9 5.52 9 6.23V7"/><path d="M11 13c1.93 1.93 2.83 4.17 2 5-.83.83-3.07-.07-5-2-1.93-1.93-2.83-4.17-2-5 .83-.83 3.07.07 5 2Z"/>',
  leave:
    '<path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"/>',
  halfday:
    '<path d="M12 10V2"/><path d="m4.93 10.93 1.41 1.41"/><path d="M2 18h2"/><path d="M20 18h2"/><path d="m19.07 10.93-1.41 1.41"/><path d="M22 22H2"/><path d="m16 6-4 4-4-4"/><path d="M16 18a4 4 0 0 0-8 0"/>',
  missing:
    '<path d="M12 6v6l4 2"/><path d="M16 21.16a10 10 0 1 1 5-13.516"/><path d="M20 11.5v6"/><path d="M20 21.5h.01"/>',
  auto: '<path d="M10 2h4"/><path d="M4.6 11a8 8 0 0 0 1.7 8.7 8 8 0 0 0 8.7 1.7"/><path d="M7.4 7.4a8 8 0 0 1 10.3 1 8 8 0 0 1 .9 10.2"/><path d="m2 2 20 20"/><path d="M12 12v-2"/>',
  early:
    '<path d="M13 4h3a2 2 0 0 1 2 2v14"/><path d="M2 20h3"/><path d="M13 20h9"/><path d="M10 12v.01"/><path d="M13 4.562v16.157a1 1 0 0 1-1.242.97L5 20V5.562a2 2 0 0 1 1.515-1.94l4-1A2 2 0 0 1 13 4.561Z"/>',
  late: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  pause: '<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  fullday: '<path d="M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/><rect width="20" height="14" x="2" y="6" rx="2"/>',
  weekend:
    '<path d="M19 9V6a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v3"/><path d="M3 16a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5a2 2 0 0 0-4 0v1.5a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5V11a2 2 0 0 0-4 0z"/><path d="M5 18v2M19 18v2"/>',
  noentry:
    '<path d="M4.2 4.2A2 2 0 0 0 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 1.82-1.18"/><path d="M21 15.5V6a2 2 0 0 0-2-2H9.5"/><path d="M16 2v4"/><path d="M3 10h7"/><path d="M21 10h-5.5"/><path d="m2 2 20 20"/>',
  sunrise:
    '<path d="M12 2v8"/><path d="m4.93 10.93 1.41 1.41"/><path d="M2 18h2"/><path d="M20 18h2"/><path d="m19.07 10.93-1.41 1.41"/><path d="M22 22H2"/><path d="m8 6 4-4 4 4"/><path d="M16 18a4 4 0 0 0-8 0"/>',
  pencil:
    '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
  note: '<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z"/><path d="M9 13h6M9 17h3"/>'
};
// Day types, synced across the app (#32, approved 2026-11-14): week card,
// Stats chip, Today panel, Edit Day, ended-day card. Tone = a theme token.
const DAY_TYPES = {
  fullday: { label: 'Full Day', icon: 'fullday', tone: '' },
  halfday: { label: 'Half Day', icon: 'halfday', tone: 'teal' },
  leave: { label: 'On Leave', icon: 'leave', tone: 'blue' },
  holiday: { label: 'Holiday', icon: 'holiday', tone: 'orchid' },
  weekend: { label: 'Weekend', icon: 'weekend', tone: '' }
};
const wkSvg = name =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${WK_ICON[name]}</svg>`;

// Everything the footer needs, kept so the live tick can redo just the footer.
let _wkCtx = null;

// How a day reads in the week card. Pure: depends only on the log and flags.
// Returns { kind, label, line, hrsSecs, diffSecs, tone, icon, today }.
function wkDayModel(log, { isToday, isPast, isFuture, live, liveSecs, dailySecs }) {
  const ov = log?.override || (isFuture ? log?.futurePlan : null);
  // The day's note shows as the row's second line (a plan's note on future days).
  const note = String((isFuture ? log?.futureReason : log?.note) || '').trim();
  const worked = log?.hoursWorked != null ? Math.round(log.hoursWorked * 3600) : 0;
  if (ov === 'holiday')
    return {
      kind: 'holiday',
      label: 'Holiday',
      line: note || 'Enjoy the day off',
      tone: 'orchid',
      icon: 'holiday'
    };
  if (ov === 'leave')
    return { kind: 'leave', label: 'On leave', line: note || 'Out of office · recharge', tone: 'blue', icon: 'leave' };
  if (ov === 'halfday')
    return {
      kind: 'halfday',
      label: 'Half day',
      line:
        note ||
        (log?.checkoutDisplay
          ? `Done by ${log.checkoutDisplay}`
          : isFuture
            ? 'Half the hours'
            : 'Half the hours today'),
      tone: 'teal',
      icon: 'halfday',
      hrsSecs: worked || null
    };
  if (isFuture) {
    if (log?.futurePlan === 'early')
      return {
        kind: 'early',
        label: 'Leaving early',
        line: log.planEndTime ? `Planned · out at ${log.planEndTime}` : 'Planned',
        tone: 'blue',
        icon: 'early',
        future: true
      };
    if (log?.futurePlan === 'late')
      return {
        kind: 'late',
        label: 'Staying late',
        line: log.planEndTime ? `Planned · till ${log.planEndTime}` : 'Planned',
        tone: 'violet',
        icon: 'late',
        future: true
      };
    // A Full Day planned with a note: name the day and show the note.
    if (note) return { kind: 'future', future: true, label: 'Full Day', icon: 'fullday', tone: '', line: note };
    return { kind: 'future', future: true };
  }
  if (isToday) {
    if (live) return { kind: 'running', hrsSecs: liveSecs, today: true };
    const paused = log && log.sessionDate === todayKey() && !log.checkoutTime && worked > 0 && !log.autostopped;
    if (paused)
      return {
        kind: 'paused',
        line: log.checkoutDisplay ? `Paused at ${log.checkoutDisplay}` : 'Paused',
        hrsSecs: worked,
        today: true
      };
  }
  if (log?.autostopped && worked > 0)
    return {
      kind: 'auto',
      label: 'Auto-stopped',
      line: log.checkoutDisplay ? `Stopped for you at ${log.checkoutDisplay}` : 'Stopped for you',
      tone: 'warning',
      icon: 'auto',
      hrsSecs: worked,
      diffSecs: worked - dailySecs,
      today: isToday
    };
  if (worked > 0) {
    if (isToday) {
      const over = worked >= dailySecs;
      return {
        kind: over ? 'done' : 'left',
        line: log?.checkoutDisplay ? `${over ? 'Done' : 'Left'} at ${log.checkoutDisplay}` : over ? 'Done' : 'Ended',
        hrsSecs: worked,
        diffSecs: worked - dailySecs,
        today: true
      };
    }
    return { kind: 'worked', hrsSecs: worked, diffSecs: worked - dailySecs };
  }
  if (isPast)
    return {
      kind: 'missing',
      label: 'Missing entry',
      line: 'No hours logged yet',
      tone: 'destructive',
      icon: 'missing'
    };
  return { kind: 'empty', today: isToday };
}

function _wkRowHTML(day, m, isToday, weekend) {
  const d = day.date;
  const tile = `<span class="wk-tile" aria-hidden="true"><span class="wk-tile-n">${day.name.slice(0, 3)}</span><span class="wk-tile-d">${d.getDate()}</span></span>`;
  let mid = '';
  if (m.icon) {
    mid =
      `<span class="wk-type" style="--k:var(--${m.tone})"><span class="wk-type-ic">${wkSvg(m.icon)}</span>` +
      `<span class="wk-type-txt"><span class="wk-type-lbl">${m.label}</span><span class="wk-type-line">${_escHtml(m.line || '')}</span></span></span>`;
  } else if (m.kind === 'running') {
    mid = '<span class="wk-now is-run"><span class="wk-live-dot"></span><span class="wk-now-t">Running</span></span>';
  } else if (m.kind === 'paused') {
    mid = `<span class="wk-now is-pause">${wkSvg('pause')}<span class="wk-now-t">${_escHtml(m.line)}</span></span>`;
  } else if (m.kind === 'done' || m.kind === 'left') {
    mid = `<span class="wk-now ${m.kind === 'done' ? 'is-done' : 'is-left'}">${wkSvg(m.kind === 'done' ? 'check' : 'early')}<span class="wk-now-t">${_escHtml(m.line)}</span></span>`;
  }
  // ± chip only for finished days (a running or paused day has nothing to settle yet).
  const showDiff = m.diffSecs != null && Math.abs(m.diffSecs) >= 60;
  const chip = showDiff
    ? `<span class="wk-chip ${m.extra ? 'is-extra' : m.diffSecs > 0 ? 'is-over' : 'is-short'}" aria-label="${m.extra ? durWorked(m.diffSecs) + ' extra' : wkSpoken(m.diffSecs)}">${wkSigned(m.diffSecs)}</span>`
    : '';
  const end =
    m.kind === 'missing'
      ? `<button type="button" class="btn-secondary wk-add">${wkSvg('plus')}Add hours</button>`
      : m.hrsSecs
        ? `<span class="wk-hrs${m.kind === 'running' ? ' is-live' : ''}">${durWorked(m.hrsSecs)}</span>`
        : '<span class="wk-hrs is-none">–</span>';
  const cls = [
    'wk-row',
    isToday ? 'today' : '',
    m.future ? 'is-future' : '',
    m.kind === 'missing' ? 'is-missing' : '',
    weekend ? 'is-weekend' : ''
  ]
    .filter(Boolean)
    .join(' ');
  return (
    `<div class="${cls}" role="button" tabindex="0" data-day-key="${day.key}"${isToday ? ' aria-current="date"' : ''}>` +
    `${tile}<span class="wk-mid">${mid}</span><span class="wk-end">${chip}${end}</span></div>`
  );
}

// Footer: "In hand" (net banked time from finished days) and "On track for"
// (when the weekly target is reached at the average pace of finished days).
// A missing day counts as 0 hours worked: it owes its target (so it pulls
// "In hand" down) but it never hides the forecast and doesn't drag the pace.
function wkFooterModel(ctx, liveSecs, now) {
  const { days, dailySecs, weekTarget, offset } = ctx;
  let banked = 0,
    finishedSecs = 0,
    finishedCount = 0,
    total = 0;
  const loginMins = [];
  for (const x of days) {
    const target =
      x.m.kind === 'halfday' ? dailySecs / 2 : x.m.kind === 'holiday' || x.m.kind === 'leave' ? 0 : dailySecs;
    const secs = x.m.kind === 'running' ? liveSecs : x.m.hrsSecs || 0;
    total += secs;
    const finished =
      !x.m.future &&
      x.m.kind !== 'running' &&
      x.m.kind !== 'paused' &&
      x.m.kind !== 'empty' &&
      x.m.kind !== 'missing' &&
      target > 0 &&
      secs > 0;
    if (x.m.kind === 'missing') banked -= target; // nothing logged: the whole target is owed
    if (finished) {
      banked += secs - target;
      finishedSecs += secs * (dailySecs / target);
      finishedCount++;
      if (x.loginMin != null) loginMins.push(x.loginMin);
    }
  }
  const left =
    banked >= 60
      ? { k: 'In hand', v: '+' + durWorked(banked), tone: 'over' }
      : banked <= -60
        ? { k: 'Behind by', v: durWorked(-banked), tone: 'short' }
        : { k: 'In hand', v: 'None', tone: 'none' };
  let right;
  if (offset < 0) right = { k: 'Week total', v: durWorked(total) };
  else if (weekTarget > 0 && total >= weekTarget) right = { k: 'Target met', v: durWorked(total) };
  else {
    // Simulate the rest of the week at the current pace.
    const pace = finishedCount ? finishedSecs / finishedCount : dailySecs;
    const startMin = loginMins.length ? Math.round(loginMins.reduce((a, b) => a + b, 0) / loginMins.length) : 9 * 60;
    let need = weekTarget - total,
      when = null;
    for (const x of days) {
      if (need <= 0 || when) break;
      const isToday = x.m.today;
      if (!isToday && !x.m.future) continue;
      const kindTarget = x.m.kind === 'holiday' || x.m.kind === 'leave' ? 0 : x.m.kind === 'halfday' ? pace / 2 : pace;
      if (kindTarget <= 0) continue;
      let start,
        done = 0;
      if (isToday) {
        if (x.m.kind === 'done' || x.m.kind === 'left' || x.m.kind === 'auto') continue;
        start = now.getTime();
        done = x.m.kind === 'running' ? liveSecs : x.m.hrsSecs || 0;
      } else {
        const d = new Date(x.day.date);
        d.setHours(0, startMin, 0, 0);
        start = d.getTime();
      }
      const room = Math.max(0, kindTarget - done);
      if (room >= need) when = new Date(start + need * 1000);
      else need -= room;
    }
    right = when
      ? {
          k: 'On track for',
          v: `${dateKey(when) === todayKey() ? 'Today' : when.toLocaleDateString('en-US', { weekday: 'short' })}, ${short(when)}`
        }
      : { k: 'On track for', v: 'Not this week', tone: 'none' };
  }
  return { left, right };
}

function _renderWkFooter(liveSecs) {
  const f = el('wkFooter');
  if (!f || !_wkCtx) return;
  const { left, right } = wkFooterModel(_wkCtx, liveSecs || 0, new Date());
  const lk = el('wkHandLabel'),
    lv = el('wkHandVal'),
    rk = el('wkTrackLabel'),
    rv = el('wkTrackVal');
  if (!lk) return;
  lk.textContent = left.k;
  lv.textContent = left.v;
  lv.dataset.tone = left.tone || '';
  rk.textContent = right.k;
  rv.textContent = right.v;
  rv.dataset.tone = right.tone || '';
}

// Live-tick the week card while a session runs: only today's hours and the
// footer change, so rewrite just those instead of rebuilding every row.
function _tickWkLiveRow() {
  if (!loginDate) return;
  const hrs = document.querySelector('#wkRows .wk-row.today .wk-hrs.is-live');
  if (!hrs) return; // today isn't in the week being viewed
  const worked = _sessionAccSecs + Math.max(0, Math.floor((new Date() - loginDate) / 1000));
  hrs.textContent = durWorked(worked);
  _renderWkFooter(worked);
}

// ── WEEK CARD FEED (#55, approved 2026-11-15) ───────────────────────────
// One scrolling feed of every day (weekends too), five weeks back to the end
// of next week, with sticky week titles. Today opens in the middle. The
// header names the week in the middle of the feed and opens a calendar
// (adapted from uiarc date-picker + calendar); the footer follows that week.
let _wfFrom = -5,
  _wfTo = 1,
  _wfData = {},
  _wfOff = 0,
  _wfRendered = '',
  _wfSb = null;
const _WF_DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const _wfMd = d => `${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}`;
// Monday of the week `off` weeks from this one, and its 7 days.
function _wfMonday(off) {
  const m = week(off)[0].date;
  return new Date(m.getFullYear(), m.getMonth(), m.getDate());
}
function _wfDays(off) {
  const m = _wfMonday(off);
  return [0, 1, 2, 3, 4, 5, 6].map(i => {
    const d = new Date(m.getFullYear(), m.getMonth(), m.getDate() + i);
    return { key: dateKey(d), name: _WF_DAY[d.getDay()], date: d };
  });
}
// Which week (offset from this one) a date falls in.
function _wfOffsetOf(d) {
  const m0 = _wfMonday(0),
    x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return Math.round((x - m0) / (7 * 864e5));
}
// "This Week" / "Last Week" / "Next Week", or the range for other weeks.
function _wfTitle(off) {
  return off === 0 ? 'This Week' : off === -1 ? 'Last Week' : off === 1 ? 'Next Week' : null;
}
function _wfRange(off) {
  const a = _wfMonday(off),
    b = new Date(a.getFullYear(), a.getMonth(), a.getDate() + 6);
  return a.getMonth() === b.getMonth() ? `${_wfMd(a)} – ${b.getDate()}` : `${_wfMd(a)} – ${_wfMd(b)}`;
}
// A weekend day: a quiet "Weekend" row, or "All extra" with a green chip when worked.
function _wfWeekendModel(log) {
  const worked = log?.hoursWorked != null ? Math.round(log.hoursWorked * 3600) : 0;
  return worked > 0
    ? {
        kind: 'weekend',
        icon: 'weekend',
        label: 'Weekend',
        line: 'All extra',
        tone: 'success',
        hrsSecs: worked,
        diffSecs: worked,
        extra: true
      }
    : { kind: 'weekend', icon: 'weekend', label: 'Weekend', line: 'Day off', tone: '' };
}

function renderHistory() {
  const c = cfg(),
    tk = todayKey(),
    rows = el('wkRows');
  if (!rows) return;
  const dailySecs = c.dailyH * 3600,
    live = !!loginDate;
  const liveSecs = live ? _sessionAccSecs + Math.max(0, Math.floor((new Date() - loginDate) / 1000)) : 0;
  _wfData = {};
  let html = '';
  for (let off = _wfFrom; off <= _wfTo; off++) {
    const work = new Set(week(off).map(d => d.key)),
      days = [];
    let rowsHtml = '';
    for (const day of _wfDays(off)) {
      const log = dayLog(day.key),
        isToday = day.key === tk,
        isPast = !isToday && day.key < tk,
        isFuture = !isToday && day.key > tk;
      if (!work.has(day.key)) {
        rowsHtml += _wkRowHTML(day, _wfWeekendModel(log), isToday, true);
        continue;
      }
      const m = wkDayModel(log, { isToday, isPast, isFuture, live: isToday && live, liveSecs, dailySecs });
      const lt = (log?.loginTime || '').split(':').map(Number);
      const loginMin = lt.length >= 2 && !isNaN(lt[0]) ? lt[0] * 60 + (lt[1] || 0) : null;
      days.push({ day, log, m, isToday, loginMin });
      rowsHtml += _wkRowHTML(day, m, isToday);
    }
    _wfData[off] = {
      days,
      dailySecs,
      weekTarget: c.weeklyOn ? adjustedWeeklyTarget(week(off)) : dailySecs * days.length,
      offset: off
    };
    const t = _wfTitle(off),
      r = _wfRange(off);
    html += `<section class="wf-week" data-off="${off}" aria-label="${t || r}"><div class="wf-wh"><span class="wf-wr">${r}</span></div>${rowsHtml}</section>`;
  }
  // Keep the reader's place when the data changes; open on today the first time.
  const first = !_wfRendered,
    keep = rows.scrollTop;
  rows.innerHTML = html;
  _wfRendered = `${_wfFrom}:${_wfTo}`;
  if (first)
    requestAnimationFrame(() => {
      _wfToTop(tk, false);
      document.fonts?.ready.then(() => _wfToTop(tk, false));
    });
  else rows.scrollTop = keep;
  _wfOff = null;
  _wfSync(liveSecs);
  renderNotifs();
}
// Footer, header and Today button follow the week of the top row (today is read first).
function _wfSync(liveSecs) {
  const rows = el('wkRows');
  if (!rows) return;
  const top = rows.scrollTop + 8;
  let off = 0;
  for (const s of rows.querySelectorAll('.wf-week')) {
    if (s.offsetTop <= top) off = +s.dataset.off;
    else break;
  }
  if (off !== _wfOff) {
    _wfOff = off;
    analyticsWeekOffset = off; // Stats and the report follow it too
    el('wkNavLabel').textContent = _wfTitle(off) || _wfRange(off);
    _wkCtx = _wfData[off] || null;
    _renderWkFooter(
      liveSecs ?? (loginDate ? _sessionAccSecs + Math.max(0, Math.floor((new Date() - loginDate) / 1000)) : 0)
    );
  }
  // "Today" shows only when today's row is out of view.
  const t = rows.querySelector('.wk-row.today'),
    btn = el('wfToday');
  if (btn) {
    const inView =
      t && t.offsetTop >= rows.scrollTop - 2 && t.offsetTop + t.offsetHeight <= rows.scrollTop + rows.clientHeight + 2;
    btn.hidden = !!inView;
  }
  _wfSb?.update();
}
// Glide a day's row to the top of the list, so it's the first row read (#62);
// a picked day shows its hover look for a second.
function _wfToTop(key, smooth = true, mark = false) {
  const rows = el('wkRows'),
    r = rows?.querySelector(`.wk-row[data-day-key="${key}"]`);
  if (!r) return;
  const top = r.offsetTop;
  rows.scrollTo({
    top: Math.max(0, top),
    behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant'
  });
  if (mark) {
    r.classList.add('hl');
    setTimeout(() => r.classList.remove('hl'), 1000);
  }
}
// Every row opens Update Entry, today included (#64, user 2026-11-19): no special case to learn.
function _wfOpenRow(key) {
  openDayEditModal(key);
}
function _wfGoTo(d, mark = true) {
  const off = _wfOffsetOf(d);
  if (off < _wfFrom || off > _wfTo) {
    _wfFrom = Math.min(_wfFrom, off);
    _wfTo = Math.max(_wfTo, off);
    renderHistory();
  }
  requestAnimationFrame(() => _wfToTop(dateKey(d), true, mark));
}

// ── Overlay scrollbar (Fluent): a 2px thumb while scrolling that fades after
// 0.9 s; on hover or drag it widens to 6px on a faint track. Draggable; a
// click on the track jumps there. The native bar is hidden.
function _overlayScrollbar(scroller, host) {
  const track = document.createElement('div');
  track.className = 'osb';
  track.setAttribute('aria-hidden', 'true');
  const thumb = document.createElement('div');
  thumb.className = 'osb-thumb';
  track.appendChild(thumb);
  host.appendChild(track);
  let idle = null,
    size = 0,
    drag = null;
  const geo = () => {
    const ch = scroller.clientHeight,
      sh = scroller.scrollHeight;
    return { ch, sh, max: Math.max(1, sh - ch) };
  };
  function update() {
    const { ch, sh, max } = geo();
    track.hidden = sh <= ch + 1;
    size = Math.max(24, (ch * ch) / sh);
    thumb.style.height = size + 'px';
    thumb.style.transform = `translateY(${(scroller.scrollTop / max) * (ch - size)}px)`;
  }
  function wake() {
    track.classList.add('on');
    clearTimeout(idle);
    idle = setTimeout(() => {
      if (!drag) track.classList.remove('on');
    }, 900);
  }
  scroller.addEventListener(
    'scroll',
    () => {
      update();
      wake();
    },
    { passive: true }
  );
  thumb.addEventListener('pointerdown', e => {
    e.preventDefault();
    e.stopPropagation();
    drag = { y: e.clientY, top: scroller.scrollTop };
    thumb.setPointerCapture(e.pointerId);
    track.classList.add('drag');
  });
  thumb.addEventListener('pointermove', e => {
    if (!drag) return;
    const { ch, max } = geo();
    scroller.scrollTop = drag.top + ((e.clientY - drag.y) * max) / Math.max(1, ch - size);
  });
  const end = () => {
    if (!drag) return;
    drag = null;
    track.classList.remove('drag');
    wake();
  };
  thumb.addEventListener('pointerup', end);
  thumb.addEventListener('pointercancel', end);
  track.addEventListener('pointerdown', e => {
    if (e.target !== track) return;
    const { ch, max } = geo(),
      y = e.clientY - track.getBoundingClientRect().top;
    scroller.scrollTo({ top: ((y - size / 2) / Math.max(1, ch - size)) * max, behavior: 'smooth' });
  });
  new ResizeObserver(update).observe(scroller);
  update();
  return { update };
}

// ── The week card's calendar (adapted from uiarc date-picker + calendar) ──
// Mon-first; a dot only on days that need a look (missed = red, half day,
// leave, holiday in their colours); today in its hover fill, never a ring;
// footer: the picked day + Today. Picking a day closes it and glides there.
let _wfCal = null; // { month: Date (1st), sel: Date }
function _wfDot(k, tk, firstKey) {
  const log = dayLog(k),
    ov = log?.override;
  if (ov === 'holiday') return 'orchid';
  if (ov === 'leave') return 'blue';
  if (ov === 'halfday') return 'teal';
  if (k < tk && firstKey && k >= firstKey && !isWeekendKey(k) && !(log?.hoursWorked > 0)) return 'destructive';
  return '';
}
function _wfCalRender() {
  const box = el('wfCal');
  if (!box || !_wfCal) return;
  const tk = todayKey(),
    m0 = _wfCal.month,
    y = m0.getFullYear(),
    m = m0.getMonth();
  const firstKey = Object.entries(Store.allDays())
    .filter(([, l]) => l?.hoursWorked > 0)
    .map(([k]) => k)
    .sort()[0];
  const start = new Date(y, m, 1 - ((m0.getDay() + 6) % 7)),
    selK = dateKey(_wfCal.sel);
  let cells = '';
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i),
      k = dateKey(d),
      out = d.getMonth() !== m;
    const dot = out ? '' : _wfDot(k, tk, firstKey);
    cells +=
      `<button type="button" class="wfc-d${out ? ' out' : ''}${k === tk ? ' today' : ''}${k === selK ? ' sel' : ''}" data-k="${k}" tabindex="${k === selK ? 0 : -1}"` +
      ` aria-label="${d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}"${k === selK ? ' aria-selected="true"' : ''}>${d.getDate()}${dot ? `<i style="--k:var(--${dot})"></i>` : ''}</button>`;
  }
  const chev = p =>
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${p}"/></svg>`;
  box.innerHTML =
    `<div class="wfc-head"><button type="button" class="wfc-nav" data-mo="-1" aria-label="Previous month">${chev('m15 18-6-6 6-6')}</button>` +
    `<span class="wfc-mt">${MONTHS[m]} ${y}</span><button type="button" class="wfc-nav" data-mo="1" aria-label="Next month">${chev('m9 18 6-6-6-6')}</button></div>` +
    `<div class="wfc-wd">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(w => `<span>${w}</span>`).join('')}</div><div class="wfc-grid" role="grid">${cells}</div>` +
    `<div class="wfc-foot"><span class="wfc-date">${_WF_DAY[_wfCal.sel.getDay()]}, ${_wfMd(_wfCal.sel)}</span><button type="button" class="wfc-today" data-today="1">Today</button></div>`;
}
function _wfCalOpen() {
  const rows = el('wkRows'),
    r = rows?.querySelector(`.wf-week[data-off="${_wfOff ?? 0}"] .wk-row`);
  const sel = _wfOff === 0 || _wfOff == null ? new Date(todayKey() + 'T00:00') : new Date(r?.dataset.dayKey + 'T00:00');
  _wfCal = { month: new Date(sel.getFullYear(), sel.getMonth(), 1), sel };
  _wfCalRender();
  el('wfCal').hidden = false;
  el('wkNavLabelBtn').setAttribute('aria-expanded', 'true');
  requestAnimationFrame(() => el('wfCal').querySelector('.wfc-d.sel')?.focus({ focusVisible: false }));
}
function _wfCalClose(focus) {
  if (!el('wfCal') || el('wfCal').hidden) return;
  el('wfCal').hidden = true;
  _wfCal = null;
  el('wkNavLabelBtn').setAttribute('aria-expanded', 'false');
  if (focus) el('wkNavLabelBtn').focus();
}
function _wfCalPick(d) {
  _wfCalClose();
  _wfGoTo(d);
}
function _wfInit() {
  const rows = el('wkRows'),
    btn = el('wkNavLabelBtn'),
    cal = el('wfCal');
  if (!rows || !btn || !cal) return;
  _wfSb = _overlayScrollbar(rows, el('wfWrap'));
  let raf = 0;
  rows.addEventListener(
    'scroll',
    () => {
      if (!raf)
        raf = requestAnimationFrame(() => {
          raf = 0;
          _wfSync();
        });
    },
    { passive: true }
  );
  // Rows open the day (Update Entry), as before.
  rows.addEventListener('click', e => {
    const r = e.target.closest('.wk-row');
    if (r) _wfOpenRow(r.dataset.dayKey);
  });
  rows.addEventListener('keydown', e => {
    const r = e.target.closest('.wk-row');
    if (r && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      _wfOpenRow(r.dataset.dayKey);
    }
  });
  btn.addEventListener('click', e => {
    e.stopPropagation();
    cal.hidden ? _wfCalOpen() : _wfCalClose();
  });
  el('wfToday')?.addEventListener('click', () => _wfToTop(todayKey(), true, true));
  cal.addEventListener('click', e => {
    e.stopPropagation();
    const nav = e.target.closest('[data-mo]');
    if (nav) {
      _wfCal.month = new Date(_wfCal.month.getFullYear(), _wfCal.month.getMonth() + +nav.dataset.mo, 1);
      _wfCalRender();
      return;
    }
    if (e.target.closest('[data-today]')) {
      _wfCalPick(new Date(todayKey() + 'T00:00'));
      return;
    }
    const d = e.target.closest('[data-k]');
    if (d) _wfCalPick(new Date(d.dataset.k + 'T00:00'));
  });
  cal.addEventListener('keydown', e => {
    if (!_wfCal) return;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (step) {
      e.preventDefault();
      const s = _wfCal.sel;
      _wfCal.sel = new Date(s.getFullYear(), s.getMonth(), s.getDate() + step);
      _wfCal.month = new Date(_wfCal.sel.getFullYear(), _wfCal.sel.getMonth(), 1);
      _wfCalRender();
      cal.querySelector('.wfc-d.sel')?.focus();
      return;
    }
    if (e.key === 'Enter' && e.target.closest('.wfc-d')) {
      e.preventDefault();
      _wfCalPick(new Date(e.target.dataset.k + 'T00:00'));
      return;
    }
    if (e.key === 'Escape') {
      e.stopPropagation();
      _wfCalClose(true);
    }
  });
  document.addEventListener('click', e => {
    if (!e.target.closest('#wfCal, #wkNavLabelBtn')) _wfCalClose();
  });
}

// ── CALCULATE ──────────────────────────────────────
function showErr(msg) {
  el('errMsg').textContent = msg;
  el('errMsg').classList.add('show');
  // P12 — shake the input row
  const row = el('shiftInputRow');
  if (row) {
    row.classList.remove('p12-shaking');
    void row.offsetWidth;
    row.classList.add('p12-shaking');
    row.addEventListener('animationend', () => row.classList.remove('p12-shaking'), { once: true });
  }
  loginDate = null;
  wasDone = false;
  notifSent = false;
  if (ticker) {
    clearInterval(ticker);
    ticker = null;
  }
  renderEmptyState();
}

// ── SPLIT BUTTON STATE ────────────────────────────
// The week card's rebuild waits until the Today card has painted, so Start / Pause /
// End answer at once; several calls in one moment rebuild it once.
let _wkRebuildQueued = false;
function _queueWkRebuild() {
  if (_wkRebuildQueued) return;
  _wkRebuildQueued = true;
  requestAnimationFrame(() =>
    setTimeout(() => {
      _wkRebuildQueued = false;
      if (el('wkRows')?.offsetParent) renderHistory();
    }, 0)
  );
}
function setCalcBtnState(state) {
  const btn = el('calcBtn'),
    chev = el('calcBtnChevron'),
    dd = el('calcBtnDropdown'),
    wrap = el('calcBtnWrap');
  if (!btn) return;
  // Every session start/pause/end path calls this to update the button, so it's
  // the one reliable choke point for keeping the "session running elsewhere"
  // banner in sync too — without it, ending a session while browsing a past/
  // future day left the banner stuck showing "Session running" forever, since
  // none of checkout()/doAutoStop()/endSession() refreshed it themselves.
  // Same reasoning for the Dashboard's week card: starting/pausing/ending a
  // session changes today's row, but none of those paths rebuild it, so it
  // kept a stale live pill and Total Hours. Only when the week card is
  // actually on screen (Home, since the new shell folded Dashboard into it).
  _queueWkRebuild();
  btn.classList.remove('end-shift', 'pause-shift', 'resume-shift');
  btn.disabled = false;
  btn.dataset.state = state;
  // #64: before a session the row is just Quick Start + "Already working?" (CSS keys off this).
  const sec = el('todayLoginSection');
  if (sec) sec.dataset.mode = state;
  if (state !== 'start' && _st?.open) _stSetOpen(false);
  _paintElsewhere(); // the session stopped or started here: the other-device card follows
  if (dd) dd.style.display = 'none';
  const _svgPlay =
    '<svg width="12" height="12" viewBox="0 0 24 24" style="flex-shrink:0"><path fill="currentColor" d="M7 4v16l13-8z"/></svg>';
  const _svgPause =
    '<svg width="12" height="12" viewBox="0 0 24 24" style="flex-shrink:0"><rect fill="currentColor" x="6" y="5" width="4" height="14" rx="1"/><rect fill="currentColor" x="14" y="5" width="4" height="14" rx="1"/></svg>';
  const _svgStop =
    '<svg width="12" height="12" viewBox="0 0 24 24" style="flex-shrink:0"><rect fill="currentColor" x="5" y="5" width="14" height="14" rx="2"/></svg>';
  if (state === 'done') {
    btn.innerHTML =
      '<span style="display:flex;align-items:center;gap:6px;justify-content:center">' + _svgStop + 'End</span>';
    btn.classList.add('end-shift');
    wrap?.classList.remove('split-btn-wrap');
    if (chev) chev.style.display = 'none';
  } else if (state === 'running') {
    const breakOn = cfg().breakTime !== false;
    if (breakOn) {
      btn.innerHTML =
        '<span style="display:flex;align-items:center;gap:6px;justify-content:center">' + _svgPause + 'Pause</span>';
      btn.classList.add('pause-shift');
      wrap?.classList.add('split-btn-wrap');
      if (chev) {
        chev.style.display = '';
        chev.className = 'split-chevron-btn pause-shift-chev';
      }
    } else {
      btn.innerHTML =
        '<span style="display:flex;align-items:center;gap:6px;justify-content:center">' + _svgStop + 'End</span>';
      btn.classList.add('end-shift');
      wrap?.classList.remove('split-btn-wrap');
      if (chev) chev.style.display = 'none';
    }
    const loginInpR = el('tc-r7m2');
    if (loginInpR) {
      loginInpR.value = '';
    }
    _tpSegClear();
    _tcSetLabel('Update Login Time');
  } else if (state === 'ended') {
    btn.innerHTML =
      '<span style="display:flex;align-items:center;gap:6px;justify-content:center">' + _svgPlay + 'Resume</span>';
    btn.classList.add('resume-shift');
    wrap?.classList.add('split-btn-wrap');
    if (chev) {
      chev.style.display = '';
      chev.className = 'split-chevron-btn resume-shift-chev';
    }
    _tcSetLabel('Update Login Time');
  } else {
    // 'start' — plain full-width button, no split styling
    btn.textContent = 'Quick Start';
    wrap?.classList.remove('split-btn-wrap');
    if (chev) chev.style.display = 'none';
    _tcSetLabel('Enter Login Time');
  }
}

let _pendingLoginP = null;
function _startSession(p) {
  el('tc-r7m2').classList.remove('err');
  el('errMsg').classList.remove('show');
  const hint = el('loginApHint');
  if (hint) hint.style.display = 'none';
  loginDate = p;
  wasDone = false;
  notifSent = false;
  autoStopped = false;
  _markRunHere(); // this device now runs the session, and checks in for it (#73)
  // Ending early marked the day a half day; carrying on takes that back.
  const _early = dayLog(todayKey());
  if (_early?.autoHalf) saveDayLog(todayKey(), _withDayType(_early, 'fullday'));
  if (el('metaLogin')) el('metaLogin').textContent = short(p);
  setCalcBtnState('running');
  el('shiftInputRow').classList.add('active-state');
  el('shiftActiveLabel').textContent = `Started at ${short(p)}`;
  el('autostopBanner').classList.remove('show');
  persistSession();
  // Clear the not-started layout in the same frame, so the hand-off's height glide is
  // the only animation (the old max-height transition fought it and the card snapped).
  _rcHandOff(() => {
    selectDay(todayKey());
    el('rcBody')?.classList.remove('ns-times', 'ns-progress');
    render();
  });
  // A start time already past auto-stop (e.g. 7:00 AM typed at 7 PM) is stopped
  // by that first render: nothing left to tick, alert or sync as running.
  if (!loginDate) return;
  if (ticker) clearInterval(ticker);
  ticker = setInterval(render, 1000);
  scheduleNotifications(loginDate.toISOString());
  _startCheckpoint(); // periodic sync while session active
  _syncNow(); // immediately push the start event
}
function isOutsideShift(p) {
  const c = cfg();
  const s = parse(c.shiftStart || '09:00 AM');
  if (!s) return false;
  const pM = p.getHours() * 60 + p.getMinutes();
  const sM = s.getHours() * 60 + s.getMinutes();
  // Block only when logging in 60+ minutes before shift start
  return sM - pM >= 60;
}
function showOutsideShiftModal(p) {
  _pendingLoginP = p;
  const c = cfg(),
    at = short(p);
  el('osDesc').textContent = `Your shift starts at ${c.shiftStart || '09:00 AM'}. Your day will count from ${at}.`;
  el('osStart').textContent = `Start at ${at}`;
  el('outsideShiftOverlay')?.classList.add('open');
}
function closeOutsideShiftModal() {
  _pendingLoginP = null;
  el('outsideShiftOverlay')?.classList.remove('open');
}
function overrideOutsideShift() {
  const p = _pendingLoginP;
  el('outsideShiftOverlay')?.classList.remove('open');
  _pendingLoginP = null;
  if (p) _startOrContinue(p);
}
// Start, unless today already has hours from an ended session: then ask to
// continue it, so a new start never wipes them. Override (outside your shift)
// used to skip this and start from zero (bug in 1.2.29 and earlier).
// Hours already logged today by a session that has ended (0 while one runs).
function _todayEndedSecs() {
  if (loginDate) return 0;
  const todayLog = dayLog(todayKey());
  return _sessionAccSecs > 0 ? _sessionAccSecs : todayLog?.hoursWorked ? Math.round(todayLog.hoursWorked * 3600) : 0;
}
function _startOrContinue(p) {
  const existingSecs = _todayEndedSecs();
  if (existingSecs > 0) {
    openContinueWorkingModal(p, existingSecs);
    return;
  }
  _startSession(p);
}
// A session can't start later than now, even on purpose (user, 2026-11-19):
// "11:50 AM is in 2 hrs from now. You can't start a session for the future."
function _futureStartMsg(d, now = new Date()) {
  const ahead = d - now;
  if (!(ahead > 59000)) return null;
  const mins = Math.ceil(ahead / 60000),
    hh = Math.floor(mins / 60),
    mm = mins % 60;
  const unit = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const rel = hh ? unit(hh, 'hr') + (mm ? ' ' + unit(mm, 'min') : '') : unit(mm, 'min');
  return `${short(d)} is in ${rel} from now. You can't start a session for the future.`;
}
// The tooltip sits over the text cursor in the start-time field and stays
// there while the field holds a time later than now; it goes once that time
// is changed or removed (user, 2026-11-19). It floats on the page because
// the field's row clips its overflow.
let _ftMeasure = null;
// Where the caret is, in page x: the text before it measured in the field's font.
function _caretX(input) {
  const cs = getComputedStyle(input);
  if (!_ftMeasure) {
    _ftMeasure = document.createElement('span');
    _ftMeasure.setAttribute('aria-hidden', 'true');
    _ftMeasure.style.cssText = 'position:fixed;left:-9999px;top:0;visibility:hidden;white-space:pre';
    document.body.appendChild(_ftMeasure);
  }
  _ftMeasure.style.font = cs.font;
  _ftMeasure.style.letterSpacing = cs.letterSpacing;
  const pos = document.activeElement === input && input.selectionEnd != null ? input.selectionEnd : input.value.length;
  _ftMeasure.textContent = input.value.slice(0, pos);
  const r = input.getBoundingClientRect();
  return Math.min(
    r.right,
    r.left + parseFloat(cs.paddingLeft || 0) + _ftMeasure.getBoundingClientRect().width - input.scrollLeft
  );
}
// The message for what's typed in the start field now, or null.
function _futureTypedMsg(raw) {
  const v = (raw || '').trim();
  const p = v ? parseLogin(v) : null;
  return p ? _futureStartMsg(p) : null;
}
function _syncFutureTip() {
  // The hidden field holds the exact time (with AM/PM) the smart field worked out.
  const input = el('tpFreeInput'),
    msg = input ? _futureTypedMsg(el('tc-r7m2')?.value) : null;
  let tip = el('futureTip');
  if (!msg || !input.offsetParent) {
    tip?.classList.remove('show');
    return;
  }
  if (!tip) {
    tip = document.createElement('div');
    tip.id = 'futureTip';
    tip.className = 'future-tip';
    tip.setAttribute('role', 'alert');
    document.body.appendChild(tip);
  }
  if (tip.textContent !== msg) tip.textContent = msg;
  tip.style.maxWidth = Math.min(320, window.innerWidth - 16) + 'px';
  const r = input.getBoundingClientRect(),
    x = _caretX(input),
    w = tip.offsetWidth;
  const left = Math.max(8, Math.min(x - w / 2, window.innerWidth - w - 8));
  tip.style.left = left + 'px';
  tip.style.top = r.top - 8 + 'px';
  tip.style.setProperty('--ax', x - left + 'px'); // the arrow points at the caret
  tip.classList.add('show');
}
// Start pressed with a future time: shake the field; the tooltip is already there.
function _showFutureTip() {
  const row = el('shiftInputRow');
  if (row) {
    row.classList.remove('p12-shaking');
    void row.offsetWidth;
    row.classList.add('p12-shaking');
    row.addEventListener('animationend', () => row.classList.remove('p12-shaking'), { once: true });
  }
  _syncFutureTip();
}
(function _futureTipInit() {
  const input = el('tpFreeInput');
  if (!input) return;
  ['input', 'keyup', 'click', 'focus', 'select'].forEach(ev => input.addEventListener(ev, _syncFutureTip));
  document.addEventListener('selectionchange', () => {
    if (document.activeElement === input) _syncFutureTip();
  });
  window.addEventListener(
    'scroll',
    () => {
      if (el('futureTip')?.classList.contains('show')) _syncFutureTip();
    },
    true
  );
  window.addEventListener('resize', () => {
    if (el('futureTip')?.classList.contains('show')) _syncFutureTip();
  });
})();
// `at`: an exact start time from the "Already working?" sheet (already checked there).
function calculate(at) {
  const exact = at instanceof Date;
  const raw = exact ? '' : el('tc-r7m2').value.trim();
  let p;
  if (exact) {
    p = at;
  } else if (raw) {
    p = parseLogin(raw);
    if (!p) {
      showErr("Couldn't parse that. Try: 11:30, 1130, 11:30 AM, or 13:30");
      return;
    }
    const future = _futureStartMsg(p);
    if (future) {
      _showFutureTip();
      return;
    }
  } else {
    p = new Date();
  }
  // A session is running: the time typed (or picked) corrects its start. It used to
  // go through the start path, which restarted the session instead (bug, 1.2.36).
  if (loginDate) {
    if (!exact && !raw) return; // Enter on an empty field changes nothing
    if (_fixStartTime(p)) showToast('Start Time Updated', 'success', `Your day now counts from ${short(p)}.`);
    return;
  }
  // A day that already has hours asks one question only: "Continue today's
  // session?" (which mentions the shift), never "Start before your shift?" first.
  if (isOutsideShift(p) && !_todayEndedSecs()) {
    showOutsideShiftModal(p);
    return;
  }

  _startOrContinue(p);
}

// ── "ALREADY WORKING?" SHEET (#64) ─────────────────
// Quick Start begins now. For a day that began earlier, this sheet asks one
// question and opens already filled in with a good guess. The field takes digits
// only (hh:mm, 4 at most, the colon fills itself), works out AM or PM from the time
// now, and says what the answer means ("You can leave at 06:00 PM.").
// One digit typed into hh:mm: { ds } with the new digits (plus `ap` when the digit
// decides it), or null when it can't fit ("9" -> "09", "21" -> "09" PM, "00" -> "12" AM).
function _stAccept(ds, d, h24) {
  const n = ds.length;
  if (n >= 4) return null;
  if (n === 0) return { ds: +d > 2 ? '0' + d : d };
  if (n === 1) {
    const hh = +(ds + d);
    if (hh > 23) return +d <= 5 ? { ds: '0' + ds + d } : null;
    if (h24) return { ds: ds + d };
    if (hh > 12) return { ds: p2(hh - 12), ap: 'PM' };
    if (hh === 0) return { ds: '12', ap: 'AM' };
    return { ds: ds + d };
  }
  if (n === 2) return +d <= 5 ? { ds: ds + d } : null;
  return { ds: ds + d };
}
// AM or PM for a typed h:mm, `now` in minutes since midnight: the reading that
// passed most recently, unless the other one is under an hour ahead and nearer
// (typing 10:00 at 9:58 PM means 10:00 PM, not 10:00 AM).
function _stClosestAp(h, m, now) {
  const am = (h % 12) * 60 + m,
    pm = am + 720;
  const ago = x => (now - x + 1440) % 1440,
    ahead = x => (x - now + 1440) % 1440;
  const near = x => ahead(x) > 0 && ahead(x) <= 60;
  if (near(pm) && ahead(pm) < ago(am)) return 'PM';
  if (near(am) && ahead(am) < ago(pm)) return 'AM';
  return ago(pm) < ago(am) ? 'PM' : 'AM';
}

// One time field, used by the "Already working?" sheet and the Update Login Time
// field on the Today card: digits only (hh:mm, the colon fills itself), AM/PM picked
// from the time now until you choose, 24-hour typing converts, paste keeps the time,
// Enter after just the hour means hh:00. onUpdate(at, digits) runs on every change.
function _timeInput(inp, apEl, { onUpdate, onEnter }) {
  const s = { ap: 'AM', apSet: false };
  const h24 = () => cfg().use24h === true;
  const digits = () => inp.value.replace(/\D/g, '');
  const mask = ds =>
    !ds ? '' : ds.length <= 2 ? ds + (ds.length === 2 ? ':' : '') : `${ds.slice(0, 2)}:${ds.slice(2)}`;
  const setAp = (v, user) => {
    s.ap = v;
    if (user) s.apSet = true;
    apEl?.querySelectorAll('[data-ap]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.ap === v)));
  };
  const shake = () => {
    const f = inp.closest('.st-field, .shift-combo');
    if (!f) return;
    f.classList.remove('p12-shaking');
    void f.offsetWidth;
    f.classList.add('p12-shaking');
    f.addEventListener('animationend', () => f.classList.remove('p12-shaking'), { once: true });
  };
  // The time in the field as today's Date (null until hh:mm is complete).
  function read() {
    const ds = digits(),
      now = new Date();
    if (!h24() && !s.apSet && ds.length >= 2)
      setAp(_stClosestAp(+ds.slice(0, 2), +(ds.slice(2) + '00').slice(0, 2), now.getHours() * 60 + now.getMinutes()));
    if (ds.length !== 4) return null;
    const h = +ds.slice(0, 2),
      m = +ds.slice(2),
      at = new Date(now);
    at.setHours(h24() ? h : (h % 12) + (s.ap === 'PM' ? 12 : 0), m, 0, 0);
    return at;
  }
  const update = () => onUpdate(read(), digits());
  // Fill with minutes since midnight (exact AM/PM: it's a known time, not a guess).
  function fill(mins) {
    const h = Math.floor(mins / 60),
      mi = mins % 60;
    if (h24()) inp.value = `${p2(h)}:${p2(mi)}`;
    else {
      setAp(h >= 12 ? 'PM' : 'AM', true);
      inp.value = `${p2(h % 12 || 12)}:${p2(mi)}`;
    }
    update();
  }
  function reset() {
    inp.value = '';
    s.apSet = false;
    update();
  }
  if (apEl) {
    apEl.addEventListener('mousedown', e => e.preventDefault()); // keep the caret in the field
    apEl.addEventListener('click', e => {
      const b = e.target.closest('[data-ap]');
      if (b) {
        setAp(b.dataset.ap, true);
        update();
      }
    });
  }
  inp.addEventListener('beforeinput', e => {
    const t = e.inputType || '';
    if (t === 'insertFromPaste') return; // handled by 'paste'
    if (t.startsWith('delete')) {
      e.preventDefault();
      const all = inp.selectionStart === 0 && inp.selectionEnd === inp.value.length;
      inp.value = all ? '' : mask(digits().slice(0, -1));
      if (digits().length < 2) s.apSet = false;
      update();
      return;
    }
    if (t !== 'insertText' || e.data == null) return;
    e.preventDefault();
    // Typing over a selected time starts fresh, and AM/PM works itself out again.
    if (inp.value && inp.selectionStart === 0 && inp.selectionEnd === inp.value.length) {
      inp.value = '';
      s.apSet = false;
    }
    for (const ch of e.data) {
      const ds = digits();
      if (/\d/.test(ch)) {
        const nx = _stAccept(ds, ch, h24());
        if (!nx) {
          shake();
          continue;
        }
        if (nx.ap) setAp(nx.ap, true);
        inp.value = mask(nx.ds);
      } else if (!h24() && /[aA]/.test(ch)) setAp('AM', true);
      else if (!h24() && /[pP]/.test(ch)) setAp('PM', true);
      else if (/[:.\s]/.test(ch) && ds.length === 1) inp.value = mask('0' + ds);
      else shake();
    }
    update();
  });
  // Paste any text with a time in it ("Punched in 9.31 pm", a Keka line): only the time is kept.
  inp.addEventListener('paste', e => {
    e.preventDefault();
    const m = (e.clipboardData?.getData('text') || '').match(/(\d{1,2})[:.](\d{2})(?::\d{2})?\s*([ap])?/i);
    if (!m || +m[1] > 23 || +m[2] > 59) {
      shake();
      return;
    }
    let h = +m[1];
    s.apSet = false;
    if (h24()) {
      if (m[3] && /p/i.test(m[3]) && h < 12) h += 12;
      inp.value = `${p2(h)}:${m[2]}`;
    } else {
      if (m[3]) setAp(/p/i.test(m[3]) ? 'PM' : 'AM', true);
      if (h > 12) {
        setAp('PM', true);
        h -= 12;
      }
      inp.value = `${p2(h || 12)}:${m[2]}`;
    }
    update();
  });
  inp.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const ds = digits();
    if (ds.length === 2) {
      inp.value = mask(ds + '00');
      update();
    } // "10" + Enter = 10:00
    onEnter?.();
  });
  return { read, fill, reset };
}

// ── "Already working?" in place (#67 Expand in place) ──
// The link opens an empty field under Quick Start. While it's
// open, Quick Start is the one primary button and names the time ("Start at 09:00 AM");
// the link turns into Cancel. No modal: it's not a blocker, just another way to start.
var _st = { mode: 'none', at: null, tf: null, open: false }; // var: setCalcBtnState reads it early
const _stLeave = from => short(new Date(from.getTime() + effSecs() * 1000));
// What the time in the field means, as one line + the button's label.
function _stUpdate(at) {
  const now = new Date();
  const ahead = at ? at - now : 0,
    bad = ahead > 59000,
    mins = Math.ceil(ahead / 60000);
  const away = mins >= 60 ? durWorked(mins * 60) : `${mins} min${mins === 1 ? '' : 's'}`;
  const why = 'and 5pm only counts time that has already passed.';
  const out = el('stOut');
  if (!at) {
    _st.mode = 'none';
    out.textContent = 'Fill the time to know when to leave.';
  } else if (!bad) {
    _st.mode = 'at';
    out.innerHTML = `You can leave by <b>${_stLeave(at)}</b>.`;
  } else if (mins <= 10) {
    _st.mode = 'now';
    out.innerHTML = `${short(at)} is ${away} away, ${why} Start now and you can leave at <b>${_stLeave(now)}</b>.`;
  } else {
    _st.mode = 'none';
    out.innerHTML = `${short(at)} is ${away} away, ${why} Pick <b>${short(now)}</b> or earlier.`;
  }
  _st.at = at;
  out.classList.toggle('warn', bad);
  el('stField').classList.toggle('bad', bad);
  if (!_st.open) return;
  const go = el('calcBtn');
  if (go.dataset.state !== 'start') return;
  go.disabled = _st.mode === 'none';
  go.textContent = _st.mode === 'at' ? `Start at ${short(at)}` : _st.mode === 'now' ? 'Start Now' : 'Start';
}
// Opens (true) or folds (false) the field. Folding gives Quick Start its name back.
function _stSetOpen(open, focusLink) {
  const slot = el('qsSlot'),
    link = el('qsLink');
  if (!slot || !link) return;
  // Only before a session: never relabel Pause / End / Resume.
  if (open && el('calcBtn')?.dataset.state !== 'start') return;
  _st.open = open;
  slot.classList.toggle('open', open);
  link.textContent = open ? 'Cancel' : 'Already working?';
  link.setAttribute('aria-expanded', String(open));
  // Hidden controls stay out of the tab order while folded.
  slot.querySelectorAll('input, button').forEach(n => (n.tabIndex = open ? 0 : -1));
  if (open) {
    // Empty: you type the time you started (user 2026-11-20: no pre-filled guess).
    el('stAp').hidden = cfg().use24h === true;
    _st.tf.reset();
    setTimeout(() => el('stInput').focus({ preventScroll: true }), 60);
  } else {
    const go = el('calcBtn');
    if (go?.dataset.state === 'start') {
      go.textContent = 'Quick Start';
      go.disabled = false;
    }
    if (focusLink) link.focus();
  }
}
function _stGo() {
  if (!_st.open || _st.mode === 'none') return;
  const at = _st.mode === 'now' ? new Date() : _st.at;
  _stSetOpen(false);
  el('tc-r7m2').value = '';
  calculate(at);
}
(function _stInit() {
  const inp = el('stInput');
  if (!inp) return;
  _st.tf = _timeInput(inp, el('stAp'), { onUpdate: at => _stUpdate(at), onEnter: _stGo });
  el('qsLink')?.addEventListener('click', () => _stSetOpen(!_st.open, !_st.open ? false : true));
  inp.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      _stSetOpen(false, true);
    }
  });
})();

// ── Update Login Time (the field beside Pause / Resume) ──
// Same field as the sheet. It keeps the hidden #tc-r7m2 in step with an exact
// "09:30 PM", so the existing Enter -> calculate() path reads the time you meant.
var _loginTf = null; // var: setCalcBtnState can clear the field before this line runs
function _loginTfSync(at, ds) {
  const hidden = el('tc-r7m2');
  if (!hidden) return;
  hidden.value = at ? short(at) : '';
  const ap = el('tpAp');
  if (ap) ap.hidden = cfg().use24h === true || ds.length < 2;
  _syncFutureTip();
}

// ── ONE MODAL AT A TIME ─────────────────────────────
// Modals that open by themselves (Done for the Day, Auto-Stopped, the Monday
// week plan, What's New, the Store rating) never land on top of another one:
// they queue and open, oldest first, once nothing else is open.
const _modalQueue = [];
let _modalPump = null,
  _nativeModalOpen = false;
function _anyModalOpen() {
  if (_nativeModalOpen || document.body.classList.contains('driver-active')) return true;
  if (el('obOverlay')?.style.display === 'flex') return true;
  return [
    ...document.querySelectorAll(
      '.overlay.open, .email-modal-overlay.open, .wp-picker-overlay.open, .ios-install-sheet.open'
    )
  ].some(n => getComputedStyle(n).display !== 'none');
}
function _queueModal(open) {
  _modalQueue.push(open);
  if (!_modalPump) _modalPump = setTimeout(_pumpModals, 0);
}
function _pumpModals() {
  _modalPump = null;
  if (!_modalQueue.length) return;
  if (!_anyModalOpen()) _modalQueue.shift()();
  if (_modalQueue.length) _modalPump = setTimeout(_pumpModals, 400);
}

// ── CONTINUE WORKING MODAL ────────────────────────
let _cwPendingLogin = null;
function openContinueWorkingModal(pendingLogin, existingSecs) {
  _cwPendingLogin = pendingLogin;
  const early = pendingLogin instanceof Date && isOutsideShift(pendingLogin);
  el('cwNote').textContent = early ? `Your shift starts at ${cfg().shiftStart || '09:00 AM'}.` : '';
  el('cwNote').hidden = !early;
  const left = Math.max(0, effSecs() - existingSecs);
  el('cwDone').textContent = `${durWorked(existingSecs)} done`;
  el('cwLeft').textContent =
    left > 0 ? `${durWorked(_minsGap(effSecs(), existingSecs) || 60)} to go` : 'Target already in';
  el('cwBarDone').style.flex = String(Math.max(1, existingSecs));
  el('cwBarLeft').style.flex = String(left);
  el('cwBarLeft').style.display = left > 0 ? '' : 'none';
  el('continueWorkingOverlay').classList.add('open');
}

function clearLogin() {
  cancelScheduledNotifications(); // cancel any pending push notifications
  loginDate = null;
  wasDone = false;
  notifSent = false;
  autoStopped = false;
  _sessionAccSecs = 0;
  _sessionCheckoutTime = null;
  Store.clearSession();
  if (ticker) {
    clearInterval(ticker);
    ticker = null;
  }
  el('tc-r7m2').value = '';
  el('tc-r7m2').classList.remove('err');
  el('errMsg').classList.remove('show');
  // Restore CTA to Quick Start (sets _tcLabel to 'Enter Login Time' first)
  setCalcBtnState('start');
  _tcDeactivate();
  el('shiftInputRow').classList.remove('active-state', 'hidden');
  el('autostopBanner').classList.remove('show');
  selectedDayKey = todayKey();
  _setShiftCtaVisible(true);
  _paintTodayHead();
  renderEmptyState();
}

// ── SETTINGS ───────────────────────────────────────
// Make each labeled settings section collapsible (chevron toggle, state
// persisted). Idempotent — safe to call every time settings opens.
function initCollapsibleSettings() {
  document.querySelectorAll('.settings-card-merged .settings-section').forEach(section => {
    const header = section.querySelector('.settings-section-header');
    if (!header || header.dataset.collapsible) return;
    header.dataset.collapsible = '1';
    const key = header.textContent.trim();
    const chev = document.createElement('span');
    chev.className = 'settings-chevron';
    chev.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
    header.appendChild(chev);
    // Wrap everything after the header so it can be smoothly slid open/closed.
    const inner = document.createElement('div');
    inner.className = 'settings-section-body-inner';
    while (header.nextSibling) inner.appendChild(header.nextSibling);
    section.appendChild(inner);
    // All sections start expanded; no state persisted to localStorage.
    header.addEventListener('click', () => {
      const willCollapse = !section.classList.contains('collapsed');
      if (willCollapse) {
        inner.style.maxHeight = inner.scrollHeight + 'px';
        requestAnimationFrame(() => {
          section.classList.add('collapsed');
          inner.style.maxHeight = '0px';
        });
      } else {
        section.classList.remove('collapsed');
        inner.style.maxHeight = inner.scrollHeight + 'px';
        const done = () => {
          if (!section.classList.contains('collapsed')) inner.style.maxHeight = '';
          inner.removeEventListener('transitionend', done);
        };
        inner.addEventListener('transitionend', done);
      }
    });
  });
}

// Filling the form calls the same switches the user taps, and those auto-save.
// Saving halfway through wrote back old form values: after onboarding, 6 work
// days at 10h were saved as 50h a week instead of 60h, and opening Settings
// could undo a change synced from another device (bug in 1.2.29 and earlier).
let _populatingSettings = false;
function populateSettings() {
  _populatingSettings = true;
  try {
    _populateSettingsForm();
  } finally {
    _populatingSettings = false;
  }
}
function _populateSettingsForm() {
  const c = cfg();
  initCollapsibleSettings();
  el('inpDisplay').value = c.name || '';
  el('inpCompany').value = c.company || '';
  el('inpPosition').value = c.position || '';
  const _dh = Math.floor(c.dailyH || 9);
  const _dm = Math.round(((c.dailyH || 9) - _dh) * 60);
  el('inpDailyH').value = _dh;
  el('inpDailyM').value = _dm;
  const _wh = Math.floor(c.weeklyH || 45);
  const _wm = Math.round(((c.weeklyH || 45) - _wh) * 60);
  el('inpWeeklyH').value = _wh;
  el('inpWeeklyM').value = _wm;
  el('inpWeeklyOn').checked = c.weeklyOn;
  el('inpNotifOn').checked = c.notifOn;
  if (el('inpNotifTarget')) el('inpNotifTarget').checked = c.notifTarget !== false;
  if (el('inpNotifKickstart')) el('inpNotifKickstart').checked = c.notifKickstart !== false;
  if (el('inpNotifOvertime')) el('inpNotifOvertime').checked = c.notifOvertime !== false;
  // Restore sub-toggle visibility if notifications are already on
  const _nsg = el('notifSubGroup');
  if (_nsg && c.notifOn) {
    _nsg.style.maxHeight = '400px';
    _nsg.style.opacity = '1';
    _nsg.style.pointerEvents = '';
    _nsg.style.marginTop = '16px';
  }
  const satToggle = el('inpIncludeSat');
  if (satToggle) satToggle.checked = c.workDays === 6;
  const recToggle = el('inpRecommendTimings');
  if (recToggle) {
    recToggle.checked = c.recommendTimings !== false;
  }
  const btToggle = el('inpBreakTime');
  if (btToggle) {
    btToggle.checked = c.breakTime !== false;
  }
  const h24Toggle = el('inp24h');
  if (h24Toggle) {
    h24Toggle.checked = c.use24h === true;
  }
  // Clock timezone (Advanced)
  _populateTimezoneSelect();
  const recBlock = el('recommendTimingsBlock');
  if (recBlock) {
    const recOn = c.recommendTimings !== false;
    recBlock.style.maxHeight = recOn ? '500px' : '0';
    recBlock.style.opacity = recOn ? '1' : '0';
  }
  switchStTab(c.weeklyOn ? 'weekly' : 'daily');
  document.querySelectorAll('.plan-btn[data-sday]').forEach(btn => {
    btn.classList.toggle('selected', (c.lateDays || []).includes(+btn.dataset.sday));
  });
  // Multi-select early leave days
  const earlyDays = c.earlyLeaveDays || (c.targetDay != null ? [c.targetDay] : []);
  document.querySelectorAll('.plan-btn[data-tday]').forEach(btn => {
    btn.classList.toggle('selected', earlyDays.includes(+btn.dataset.tday));
  });
  el('inpShiftStart').value = c.shiftStart || '09:00 AM';
  el('inpShiftEnd').value = c.shiftEnd || '06:00 PM';
  switchWorkDays(c.workDays || 5);
  // Re-render day pickers with correct day count
  const wdays = workDayNames();
  const earlyPicker = el('targetDayPicker');
  if (earlyPicker) {
    const earlyDays = c.earlyLeaveDays || (c.targetDay != null ? [c.targetDay] : []);
    earlyPicker.innerHTML = wdays
      .map(
        (n, i) =>
          `<button type="button" class="plan-btn${earlyDays.includes(i + 1) ? ' selected' : ''}" data-tday="${i + 1}">${n}</button>`
      )
      .join('');
  }
  const latePicker = el('dayPicker');
  if (latePicker) {
    latePicker.innerHTML = wdays
      .map(
        (n, i) =>
          `<button type="button" class="plan-btn${(c.lateDays || []).includes(i) ? ' selected' : ''}" data-sday="${i}">${n}</button>`
      )
      .join('');
  }
  _setDaysSummary();
  updateWeeklyCalc();
  // Restore shortcut config
  _renderQsDisplay(c.qsShortcut);
  const _ls = Store.getLastSaved();
  if (_ls) _refreshLastSaved();
}

// ── Profile Card hydration ────────────────────────────
// _profileAuthData caches auth so we don't need to re-fetch on every settings change
let _profileAuthData = null;

function hydrateProfileCard() {
  window._sbClient.auth.getUser().then(({ data }) => {
    const user = data?.user;
    if (!user) return;
    _profileAuthData = user;
    _renderProfileCard(user);
  });
}

// Re-renders the name/position/email parts from current cfg() + cached auth.
// Call this whenever cfg changes so the card stays in sync.
function refreshProfileCard() {
  if (_profileAuthData) _renderProfileCard(_profileAuthData);
}

function _renderProfileCard(user) {
  const email = user.email || '—';
  const meta = user.user_metadata || {};
  const c = cfg();

  // Avatar (element may not exist if avatar UI is hidden)
  const avatarUrl = meta.avatar_url || meta.picture || null;
  const avatarEl = el('profileAvatar');
  if (avatarEl) {
    if (avatarUrl) {
      const avatarImg = document.createElement('img');
      avatarImg.alt = '';
      avatarImg.referrerPolicy = 'no-referrer';
      avatarImg.src = avatarUrl; // setAttribute handles encoding; avoids innerHTML injection
      avatarEl.textContent = '';
      avatarEl.appendChild(avatarImg);
    } else {
      avatarEl.textContent = (email[0] || '?').toUpperCase();
    }
  }

  // Name + email on one line
  const displayName = c.name?.trim() || meta.full_name || meta.name || '';
  const profileNameEl = el('profileName');
  profileNameEl.textContent = '';
  if (displayName) {
    profileNameEl.appendChild(document.createTextNode(displayName + ' '));
    const posSpan = document.createElement('span');
    posSpan.className = 'profile-position';
    posSpan.textContent = '(' + email + ')';
    profileNameEl.appendChild(posSpan);
  } else {
    profileNameEl.textContent = email;
  }

  // Position — shown below name line
  const position = c.position?.trim() || '';
  const titleRow = el('profileTitleRow');
  if (position) {
    el('profilePosition').textContent = position;
    titleRow.style.display = '';
  } else {
    titleRow.style.display = 'none';
  }

  // Email row hidden — email is now inline in the name line
  const emailRow = el('profileEmailRow');
  if (emailRow) emailRow.style.display = 'none';

  // User ID — stored in data attribute, shown only in dev mode
  const uid = user.id || '';
  const uidEl = el('profileUid');
  if (uidEl) {
    uidEl.dataset.uid = uid;
    const uidText = el('profileUidText');
    if (uidText) uidText.textContent = uid;
  }
}

// ── Sync Diagnostic ─────────────────────────────────
function _copyDiagLog() {
  const txt = el('syncDiagResult')?.textContent || '';
  navigator.clipboard?.writeText(txt);
  const btn = el('syncDiagCopy');
  if (btn) {
    const o = btn.textContent;
    btn.textContent = 'Copied';
    setTimeout(() => (btn.textContent = o), 1500);
  }
}
function _toggleDiagLog() {
  const out = el('syncDiagResult'),
    chev = el('syncDiagChevron'),
    btn = el('syncDiagToggle');
  if (!out) return;
  const collapsed = out.style.display === 'none';
  out.style.display = collapsed ? '' : 'none';
  if (btn) btn.title = collapsed ? 'Collapse' : 'Expand';
  // Chevron points up when expanded, down when collapsed
  if (chev) chev.innerHTML = collapsed ? '<polyline points="18 15 12 9 6 15"/>' : '<polyline points="6 9 12 15 18 9"/>';
}
// Priority colour map for the code interface:
//   red = errors · white = success · purple = headers · gray = normal/detail
function _diagColor(line) {
  const t = line.trim();
  // App colours, so the log reads in light and dark mode alike.
  if (/^\/{2,}.*\/{2,}$/.test(t)) return 'var(--foreground)'; // header
  if (line.includes('❌')) return 'var(--destructive)'; // error
  if (line.includes('✅')) return 'var(--foreground)'; // success
  return 'var(--muted-fg)'; // detail
}
function _diagEsc(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
async function runSyncDiagnostic() {
  const wrap = el('syncDiagWrap');
  if (wrap) wrap.style.display = 'block';
  const out = el('syncDiagResult');
  out.style.display = ''; // ensure expanded on a fresh run
  const lines = [];
  const log = msg => {
    lines.push(msg);
    out.innerHTML = lines.map(l => `<span style="color:${_diagColor(l)}">${_diagEsc(l)}</span>`).join('\n');
  };

  log('//////Sync Diagnostic//////');
  if (DEV_SAMPLE) {
    log('❌ Sample Data is on, so sync is paused. Turn it off to run Sync Check.');
    return;
  }

  // 1. Session check
  try {
    const {
      data: { session }
    } = await window._sbClient.auth.getSession();
    if (!session) {
      log('❌ STEP 1: No session — user not authenticated');
      return;
    }
    log('✅ STEP 1: Session exists');
    log('   uid: ' + session.user.id);
    log('   email: ' + session.user.email);
    log('   token expires: ' + new Date(session.expires_at * 1000).toISOString());
    const now = Date.now() / 1000;
    if (session.expires_at < now) {
      log('❌ TOKEN EXPIRED! Refresh needed.');
    } else log('   token valid for: ' + Math.round((session.expires_at - now) / 60) + ' min');
    var uid = session.user.id;
  } catch (e) {
    log('❌ STEP 1 EXCEPTION: ' + e.message);
    return;
  }

  // 2. Local data check
  const localDays = Object.entries(Store.allDays());
  log('\n✅ STEP 2: Local data');
  log('   ' + localDays.length + ' days in localStorage');
  if (localDays.length > 0) {
    const sample = localDays[localDays.length - 1];
    log('   latest: ' + sample[0] + ' → ' + JSON.stringify(sample[1]).slice(0, 100));
  }

  // 3. SELECT from work_logs
  log('\n⏳ STEP 3: SELECT from work_logs...');
  try {
    const { data, error, status, statusText } = await window._sbClient
      .from('work_logs')
      .select('log_date, hours_worked, updated_at')
      .eq('user_id', uid);
    if (error) {
      log('❌ STEP 3 ERROR: ' + error.code + ' — ' + error.message);
      if (error.hint) log('   hint: ' + error.hint);
      return;
    }
    log('✅ STEP 3: SELECT OK — ' + (data || []).length + ' rows in Supabase');
    if (data?.length) log('   latest: ' + data[data.length - 1].log_date);
  } catch (e) {
    log('❌ STEP 3 EXCEPTION: ' + e.message);
    return;
  }

  // 4. Test UPSERT (insert + update in one)
  log('\n⏳ STEP 4: Test UPSERT...');
  const testDate = '1999-12-31';
  try {
    const { data, error } = await window._sbClient
      .from('work_logs')
      .upsert(
        { user_id: uid, log_date: testDate, hours_worked: 0.01, status: 'completed' },
        { onConflict: 'user_id,log_date' }
      )
      .select('id, updated_at')
      .single();
    if (error) {
      log('❌ STEP 4 UPSERT ERROR: ' + error.code + ' — ' + error.message);
      if (error.hint) log('   hint: ' + error.hint);
      if (error.details) log('   details: ' + error.details);
    } else {
      log('✅ STEP 4: UPSERT OK — id: ' + data.id);

      // 5. Cleanup
      const { error: delErr } = await window._sbClient
        .from('work_logs')
        .delete()
        .eq('user_id', uid)
        .eq('log_date', testDate);
      if (delErr) log('⚠️  STEP 5: Cleanup failed — ' + delErr.message);
      else log('✅ STEP 5: Cleanup OK — test row deleted');
    }
  } catch (e) {
    log('❌ STEP 4 EXCEPTION: ' + e.message);
  }

  // 6. Test pushDay with real data
  if (localDays.length > 0) {
    const [dk, entry] = localDays[localDays.length - 1];
    log('\n⏳ STEP 6: pushDay("' + dk + '")...');
    const row = SbSync._toRow(uid, dk, entry);
    log('   payload: ' + JSON.stringify(row).slice(0, 200));
    try {
      const { data, error } = await window._sbClient
        .from('work_logs')
        .upsert(row, { onConflict: 'user_id,log_date' })
        .select('updated_at')
        .single();
      if (error) {
        log('❌ STEP 6 ERROR: ' + error.code + ' — ' + error.message);
        if (error.hint) log('   hint: ' + error.hint);
        if (error.details) log('   details: ' + error.details);
      } else {
        log('✅ STEP 6: pushDay OK — updated_at: ' + data.updated_at);
      }
    } catch (e) {
      log('❌ STEP 6 EXCEPTION: ' + e.message);
    }
  }

  log('\n//////Done//////');
}

// ── Clock settings (Advanced) ──────────────────────
// Classic UTC-offset + region-name list (the same set most OS/scheduling apps
// use) instead of raw IANA ids like "Asia/Kolkata" — matches the reference the
// feature was requested against. `offset` is each zone's STANDARD (non-DST)
// UTC offset in hours, shown in the label; `iana` is what actually gets passed
// to Intl for rendering the clock and for matching the device's real zone.
const TZ_LIST = [
  { offset: -12, label: 'International Date Line West', iana: 'Etc/GMT+12' },
  { offset: -11, label: 'Coordinated Universal Time-11', iana: 'Etc/GMT+11' },
  { offset: -10, label: 'Aleutian Islands', iana: 'America/Adak' },
  { offset: -10, label: 'Hawaii', iana: 'Pacific/Honolulu' },
  { offset: -9.5, label: 'Marquesas Islands', iana: 'Pacific/Marquesas' },
  { offset: -9, label: 'Alaska', iana: 'America/Anchorage' },
  { offset: -9, label: 'Coordinated Universal Time-09', iana: 'Etc/GMT+9' },
  { offset: -8, label: 'Baja California', iana: 'America/Tijuana' },
  { offset: -8, label: 'Coordinated Universal Time-08', iana: 'Etc/GMT+8' },
  { offset: -8, label: 'Pacific Time (US & Canada)', iana: 'America/Los_Angeles' },
  { offset: -7, label: 'Arizona', iana: 'America/Phoenix' },
  { offset: -7, label: 'La Paz, Mazatlan', iana: 'America/Mazatlan' },
  { offset: -7, label: 'Mountain Time (US & Canada)', iana: 'America/Denver' },
  { offset: -6, label: 'Central America', iana: 'America/Guatemala' },
  { offset: -6, label: 'Central Time (US & Canada)', iana: 'America/Chicago' },
  { offset: -6, label: 'Guadalajara, Mexico City, Monterrey', iana: 'America/Mexico_City' },
  { offset: -6, label: 'Saskatchewan', iana: 'America/Regina' },
  { offset: -5, label: 'Bogota, Lima, Quito, Rio Branco', iana: 'America/Bogota' },
  { offset: -5, label: 'Chetumal', iana: 'America/Cancun' },
  { offset: -5, label: 'Eastern Time (US & Canada)', iana: 'America/New_York' },
  { offset: -5, label: 'Indiana (East)', iana: 'America/Indiana/Indianapolis' },
  { offset: -4, label: 'Asuncion', iana: 'America/Asuncion' },
  { offset: -4, label: 'Atlantic Time (Canada)', iana: 'America/Halifax' },
  { offset: -4, label: 'Caracas', iana: 'America/Caracas' },
  { offset: -4, label: 'Cuiaba', iana: 'America/Cuiaba' },
  { offset: -4, label: 'Georgetown, La Paz, Manaus, San Juan', iana: 'America/La_Paz' },
  { offset: -4, label: 'Santiago', iana: 'America/Santiago' },
  { offset: -3.5, label: 'Newfoundland', iana: 'America/St_Johns' },
  { offset: -3, label: 'Brasilia', iana: 'America/Sao_Paulo' },
  { offset: -3, label: 'Buenos Aires', iana: 'America/Argentina/Buenos_Aires' },
  { offset: -3, label: 'Cayenne, Fortaleza', iana: 'America/Cayenne' },
  { offset: -3, label: 'Greenland', iana: 'America/Godthab' },
  { offset: -3, label: 'Montevideo', iana: 'America/Montevideo' },
  { offset: -3, label: 'Salvador', iana: 'America/Bahia' },
  { offset: -2, label: 'Coordinated Universal Time-02', iana: 'Etc/GMT+2' },
  { offset: -1, label: 'Azores', iana: 'Atlantic/Azores' },
  { offset: -1, label: 'Cabo Verde Is.', iana: 'Atlantic/Cape_Verde' },
  { offset: 0, label: 'Casablanca', iana: 'Africa/Casablanca' },
  { offset: 0, label: 'Coordinated Universal Time', iana: 'Etc/UTC' },
  { offset: 0, label: 'Dublin, Edinburgh, Lisbon, London', iana: 'Europe/London' },
  { offset: 0, label: 'Monrovia, Reykjavik', iana: 'Africa/Monrovia' },
  { offset: 1, label: 'Amsterdam, Berlin, Bern, Rome, Stockholm, Vienna', iana: 'Europe/Berlin' },
  { offset: 1, label: 'Belgrade, Bratislava, Budapest, Ljubljana, Prague', iana: 'Europe/Budapest' },
  { offset: 1, label: 'Brussels, Copenhagen, Madrid, Paris', iana: 'Europe/Paris' },
  { offset: 1, label: 'Sarajevo, Skopje, Warsaw, Zagreb', iana: 'Europe/Warsaw' },
  { offset: 1, label: 'West Central Africa', iana: 'Africa/Lagos' },
  { offset: 2, label: 'Amman', iana: 'Asia/Amman' },
  { offset: 2, label: 'Athens, Bucharest', iana: 'Europe/Bucharest' },
  { offset: 2, label: 'Beirut', iana: 'Asia/Beirut' },
  { offset: 2, label: 'Cairo', iana: 'Africa/Cairo' },
  { offset: 2, label: 'Damascus', iana: 'Asia/Damascus' },
  { offset: 2, label: 'Harare, Pretoria', iana: 'Africa/Johannesburg' },
  { offset: 2, label: 'Helsinki, Kyiv, Riga, Sofia, Tallinn, Vilnius', iana: 'Europe/Kiev' },
  { offset: 2, label: 'Jerusalem', iana: 'Asia/Jerusalem' },
  { offset: 2, label: 'Kaliningrad', iana: 'Europe/Kaliningrad' },
  { offset: 3, label: 'Baghdad', iana: 'Asia/Baghdad' },
  { offset: 3, label: 'Istanbul', iana: 'Europe/Istanbul' },
  { offset: 3, label: 'Kuwait, Riyadh', iana: 'Asia/Riyadh' },
  { offset: 3, label: 'Minsk', iana: 'Europe/Minsk' },
  { offset: 3, label: 'Moscow, St. Petersburg', iana: 'Europe/Moscow' },
  { offset: 3, label: 'Nairobi', iana: 'Africa/Nairobi' },
  { offset: 3.5, label: 'Tehran', iana: 'Asia/Tehran' },
  { offset: 4, label: 'Abu Dhabi, Muscat', iana: 'Asia/Dubai' },
  { offset: 4, label: 'Baku', iana: 'Asia/Baku' },
  { offset: 4, label: 'Port Louis', iana: 'Indian/Mauritius' },
  { offset: 4, label: 'Tbilisi', iana: 'Asia/Tbilisi' },
  { offset: 4, label: 'Yerevan', iana: 'Asia/Yerevan' },
  { offset: 4.5, label: 'Kabul', iana: 'Asia/Kabul' },
  { offset: 5, label: 'Ashgabat, Tashkent', iana: 'Asia/Tashkent' },
  { offset: 5, label: 'Ekaterinburg', iana: 'Asia/Yekaterinburg' },
  { offset: 5, label: 'Islamabad, Karachi', iana: 'Asia/Karachi' },
  { offset: 5.5, label: 'Chennai, Kolkata, Mumbai, New Delhi', iana: 'Asia/Kolkata' },
  { offset: 5.5, label: 'Sri Jayawardenepura', iana: 'Asia/Colombo' },
  { offset: 5.75, label: 'Kathmandu', iana: 'Asia/Kathmandu' },
  { offset: 6, label: 'Astana', iana: 'Asia/Almaty' },
  { offset: 6, label: 'Dhaka', iana: 'Asia/Dhaka' },
  { offset: 6.5, label: 'Yangon (Rangoon)', iana: 'Asia/Yangon' },
  { offset: 7, label: 'Bangkok, Hanoi, Jakarta', iana: 'Asia/Bangkok' },
  { offset: 7, label: 'Novosibirsk', iana: 'Asia/Novosibirsk' },
  { offset: 8, label: 'Beijing, Chongqing, Hong Kong, Urumqi', iana: 'Asia/Shanghai' },
  { offset: 8, label: 'Krasnoyarsk', iana: 'Asia/Krasnoyarsk' },
  { offset: 8, label: 'Kuala Lumpur, Singapore', iana: 'Asia/Singapore' },
  { offset: 8, label: 'Perth', iana: 'Australia/Perth' },
  { offset: 8, label: 'Taipei', iana: 'Asia/Taipei' },
  { offset: 8, label: 'Ulaanbaatar', iana: 'Asia/Ulaanbaatar' },
  { offset: 9, label: 'Irkutsk', iana: 'Asia/Irkutsk' },
  { offset: 9, label: 'Osaka, Sapporo, Tokyo', iana: 'Asia/Tokyo' },
  { offset: 9, label: 'Seoul', iana: 'Asia/Seoul' },
  { offset: 9.5, label: 'Adelaide', iana: 'Australia/Adelaide' },
  { offset: 9.5, label: 'Darwin', iana: 'Australia/Darwin' },
  { offset: 10, label: 'Brisbane', iana: 'Australia/Brisbane' },
  { offset: 10, label: 'Canberra, Melbourne, Sydney', iana: 'Australia/Sydney' },
  { offset: 10, label: 'Guam, Port Moresby', iana: 'Pacific/Guam' },
  { offset: 10, label: 'Hobart', iana: 'Australia/Hobart' },
  { offset: 10, label: 'Yakutsk', iana: 'Asia/Yakutsk' },
  { offset: 11, label: 'Solomon Is., New Caledonia', iana: 'Pacific/Guadalcanal' },
  { offset: 11, label: 'Vladivostok', iana: 'Asia/Vladivostok' },
  { offset: 12, label: 'Auckland, Wellington', iana: 'Pacific/Auckland' },
  { offset: 12, label: 'Coordinated Universal Time+12', iana: 'Etc/GMT-12' },
  { offset: 12, label: 'Fiji', iana: 'Pacific/Fiji' },
  { offset: 12, label: 'Magadan', iana: 'Asia/Magadan' },
  { offset: 13, label: "Nuku'alofa", iana: 'Pacific/Tongatapu' },
  { offset: 13, label: 'Samoa', iana: 'Pacific/Apia' },
  { offset: 14, label: 'Kiritimati Island', iana: 'Pacific/Kiritimati' }
];

function _tzOffsetLabel(offsetHours) {
  if (offsetHours === 0) return '(UTC)';
  const sign = offsetHours < 0 ? '-' : '+';
  const abs = Math.abs(offsetHours);
  const h = Math.floor(abs);
  const m = Math.round((abs - h) * 60);
  return `(UTC${sign}${p2(h)}:${p2(m)})`;
}

function _tzEntryLabel(entry) {
  return `${_tzOffsetLabel(entry.offset)} ${entry.label}`;
}

// Finds which TZ_LIST entry represents this device's real zone — exact IANA
// match first, falling back to a live (DST-aware) UTC-offset match since the
// curated list can't cover every IANA id a browser might report.
function _tzDeviceEntry() {
  let sysTz = '';
  try {
    sysTz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {}
  if (!sysTz) return null;
  const exact = TZ_LIST.find(e => e.iana === sysTz);
  if (exact) return exact;
  const deviceOffsetMin = -new Date().getTimezoneOffset();
  const liveOffsetMin = iana => {
    try {
      const part =
        new Intl.DateTimeFormat('en-US', { timeZone: iana, timeZoneName: 'shortOffset' })
          .formatToParts(new Date())
          .find(p => p.type === 'timeZoneName')?.value || '';
      const m = part.match(/GMT([+-]\d+)(?::(\d+))?/);
      if (!m) return null;
      const sign = m[1].startsWith('-') ? -1 : 1;
      return parseInt(m[1], 10) * 60 + sign * parseInt(m[2] || '0', 10);
    } catch {
      return null;
    }
  };
  return TZ_LIST.find(e => liveOffsetMin(e.iana) === deviceOffsetMin) || null;
}

function _tzCurrentEntry() {
  const tzName = (cfg().tzName || '').trim();
  if (!tzName) return _tzDeviceEntry();
  return TZ_LIST.find(e => e.iana === tzName) || null;
}

function _tzSyncTrigger() {
  const lbl = el('tzSelectLabel');
  if (!lbl) return;
  const entry = _tzCurrentEntry();
  lbl.textContent = entry ? _tzEntryLabel(entry) : 'Device timezone';
}

function _populateTimezoneSelect() {
  const menu = el('tzSelectMenu');
  if (!menu) return;
  const deviceEntry = _tzDeviceEntry();
  const tzName = (cfg().tzName || '').trim();
  menu.innerHTML = TZ_LIST.map(e => {
    const isAuto = deviceEntry && e.iana === deviceEntry.iana;
    const isActive = tzName ? e.iana === tzName : !!isAuto;
    return `<button type="button" class="tz-item${isActive ? ' active' : ''}" data-on-click="h2620a6c9a8" data-click-a0="${e.iana}" data-click-a1="${isAuto ? 'true' : 'false'}">
          <span class="tz-item-label">${_tzEntryLabel(e)}</span>
          <span class="tz-item-right">${isAuto ? '<span class="tz-item-auto" title="Auto Detect"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></span>' : ''}</span>
        </button>`;
  }).join('');
  _tzSyncTrigger();
}

// Fixed positioning computed from the trigger's own rect. Right-aligned to
// the trigger (menu's top-right corner sits 8px below the trigger's
// bottom-right when there's room; otherwise its bottom-right corner sits
// 8px above the trigger's top-right) and re-run on scroll/resize while
// open (see _tzClose/_tzToggle) so it stays anchored as the page scrolls.
function _tzPositionMenu() {
  const menu = el('tzSelectMenu'),
    trigger = el('tzSelectTrigger');
  if (!menu || !trigger) return;
  const GAP = 8,
    mW = 320,
    pad = 16;
  const r = trigger.getBoundingClientRect();
  let left = r.right - mW;
  if (left < pad) left = pad;
  if (left + mW > window.innerWidth - pad) left = window.innerWidth - mW - pad;
  const spaceBelow = window.innerHeight - r.bottom - GAP - pad;
  const spaceAbove = r.top - GAP - pad;
  let top, maxH;
  if (spaceBelow >= 160 || spaceBelow >= spaceAbove) {
    top = r.bottom + GAP; // bottom-right of trigger
    maxH = Math.max(120, Math.min(320, spaceBelow));
  } else {
    maxH = Math.max(120, Math.min(320, spaceAbove));
    top = r.top - GAP - maxH; // top-right of trigger
  }
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
  menu.style.maxHeight = maxH + 'px';
}

function _tzClose() {
  el('tzSelect')?.classList.remove('open');
  el('tzSelectMenu')?.classList.remove('open');
  window.removeEventListener('scroll', _tzPositionMenu, true);
  window.removeEventListener('resize', _tzPositionMenu);
}

function _tzToggle(event) {
  event?.stopPropagation();
  const wrap = el('tzSelect'),
    menu = el('tzSelectMenu');
  if (!wrap || !menu) return;
  _populateTimezoneSelect();
  const willOpen = !menu.classList.contains('open');
  if (!willOpen) {
    _tzClose();
    return;
  }
  wrap.classList.add('open');
  menu.classList.add('open');
  _tzPositionMenu();
  // capture:true so scrolling on any scrollable ancestor (not just window)
  // still re-anchors the menu, since scroll events don't bubble to window.
  window.addEventListener('scroll', _tzPositionMenu, true);
  window.addEventListener('resize', _tzPositionMenu);
  // Open with the current selection as the first visible row, not centred —
  // set the menu's own scrollTop directly (never scrollIntoView(), which can
  // walk up past a position:fixed element and drag the page's own scroll
  // along with it — the exact "modal moves the page" bug being fixed here).
  const active = menu.querySelector('.tz-item.active');
  if (active) menu.scrollTop = Math.max(0, active.offsetTop - 6);
}

// isAuto: true when the clicked entry is also the device's real zone — picking
// it stores '' (follow device) rather than pinning its iana, so the clock keeps
// tracking the device if the user's actual timezone ever changes (e.g. travel).
function _tzSelectEntry(iana, isAuto) {
  saveCfg({ ...cfg(), tzName: isAuto ? '' : iana });
  _populateTimezoneSelect();
  _tzClose();
  tickHeader();
}

document.addEventListener('click', e => {
  if (e.target.closest('#tzSelect')) return;
  _tzClose();
});

function switchStTab(tab) {
  const isWeekly = tab === 'weekly';
  el('stTabDaily').classList.toggle('active', !isWeekly);
  el('stTabWeekly').classList.toggle('active', isWeekly);
  const lbl = el('stTargetLabel');
  if (lbl) lbl.textContent = 'Work Hours';
  const sub = el('stTargetSub');
  if (sub)
    sub.textContent = isWeekly
      ? 'Weekly lets a long day make up for a short one.'
      : 'How long you work each day or week. 5pm counts down to it.';
  // Penalty mode follows target mode — weekly target ↔ weekly penalty calc
  const wOff = el('inpWeeklyOn');
  if (wOff) wOff.checked = isWeekly;
  updateWeeklyCalc();
  autoSaveSettings();
}

function updateWeeklyCalc() {
  const dh = parseFloat(el('inpDailyH')?.value) || 0;
  const dm = parseFloat(el('inpDailyM')?.value) || 0;
  const daily = dh + dm / 60;
  const days = cfg().workDays || 5;
  const weekly = daily * days;
  const wh = Math.floor(weekly),
    wm = Math.round((weekly - wh) * 60);
  // Sync hidden weekly inputs so calculations still work
  const whi = el('inpWeeklyH');
  if (whi) whi.value = wh;
  const wmi = el('inpWeeklyM');
  if (wmi) wmi.value = wm;
  // Keep shift end time in sync when daily hours change
  syncHoursToShiftEnd();
}

// Shift timing ↔ Daily hours two-way sync
// Direction 1: shift start/end → compute duration → update daily hours
function syncShiftTimesToHours() {
  const s = parse(el('inpShiftStart')?.value);
  const e = parse(el('inpShiftEnd')?.value);
  if (!s || !e) return;
  let diffMins = (e - s) / 60000;
  if (diffMins <= 0) diffMins += 24 * 60; // overnight shift
  if (diffMins <= 0 || diffMins > 24 * 60) return;
  el('inpDailyH').value = Math.floor(diffMins / 60);
  el('inpDailyM').value = Math.round(diffMins % 60);
  updateWeeklyCalc();
}

// Direction 2: daily hours + shift start → compute end time → update shift end
function syncHoursToShiftEnd() {
  const s = parse(el('inpShiftStart')?.value);
  if (!s) return;
  const h = parseInt(el('inpDailyH')?.value || '0');
  const m = parseInt(el('inpDailyM')?.value || '0');
  if (h === 0 && m === 0) return;
  const end = new Date(s.getTime() + (h * 60 + m) * 60000);
  const endStr = short(end);
  if (endStr !== el('inpShiftEnd')?.value) {
    el('inpShiftEnd').value = endStr;
    renderShiftPresets();
  }
}

function onRecommendTimingsChange(checked) {
  autoSaveSettings();
  const recBlock = el('recommendTimingsBlock');
  if (recBlock) {
    recBlock.style.maxHeight = checked ? '500px' : '0';
    recBlock.style.opacity = checked ? '1' : '0';
  }
  const wpBlock = el('wpRecommendBlock');
  if (wpBlock) wpBlock.style.display = checked ? '' : 'none';
  const npLate = el('npStayLate');
  if (npLate) npLate.style.display = checked ? '' : 'none';
  const npEarly = el('npEarlyLeave');
  if (npEarly) npEarly.style.display = checked ? '' : 'none';
  // Re-render to hide/show stayHint
  if (loginDate) render();
  else renderEmptyState();
}

function onUse24hChange() {
  autoSaveSettings(); // persist the new use24h flag first so short() formats correctly
  // Reformat the Shift Type start/end fields to match the chosen clock format
  ['inpShiftStart', 'inpShiftEnd'].forEach(id => {
    const e = el(id);
    if (e && e.value) {
      const p = parse(e.value);
      if (p) e.value = short(p);
    }
  });
  autoSaveSettings(); // re-save the reformatted shift strings
  // Immediately refresh visible time displays (header clock + cards)
  if (typeof tickHeader === 'function') tickHeader();
  const lbl = el('shiftActiveLabel');
  if (loginDate && lbl) lbl.textContent = `Started at ${short(loginDate)}`;
  if (loginDate) render();
  else renderEmptyState();
}

function toggleIncludeSaturday(checked) {
  const n = checked ? 6 : 5;
  const inp = el('inpWorkDays');
  if (inp) inp.value = n;
  switchWorkDays(n);
}

function autoSaveSettings() {
  if (_populatingSettings) return; // the form is being filled from settings, nothing to save
  const _dailyHVal = parseInt(el('inpDailyH').value, 10) || 0;
  const _dailyMVal = parseInt(el('inpDailyM').value, 10) || 0;
  const daily = _dailyHVal + _dailyMVal / 60;
  const _wHVal = parseInt(el('inpWeeklyH')?.value, 10) || 0;
  const _wMVal = parseInt(el('inpWeeklyM')?.value, 10) || 0;
  const on = el('inpWeeklyOn').checked;
  const tzOffset = -new Date().getTimezoneOffset();
  if (isNaN(daily) || daily <= 0 || daily > 24) return;
  const lateDays = [...document.querySelectorAll('.plan-btn[data-sday].selected')].map(b => +b.dataset.sday);
  const earlyLeaveDays = [...document.querySelectorAll('.plan-btn[data-tday].selected')].map(b => +b.dataset.tday);
  const targetDay = earlyLeaveDays.length > 0 ? earlyLeaveDays[0] : null;
  const notifOn = el('inpNotifOn').checked;
  const notifTarget = el('inpNotifTarget')?.checked ?? true;
  const notifKickstart = el('inpNotifKickstart')?.checked ?? true;
  const notifOvertime = el('inpNotifOvertime')?.checked ?? true;
  const name = el('inpDisplay').value.trim();
  const company = el('inpCompany')?.value.trim() || '';
  const position = el('inpPosition')?.value.trim() || '';
  const weeklyH = _wHVal > 0 || _wMVal > 0 ? _wHVal + _wMVal / 60 : cfg().weeklyH;
  const shiftStart = el('inpShiftStart')?.value.trim() || '09:00 AM';
  const shiftEnd = el('inpShiftEnd')?.value.trim() || '06:00 PM';
  const shiftType = deriveShiftType(shiftStart);
  const now = nowTz();
  const workDays = parseInt(el('inpWorkDays')?.value || '5', 10) || 5;
  const recommendTimings = el('inpRecommendTimings')?.checked ?? true;
  const breakTime = el('inpBreakTime')?.checked ?? true;
  const use24h = el('inp24h')?.checked ?? false;
  const _qsShortcut = cfg().qsShortcut || { mod: 'ctrl', key: 's' };
  saveCfg({
    dailyH: daily,
    weeklyH,
    weeklyOn: on,
    lateDays,
    earlyLeaveDays,
    notifOn,
    notifTarget,
    notifKickstart,
    notifOvertime,
    name,
    company,
    position,
    targetDay,
    shiftType,
    shiftStart,
    shiftEnd,
    tzOffset,
    workDays,
    recommendTimings,
    breakTime,
    use24h,
    autoStopBuf: cfg().autoStopBuf ?? 2,
    dismissed: cfg().dismissed ?? [],
    // Clock timezone persists via its own handler — carry it through,
    // otherwise saving any unrelated setting would silently reset it.
    tzName: cfg().tzName || '',
    qsShortcut: _qsShortcut,
    // Payroll (#41) has its own handlers: carry it through.
    salaryCycleStart: cfg().salaryCycleStart,
    salaryCycleEnd: cfg().salaryCycleEnd,
    salaryCycleLen: cfg().salaryCycleLen,
    penaltyReminders: cfg().penaltyReminders,
    payrollNudges: cfg().payrollNudges
  });
  // If session is running, refresh button state to reflect break-time change
  if (loginDate) setCalcBtnState('running');
  updateWeeklyCalc();
  _refreshLastSaved();
  refreshProfileCard(); // keep name/position in sync with inputs
  if (notifOn && 'Notification' in window) {
    if (Notification.permission === 'default') {
      Notification.requestPermission().then(p => {
        if (p === 'granted' && loginDate) scheduleNotifications(loginDate.toISOString());
      });
    } else if (Notification.permission === 'granted' && loginDate) {
      scheduleNotifications(loginDate.toISOString());
    }
  }
  if (loginDate) render();
  else renderEmptyState();
}

// ── WORK DAYS SELECTOR ─────────────────────────────
function switchWorkDays(n) {
  const inp = el('inpWorkDays');
  if (inp) inp.value = n;
  const satToggle = el('inpIncludeSat');
  if (satToggle) satToggle.checked = n === 6;
  // Immediately save & re-render pickers so Saturday appears/disappears live
  autoSaveSettings();
  // Re-render day pickers with updated day list
  const wdays = workDayNames();
  const c = cfg();
  const prevWdays = n === 6 ? 5 : 6; // what was before this call
  const earlyPicker = el('targetDayPicker');
  if (earlyPicker) {
    const earlyDays = c.earlyLeaveDays || [];
    earlyPicker.innerHTML = wdays
      .map(
        (name, i) =>
          `<button type="button" class="plan-btn${earlyDays.includes(i + 1) ? ' selected' : ''}${n === 6 && i === 5 ? ' sat-appear' : ''}" data-tday="${i + 1}">${name}</button>`
      )
      .join('');
  }
  const latePicker = el('dayPicker');
  if (latePicker) {
    latePicker.innerHTML = wdays
      .map(
        (name, i) =>
          `<button type="button" class="plan-btn${(c.lateDays || []).includes(i) ? ' selected' : ''}${n === 6 && i === 5 ? ' sat-appear' : ''}" data-sday="${i}">${name}</button>`
      )
      .join('');
  }
  _setDaysSummary();
}

// ── SHIFT PRESET HELPERS ───────────────────────────
function deriveShiftType(startStr) {
  const d = parse(startStr);
  if (!d) return 'custom';
  const h = d.getHours();
  if (h >= 5 && h < 11) return 'morning';
  if (h >= 11 && h < 15) return 'afternoon';
  return 'evening';
}
function renderShiftPresets() {
  const c = el('shiftPresetPicker');
  if (!c) return;
  const cfg2 = cfg(),
    dh = cfg2.dailyH || 9;
  const cur = (cfg2.shiftStart || '09:00 AM').trim();
  c.innerHTML = [7, 8, 9, 10, 11, 12]
    .map(h => {
      const s = new Date();
      s.setHours(h, 0, 0, 0);
      const re = h + dh,
        e = new Date();
      e.setHours(Math.floor(re) % 24, Math.round((re % 1) * 60), 0, 0);
      const ss = short(s),
        es = short(e);
      return `<button type="button" class="plan-btn${ss === cur ? ' selected' : ''}" data-on-click="h3e4f8c7bd2" data-click-a0="${ss}" data-click-a1="${es}" style="font-size:12px;white-space:nowrap">${ss} – ${es}</button>`;
    })
    .join('');
}
function applyShiftPreset(s, e) {
  el('inpShiftStart').value = s;
  el('inpShiftEnd').value = e;
  syncShiftTimesToHours();
  renderShiftPresets();
  autoSaveSettings();
}
// ── TAB SWITCHING ──────────────────────────────────
function _updatePillIndicator() {
  var nav = document.getElementById('mobBottomNav');
  var indicator = document.getElementById('mobPillIndicator');
  if (!nav || !indicator || !nav.offsetWidth) return;
  var activeTab = nav.querySelector('.mob-tab.active');
  if (!activeTab) return;
  indicator.style.left = activeTab.offsetLeft + 'px';
  indicator.style.width = activeTab.offsetWidth + 'px';
}
const VIEW_ORDER = ['home', 'analytics', 'settings'];
function switchTab(name) {
  // The new shell folds Dashboard into Home and removes its view, so anything
  // still asking for 'analytics' (toasts, notification CTAs, a saved tab)
  // used to land on a page with no view at all: a blank screen.
  if (name === 'analytics' && !el('viewAnalytics')) {
    switchTab('home');
    renderAnalytics();
    return;
  }
  const oldIdx = VIEW_ORDER.indexOf(activeView);
  const newIdx = VIEW_ORDER.indexOf(name);
  // Leaving Settings closes any nested page, so it reopens on its tabs.
  if (activeView === 'settings' && name !== 'settings') {
    document.querySelector('#viewSettings .settings-panel')?.classList.remove('page-open');
  }
  activeView = name;
  el('railProfile')?.classList.toggle('active', name === 'settings');
  try {
    sessionStorage.setItem('wh_active_tab', name);
  } catch {}
  document.querySelectorAll('.nav-tab').forEach(t => {
    const isActive = t.dataset.view === name;
    t.classList.toggle('active', isActive);
    const icon = t.querySelector('.tab-icon');
    if (icon) icon.style.display = isActive ? 'inline-flex' : 'none';
  });
  document.querySelectorAll('.mob-tab').forEach(t => t.classList.toggle('active', t.dataset.view === name));
  _updatePillIndicator();
  document.querySelectorAll('.view').forEach(v => {
    const isActive = v.id === `view${name.charAt(0).toUpperCase() + name.slice(1)}`;
    v.classList.remove('slide-from-right', 'slide-from-left');
    v.classList.toggle('active', isActive);
    if (isActive && oldIdx !== newIdx) {
      const slideClass = newIdx > oldIdx ? 'slide-from-right' : 'slide-from-left';
      v.classList.add(slideClass);
      // .slide-from-right/left use animation-fill-mode:both, which keeps
      // `transform` applied at rest even once the .22s animation finishes
      // (translateX(0) still counts as a set transform, not none). That
      // silently creates a new containing block for every position:fixed
      // descendant of this view — any popover/dropdown opened afterward
      // (e.g. the timezone dropdown) renders relative to this view's box
      // instead of the real viewport. Strip the class once the animation
      // ends so transform reverts to none and stops intercepting them.
      v.addEventListener('animationend', function _cleanup(e) {
        if (e.target !== v) return;
        v.classList.remove(slideClass);
        v.removeEventListener('animationend', _cleanup);
      });
    }
  });
  // scrollTo(0,0) is universally supported and instant (no scroll-behavior:smooth set).
  // The options-object form with behavior:'instant' silently fails on Safari < 15.4.
  window.scrollTo(0, 0);
  if (name === 'settings') populateSettings();
  if (name === 'analytics') renderAnalytics();
  if (name === 'home') {
    if (loginDate) render();
    else renderEmptyState();
  }
}

// ── ANALYTICS ──────────────────────────────────────
function renderAnalytics() {
  renderHistory();
  renderPenalties();
}

function renderSurplusCircles() {
  const c = cfg(),
    wk = week(analyticsWeekOffset),
    tk = todayKey();
  const container = el('surplusCircles');
  // The card left with the old Dashboard. Without this, every caller after
  // it stopped short (deleting an entry never redrew the day or offered Undo).
  if (!container) return;
  let totalExtraSecs = 0;
  const CIRC = 125.66; // 2π × r=20

  // Pizza icon (Lucide) for holiday
  const pizzaSvg = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 11h.01"/><path d="M11 15h.01"/><path d="M16 16h.01"/><path d="m2 16 20 6-6-20A20 20 0 0 0 2 16"/><path d="M5.71 17.11a17.04 17.04 0 0 1 11.4-11.4"/></svg>`;

  function ringItem(dayName, pct, strokeColor, trackColor, labelHtml, extraStyle = '', tip = '') {
    const dash = CIRC * Math.max(0, Math.min(1, pct));
    const offset = CIRC - dash;
    return `<div class="sc-item"${tip ? ` data-tip="${tip}"` : ''}>
          <div style="position:relative;width:52px;height:52px${extraStyle}">
            <svg width="52" height="52" viewBox="0 0 44 44" style="position:absolute;inset:0;overflow:visible">
              <circle cx="22" cy="22" r="20" fill="none" stroke="${trackColor}" stroke-width="3"/>
              <circle cx="22" cy="22" r="20" fill="none" stroke="${strokeColor}" stroke-width="3"
                stroke-dasharray="${CIRC}" stroke-dashoffset="${offset.toFixed(2)}"
                stroke-linecap="round" transform="rotate(-90 22 22)"/>
            </svg>
            <div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center">${labelHtml}</div>
          </div>
          <div class="sc-day-label">${dayName.slice(0, 3)}</div>
        </div>`;
  }

  const items = wk.map(day => {
    const log = dayLog(day.key);
    const isToday = day.key === tk;
    const dName = day.name;

    // Live tracking
    if (isToday && loginDate) {
      const worked = Math.max(0, Math.floor((new Date() - loginDate) / 1000)) + _sessionAccSecs;
      const pct = c.dailyH > 0 ? worked / (c.dailyH * 3600) : 0;
      return ringItem(
        dName,
        pct,
        'var(--success)',
        'var(--success-border)',
        `<div class="dot-live"></div>`,
        ';animation:blink 1.6s ease-in-out infinite',
        `Live · ${dur(worked)}`
      );
    }

    // Holiday → pizza icon, no ring
    if (log?.override === 'holiday') {
      return `<div class="sc-item" data-tip="Holiday">
            <div style="width:52px;height:52px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:var(--success-bg);border:1.5px solid var(--success-border);color:var(--success)">${pizzaSvg}</div>
            <div class="sc-day-label">${dName.slice(0, 3)}</div>
          </div>`;
    }

    // Full Day Leave → flat blue-tinted circle with "Leave" label
    if (log?.override === 'leave') {
      return `<div class="sc-item" data-tip="On Leave">
            <div style="width:52px;height:52px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:var(--blue-bg);border:1.5px solid var(--blue-border);font-size:12px;font-weight:700;color:var(--blue);letter-spacing:.04em;text-align:center">Leave</div>
            <div class="sc-day-label">${dName.slice(0, 3)}</div>
          </div>`;
    }

    // Half Day → half-circle, purple
    if (log?.override === 'halfday') {
      const halfDash = CIRC / 2;
      const halfOffset = CIRC - halfDash;
      const hdWorked = log?.hoursWorked ? dur(log.hoursWorked * 3600) : 'Half day';
      return `<div class="sc-item" data-tip="Half Day · ${hdWorked}">
            <div style="position:relative;width:52px;height:52px">
              <svg width="52" height="52" viewBox="0 0 44 44" style="position:absolute;inset:0;overflow:visible">
                <circle cx="22" cy="22" r="20" fill="none" stroke="color-mix(in srgb, var(--teal) 20%, transparent)" stroke-width="3"/>
                <circle cx="22" cy="22" r="20" fill="none" stroke="var(--teal)" stroke-width="3"
                  stroke-dasharray="${CIRC}" stroke-dashoffset="${halfOffset.toFixed(2)}"
                  stroke-linecap="round" transform="rotate(-90 22 22)"/>
              </svg>
              <div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:700;color:var(--teal)">½</div>
            </div>
            <div class="sc-day-label">${dName.slice(0, 3)}</div>
          </div>`;
    }

    // Has worked hours
    if (log?.hoursWorked != null && log.hoursWorked > 0) {
      const diff = log.hoursWorked * 3600 - c.dailyH * 3600;
      const pct = Math.min(1, (log.hoursWorked * 3600) / (c.dailyH * 3600));
      if (diff > 120) {
        totalExtraSecs += diff;
        const extra = diff / 3600;
        const whole = Math.floor(extra);
        const half = extra - whole >= 0.4 && extra - whole < 0.9;
        const lbl = half ? `+${whole}.5H` : `+${whole}H`;
        return ringItem(
          dName,
          1,
          'var(--success)',
          'var(--success-border)',
          `<span style="font-size:12px;font-weight:700;color:var(--success);letter-spacing:-.2px">${lbl}</span>`,
          '',
          `${dur(log.hoursWorked * 3600)} logged · +${dur(diff)} surplus`
        );
      } else if (diff < -300) {
        return ringItem(
          dName,
          pct,
          'var(--destructive)',
          'var(--destructive-bg)',
          `<span style="font-size:12px;font-weight:700;color:var(--destructive)">!</span>`,
          '',
          `${dur(log.hoursWorked * 3600)} logged · ${dur(Math.abs(diff))} short`
        );
      } else {
        return ringItem(
          dName,
          pct,
          'var(--foreground)',
          'var(--border)',
          `<span style="font-size:12px;font-weight:700;color:var(--foreground)">✓</span>`,
          '',
          `${dur(log.hoursWorked * 3600)} logged`
        );
      }
    }

    // No data
    return `<div class="sc-item" data-tip="No entry">
          <div style="position:relative;width:52px;height:52px">
            <svg width="52" height="52" viewBox="0 0 44 44" style="position:absolute;inset:0">
              <circle cx="22" cy="22" r="20" fill="none" stroke="var(--border)" stroke-width="3"/>
            </svg>
            <div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:600;color:var(--muted-fg)">–</div>
          </div>
          <div class="sc-day-label">${dName.slice(0, 3)}</div>
        </div>`;
  });

  container.innerHTML = items.join('');

  const totalEl = el('scTotalVal');
  if (totalEl) {
    if (totalExtraSecs > 60) {
      const th = Math.floor(totalExtraSecs / 3600);
      const tm = Math.floor((totalExtraSecs % 3600) / 60);
      totalEl.textContent = tm > 0 ? `+${th}h ${tm}m` : `+${th}h`;
      totalEl.style.color = 'var(--success)';
    } else {
      totalEl.textContent = '+0h';
      totalEl.style.color = 'var(--muted-fg)';
    }
  }
}

// _penaltyData / _discardedPenalties / discardPenalty live next to the
// dismissed notifications (top of the file), so both stay in sync.

// Fly a penalty row off to the right, then clear it. Shared by the X button,
// the touch swipe and Clear All so every dismissal looks the same. Animates
// from wherever the row currently sits, so a half-finished drag continues
// from the finger's position instead of snapping back to 0 first.
// `settle` runs once the row is gone — Clear All passes a no-op because it
// persists and re-renders the whole list itself.
function _dismissPenaltyRow(row, settle) {
  if (!row || row.dataset.dismissing) return;
  row.dataset.dismissing = '1';
  const key = row.dataset.penaltyKey;
  row.classList.remove('swiping'); // re-enable the eased transition
  row.classList.add('dismissing'); // stop it swallowing further taps
  void row.offsetWidth; // lock in the current position first
  row.style.transform = 'translateX(110%)';
  row.style.opacity = '0';
  let fired = false;
  const finish = () => {
    if (fired) return;
    fired = true;
    if (settle) settle();
    else discardPenalty(key);
  };
  row.addEventListener('transitionend', finish, { once: true });
  setTimeout(finish, 420); // fallback if transitionend never lands
}

// Swipe-right-to-dismiss on touch devices (phone + tablet). Mouse users have
// the X button; this listens for touch only, so it simply never engages on
// a desktop pointer.
let _penSwipe = null;
function _initPenaltySwipe() {
  const list = el('penaltiesList');
  if (!list || list.dataset.swipeInit) return;
  list.dataset.swipeInit = '1'; // delegated once — survives list re-renders

  list.addEventListener(
    'touchstart',
    e => {
      const row = e.target.closest('.penalty-row');
      if (!row || row.dataset.dismissing || e.touches.length !== 1) return;
      const t = e.touches[0];
      _penSwipe = { row, x0: t.clientX, y0: t.clientY, dx: 0, axis: null };
    },
    { passive: true }
  );

  list.addEventListener(
    'touchmove',
    e => {
      if (!_penSwipe) return;
      const t = e.touches[0];
      const dx = t.clientX - _penSwipe.x0,
        dy = t.clientY - _penSwipe.y0;
      // Decide once whether this gesture is a horizontal swipe or a vertical
      // scroll, then stick with it — otherwise the row jitters mid-scroll.
      if (!_penSwipe.axis) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        if (Math.abs(dy) >= Math.abs(dx)) {
          _penSwipe = null;
          return;
        } // let the page scroll
        _penSwipe.axis = 'x';
        _penSwipe.row.classList.add('swiping');
      }
      _penSwipe.dx = Math.max(0, dx); // right-only, like a notification shade
      const w = _penSwipe.row.offsetWidth || 320;
      _penSwipe.row.style.transform = `translateX(${_penSwipe.dx}px)`;
      _penSwipe.row.style.opacity = String(Math.max(0.15, 1 - _penSwipe.dx / w));
      e.preventDefault(); // we own this gesture now
    },
    { passive: false }
  );

  const endSwipe = () => {
    if (!_penSwipe) return;
    const { row, dx, axis } = _penSwipe;
    _penSwipe = null;
    if (axis !== 'x') return;
    const w = row.offsetWidth || 320;
    if (dx > Math.min(120, w * 0.3)) {
      _dismissPenaltyRow(row);
    } else {
      row.classList.remove('swiping'); // spring back under the eased transition
      row.style.transform = '';
      row.style.opacity = '';
    }
  };
  list.addEventListener('touchend', endSwipe);
  list.addEventListener('touchcancel', endSwipe);
}

// Re-renders the card, then the notifications whenever the card's list
// changed (they show the same penalties).
function renderPenalties() {
  const sig = () =>
    _penaltyData
      .filter(p => !_discardedPenalties.has(p.key))
      .map(p => p.key)
      .join();
  const before = sig();
  _renderPenaltyCard();
  renderStats();
  if (sig() !== before && typeof renderNotifs === 'function') renderNotifs();
}
// ── ACTION CENTER (#39, approved 2026-11-14; replaces "Your Penalties") ──
// Rows are always single days: short days in daily mode, and in weekly mode
// the short days of a finished week that came up short. Two tabs: This Week
// and This Month (the salary cycle). "Read" replaces the old dismiss (kept in
// the same wh_discarded_penalties set, so the notification follows it);
// "Clear all" hides rows for good (wh_cleared_penalties). Adapted from uiarc
// empty-state, dropdown-menu, segmented-control and toast (Undo).
let _acTab = 'week',
  _acShowRead = false,
  _acConfirm = false,
  _acLoaded = false;
let _acCleared = new Set();
// Marked as read while you're here: the row stays where it is, muted and
// labelled Read, instead of leaving the list (user, 2026-11-15).
const _acKeepRead = new Set();
try {
  _acCleared = new Set(JSON.parse(localStorage.getItem('wh_cleared_penalties') || '[]'));
  const t = localStorage.getItem('wh_ac_tab');
  if (t === 'week' || t === 'month') _acTab = t;
  _acShowRead = localStorage.getItem('wh_ac_show_read') === '1';
} catch (e) {}
const _acSave = () => {
  try {
    localStorage.setItem('wh_cleared_penalties', JSON.stringify([..._acCleared]));
    localStorage.setItem('wh_ac_tab', _acTab);
    localStorage.setItem('wh_ac_show_read', _acShowRead ? '1' : '0');
  } catch (e) {}
};
// "1h 35m", "2h", "45m".
function _acDur(secs) {
  const m = Math.round(secs / 60),
    h = Math.floor(m / 60),
    r = m % 60;
  return h ? `${h}h${r ? ' ' + r + 'm' : ''}` : `${r}m`;
}
// Short days among `dates` (work days, oldest first). logOf(key) → day log.
// weekTarget(days) → that week's target in seconds (weekly mode only).
function _acShortDays(dates, logOf, c, tk, weekTarget) {
  const daily = c.dailyH * 3600,
    out = [];
  const dayRow = (d, key, log) => {
    if (!log || log.hoursWorked == null || log.override === 'leave' || log.override === 'holiday') return null;
    const half = log.override === 'halfday',
      tgt = half ? daily / 2 : daily,
      worked = Math.round(log.hoursWorked * 3600);
    return tgt - worked > 300 ? { key, date: d, deficit: tgt - worked, worked, tgt, half, log, type: 'daily' } : null;
  };
  if (!c.weeklyOn) {
    for (const d of dates) {
      const key = dateKey(d);
      if (key >= tk) continue;
      const r = dayRow(d, key, logOf(key));
      if (r) out.push(r);
    }
    return out;
  }
  // Weekly: only finished weeks that came up short list their short days.
  const n = c.workDays === 6 ? 6 : 5,
    seen = new Map();
  for (const d of dates) {
    const mon = new Date(d);
    mon.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    mon.setHours(0, 0, 0, 0);
    const mk = dateKey(mon);
    if (!seen.has(mk)) {
      const days = Array.from({ length: n }, (_, i) => {
        const x = new Date(mon);
        x.setDate(mon.getDate() + i);
        return { key: dateKey(x), date: x };
      });
      const done = days[n - 1].key < tk;
      const total = days.reduce((a, x) => a + Math.round((logOf(x.key)?.hoursWorked || 0) * 3600), 0);
      seen.set(mk, done && weekTarget(days) - total > 300);
    }
    if (!seen.get(mk)) continue;
    const key = dateKey(d);
    if (key >= tk) continue;
    const r = dayRow(d, key, logOf(key));
    if (r) out.push(r);
  }
  return out;
}
// The two tabs' rows, oldest first: { week, month, all }.
function _acCollect() {
  const c = cfg(),
    tk = todayKey(),
    now = nowTz();
  const wkDates = week(0).map(d => d.date);
  const p = _statsPeriod('cycle', now, _salaryCycleStart(c), _salaryCycleEnd(c), _salaryCycleLen(c)),
    mDates = [];
  for (const d = new Date(p.from); d <= p.to; d.setDate(d.getDate() + 1)) {
    const k = dateKey(d);
    if (k >= tk) break;
    if (!isWeekendKey(k)) mDates.push(new Date(d));
  }
  const wt = days => adjustedWeeklyTarget(days);
  const samples = _samplePenalties()
    .filter(s => s.type === 'daily')
    .map(s => ({
      ...s,
      worked: Math.round((s.log.hoursWorked || 0) * 3600),
      tgt: s.log.override === 'halfday' ? c.dailyH * 1800 : c.dailyH * 3600,
      half: s.log.override === 'halfday'
    }));
  const keep = r => !_acCleared.has(r.key);
  const wkRows = _acShortDays(wkDates, dayLog, c, tk, wt).concat(samples).filter(keep);
  const moRows = _acShortDays(mDates, dayLog, c, tk, wt).concat(samples).filter(keep);
  const all = new Map();
  [...moRows, ...wkRows].forEach(r => all.set(r.key, r));
  const byDate = (a, b) => a.date - b.date;
  return {
    week: wkRows.sort(byDate),
    month: moRows.sort(byDate),
    all: [...all.values()].sort(byDate),
    cycle: p,
    wkDates
  };
}
const _AC_SVG = d =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const _AC_I = {
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  mail: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  read: '<path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/>',
  unread: '<circle cx="12" cy="12" r="4"/>',
  trash:
    '<path d="M3 6h18"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/>'
};
// A row (#66 D · Chips): the date as the title, then only what needs resolving:
// the amber gap and, when it isn't a Full Day, the day type. Worked / target lives in
// the Update Entry panel the row opens.
function _acRowHtml(r, read) {
  const d = r.date,
    wd = FULL_DAYS_EN[d.getDay()];
  const chips =
    `<span class="ac-chip w">${_acDur(r.deficit)} short</span>` +
    (r.half ? '<span class="ac-chip half">Half Day</span>' : '') +
    (r.sample ? '<span class="ac-chip">Sample</span>' : '') +
    (read ? '<span class="ac-chip">Read</span>' : '');
  return `<div class="penalty-row ac-row${read ? ' read' : ''}" data-penalty-key="${r.key}" tabindex="0" role="button" aria-label="Raise a dispute for ${wd}, ${MONTHS[d.getMonth()]} ${d.getDate()}: ${_acDur(r.deficit)} short">
          <div class="wk-tile ac-tile"><span class="wk-tile-n">${wd.slice(0, 3)}</span><span class="wk-tile-d">${d.getDate()}</span></div>
          <div class="ac-txt"><div class="ac-day">${wd}, ${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}</div><div class="ac-chips">${chips}</div></div>
          <svg class="ac-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
        </div>`;
}

// Rows with a month label each time the list crosses into a new month.
function _acListHtml(rows, read) {
  const months = new Set(rows.map(r => r.date.getMonth()));
  let last = -1,
    html = '';
  for (const r of rows) {
    if (months.size > 1 && r.date.getMonth() !== last) {
      last = r.date.getMonth();
      html += `<div class="ac-mo">${MONTHS[last]}</div>`;
    }
    html += _acRowHtml(r, read || _discardedPenalties.has(r.key));
  }
  return html;
}
function _renderPenaltyCard() {
  const card = el('acCard'),
    list = el('penaltiesList');
  if (!card || !list) return;
  _initPenaltySwipe();
  const data = _acCollect();
  _penaltyData = data.all;
  const rowsOf = t => data[t];
  const unread = t => rowsOf(t).filter(r => !_discardedPenalties.has(r.key));
  const rows = rowsOf(_acTab),
    un = unread(_acTab),
    rd = rows.filter(r => _discardedPenalties.has(r.key));
  const first = data.wkDates[0],
    lastD = data.wkDates[data.wkDates.length - 1];
  const cap =
    _acTab === 'week'
      ? `${MONTHS[first.getMonth()].slice(0, 3)} ${first.getDate()} – ${first.getMonth() === lastD.getMonth() ? lastD.getDate() : MONTHS[lastD.getMonth()].slice(0, 3) + ' ' + lastD.getDate()}`
      : `Salary cycle · ${data.cycle.sub}`;
  const top = el('acTop');
  top.innerHTML = `<div class="ac-head"><span class="ac-title">Action Center</span>
          <div class="ac-acts">
            <div class="ac-more-wrap"><button type="button" class="ac-more" id="acMore" aria-haspopup="menu" aria-expanded="false" aria-label="More">${_AC_SVG(_AC_I.more)}</button>
              <div class="ac-menu" id="acMoreMenu" role="menu" aria-label="Action Center options">
                <button type="button" class="ac-mi" role="menuitem" id="acMarkAll" data-ac="markall"${un.length ? '' : ' disabled'}><span>Mark All as Read</span>${_AC_SVG(_AC_I.read)}</button>
                <button type="button" class="ac-mi" role="menuitemcheckbox" aria-checked="${_acShowRead}" data-ac="showread"><span>Show Read Items</span>${_AC_SVG(_AC_I.check)}</button>
                <div class="ac-sep" role="separator"></div>
                <button type="button" class="ac-mi danger" role="menuitem" data-ac="clear"${rows.length ? '' : ' disabled'}><span>Clear all penalties</span>${_AC_SVG(_AC_I.trash)}</button>
              </div></div></div></div>
        <div class="ac-seg" role="tablist" aria-label="Period"><span class="ac-gl" aria-hidden="true"></span>
          ${['week', 'month'].map(t => `<button type="button" role="tab" aria-selected="${t === _acTab}" data-t="${t}">${t === 'week' ? 'This Week' : 'This Month'}</button>`).join('')}</div>
        <p class="ac-cap">${cap}</p>`;
  // Body: inline confirm › empty › all caught up › rows (+ read ones when on).
  if (_acConfirm && rows.length) {
    list.innerHTML = `<div class="ac-confirm" role="alertdialog" aria-labelledby="acCfT"><p class="ac-cf-t" id="acCfT">Clear all ${rows.length} ${rows.length === 1 ? 'penalty' : 'penalties'}?</p>
          <p class="ac-cf-d">They leave the Action Center for good, read or not. Your hours stay as they are.</p>
          <div class="ac-cf-a"><button type="button" class="btn-secondary" data-ac="cf-no">Cancel</button><button type="button" class="btn-danger-2 sm" data-ac="cf-yes">Clear All</button></div></div>`;
  } else if (!rows.length) {
    list.innerHTML = `<div class="ac-empty"><div class="ac-tray" aria-hidden="true">
            <svg viewBox="0 0 64 56" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 34 14 12a4 4 0 0 1 3.8-2.8h28.4A4 4 0 0 1 50 12l8 22v12a4 4 0 0 1-4 4H10a4 4 0 0 1-4-4Z"/><path d="M6 34h14l3 6h18l3-6h14"/></svg>
            <span class="ac-tray-tile"><b>${FULL_DAYS_EN[nowTz().getDay()].slice(0, 3)}</b><i>${nowTz().getDate()}</i></span></div>
          <h3>Yay, nothing to resolve</h3><p>Your hours add up and there's no email to send. Anything that needs fixing lands here.</p></div>`;
  } else {
    // Unread rows, plus the ones read during this visit (still in place).
    const shown = _acShowRead ? rows : un;
    list.innerHTML = shown.length
      ? _acListHtml(shown, false)
      : `<div class="ac-caught"><span class="ac-caught-i">${_AC_SVG(_AC_I.check)}</span><div><b>All caught up</b><span>Turn on Show Read Items in the ⋯ menu to see read ones.</span></div></div>`;
  }
  _acLoaded = true;
  _acBind(card, rows, un);
}
function _acBind(card, rows, un) {
  const seg = card.querySelector('.ac-seg'),
    gl = seg.querySelector('.ac-gl');
  const glide = () => {
    const b = seg.querySelector('[aria-selected="true"]');
    if (b) {
      gl.style.width = b.offsetWidth + 'px';
      gl.style.transform = `translateX(${b.offsetLeft}px)`;
    }
  };
  if (card._acGl) {
    gl.style.transition = 'none';
    gl.style.width = card._acGl.w;
    gl.style.transform = card._acGl.t;
    gl.offsetWidth;
    gl.style.transition = '';
  }
  requestAnimationFrame(() => {
    glide();
    card._acGl = { w: gl.style.width, t: gl.style.transform };
  });
  seg.querySelectorAll('[data-t]').forEach(b =>
    b.addEventListener('click', () => {
      if (b.dataset.t === _acTab) return;
      _acTab = b.dataset.t;
      _acConfirm = false;
      _acSave();
      _renderPenaltyCard();
    })
  );
  // ⋯ menu
  const more = el('acMore'),
    menu = el('acMoreMenu');
  const setMenu = open => {
    menu.classList.toggle('open', open);
    more.setAttribute('aria-expanded', String(open));
    if (open) menu.querySelector('.ac-mi:not([disabled])')?.focus();
  };
  more.addEventListener('click', e => {
    e.stopPropagation();
    setMenu(!menu.classList.contains('open'));
  });
  menu.addEventListener('keydown', e => {
    const items = [...menu.querySelectorAll('.ac-mi:not([disabled])')],
      i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
    }
    if (e.key === 'Escape') {
      setMenu(false);
      more.focus();
    }
  });
  menu.querySelector('[data-ac="showread"]').addEventListener('click', () => {
    _acShowRead = !_acShowRead;
    _acSave();
    _renderPenaltyCard();
  });
  menu.querySelector('[data-ac="clear"]').addEventListener('click', () => {
    _acConfirm = true;
    _renderPenaltyCard();
    el('penaltiesList').querySelector('[data-ac="cf-no"]')?.focus();
  });
  el('acMarkAll').addEventListener('click', () => {
    setMenu(false);
    _acMarkAllRead(un);
  });
  const list = el('penaltiesList');
  list.querySelector('[data-ac="cf-no"]')?.addEventListener('click', () => {
    _acConfirm = false;
    _renderPenaltyCard();
  });
  list.querySelector('[data-ac="cf-yes"]')?.addEventListener('click', () => {
    rows.forEach(r => _acCleared.add(r.key));
    _acConfirm = false;
    _acSave();
    renderPenalties();
    renderNotifs();
  });
  if (!card._acDoc) {
    card._acDoc = true;
    document.addEventListener('click', e => {
      if (!e.target.closest('.ac-more-wrap')) {
        el('acMoreMenu')?.classList.remove('open');
        el('acMore')?.setAttribute('aria-expanded', 'false');
      }
    });
    // A row opens that day's Update Entry panel on the Raise Dispute tab (user, 2026-11-19).
    list.addEventListener('click', e => {
      const row = e.target.closest('.ac-row');
      if (row && !row.dataset.dismissing) _acOpenDispute(row.dataset.penaltyKey);
    });
    list.addEventListener('keydown', e => {
      const row = e.target.closest('.ac-row');
      if (row && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        _acOpenDispute(row.dataset.penaltyKey);
      }
    });
  }
}
// The right panel (Update Entry) for a penalty's day, on Raise Dispute.
// Sample penalties carry their own date instead of a day key.
function _acOpenDispute(key) {
  const p = _penaltyData.find(x => x.key === key);
  const day = p?.date ? dateKey(p.date) : key;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day || '')) return;
  openDayEditModal(day);
  _deTab('dispute');
}
// Mark all as read: the rows stay in place, muted and labelled Read; a toast offers Undo.
function _acMarkAllRead(un) {
  if (!un.length) return;
  un.forEach(r => _discardedPenalties.add(r.key));
  un.forEach(r => _acKeepRead.add(r.key));
  _savePenDiscards();
  renderNotifs();
  renderPenalties();
  showToast(`Marked ${un.length} as read`, 'none', '', {
    label: 'Undo',
    onClick: () => {
      un.forEach(r => _discardedPenalties.delete(r.key));
      _savePenDiscards();
      renderPenalties();
      renderNotifs();
    }
  });
}

// Developer Mode: two short days and one short week for trying Email Draft.
// In memory only, never saved or synced; cleared when Developer Mode is off.
function _samplePenalties() {
  if (!_devSamplePenalties) return [];
  const c = cfg(),
    day = c.dailyH * 3600;
  const ago = n => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - n);
    return d;
  };
  const at = (h, m) => {
    const d = new Date();
    d.setHours(h, m, 0, 0);
    return d;
  };
  const log = (start, end, secs, override) => ({
    loginTime: `${start.getHours()}:${start.getMinutes()}:0`,
    loginDisplay: short(start),
    checkoutTime: `${p2(end.getHours())}:${p2(end.getMinutes())}:00`,
    checkoutDisplay: short(end),
    hoursWorked: secs / 3600,
    override: override || null
  });
  const d1 = day - 95 * 60,
    d2 = day / 2 - 50 * 60;
  const mon = ago(7);
  mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7));
  const wkDays = [0, 1, 2, 3, 4].map(i => {
    const d = new Date(mon);
    d.setDate(mon.getDate() + i);
    return d;
  });
  const perDay = [day, day - 80 * 60, day, day - 4 * 3600, day];
  const dayLogs = Object.fromEntries(wkDays.map((d, i) => [dateKey(d), { hoursWorked: perDay[i] / 3600 }]));
  const total = perDay.reduce((a, b) => a + b, 0);
  const fri = wkDays[4];
  return [
    {
      key: 'sample-d1',
      sample: true,
      type: 'daily',
      date: ago(1),
      deficit: 95 * 60,
      log: log(at(10, 12), at(17, 5), d1)
    },
    {
      key: 'sample-d2',
      sample: true,
      type: 'daily',
      date: ago(2),
      deficit: 50 * 60,
      log: log(at(9, 40), at(13, 20), d2, 'halfday')
    },
    {
      key: 'sample-w1',
      sample: true,
      type: 'weekly',
      date: mon,
      deficit: Math.max(c.weeklyH * 3600 - total, 320 * 60),
      totalSecs: total,
      rangeStr: `${MONTHS[mon.getMonth()]} ${mon.getDate()}–${fri.getDate()}`,
      log: {},
      wkDays,
      dayLogs
    }
  ];
}

// ── EMAIL DRAFT ────────────────────────────────────
// Three hand-written formats per shortfall type. {name} tokens are filled
// from the day's data and the inputs; a line whose token has no value is
// left out (no reason typed, no reason line). No generated text.

const EMAIL_TPL = {};
// Raise Dispute (Update Entry › Raise Dispute): ask HR to correct a day the
// attendance system got wrong, with 5pm's own timings for it.
EMAIL_TPL.dispute = {
  concise: {
    subject: 'Attendance correction for {date}',
    body: `{hi}

Please correct my attendance for {date}.
Reason: {reason}
Start: {start}
End: {end}

Thanks,
{name}`
  },
  detailed: {
    subject: 'Request to correct my attendance for {date}',
    body: `{hi}

My attendance record for {date} doesn't match the hours I worked.
Reason: {reason}

My actual timings were:

Start: {start}
End: {end}
Worked: {worked}

Could you please update the record in the system?

Thanks,
{name}
{position}`
  },
  formal: {
    subject: 'Attendance record correction request: {date}',
    body: `{dear}

I am writing to request a correction to my attendance record for {date}.
Reason: {reason}

My actual timings were {start} to {end}, a total of {worked}.

I would be grateful if you could update the record accordingly. Please let me know if you need anything else from me.

Kind regards,
{name}
{position}`
  }
};
// Report a Bug (Settings › About): the user's description plus what's
// needed to reproduce it. One format; the Writing Tone menu is hidden.
EMAIL_TPL.bug = {
  concise: {
    subject: '5pm bug report (v{version}, {platform})',
    body: `Hi Roshan,

{description}

{details}`
  }
};
const BUG_REPORT_TO = 'roshanmohapatra.2001@gmail.com';
const BUG_MIN_CHARS = 30; // a bug report's description must be at least this long

// Why the attendance system has the day wrong, as it reads after "Reason:".
const DISPUTE_REASONS = {
  missed: 'Missed punch out',
  glitch: "Technical glitch, the machine didn't record my timings",
  notupdated: "My timings weren't updated in the system"
};

function _fillTpl(tpl, v) {
  return tpl
    .split('\n')
    .filter(line => !(line.match(/\{\w+\}/g) || []).some(t => !v[t.slice(1, -1)]))
    .map(line => line.replace(/\{(\w+)\}/g, (_, k) => v[k]))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

let _emailP = null,
  _emailDateStr = '';

// Who each kind of email goes to, and where its recipients are saved.
// Shortfalls go to a manager, disputes to HR (saved separately, since it's
// usually someone else), bug reports to the developer.
const EMAIL_RECIPIENTS = {
  dispute: { to: 'emailHrTo', cc: 'emailHrCc', name: 'emailHrName', nameLabel: "HR contact's name" }
};

// Details for a bug report: what's needed to find and reproduce a bug
// without asking. No name, emails or past days. Slow lookups (exact OS and
// browser versions, push, sign-in) are fetched when the sheet opens.
let _diagAsync = {};
let _diagStepsAtOpen = null;
async function _diagRefresh() {
  const a = {};
  try {
    a.ua = await navigator.userAgentData?.getHighEntropyValues([
      'platformVersion',
      'fullVersionList',
      'bitness',
      'model'
    ]);
  } catch {}
  try {
    a.push = _swReg ? !!(await _swReg.pushManager.getSubscription()) : null;
  } catch {}
  try {
    const {
      data: { session }
    } = await window._sbClient.auth.getSession();
    a.signedIn = !!session;
    a.provider = session?.user?.app_metadata?.provider || '';
  } catch {}
  if (window.__TAURI__)
    try {
      a.autostart = await window.__TAURI__.core.invoke('autostart_enabled');
    } catch {}
  _diagAsync = a;
}

const _gmt = mins => {
  const m = Math.abs(mins || 0);
  return `GMT${mins < 0 ? '-' : '+'}${Math.floor(m / 60)}${m % 60 ? ':' + p2(m % 60) : ''}`;
};
const _TZ_ALIAS = {
  'Asia/Calcutta': 'Asia/Kolkata',
  'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Asia/Katmandu': 'Asia/Kathmandu',
  'Asia/Rangoon': 'Asia/Yangon',
  'Europe/Kiev': 'Europe/Kyiv'
};

// ["Windows 11 (64-bit)", "Chrome 156.0.7690.50"]: exact where the browser
// tells us, otherwise read from the user agent.
function _diagSystem() {
  const ua = navigator.userAgent || '',
    h = _diagAsync.ua || {},
    pv = h.platformVersion || '';
  const [browser, osName] = _devicePlatform().split(' on ');
  let os = osName;
  if (os === 'Windows') os = pv ? (parseInt(pv) >= 13 ? 'Windows 11' : 'Windows 10') : 'Windows 10 or 11';
  else if (os === 'macOS') os += ' ' + (pv || (ua.match(/Mac OS X ([\d_.]+)/)?.[1] || '').replace(/_/g, '.'));
  else if (os === 'Android')
    os += ' ' + (pv || ua.match(/Android ([\d.]+)/)?.[1] || '') + (h.model ? ', ' + h.model : '');
  else if (os === 'iOS') os += ' ' + (ua.match(/OS ([\d_]+) like/)?.[1] || '').replace(/_/g, '.');
  if (h.bitness) os += ` (${h.bitness}-bit)`;
  const brand = { Chrome: 'Google Chrome', Edge: 'Microsoft Edge', Opera: 'Opera' }[browser];
  const re =
    { Edge: /Edg\/([\d.]+)/, Opera: /OPR\/([\d.]+)/, Firefox: /Firefox\/([\d.]+)/, Safari: /Version\/([\d.]+)/ }[
      browser
    ] || /Chrome\/([\d.]+)/;
  const ver = (h.fullVersionList || []).find(b => b.brand === brand)?.version || ua.match(re)?.[1] || '';
  return [os.trim(), `${browser} ${ver}`.trim()];
}

// Diagnostics: short labelled lines in groups, like Apple's system reports.
function _diagLines() {
  const c = cfg(),
    A = _diagAsync,
    now = new Date(),
    D = window.__diag || { errors: [], steps: [] };
  const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const days = list =>
    (list || [])
      .map(d => FULL_DAYS_EN[d]?.slice(0, 3))
      .filter(Boolean)
      .join(', ') || 'None';
  const onOff = v => (v ? 'On' : 'Off');
  const cap = s => String(s || '').replace(/\b\w/g, m => m.toUpperCase());
  const sysTz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  const [os, browser] = _diagSystem();
  const tk = todayKey(),
    log = dayLog(tk) || {};
  const type =
    { halfday: 'Half Day', holiday: 'Holiday', leave: 'Leave' }[log.override] ||
    (isWeekendKey(tk) ? 'Weekend' : 'Full Day');
  const target = log.todayTargetH ?? (log.override === 'halfday' ? c.dailyH / 2 : c.dailyH);
  const onBreak = c.breakTime !== false && !loginDate && _sessionAccSecs > 0;
  const alerts = [c.notifTarget && 'Target', c.notifKickstart && 'Kickstart', c.notifOvertime && 'Overtime']
    .filter(Boolean)
    .join(', ');
  const saved = Store.getLastSaved();
  const devOn = !!el('notifTestCard') && el('notifTestCard').style.display !== 'none';
  // The steps before Report a Bug was opened; the sheet's own taps are left out.
  const steps = D.steps.slice(0, _diagStepsAtOpen ?? D.steps.length).slice(-8);
  const groups = [
    [
      `App: 5pm ${APP_VERSION}, ${window.__TAURI__ ? 'Windows App' : installed ? 'Web App' : 'Website'}`,
      window.__TAURI__ && A.autostart != null && `Open at Login: ${onOff(A.autostart)}`,
      `OS: ${os}`,
      `Browser: ${browser}`,
      `Device: ${cap({ mobile: 'phone' }[_deviceKind(navigator.userAgent)] || _deviceKind(navigator.userAgent))}, ${matchMedia('(pointer: coarse)').matches ? 'Touch' : 'Mouse'}`,
      `Display: ${screen.width} × ${screen.height} at ${Math.round(devicePixelRatio * 100)}%, Window ${innerWidth} × ${innerHeight}`,
      `Appearance: ${document.documentElement.classList.contains('dark') ? 'Dark' : 'Light'}`,
      `Language: ${navigator.language || 'Unknown'}`
    ],
    [
      `Date: ${now.toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })} ${_gmt(-now.getTimezoneOffset())}`,
      `UTC: ${now.toISOString().slice(0, 19).replace('T', ' ')}`,
      `Time Zone: ${_TZ_ALIAS[sysTz] || sysTz || 'Unknown'}`,
      `App Time Zone: ${_TZ_ALIAS[c.tzName] || c.tzName || 'Not Set'}, ${_gmt(c.tzOffset)}`
    ],
    [
      `Today: ${type}, ${durWorked((log.hoursWorked || 0) * 3600)} of ${durWorked(target * 3600)}`,
      log.loginTime && `Started: ${_loginDisplayFromLog(log)}`,
      log.checkoutTime && `Ended: ${_checkoutDisplayFromLog(log)}`,
      `Timer: ${loginDate ? 'Running since ' + short(loginDate) : onBreak ? 'On Break' : 'Stopped'}`,
      _sessionAccSecs > 0 && `Earlier Sessions: ${durWorked(_sessionAccSecs)}`,
      autoStopped && 'Auto-Stopped: Yes'
    ],
    [
      `Daily Target: ${durWorked(c.dailyH * 3600)}`,
      `Weekly Target: ${c.weeklyOn !== false ? durWorked(c.weeklyH * 3600) : 'Off'}`,
      `Work Week: ${c.workDays} Days`,
      `Shift: ${cap(c.shiftType)}${c.shiftStart ? ', ' + c.shiftStart + (c.shiftEnd ? ' to ' + c.shiftEnd : '') : ''}`,
      `Clock: ${c.use24h ? '24' : '12'}-Hour`,
      `Breaks: ${onOff(c.breakTime !== false)}`,
      `Smart Timings: ${onOff(c.recommendTimings !== false)}`,
      `Auto-Stop: After ${durWorked(c.autoStopBuf * 3600)}`,
      `Short Days: ${days(c.earlyLeaveDays || (c.targetDay != null ? [c.targetDay] : []))}`,
      `Long Days: ${days(c.lateDays)}`
    ],
    [
      `Notifications: ${c.notifOn ? 'On' + (alerts ? ` (${alerts})` : '') : 'Off'}`,
      `Permission: ${'Notification' in window ? cap(Notification.permission) : 'Unsupported'}`,
      `Push: ${A.push == null ? 'Unknown' : onOff(A.push)}`,
      `Service Worker: ${navigator.serviceWorker?.controller ? 'Active' : 'Inactive'}`
    ],
    [
      `Account: ${A.signedIn == null ? 'Unknown' : A.signedIn ? 'Signed In' + (A.provider ? ` (${cap(A.provider)})` : '') : 'Signed Out'}`,
      `Network: ${navigator.onLine ? 'Online' : 'Offline'}`,
      `Last Sync: ${_syncLast ? cap(_syncLast.state) + ', ' + timeAgo(new Date(_syncLast.at)) : 'None This Session'}`,
      saved && `Last Saved: ${timeAgo(saved)}`
    ],
    [
      `Developer Mode: ${onOff(devOn)}`,
      _devDateOverride && `Test Date: ${_devDateOverride}`,
      _devSamplePenalties && 'Sample Penalties: On'
    ],
    ['Errors', ...(D.errors.length ? D.errors : ['None'])],
    ['Steps', ...(steps.length ? steps : ['None'])],
    [`User Agent: ${navigator.userAgent}`]
  ];
  return 'Diagnostics\n\n' + groups.map(g => g.filter(Boolean).join('\n')).join('\n\n');
}

function _bugDevice() {
  return { version: APP_VERSION, platform: _devicePlatform(), details: _diagLines() };
}

function _emailVars() {
  const c = cfg(),
    p = _emailP;
  if (p.type === 'bug') return { ..._bugDevice(), description: el('emailBugDesc').value.trim() };
  const manager = el('emailManager').value.trim();
  const worked = (p.log?.hoursWorked || 0) * 3600;
  return {
    hi: manager ? `Hi ${manager},` : 'Hi,',
    dear: manager ? `Dear ${manager},` : 'Hello,',
    date: _emailDateStr,
    start: p.log?.loginTime ? _logHms(p.log, 'start') : '',
    end: p.log?.checkoutDisplay || p.log?.checkoutTime ? _logHms(p.log, 'end') : '',
    worked: worked ? durWorked(worked) : '',
    reason: el('emailBugDesc').value.trim().replace(/\.$/, ''),
    name: (c.name || '').trim(),
    position: (c.position || '').trim()
  };
}

// Re-render the preview and the mail link from the current format and inputs.
function _emailUpdate() {
  if (!_emailP) return;
  const fmt = cfg().emailFormat || 'concise';
  const tpl = EMAIL_TPL[_emailP.type][fmt] || EMAIL_TPL[_emailP.type].concise;
  const v = _emailVars();
  const subject = _fillTpl(tpl.subject, v),
    body = _fillTpl(tpl.body, v);
  const list = id =>
    el(id)
      .value.split(/[,;\s]+/)
      .filter(Boolean);
  const bug = _emailP.type === 'bug';
  const to = bug ? [BUG_REPORT_TO] : list('emailTo'),
    cc = bug ? [] : list('emailCc');
  // A bug report needs a description of BUG_MIN_CHARS or more, a dispute
  // any reason, before it can go.
  const textLen = el('emailBugDesc').value.trim().length;
  const tooShort = bug ? textLen < BUG_MIN_CHARS : _emailP.type === 'dispute' && !textLen;
  el('emailSendBtn').setAttribute('aria-disabled', String(tooShort));
  el('emailBugCount').hidden = !bug || textLen >= BUG_MIN_CHARS;
  el('emailBugCount').textContent = `${textLen} / ${BUG_MIN_CHARS} characters minimum`;
  el('emailTone').value = fmt;
  window.MenuSelect?.sync(el('emailTone'));
  el('emailPvMeta').textContent = `To: ${to.join(', ') || 'Not set'}` + (cc.length ? `  ·  CC: ${cc.join(', ')}` : '');
  el('emailPvSubject').textContent = subject;
  el('emailPvBody').textContent = body;
  const enc = encodeURIComponent,
    btn = el('emailSendBtn');
  // Desktop: Gmail's compose window in a new tab. A mailto: link depends on
  // the computer having an email app set, and many Windows PCs hand it to
  // the browser with nothing set up, so the button did nothing. Phones keep
  // mailto:, which opens the mail app.
  const desktop = matchMedia('(hover: hover) and (pointer: fine)').matches;
  if (desktop) {
    btn.href =
      'https://mail.google.com/mail/?view=cm&fs=1' +
      (to.length ? `&to=${to.map(enc).join(',')}` : '') +
      (cc.length ? `&cc=${cc.map(enc).join(',')}` : '') +
      `&su=${enc(subject)}&body=${enc(body)}`;
    btn.target = '_blank';
    btn.rel = 'noopener';
  } else {
    const q = [`subject=${enc(subject)}`, `body=${enc(body.replace(/\n/g, '\r\n'))}`];
    if (cc.length) q.unshift(`cc=${cc.map(enc).join(',')}`);
    btn.href = `mailto:${to.map(enc).join(',')}?${q.join('&')}`;
    btn.removeAttribute('target');
    btn.removeAttribute('rel');
  }
  el('emailSendLabel').textContent = desktop ? 'Open Gmail' : 'Open Mail';
  el('emailToneInfo').dataset.tipDesc = desktop
    ? 'Opens Gmail in a new tab with this email filled in. You can still edit it before sending.'
    : 'Opens your mail app with this email filled in. You can still edit it before sending.';
}

// Changing tone: a skeleton for a second, then the new email. The preview's
// height glides between each step (a CSS transition on a measured height),
// so the sheet grows or shrinks smoothly. The mail link is updated at once.
let _emailSwapTimer = 0;
function _emailPreviewBox() {
  return document.querySelector('#emailPreviewPane .email-preview');
}
function _emailGlide(change) {
  const box = _emailPreviewBox(),
    from = box.offsetHeight;
  change();
  box.style.height = '';
  const to = box.offsetHeight;
  box.style.height = from + 'px';
  void box.offsetHeight; // start from the old height
  box.style.height = to + 'px';
}
function _emailToneSwap() {
  clearTimeout(_emailSwapTimer);
  _emailGlide(() => {
    _emailUpdate();
    _emailPreviewBox().classList.add('loading');
  });
  _emailSwapTimer = setTimeout(() => {
    _emailGlide(() => _emailPreviewBox().classList.remove('loading'));
    // Then back to its natural height (a timer, not transitionend, which
    // never fires when Reduce Motion turns the transition off).
    _emailSwapTimer = setTimeout(() => {
      _emailPreviewBox().style.height = '';
    }, 400);
  }, 1000);
}
function _emailSwapReset() {
  clearTimeout(_emailSwapTimer);
  const box = _emailPreviewBox();
  box.classList.remove('loading');
  box.style.height = '';
}

// p: a penalty (daily/weekly), { type: 'dispute', date, log, reasonText }
// or { type: 'bug' }. The same sheet, titled and fitted to each. A dispute
// shows as the next page of the Update Entry modal instead of its own sheet.
function _openEmailFor(p) {
  _emailP = p;
  const bug = p.type === 'bug';
  if (p.date) _emailDateStr = `${FULL_DAYS_EN[p.date.getDay()]}, ${MONTHS[p.date.getMonth()]} ${p.date.getDate()}`;
  // By id: during a dispute this title lives in the Update Entry modal, not the sheet.
  el('emailModalTitle').textContent = bug ? 'Report a Bug' : p.type === 'dispute' ? 'Raise Dispute' : 'Email Draft';
  el('emailModalDate').textContent = bug ? 'Goes to the developer, with your device details' : _emailDateStr;
  // The text box: a bug's description, or a dispute's reason (prefilled
  // from the chip or what was written, and still editable here).
  const dispute = p.type === 'dispute';
  el('emailBugWrap').hidden = !(bug || dispute);
  el('emailBugLabel').textContent = dispute ? 'Reason' : 'Description';
  el('emailBugDesc').placeholder = dispute
    ? 'Write a reason for mismatched timings'
    : 'Describe what happened, what you expected to happen';
  el('emailBackBtn').hidden = !dispute;
  document.querySelector('#emailPreviewPane .email-tone').hidden = bug;
  el('emailCustomiseBtn').hidden = bug;
  el('emailModalOverlay').classList.toggle('is-bug', bug);
  // Not via #emailModalOverlay: after a dispute draft its content lives in the
  // Update Entry sheet, and a null here stopped Draft Email working twice.
  document.querySelector('.email-pv-scroll').scrollTop = 0;
  el('emailCustomiseBtn').closest('.email-actions').classList.toggle('single', bug);
  el('emailBugDesc').value = dispute ? p.reasonText : '';
  _emailSwapReset();
  _emailFillSaved();
  _emailPane('preview');
  _emailUpdate();
  if (dispute) {
    _dePageTo('email');
    return;
  }
  el('emailModalOverlay').classList.add('open');
  if (bug) setTimeout(() => el('emailBugDesc').focus(), 350);
}

// ── Update Entry pages ──
// The email sheet's content moves into the day modal's second page while a
// dispute is being drafted, and goes back when the day modal closes.
let _deEmailInline = false;
function _deEmailMoveIn() {
  if (_deEmailInline) return;
  const src = document.querySelector('#emailModalOverlay .email-modal');
  el('deEmailPage').append(...src.childNodes);
  _deEmailInline = true;
}
function _deEmailMoveOut() {
  if (!_deEmailInline) return;
  document.querySelector('#emailModalOverlay .email-modal').append(...el('deEmailPage').childNodes);
  _deEmailInline = false;
}
// Slide to 'email' (forward: it comes in from the right) or back to 'main'.
let _deSlideTimer = 0;
function _dePageTo(which) {
  const dlg = el('deMainPage').parentElement,
    main = el('deMainPage'),
    mail = el('deEmailPage');
  if (which === 'email') _deEmailMoveIn();
  const from = which === 'email' ? main : mail,
    to = which === 'email' ? mail : main;
  const dir = which === 'email' ? 1 : -1;
  clearTimeout(_deSlideTimer);
  const h0 = dlg.offsetHeight;
  // The new page sits beside the old one, off to the side, to be measured.
  to.hidden = false;
  to.classList.add('de-abs');
  to.style.transform = `translateX(${dir * 100}%)`;
  // The desktop side sheet is always full height: only slide, never resize,
  // or it shrank to the email page's height and snapped back when done.
  const h1 = document.body.classList.contains('rail-on') ? h0 : to.offsetHeight;
  dlg.style.height = h0 + 'px';
  dlg.classList.add('de-sliding');
  void dlg.offsetHeight; // start from where things are now
  [from, to].forEach(p => p.classList.add('de-moving'));
  dlg.style.height = h1 + 'px';
  from.style.transform = `translateX(${-dir * 100}%)`;
  from.style.opacity = '0';
  to.style.transform = 'translateX(0)';
  _deSlideTimer = setTimeout(() => {
    from.hidden = true;
    [from, to].forEach(p => {
      p.classList.remove('de-moving', 'de-abs');
      p.style.transform = '';
      p.style.opacity = '';
    });
    dlg.classList.remove('de-sliding');
    dlg.style.height = '';
    dlg.scrollTop = 0;
  }, 340);
}
function _dePageReset() {
  clearTimeout(_deSlideTimer);
  const dlg = el('deMainPage').parentElement;
  el('deMainPage').hidden = false;
  el('deEmailPage').hidden = true;
  [el('deMainPage'), el('deEmailPage')].forEach(p => {
    p.classList.remove('de-moving', 'de-abs');
    p.style.transform = '';
    p.style.opacity = '';
  });
  dlg.classList.remove('de-sliding');
  dlg.style.height = '';
  _deEmailMoveOut();
}

// #13 Report a Bug: its own small form. The email keeps the full diagnostics
// (_diagLines) plus the recent errors 5pm recorded itself (diag.js).
let _bg = { area: '', url: '' };
const _bgDesktop = () => matchMedia('(hover: hover) and (pointer: fine)').matches;
function _bgErrText(r) {
  const t = new Date(r.at).toTimeString().slice(0, 5),
    n = r.n > 1 ? ` · ${r.n} times` : '';
  return r.kind === 'net'
    ? `${r.status} ${r.what} (network, ${t}${n})`
    : `${r.what}${r.where ? ' · ' + r.where : ''} (console, ${t}${n})`;
}
function _bgErrors() {
  const D = window.__diag || {};
  return [...(D.net || []), ...(D.cons || [])].sort((a, b) => b.at - a.at).slice(0, 10);
}
function _bgCompose() {
  const desc = el('bgDesc').value.trim();
  const errs = _bgErrors();
  const v = { ..._bugDevice(), description: (_bg.area ? `[${_bg.area}] ` : '') + desc };
  const subject = _fillTpl(EMAIL_TPL.bug.concise.subject, v);
  let body = _fillTpl(EMAIL_TPL.bug.concise.body, v);
  if (errs.length) body += '\n\nRecent errors\n' + errs.map(_bgErrText).join('\n');
  return { subject, body };
}
function _bgUpdate() {
  const n = el('bgDesc').value.trim().length,
    left = Math.max(0, BUG_MIN_CHARS - n);
  el('bgRing').style.strokeDashoffset = String(37.7 * (1 - Math.min(1, n / BUG_MIN_CHARS)));
  el('bgCnt').classList.toggle('ok', !left);
  el('bgCntT').textContent = left ? `${left} more character${left === 1 ? '' : 's'}` : 'Good enough';
  el('bgSend').disabled = !!left;
  const w = el('bgSendW');
  if (left) w.dataset.tip = `Add ${left} more character${left === 1 ? '' : 's'} to the description first.`;
  else delete w.dataset.tip;
}
function _bgPaintDetails() {
  const lines = _diagLines()
    .split('\n')
    .filter(l => /^[A-Z][\w ]+: /.test(l))
    .slice(0, 8);
  const dl = el('bgDevList');
  dl.innerHTML = '';
  lines.forEach(l => {
    const i = l.indexOf(': '),
      dt = document.createElement('dt'),
      dd = document.createElement('dd');
    dt.textContent = l.slice(0, i);
    dd.textContent = l.slice(i + 2);
    dl.append(dt, dd);
  });
  const [, browser] = _diagSystem();
  el('bgDevSum').textContent = `5pm ${APP_VERSION} · ${browser.split(' ')[0]} on ${_diagSystem()[0].split(' ')[0]}`;
  const errs = _bgErrors(),
    D = window.__diag || {};
  el('bgErr').hidden = !errs.length;
  if (errs.length) {
    const net = (D.net || []).length,
      con = (D.cons || []).length;
    el('bgErrSum').textContent = [
      net && `${net} failed request${net === 1 ? '' : 's'}`,
      con && `${con} console error${con === 1 ? '' : 's'}`
    ]
      .filter(Boolean)
      .join(' · ');
    const ul = el('bgErrList');
    ul.innerHTML = '';
    errs.forEach(r => {
      const li = document.createElement('li'),
        tag = document.createElement('span'),
        b = document.createElement('b'),
        m = document.createElement('span');
      tag.className = 'bg-tag' + (r.kind === 'net' ? ' bad' : '');
      tag.textContent = r.status;
      b.textContent = r.what;
      m.className = 'm';
      m.textContent = `${r.kind === 'net' ? 'Network' : 'Console'}${r.where ? ' · ' + r.where : ''} · ${short(new Date(r.at))}${r.n > 1 ? ` · ${r.n} times` : ''}`;
      li.append(tag, b, m);
      ul.appendChild(li);
    });
  }
}
function openBugReport() {
  _diagStepsAtOpen = (window.__diag?.steps.length || 1) - 1; // minus the Report tap itself
  _bg = { area: '', url: '' };
  el('bgDesc').value = '';
  el('bgChips')
    .querySelectorAll('.bg-chip')
    .forEach(c => c.setAttribute('aria-pressed', 'false'));
  el('bugOverlay')
    .querySelectorAll('.bg-det')
    .forEach(d => {
      d.classList.remove('open');
      d.querySelector('.bg-dh').setAttribute('aria-expanded', 'false');
    });
  el('bgMain').hidden = false;
  el('bgSent').hidden = true;
  el('bgSendT').textContent = _bgDesktop() ? 'Open Gmail' : 'Open Mail';
  _bgUpdate();
  _bgPaintDetails();
  el('bugOverlay').classList.add('open');
  setTimeout(() => el('bgDesc')?.focus({ preventScroll: true }), 200);
  _diagRefresh().then(() => {
    if (el('bugOverlay').classList.contains('open')) _bgPaintDetails();
  });
}
function closeBugReport() {
  el('bugOverlay').classList.remove('open');
}
(function _bgInit() {
  const ov = el('bugOverlay');
  if (!ov) return;
  el('bugClose').addEventListener('click', closeBugReport);
  el('bgDone').addEventListener('click', closeBugReport);
  ov.addEventListener('click', e => {
    if (e.target === ov) closeBugReport();
  });
  el('bgDesc').addEventListener('input', _bgUpdate);
  el('bgChips').addEventListener('click', e => {
    const c = e.target.closest('.bg-chip');
    if (!c) return;
    const on = c.getAttribute('aria-pressed') !== 'true';
    el('bgChips')
      .querySelectorAll('.bg-chip')
      .forEach(x => x.setAttribute('aria-pressed', 'false'));
    c.setAttribute('aria-pressed', String(on));
    _bg.area = on ? c.textContent : '';
  });
  ov.querySelectorAll('.bg-dh').forEach(h =>
    h.addEventListener('click', () => {
      const d = h.closest('.bg-det'),
        o = !d.classList.contains('open');
      d.classList.toggle('open', o);
      h.setAttribute('aria-expanded', String(o));
    })
  );
  el('bgCopy').addEventListener('click', () => {
    const { subject, body } = _bgCompose();
    navigator.clipboard?.writeText(`To: ${BUG_REPORT_TO}\nSubject: ${subject}\n\n${body}`);
    el('bgCopyT').textContent = 'Copied';
    setTimeout(() => {
      el('bgCopyT').textContent = 'Copy Report';
    }, 1600);
  });
  el('bgSend').addEventListener('click', () => {
    const { subject, body } = _bgCompose(),
      enc = encodeURIComponent;
    const a = document.createElement('a');
    if (_bgDesktop()) {
      a.href = `https://mail.google.com/mail/?view=cm&fs=1&to=${enc(BUG_REPORT_TO)}&su=${enc(subject)}&body=${enc(body)}`;
      a.target = '_blank';
      a.rel = 'noopener';
    } else a.href = `mailto:${BUG_REPORT_TO}?subject=${enc(subject)}&body=${enc(body.replace(/\n/g, '\r\n'))}`;
    a.click();
    el('bgSentP').textContent = _bgDesktop()
      ? 'Gmail opened in a new tab with your report. Press Send there to reach Roshan.'
      : 'Your mail app opened with your report. Press Send there to reach Roshan.';
    el('bgMain').hidden = true;
    el('bgSent').hidden = false;
  });
})();

// ── What's New ──
// The notes live in lib/whats-new.js (also the source for the GitHub and
// Microsoft Store release notes). Shown once per device after it moves to a
// new version; reopened any time from Settings › About.
const WN_SEEN_KEY = 'wh_whats_new_seen';
function _wnEntry(v) {
  return (window.WHATS_NEW || []).find(e => e.version === v) || null;
}
function openWhatsNew(version) {
  const e = _wnEntry(version || APP_VERSION) || (window.WHATS_NEW || [])[0];
  if (!e) return;
  el('wnVersion').textContent = 'Version ' + e.version;
  el('wnBody').innerHTML = wnBodyHtml(e);
  el('whatsNewOverlay').classList.add('open');
}
function closeWhatsNew() {
  el('whatsNewOverlay').classList.remove('open');
}

// What's New body. An improvement is either a plain line (older releases) or
// { icon, title, line }: an icon bubble, a short title and one line, as in
// Apple's "What's new". Fixes follow as a plain list.
const WN_ICONS = {
  home: ['--violet', '<path d="M3 10.5 12 3l9 7.5V21H3z"/><path d="M9 21v-6h6v6"/>'],
  bell: ['--blue', '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>'],
  clock: ['--success', '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'],
  sparkle: ['--orchid', '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>'],
  calendar: ['--teal', '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>'],
  shield: ['--blue', '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/>'],
  palette: [
    '--orchid',
    '<circle cx="13.5" cy="6.5" r="1.5"/><circle cx="17.5" cy="10.5" r="1.5"/><circle cx="8.5" cy="7.5" r="1.5"/><path d="M12 22a10 10 0 1 1 10-10c0 3-3 3-5 3h-2a2 2 0 0 0-1 3.7A2 2 0 0 1 12 22z"/>'
  ]
};
function wnBodyHtml(e) {
  const svg = d =>
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const feat = item => {
    const o = typeof item === 'string' ? { line: item } : item;
    const [tone, path] = WN_ICONS[o.icon] || WN_ICONS.sparkle;
    const title = o.title ? `<div class="wn-ft">${_escHtml(o.title)}</div>` : '';
    const lineStyle = o.title ? '' : ' style="color:var(--foreground);margin:0"';
    return `<div class="wn-feat"><span class="wn-fi" style="--wn-c:var(${tone})">${svg(path)}</span><div style="min-width:0">${title}<div class="wn-fs"${lineStyle}>${_escHtml(o.line)}</div></div></div>`;
  };
  const fixes = e.fixes || [];
  const feats = e.improvements?.length ? `<div class="wn-feats">${e.improvements.map(feat).join('')}</div>` : '';
  // Fixes are plain text under a small heading, always shown (no dropdown).
  const fixBox = fixes.length
    ? `<div class="wn-fixes"><p class="wn-fixes-k">Bug fixes</p><ul>${fixes.map(t => `<li>${_escHtml(t)}</li>`).join('')}</ul></div>`
    : '';
  return feats + fixBox;
}

// After an update only: a brand-new user (nothing set up yet) gets the
// version marked as seen instead. If another modal is up, it waits for the
// next launch rather than stacking on top.
function _wnMaybeShow() {
  let seen = null;
  try {
    seen = localStorage.getItem(WN_SEEN_KEY);
  } catch {}
  if (seen === APP_VERSION) return;
  const markSeen = () => {
    try {
      localStorage.setItem(WN_SEEN_KEY, APP_VERSION);
    } catch {}
  };
  // New user: the same test that opens onboarding (no settings saved yet).
  // The onboarding flag alone isn't enough: accounts set up before it existed lack it.
  if (!seen && !localStorage.getItem(OB_DONE_KEY) && !Store.getCfg()) {
    markSeen();
    return;
  }
  if (!_wnEntry(APP_VERSION)) {
    markSeen();
    return;
  } // nothing to tell
  _queueModal(() => {
    openWhatsNew(APP_VERSION);
    markSeen();
  }); // after anything already open
}

// Recipients and the contact's name come from the synced settings, saved
// per kind (manager for shortfalls, HR for disputes).
function _emailFillSaved() {
  const c = cfg(),
    r = EMAIL_RECIPIENTS[_emailP?.type] || EMAIL_RECIPIENTS.dispute;
  el('emailTo').value = c[r.to] || '';
  el('emailCc').value = c[r.cc] || '';
  el('emailManager').value = c[r.name] || '';
  el('emailManager').previousElementSibling.textContent = r.nameLabel;
}
// glide: Customise and back. The box holding both panes moves from the old
// pane's height to the new one's (a CSS transition), and the new pane fades
// in. Its inline height is cleared by a timer, not transitionend, which
// never fires under Reduce Motion. Works in the sheet and in the dispute page.
let _emailPaneTimer = 0;
function _emailPane(which, glide) {
  const box = el('emailPreviewPane').parentElement,
    from = box.offsetHeight;
  el('emailPreviewPane').hidden = which !== 'preview';
  el('emailEditPane').hidden = which === 'preview';
  if (!glide) return;
  const pane = which === 'preview' ? el('emailPreviewPane') : el('emailEditPane');
  clearTimeout(_emailPaneTimer);
  box.classList.remove('pane-gliding');
  box.style.height = '';
  const to = box.offsetHeight;
  box.style.height = from + 'px';
  void box.offsetHeight; // start from the old height
  box.classList.add('pane-gliding');
  box.style.height = to + 'px';
  pane.classList.remove('pane-in');
  void pane.offsetWidth; // restart the fade
  pane.classList.add('pane-in');
  _emailPaneTimer = setTimeout(() => {
    box.classList.remove('pane-gliding');
    box.style.height = '';
  }, 340);
}

// Customise: edit the inputs, then Save (to the account, every device) or
// Cancel (back to what was there).
function _emailCustomise() {
  _emailPane('edit', true);
  el('emailTo').focus({ preventScroll: true });
}
function _emailCancel() {
  _emailFillSaved();
  _emailPane('preview', true);
}
function _emailSave() {
  const r = EMAIL_RECIPIENTS[_emailP?.type] || EMAIL_RECIPIENTS.dispute;
  saveCfgAndSync({
    ...cfg(),
    [r.to]: el('emailTo').value.trim(),
    [r.cc]: el('emailCc').value.trim(),
    [r.name]: el('emailManager').value.trim()
  });
  _emailUpdate();
  _emailPane('preview', true);
  showToast('Email details saved', 'success');
}

function openDevicesModal() {
  _setPage('pageDevices', 'Saved Logins', "Devices where you're signed in to 5pm.", page => {
    const list = el('devList');
    list.classList.add('sl-list');
    page.append(list, el('devOthersWrap'));
    el('devModalOverlay')?.remove();
  });
  renderDevices(); // always a fresh read when it opens
}
function closeDevicesModal() {
  closeSetPage();
}

function closeEmailModal() {
  if (_deEmailInline) {
    closeDayEditModal();
    return;
  } // a dispute page in the day modal
  el('emailModalOverlay').classList.remove('open');
}

// ── DAY EDIT MODAL ─────────────────────────────────
function getShiftDefaults() {
  const c = cfg();
  if (c.shiftStart && c.shiftEnd) return { start: c.shiftStart, end: c.shiftEnd };
  return (
    {
      morning: { start: '09:00 AM', end: '06:00 PM' },
      afternoon: { start: '02:00 PM', end: '11:00 PM' },
      evening: { start: '06:00 PM', end: '02:00 AM' }
    }[c.shiftType || 'morning'] || { start: '09:00 AM', end: '06:00 PM' }
  );
}

// Auto-format time input with shift-aware AM/PM on blur
// Reads an hour and minute out of whatever was typed, as long as the user
// did not name a meridiem themselves. "9", "903" and "9:03" all work.
function _looseTime(raw) {
  const s = raw.trim().toUpperCase();
  if (!s || /(AM|PM)/.test(s)) return null; // explicit wins, leave it alone
  const colon = s.match(/^(\d{1,2}):(\d{1,2})$/);
  if (colon) return { h: +colon[1], m: +colon[2] };
  const digits = s.replace(/\D/g, '');
  if (!digits) return null;
  if (digits.length <= 2) return { h: +digits, m: 0 };
  if (digits.length === 3) return { h: +digits[0], m: +digits.slice(1) };
  return { h: +digits.slice(0, 2), m: +digits.slice(2, 4) };
}

// An end time is only ambiguous relative to its start. Of the two readings,
// the right one is whichever lands soonest after the start, wrapping past
// midnight for night shifts. Clock in at 11:10 AM and type 9:03 and you
// meant the evening, never twelve hours before you arrived.
function _endMeridiem(h, m, start) {
  const startMin = start.getHours() * 60 + start.getMinutes();
  let best = null,
    bestGap = Infinity;
  [h % 12, (h % 12) + 12].forEach(H => {
    let gap = H * 60 + m - startMin;
    if (gap <= 0) gap += 1440; // next day
    if (gap < bestGap) {
      bestGap = gap;
      best = H;
    }
  });
  return best >= 12 ? 'PM' : 'AM';
}

function applyShiftAmPm(input, field) {
  const t = _looseTime(input.value);
  if (!t) return;
  const { h, m } = t;
  if (h > 23 || m > 59) return;

  let ap;
  const start = field === 'end' ? parse(el('deStart')?.value || '') : null;
  if (h > 12) {
    ap = 'PM'; // 13-23 was never ambiguous
  } else if (start && h >= 1) {
    ap = _endMeridiem(h, m, start);
  } else {
    // No reference to work from, so fall back to the shape of the shift.
    const st = deriveShiftType(cfg().shiftStart || '09:00 AM');
    if (st === 'morning') {
      ap = h >= 12 ? 'PM' : 'AM';
    } else if (st === 'afternoon') {
      ap = h >= 1 && h <= 8 ? 'PM' : 'AM';
    } else if (st === 'evening') {
      ap = h >= 1 && h <= 5 ? 'AM' : 'PM';
    } else {
      ap = h >= 12 ? 'PM' : 'AM';
    }
  }
  input.value = `${p2(h > 12 ? h - 12 : h || 12)}:${p2(m)} ${ap}`;
}

// ── END SESSION MODAL ─────────────────────────────
function openEndSessionModal() {
  const c = cfg();
  const dailySecs = c.dailyH * 3600;
  const halfSecs = dailySecs / 2;
  // Compute how much has been worked so far
  let workedSecs = _sessionAccSecs;
  if (loginDate) workedSecs += Math.max(0, Math.floor((new Date() - loginDate) / 1000));
  // The target is the same one the Today card shows (this week's spread),
  // and "early" is in the same whole minutes as the card, so it matches the chip.
  const targetSecs = effSecs() || dailySecs;
  const remSecs = Math.max(0, targetSecs - workedSecs);
  const remShown = _minsGap(targetSecs, workedSecs) || 60; // whole minutes, like the card's chip
  const isHalfDay = workedSecs <= halfSecs;
  const desc = el('endSessionDesc');
  const note = el('endSessionHalfDayNote');
  const confirmBtn = el('endSessionConfirmBtn');
  // Only ask when leaving early. With the target in, End just ends the day.
  if (remSecs <= 0) {
    confirmEndSession();
    return;
  }
  const half = isHalfDay && workedSecs > 0;
  el('endSessionTitle').textContent = half ? 'Leave before halfway?' : `Leave ${durWorked(remShown)} early?`;
  desc.textContent =
    `You've worked ${durWorked(workedSecs)} of your ${durWorked(targetSecs)}.` +
    (half ? '' : ' The rest can be made up later this week.');
  note.style.display = half ? '' : 'none';
  confirmBtn.textContent = 'End for today';
  el('endSessionOverlay').classList.add('open');
}

function confirmEndSession() {
  const c = cfg();
  const dailySecs = c.dailyH * 3600;
  const halfSecs = dailySecs / 2;
  let workedSecs = _sessionAccSecs;
  if (loginDate) workedSecs += Math.max(0, Math.floor((new Date() - loginDate) / 1000));
  el('endSessionOverlay').classList.remove('open');
  // Under 5 minutes in total today is almost always a mis-tap: it isn't saved (#69).
  if (loginDate && workedSecs < _TINY_SESSION_SECS) {
    _discardTinySession(workedSecs);
    return;
  }
  const isHalfDay = workedSecs > 0 && workedSecs <= halfSecs;
  // Mark half day in log before checkout
  if (isHalfDay) {
    const tk = todayKey(),
      ex = dayLog(tk) || {};
    // autoHalf: marked by ending early, not chosen, so continuing later takes it back.
    if (ex.override !== 'halfday') saveDayLog(tk, { ...ex, override: 'halfday', autoHalf: true });
  }
  checkout();
}

// ── TOO-SHORT SESSION (#69 A) ─────────────────────
// Ending a day with under 5 minutes logged discards it, so the week never shows a
// "2m" or "0h 00m" day. Undo saves it back exactly as End would have.
const _TINY_SESSION_SECS = 300;
function _discardTinySession(workedSecs) {
  const tk = todayKey(),
    ex = dayLog(tk) || {},
    now = new Date(),
    firstStart = loginDate;
  const ended = {
    ...ex,
    loginTime: ex.loginTime || `${firstStart.getHours()}:${firstStart.getMinutes()}:${firstStart.getSeconds()}`,
    loginDisplay: ex.loginDisplay || short(firstStart),
    pausedAt: undefined,
    endPending: true,
    checkoutTime: `${p2(now.getHours())}:${p2(now.getMinutes())}:${p2(now.getSeconds())}`,
    checkoutDisplay: short(now),
    hoursWorked: workedSecs / 3600,
    lastUpdated: now.toISOString(),
    sessionTag: ex.sessionTag || 'realtime'
  };
  // Same clean-up as deleting today's entry in Update Entry.
  cancelScheduledNotifications();
  if (ticker) {
    clearInterval(ticker);
    ticker = null;
  }
  _stopCheckpoint();
  loginDate = null;
  _sessionAccSecs = 0;
  _sessionCheckoutTime = null;
  autoStopped = false;
  wasDone = false;
  notifSent = false;
  Store.clearSession();
  setCalcBtnState('start');
  el('shiftInputRow').classList.remove('active-state', 'hidden');
  el('shiftActiveLabel').textContent = '—';
  el('autostopBanner').classList.remove('show');
  _releaseRun();
  _setNoteDirty(tk);
  Store.remove(KEY.day + tk);
  _markDirty(tk);
  _syncNow();
  renderHistory();
  renderPenalties();
  renderSurplusCircles();
  renderEmptyState();
  showUndoToast(
    'The session was too short. Discarded.',
    () => {
      // Undo: keep it after all, as an ended session.
      saveDayLogAndSync(tk, { ...ended, lastUpdated: new Date().toISOString() });
      persist();
      renderHistory();
      renderPenalties();
      renderSurplusCircles();
      selectDay(tk);
    },
    6000
  );
}

// ── UNDO TOAST SYSTEM ─────────────────────────────
function showUndoToast(msg, undoFn, durationMs = 6000) {
  _tsPush({ type: 'info', title: msg, action: undoFn ? { label: 'Undo', onClick: undoFn } : null, ms: durationMs });
}

// ── DELETE DAY ENTRY ───────────────────────────────
let _deletedEntryKey = null,
  _deletedEntryData = null;
function deleteDayEntry() {
  if (!_dayEditKey) return;
  // Weekend note modal: clearing just the note — don't nuke the full entry
  if (_isWkndNoteModal) {
    const key = _dayEditKey;
    const ex = dayLog(key) || {};
    const ts = new Date().toISOString();
    _setNoteDirty(key);
    const u = { ...ex };
    delete u.note;
    u.lastUpdated = ts;
    saveDayLogAndSync(key, u);
    closeDayEditModal();
    renderWeekendState(key, 'weekend');
    return;
  }
  const key = _dayEditKey;
  const backup = dayLog(key);
  _deletedEntryKey = key;
  _deletedEntryData = backup || null;

  // If deleting today's entry while a session is active or saved:
  // 1. Stop the ticker immediately — otherwise render() re-writes the
  //    deleted log every second, making the deletion appear to not work.
  // 2. Clear the session store — otherwise a reload restores the ghost
  //    session via restoreSession() even though the log is gone.
  if (key === todayKey()) {
    cancelScheduledNotifications();
    if (ticker) {
      clearInterval(ticker);
      ticker = null;
    }
    _stopCheckpoint();
    loginDate = null;
    _sessionAccSecs = 0;
    _sessionCheckoutTime = null;
    autoStopped = false;
    wasDone = false;
    notifSent = false;
    Store.clearSession();
    setCalcBtnState('start');
    el('shiftInputRow').classList.remove('active-state', 'hidden');
    el('shiftActiveLabel').textContent = '—';
    el('autostopBanner').classList.remove('show');
    _releaseRun();
  }

  // Remove from localStorage + queue Supabase sync
  _setNoteDirty(key); // guard: prevents pullAll restoring stale remote on reload
  Store.remove(KEY.day + key);
  _markDirty(key);
  _syncNow();
  closeDayEditModal();
  renderHistory();
  renderPenalties();
  renderSurplusCircles();
  if (key === todayKey()) {
    // Deleting today's entry while it's rendered as a Holiday/Leave/Half Day
    // override card (a completely different sub-view) needs its leftover
    // classes and any pinned card height cleared explicitly — otherwise the
    // override card can stick around visually until the next full reload.
    el('rcBody')?.classList.remove('weekend-mode');
    el('weekendView')?.classList.remove('override-mode');
    const _card = el('homeCard');
    if (_card) _card.style.height = '';
    renderEmptyState();
  } else if (new Date(key + 'T12:00') > new Date()) {
    selectDay(todayKey());
  } else if (key === selectedDayKey) {
    selectDay(key);
  }
  showUndoToast('Entry Deleted', () => {
    if (_deletedEntryKey && _deletedEntryData) {
      saveDayLogAndSync(_deletedEntryKey, _deletedEntryData);
      renderHistory();
      renderPenalties();
      renderSurplusCircles();
      if (_deletedEntryKey === todayKey()) {
        renderEmptyState();
      } else if (_deletedEntryKey === selectedDayKey) {
        if (new Date(_deletedEntryKey + 'T12:00') > new Date()) {
          selectDay(todayKey());
        } else {
          selectDay(_deletedEntryKey);
        }
      }
    }
    _deletedEntryKey = null;
    _deletedEntryData = null;
  });
}

function openDayEditModal(key, focusNote = false, wkndNote = false) {
  _dayEditKey = key || todayKey(); // null means today throughout the app
  _isWkndNoteModal = wkndNote;
  const wk = week(0),
    allWk = week(analyticsWeekOffset);
  const dayInfo = [...wk, ...allWk].find(d => d.key === (key || todayKey()));
  const log = dayLog(key);
  const d = new Date(key + 'T12:00');
  // Header (#34): the date is the title; the subtitle names what this tab does.
  const _deDate = new Date(_dayEditKey + 'T12:00');
  el('dayEditTitle').textContent = _deDate.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric'
  });
  // A future day is planned, not tracked: pick the kind of day, never times.
  _deFuture = (key || todayKey()) > todayKey();
  el('dayEditDesc').dataset.editDesc = _deFuture ? 'Plan the kind of day.' : 'Fix the times or the kind of day.';
  // Raise Dispute only makes sense for a day that has happened.
  const _canDispute = !wkndNote && (key || todayKey()) <= todayKey();
  el('deTabs').hidden = !_canDispute;
  // Delete only when there's something saved: a missing entry has nothing to remove.
  _deCanDelete = !!(
    log &&
    (log.loginTime ||
      log.checkoutTime ||
      log.hoursWorked ||
      log.override ||
      log.futurePlan ||
      log.note ||
      log.futureReason)
  );
  _dePageReset();
  _deTab('edit');
  _deChip('missed');
  el('deDisputeOther').value = '';
  el('deStart').value = _logHms(log, 'start');
  el('deEnd').value = log?.checkoutTime || log?.checkoutDisplay ? _logHms(log, 'end') : '';
  el('deErr').classList.remove('show');
  // Placeholders. Start: the shift's usual start. End: when this day's work
  // was last seen running, so an empty end suggests a real time; the shift's
  // usual end only when the day has nothing to go on (no start, no time worked).
  const sd = getShiftDefaults();
  const _guess = log?.checkoutDisplay ? null : _estimateDayEnd(_dayEditKey, log);
  el('deStart').placeholder = sd.start || 'Start time';
  el('deEnd').placeholder = _guess && _guess.end > _guess.start ? short(_guess.end) : sd.end || 'End time';
  // For future plan days, futurePlan/futureReason are the source of truth
  const _effectiveOverride = log?.override || log?.futurePlan || null;
  const _effectiveNote = log?.note || log?.futureReason || '';
  // Highlight active override; hide time row instantly (no transition on open)
  const _deTimeWrap = el('deTimeWrap');
  if (_deTimeWrap) {
    _deTimeWrap.style.transition = 'none';
    _deTimeWrap.classList.remove('hidden');
  }
  _isWkndNoteModal = wkndNote;
  _deSetType(['halfday', 'holiday', 'leave'].includes(_effectiveOverride) ? _effectiveOverride : 'fullday', true);
  requestAnimationFrame(() => {
    if (_deTimeWrap) _deTimeWrap.style.transition = '';
  });
  // Note field — populate and show if there's an active override
  const _deNoteWrap = el('deNoteWrap');
  const _deNote = el('deNote');
  if (_deNote) _deNote.value = _effectiveNote;
  // Optional note is always available (entry + plan modes), matching the time-input states
  if (_deNoteWrap) _deNoteWrap.classList.add('visible');
  // Shift-aware blur handlers (fresh each open)
  const startBlur = () => applyShiftAmPm(el('deStart'), 'start');
  const endBlur = () => applyShiftAmPm(el('deEnd'), 'end');
  el('deStart').removeEventListener('blur', el('deStart')._blurFn || (() => {}));
  el('deEnd').removeEventListener('blur', el('deEnd')._blurFn || (() => {}));
  el('deStart')._blurFn = startBlur;
  el('deStart').addEventListener('blur', startBlur);
  el('deEnd')._blurFn = endBlur;
  el('deEnd').addEventListener('blur', endBlur);
  // Weekend-note variant: hide chips + time, show note-only layout
  const _overrideRow = el('dayEditOverlay')?.querySelector('.modal-override-row');
  const _deNoteLabel = el('deNoteLabel');
  if (_isWkndNoteModal) {
    el('dayEditDesc').textContent = 'Weekend note';
    if (_overrideRow) _overrideRow.style.display = 'none';
    el('deTypeLabel').style.display = 'none';
    if (_deTimeWrap) {
      _deTimeWrap.style.transition = 'none';
      _deTimeWrap.style.display = 'none';
    }
    if (_deNote) {
      _deNote.placeholder = 'write a short note';
      _deNote.value = log?.note || '';
    }
    if (_deNoteWrap) _deNoteWrap.classList.add('visible');
    if (_deNoteLabel) {
      _deNoteLabel.textContent = "What're your plans?";
      _deNoteLabel.style.display = '';
    }
  } else {
    if (_overrideRow) _overrideRow.style.display = '';
    el('deTypeLabel').style.display = '';
    if (_deTimeWrap) _deTimeWrap.style.display = '';
    if (_deNote) _deNote.placeholder = 'Add a note (optional)';
  }
  _deFillRecorded(log);
  _deUpdateLive();
  el('dayEditOverlay').classList.add('open');
  if (focusNote) requestAnimationFrame(() => el('deNote')?.focus());
}

// ── NEW PLAN MODAL ─────────────────────────────────
let _newPlanKey = null;
let _newPlanType = null;

function npSetType(type) {
  // Toggle: clicking the already-active type deactivates it
  if (_newPlanType === type) {
    _newPlanType = null;
    ['npEarlyLeave', 'npStayLate', 'npHalfDay', 'npAllDay'].forEach(id => el(id)?.classList.remove('active'));
    el('npTimeRow').style.display = 'none';
    el('npExtraRow').style.display = 'none';
    el('npCalcBlock').style.opacity = '0.4';
    el('npLeaveAt').textContent = '—';
    el('npHoursLeft').textContent = '—';
    return;
  }
  _newPlanType = type;
  ['npEarlyLeave', 'npStayLate', 'npHalfDay', 'npAllDay'].forEach(id => el(id)?.classList.remove('active'));
  const map = { early: 'npEarlyLeave', late: 'npStayLate', half: 'npHalfDay', allday: 'npAllDay' };
  if (map[type]) el(map[type]).classList.add('active');
  el('npCalcBlock').style.opacity = '1';
  // Show/hide time row
  const showTime = type === 'early' || type === 'late';
  el('npTimeRow').style.display = showTime ? 'block' : 'none';
  updateNpCalc();
}

function updateNpCalc() {
  if (!_newPlanKey || !_newPlanType) return;
  const c = cfg(),
    daily = c.dailyH * 3600;
  const wk = week(0),
    tk = todayKey();
  const dayIdx = wk.findIndex(d => d.key === _newPlanKey);
  const todayIdx = wk.findIndex(d => d.key === tk);
  const type = _newPlanType;
  // Surplus banked before target day
  let surplus = 0;
  for (let i = 0; i < dayIdx; i++) {
    const l = dayLog(wk[i].key);
    if (l?.hoursWorked != null) surplus += Math.max(0, Math.round(l.hoursWorked * 3600) - daily);
  }
  const daysToFund = Math.max(1, dayIdx - Math.max(todayIdx, 0));
  // Resolve inputs
  const typedStart = parse(el('npStartTime')?.value || '');
  const typedEnd = parse(el('npEndTime')?.value || '');
  const defStart = (() => {
    const c2 = cfg();
    const p = c2.shiftStart ? parse(c2.shiftStart) : null;
    if (p) return p;
    const d = new Date();
    d.setHours(9, 0, 0, 0);
    return d;
  })();
  const startBase = typedStart || defStart;
  let targetSecs, leaveStr;
  if (type === 'allday') {
    targetSecs = 0;
    leaveStr = 'All day off';
  } else if (typedEnd) {
    let eAdj = new Date(typedEnd);
    if (eAdj <= startBase) eAdj = new Date(eAdj.getTime() + 86400000);
    targetSecs = Math.floor((eAdj - startBase) / 1000);
    leaveStr = short(eAdj);
  } else if (type === 'half') {
    targetSecs = Math.round(daily / 2);
    leaveStr = short(new Date(startBase.getTime() + targetSecs * 1000));
  } else if (type === 'late') {
    targetSecs = daily + 3600;
    leaveStr = short(new Date(startBase.getTime() + targetSecs * 1000));
  } else {
    targetSecs = Math.round(daily * 0.5);
    leaveStr = short(new Date(startBase.getTime() + targetSecs * 1000));
  }
  el('npLeaveAt').textContent = leaveStr;
  el('npHoursLeft').textContent = type === 'allday' ? '—' : dur(targetSecs);
  const extraEl = el('npExtraRow');
  if (type === 'allday' || dayIdx < 0) {
    extraEl.style.display = 'none';
    return;
  }
  const deficit = Math.max(0, daily - targetSecs);
  const defLeft = Math.max(0, deficit - surplus);
  const perDay = daysToFund > 0 ? Math.round(defLeft / daysToFund) : 0;
  const dayName = wk[dayIdx]?.name || 'that day';
  if (defLeft <= 60) {
    el('npExtraText').textContent = `You've already banked enough to leave early on ${dayName}! 🎉`;
    extraEl.style.display = 'block';
  } else if (perDay > 0) {
    el('npExtraText').textContent =
      `Stay ${dur(perDay)} extra each of the next ${daysToFund} day${daysToFund > 1 ? 's' : ''} to leave at ${leaveStr} on ${dayName}.`;
    extraEl.style.display = 'block';
  } else {
    extraEl.style.display = 'none';
  }
}

function closeNewPlanModal() {
  el('newPlanOverlay').classList.remove('open');
  _newPlanKey = null;
}

function saveNewPlan() {
  if (!_newPlanKey || !_newPlanType) {
    el('npErr').textContent = 'Select a plan type first.';
    el('npErr').classList.add('show');
    return;
  }
  el('npErr').classList.remove('show');
  const key = _newPlanKey;
  const ex = dayLog(key) || {};
  const notes = el('npNotes').value.trim();
  const startTime = el('npStartTime').value.trim();
  const endTime = el('npEndTime').value.trim();
  const planMap = { early: 'early', late: 'late', half: 'halfday', allday: 'leave' };
  const plan = {
    futurePlan: planMap[_newPlanType] || 'early',
    scheduled: true,
    planNotes: notes || null,
    planStartTime: startTime || null,
    planEndTime: endTime || null,
    planType: _newPlanType
  };
  saveDayLog(key, { ...ex, ...plan });
  persist();
  closeNewPlanModal();
  if (key === selectedDayKey) selectDay(todayKey());
}

function closeDayEditModal() {
  el('dayEditOverlay').classList.remove('open');
  // Back to the first page, and the email content home, once it has faded.
  if (_deEmailInline)
    setTimeout(() => {
      if (!el('dayEditOverlay').classList.contains('open')) _dePageReset();
    }, 250);
  _dayEditKey = null;
  _isWkndNoteModal = false;
}

// ── Update Entry sheet (#34, approved 2026-11-14) ──
// Day type = one segmented control with the app's day-type icons and colours
// (DAY_TYPES + WK_ICON). Full Day = no override; Leave / Holiday hide the times.
const _DE_NOTE_LABEL = {
  fullday: 'Note',
  halfday: 'Why a half day?',
  leave: 'Reason for leave',
  holiday: 'Which holiday?'
};
function _deTypeInit() {
  el('deType')
    ?.querySelectorAll('[data-type]')
    .forEach(b => {
      const t = DAY_TYPES[b.dataset.type];
      b.innerHTML = wkSvg(t.icon) + `<span>${t.label}</span>`;
      if (t.tone) b.style.setProperty('--dt', `var(--${t.tone})`);
      b.addEventListener('click', () => _deSetType(b.dataset.type));
    });
  el('deType')?.addEventListener('keydown', e => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const all = [...el('deType').querySelectorAll('[data-type]')],
      i = all.findIndex(x => x.classList.contains('active'));
    const n = all[(i + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length];
    e.preventDefault();
    _deSetType(n.dataset.type);
    n.focus();
  });
}
function _deSetType(type, instant) {
  const row = el('deType');
  if (!row) return;
  let on = null;
  row.querySelectorAll('[data-type]').forEach(b => {
    const a = b.dataset.type === type;
    b.classList.toggle('active', a);
    b.setAttribute('aria-checked', String(a));
    b.tabIndex = a ? 0 : -1;
    if (a) on = b;
  });
  // The selection glides to the picked type (uiarc segmented control).
  const pill = row.querySelector('.de-type-pill');
  if (pill && on) {
    if (instant) pill.style.transition = 'none';
    pill.style.width = on.offsetWidth + 'px';
    pill.style.transform = `translateX(${on.offsetLeft}px)`;
    if (instant)
      requestAnimationFrame(() => {
        pill.style.transition = '';
      });
  }
  el('deTimeWrap')?.classList.toggle('hidden', _deFuture || type === 'leave' || type === 'holiday');
  if (!_isWkndNoteModal && el('deNoteLabel')) el('deNoteLabel').textContent = _DE_NOTE_LABEL[type] || 'Note';
  _deUpdateLive();
}
function setDeOverride(type) {
  _deSetType(type);
}
// The live line under the times: what this entry adds up to.
function _deLiveLine(dayName, type, secs, daily, future) {
  if (type === 'leave' || type === 'holiday') return 'No hours for a day off. Your week adjusts.';
  if (future && type !== 'halfday') return `You'll track ${dayName}'s times on the day.`;
  const hm = v => {
    const m = Math.round(v / 60);
    return `${Math.floor(m / 60)}h ${p2(m % 60)}m`;
  };
  if (secs > 0) return `That makes ${dayName} ${hm(secs)}`;
  if (type === 'halfday') return `Counts as ${hm(daily / 2)} toward your week.`;
  return '';
}
function _deUpdateLive() {
  const out = el('deLive');
  if (!out) return;
  const key = _dayEditKey || todayKey(),
    type = el('deType')?.querySelector('.active')?.dataset.type || 'fullday';
  const s = parse(el('deStart').value || ''),
    e = parse(el('deEnd').value || '');
  let secs = 0;
  if (s && e) {
    const eAdj = _deEndAt(s, e, el('deEnd').value, cfg().use24h === true); // same rule as Save
    secs = Math.floor((eAdj - s) / 1000);
  }
  out.textContent = _isWkndNoteModal
    ? ''
    : _deLiveLine(
        FULL_DAYS_EN[new Date(key + 'T12:00').getDay()],
        type,
        _deFuture ? 0 : secs,
        cfg().dailyH * 3600,
        _deFuture
      );
}
// Raise Dispute: what 5pm recorded for the day goes in the email.
function _deRecordedText(inT, outT, secs) {
  const hm = v => {
    const m = Math.round(v / 60);
    return `${Math.floor(m / 60)}h ${p2(m % 60)}m`;
  };
  if (inT && outT && outT !== '—') return `${inT} – ${outT}${secs > 0 ? ' · ' + hm(secs) : ''}`;
  if (inT) return `Started ${inT}, no end time`;
  return 'No times for this day';
}
function _deFillRecorded(log) {
  const box = el('deRecorded');
  if (!box) return;
  const l = log || {};
  box.innerHTML = '<span>5pm recorded</span><b></b>';
  box.querySelector('b').textContent = _deRecordedText(
    _logHms(l, 'start'),
    _logHms(l, 'end'),
    Math.round((l.hoursWorked || 0) * 3600)
  );
}

// ── Export all logs as a local JSON file ───────────
// ════════════════════════════════════════════════════
// PERSISTENCE LAYER  (localStorage-only, modular)
// Swap Store.* methods for IndexedDB/cloud in future.
// ════════════════════════════════════════════════════
const Store = {
  // Sample Data (Developer Mode) swaps saved data for an in-memory copy; see DEV_SAMPLE.
  get(key, fb = null) {
    if (_inSandbox(key)) {
      const r = _sandbox.get(key);
      return r ? JSON.parse(r) : fb;
    }
    try {
      const r = localStorage.getItem(key);
      return r ? JSON.parse(r) : fb;
    } catch {
      return fb;
    }
  },
  set(key, val) {
    if (_inSandbox(key)) {
      _sandbox.set(key, JSON.stringify(val));
      return true;
    }
    try {
      localStorage.setItem(key, JSON.stringify(val));
      return true;
    } catch (e) {
      console.warn('[WH] Store.set failed:', key, e);
      return false;
    }
  },
  remove(key) {
    if (_inSandbox(key)) {
      _sandbox.delete(key);
      return;
    }
    try {
      localStorage.removeItem(key);
    } catch {}
  },
  keys(prefix) {
    if (_inSandbox(prefix)) return [..._sandbox.keys()].filter(k => k.startsWith(prefix));
    try {
      return Object.keys(localStorage).filter(k => k.startsWith(prefix));
    } catch {
      return [];
    }
  },

  // day logs
  getDay(dk) {
    return this.get(KEY.day + dk);
  },
  setDay(dk, val) {
    this.set(KEY.day + dk, val);
    this._touch();
  },
  allDays() {
    const out = {};
    this.keys(KEY.day).forEach(k => {
      const v = this.get(k);
      if (v) out[k.slice(KEY.day.length)] = v;
    });
    return out;
  },

  // config
  getCfg() {
    return this.get(KEY.cfg);
  },
  setCfg(val) {
    this.set(KEY.cfg, val);
    this._touch();
  },

  // active session  { loginISO, accSecs, sessionDate, autoStopped }
  getSession() {
    return this.get(KEY.session);
  },
  setSession(val) {
    this.set(KEY.session, val);
  },
  clearSession() {
    this.remove(KEY.session);
  },

  // meta / debug
  _touch() {
    this.set(KEY.meta, { lastSaved: new Date().toISOString(), v: APP_VERSION });
  },
  getLastSaved() {
    const m = this.get(KEY.meta);
    return m?.lastSaved ? new Date(m.lastSaved) : null;
  },

  // full snapshot for export — structured v2 schema
  snapshot() {
    const c = this.getCfg() || {};
    const sysTzOff = -new Date().getTimezoneOffset();
    const sign = sysTzOff >= 0 ? '+' : '-';
    const absOff = Math.abs(sysTzOff);
    const tzLabel = `UTC${sign}${String(Math.floor(absOff / 60)).padStart(2, '0')}:${String(absOff % 60).padStart(2, '0')}`;
    const tzName = Intl.DateTimeFormat().resolvedOptions().timeZone || tzLabel;
    return {
      schema: 'wh_backup_v2',
      appVersion: APP_VERSION,
      exportedAt: new Date().toISOString(),
      user: {
        name: c.name || '',
        timezone: tzName,
        tzOffset: sysTzOff
      },
      workConfig: {
        dailyTargetHours: Math.floor(c.dailyH || 9),
        dailyTargetMinutes: Math.round(((c.dailyH || 9) % 1) * 60),
        weeklyTargetHours: c.weeklyH || 45,
        weeklyTargetEnabled: c.weeklyOn !== false,
        shiftType: c.shiftType || 'morning',
        shiftStart: c.shiftStart || '09:00 AM',
        shiftEnd: c.shiftEnd || '06:00 PM',
        earlyLeaveDay: c.targetDay || null,
        earlyLeaveDays: c.earlyLeaveDays || (c.targetDay != null ? [c.targetDay] : []),
        stayLateDays: c.lateDays || [],
        autoStopBufferHours: c.autoStopBuf ?? 2,
        notificationsEnabled: c.notifOn || false
      },
      tracking: {
        days: this.allDays(),
        session: this.getSession()
      },
      meta: {
        exportedAt: new Date().toISOString(),
        lastSaved: this.get(KEY.meta)?.lastSaved || null,
        schemaVersion: 2
      },
      // keep legacy flat fields for backwards compatibility
      cfg: c,
      days: this.allDays()
    };
  },

  // import: validate schema, replace everything
  // mode 'overwrite' replaces every day + settings; 'merge' (#72) adds the backup's days
  // and keeps what's here: for a day in both, the newer one (lastUpdated) stays, and
  // today stays as is while a session runs. Returns how many days the backup had.
  importSnap(snap, mode = 'overwrite') {
    // Accept both v2 structured and legacy flat formats
    const days = snap.tracking?.days || snap.days || snap;
    if (typeof days !== 'object' || Array.isArray(days)) return false;
    // Keep only well-formed entries. Previously just the FIRST value was
    // sampled and everything else written raw, so a hand-edited backup could
    // put arbitrary junk into storage and pushAll() would sync it to
    // Supabase. Filtering rather than rejecting keeps legacy flat exports
    // working, where day keys sit alongside metadata keys like "meta" and
    // "workConfig". It also drops __proto__-style keys.
    const entries = Object.entries(days).filter(
      ([k, v]) => /^\d{4}-\d{2}-\d{2}$/.test(k) && v && typeof v === 'object' && !Array.isArray(v)
    );
    // No recognisable days means this is not a backup we should act on. The
    // old code fell through here and wiped every existing log.
    if (!entries.length) return false;
    if (mode === 'merge') {
      const keepToday = loginDate ? todayKey() : null;
      entries.forEach(([dk, v]) => {
        if (dk === keepToday) return;
        const cur = this.get(KEY.day + dk);
        const curT = Date.parse(cur?.lastUpdated || 0) || 0,
          newT = Date.parse(v.lastUpdated || 0) || 0;
        if (!cur || newT > curT) this.set(KEY.day + dk, v);
      });
      this._touch();
      return entries.length;
    }
    // Wipe existing day logs
    this.keys(KEY.day).forEach(k => this.remove(k));
    entries.forEach(([dk, v]) => this.set(KEY.day + dk, v));
    // Restore config — prefer structured workConfig, fallback to cfg
    const wc = snap.workConfig;
    const legacyCfg = snap.cfg;
    if (wc) {
      const restoredCfg = {
        dailyH: wc.dailyTargetHours + (wc.dailyTargetMinutes || 0) / 60,
        weeklyH: wc.weeklyTargetHours,
        weeklyOn: wc.weeklyTargetEnabled,
        shiftType: wc.shiftType,
        shiftStart: wc.shiftStart,
        shiftEnd: wc.shiftEnd,
        targetDay: wc.earlyLeaveDay,
        earlyLeaveDays: wc.earlyLeaveDays || (wc.earlyLeaveDay != null ? [wc.earlyLeaveDay] : []),
        lateDays: wc.stayLateDays || [],
        autoStopBuf: wc.autoStopBufferHours,
        notifOn: wc.notificationsEnabled,
        name: snap.user?.name || legacyCfg?.name || '',
        position: snap.user?.position || legacyCfg?.position || '',
        tzOffset: snap.user?.tzOffset !== undefined ? snap.user.tzOffset : legacyCfg?.tzOffset || 330
      };
      this.setCfg({ ...(legacyCfg || {}), ...restoredCfg });
    } else if (legacyCfg) {
      this.setCfg(legacyCfg);
    }
    this._touch();
    return entries.length;
  }
};

// ── SUPABASE SYNC ─────────────────────────────────────────────────────────
// Bridges localStorage ↔ work_logs table. All methods are fire-and-forget —
// they never block the UI. Silently no-ops when the user is not signed in.
// Sample Data: start the sandbox from a copy of the real settings (so targets,
// shift and name match this account) and the generated weeks + today's session.
if (_sandbox) {
  for (const k of [KEY.cfg, KEY.meta, KEY.dismissed]) {
    try {
      const v = localStorage.getItem(k);
      if (v != null) _sandbox.set(k, v);
    } catch {}
  }
  const sample = devSampleData({ ...CFG_DEF, ...(Store.getCfg() || {}) }, new Date(), short);
  for (const [dk, log] of Object.entries(sample.days)) _sandbox.set(KEY.day + dk, JSON.stringify(log));
  if (sample.session) _sandbox.set(KEY.session, JSON.stringify(sample.session));
}

const SbSync = {
  // Valid override values in the DB CHECK constraint
  _OVERRIDES: new Set(['leave', 'holiday', 'wfh', 'halfday']),

  // Map a localStorage day entry → work_logs row
  // A row with no times, hours, type or note is a deleted day.
  _isBlank(row) {
    return (
      !row.login_time && !row.logout_time && !(parseFloat(row.hours_worked) > 0) && !row.override_type && !row.notes
    );
  },

  _toRow(userId, dk, entry) {
    const statusMap = {
      realtime: 'completed',
      edited: 'completed',
      autostopped: 'auto_stopped',
      auto_stopped: 'auto_stopped'
    };
    // Build login_time TIMESTAMPTZ from local date + HH:MM:SS string
    let loginTimestamp = null;
    if (entry.loginTime) {
      const pts = entry.loginTime.split(':').map(Number);
      const ld = new Date(dk + 'T00:00:00');
      ld.setHours(pts[0] || 0, pts[1] || 0, pts[2] || 0, 0);
      loginTimestamp = ld.toISOString();
    }
    // Send the REAL exit time when we have it.
    //
    // This used to derive logout_time as login + hoursWorked, which is wrong
    // twice over. On any day with a pause the gaps are excluded from
    // hoursWorked, so the derived exit lands earlier than it happened. And
    // the whole expression collapsed to null whenever checkoutDisplay was
    // absent, which a pull then wrote back as "no logout", erasing the exit
    // time locally. Once erased it could never come back, because the next
    // push had nothing left to send. That is how days end up showing a bare
    // dash forever.
    let logoutTimestamp = null;
    if (entry.checkoutTime) {
      const cp = entry.checkoutTime.split(':').map(Number);
      const cd = new Date(dk + 'T00:00:00');
      cd.setHours(cp[0] || 0, cp[1] || 0, cp[2] || 0, 0);
      logoutTimestamp = cd.toISOString();
    } else if (entry.pausedAt) {
      logoutTimestamp = entry.pausedAt; // paused: the moment it was paused
    } else if (loginTimestamp && entry.hoursWorked && entry.checkoutDisplay) {
      // Legacy entries recorded before checkoutTime survived a sync.
      logoutTimestamp = new Date(
        new Date(loginTimestamp).getTime() + Math.round(entry.hoursWorked * 3600000)
      ).toISOString();
    }
    return {
      user_id: userId,
      log_date: dk,
      login_time: loginTimestamp,
      logout_time: logoutTimestamp,
      hours_worked: Math.min(Math.max(parseFloat(entry.hoursWorked) || 0, 0), 24),
      accumulated_secs: Math.min(Math.round((parseFloat(entry.hoursWorked) || 0) * 3600), 86400),
      // Paused and running days say so. They used to go up as "completed", so other
      // devices (and this one, on the echo) took a pause for the end of the day.
      status:
        dk === todayKey() && entry.pausedAt && !entry.checkoutTime
          ? 'paused'
          : dk === todayKey() && loginTimestamp && !logoutTimestamp
            ? 'active'
            : statusMap[entry.sessionTag] || 'completed',
      // override (past/today confirmed) takes priority; futurePlan (intent) is the fallback
      override_type: this._OVERRIDES.has(entry.override)
        ? entry.override
        : this._OVERRIDES.has(entry.futurePlan)
          ? entry.futurePlan
          : null,
      // note (weekend/past note) takes priority; futureReason (plan description) is the fallback
      notes: entry.note
        ? String(entry.note).slice(0, 1000)
        : entry.futureReason
          ? String(entry.futureReason).slice(0, 1000)
          : null
      // NOTE: updated_at is intentionally OMITTED.
      // The DB trigger (private.set_updated_at) auto-stamps it on every UPDATE.
      // Sending it from the client causes a 42501 because updated_at has no
      // UPDATE column grant (it's server-managed). On INSERT, the column default
      // (now()) handles it.
    };
  },

  async _uid() {
    try {
      const {
        data: { session }
      } = await window._sbClient.auth.getSession();
      return session?.user?.id ?? null;
    } catch {
      return null;
    }
  },

  _lastErr: '', // last sync error code/message, surfaced in the failure toast

  // Push a single day. Returns true on success, false on failure.
  async pushDay(dk, entry) {
    if (DEV_SAMPLE) return true; // Sample Data: nothing leaves this tab
    try {
      const uid = await this._uid();
      if (!uid) {
        this._lastErr = 'No active session';
        return false;
      }
      const row = this._toRow(uid, dk, entry);
      const isToday = dk === todayKey(),
        running = isToday && !!row.login_time && !row.logout_time,
        fail = error => {
          this._lastErr = error.code || error.message;
          console.warn('[SbSync] pushDay:', dk, error.message);
          return false;
        };
      let data = null;
      // A "still running" save only lands on a day that is still running in the cloud. It
      // used to replace the whole row, which undid an End pressed on another device.
      if (running && loginDate && !_claiming()) {
        const { user_id: _u, log_date: _d, ...cols } = row;
        const res = await window._sbClient
          .from('work_logs')
          .update(cols)
          .eq('user_id', uid)
          .eq('log_date', dk)
          .not('login_time', 'is', null)
          .is('logout_time', null)
          .select('updated_at');
        if (res.error) return fail(res.error);
        data = res.data?.[0] || null;
        if (!data) {
          const cur = await window._sbClient
            .from('work_logs')
            .select(this._PULL_COLS)
            .eq('user_id', uid)
            .eq('log_date', dk)
            .maybeSingle();
          if (cur.error) return fail(cur.error);
          if (_cloudEnded(cur.data)) {
            _endFromCloud(cur.data);
            _paintAfterRemote();
            return true;
          }
          // Ended here while that save was on its way: the End's own save follows.
          const mine = Store.getDay(dk);
          if (!loginDate || mine?.checkoutTime || mine?.pausedAt) return true;
        }
      }
      if (!data) {
        const res = await window._sbClient
          .from('work_logs')
          .upsert(row, { onConflict: 'user_id,log_date' })
          .select('updated_at')
          .single();
        if (res.error) return fail(res.error);
        data = res.data;
      }
      if (data?.updated_at) {
        const local = Store.getDay(dk);
        if (local) {
          const u = { ...local, lastUpdated: data.updated_at };
          // This end is in the cloud now.
          if (u.endPending && u.checkoutTime === entry.checkoutTime && u.pausedAt === entry.pausedAt)
            delete u.endPending;
          Store.setDay(dk, u);
        }
        if (isToday) _claimAt = Date.parse(data.updated_at) || _claimAt;
      }
      if (running) _setClaim(false);
      _clearNoteDirty(dk); // push confirmed — local-write guard no longer needed
      return true;
    } catch (e) {
      this._lastErr = e.message || 'Network error';
      console.warn('[SbSync] pushDay failed:', e);
      return false;
    }
  },

  // Push all localStorage days — called after a bulk import
  async pushAll() {
    if (DEV_SAMPLE) return;
    try {
      const uid = await this._uid();
      if (!uid) return;
      const entries = Object.entries(Store.allDays());
      if (!entries.length) return;
      const rows = entries.map(([dk, v]) => this._toRow(uid, dk, v));
      // Batch in chunks of 100 to stay within request limits
      for (let i = 0; i < rows.length; i += 100) {
        await window._sbClient.from('work_logs').upsert(rows.slice(i, i + 100), { onConflict: 'user_id,log_date' });
      }
    } catch (e) {
      console.warn('[SbSync] pushAll failed:', e);
    }
  },

  // Map a work_logs row → a localStorage day entry (the reverse of _toRow). What the
  // cloud doesn't store is carried over from this device's copy: rebuilding the day
  // without it is how a Half Day went back to the full target after a sync.
  _fromRow(row, local) {
    const dk = row.log_date,
      inAt = row.login_time ? new Date(row.login_time) : null,
      outAt = row.logout_time ? new Date(row.logout_time) : null;
    // Future days carry futurePlan/futureReason; past/today carry override/note
    const future = new Date(dk + 'T12:00') > new Date() && dk !== todayKey();
    const type = this._OVERRIDES.has(row.override_type) ? row.override_type : null;
    const paused = row.status === 'paused' && !!outAt && dk === todayKey();
    const keep = {};
    for (const k of ['withSecs', 'earlyLeaveTarget']) if (local?.[k] != null) keep[k] = local[k];
    if (local?.autostopped && row.status === 'auto_stopped') keep.autostopped = true;
    // These belong to the day's type: gone when another device changed it.
    if (type === (local?.override || null))
      for (const k of ['todayTargetH', 'autoHalf']) if (local?.[k] != null) keep[k] = local[k];
    return {
      ...keep,
      ...(inAt
        ? { loginTime: `${inAt.getHours()}:${inAt.getMinutes()}:${inAt.getSeconds()}`, loginDisplay: short(inAt) }
        : {}),
      ...(outAt
        ? {
            checkoutDisplay: short(outAt),
            ...(paused
              ? { pausedAt: outAt.toISOString(), sessionDate: dk }
              : { checkoutTime: `${p2(outAt.getHours())}:${p2(outAt.getMinutes())}:${p2(outAt.getSeconds())}` })
          }
        : {}),
      hoursWorked: parseFloat(row.hours_worked) || 0,
      sessionTag: row.status === 'auto_stopped' ? 'autostopped' : 'realtime',
      ...(future ? (type ? { futurePlan: type } : {}) : { override: type }),
      ...(row.notes ? (future ? { futureReason: row.notes } : { note: row.notes }) : {}),
      lastUpdated: row.updated_at
    };
  },

  // Merge one cloud row into this device's copy, the same way for a pull and a live
  // update. Returns 'applied', 'skip' (seen already), 'push' (this device's copy is
  // right) or 'reend' (the row would restart a day this device ended).
  _merge(row) {
    const dk = row.log_date,
      local = Store.getDay(dk),
      live = dk === todayKey() && !!loginDate && !autoStopped;
    if (_cloudEnded(row)) {
      _endFromCloud(row);
      return 'applied';
    }
    if (_staleRun(row, local)) return 'reend';
    // Local-write guard: if this day has an unsent save/delete, never let
    // stale remote data overwrite it — push local up instead.
    if (_isNoteDirty(dk)) return 'push';
    // An end from before this session began (paused or ended, then continued here).
    if (live && row.logout_time) return 'push';
    if (live && _runMoved(row, local)) {
      Store.setDay(dk, this._fromRow(row, local));
      _reanchorRun(dk);
      return 'applied';
    }
    const localTs = local?.lastUpdated ? Date.parse(local.lastUpdated) : NaN,
      remoteTs = row.updated_at ? Date.parse(row.updated_at) : NaN;
    // A blank row is a deleted day: remove it here too, instead of
    // storing it as an empty logged day. A newer local edit still wins.
    if (this._isBlank(row) && !(localTs > remoteTs)) {
      if (local) Store.remove(KEY.day + dk);
      return 'applied';
    }
    if (localTs > remoteTs) return 'push';
    if (localTs === remoteTs) return 'skip'; // identical
    // Remote is newer (or local has no timestamp) — apply it
    const next = this._fromRow(row, local);
    Store.setDay(dk, next);
    if (dk === todayKey()) {
      // Paused or ended elsewhere, or edited there: the card counts from that copy.
      if (!loginDate && !autoStopped && row.logout_time)
        _sessionAccSecs = next.pausedAt ? Math.round(next.hoursWorked * 3600) : 0;
      // The day's type changed on another device: the alerts follow the new target.
      if (live && next.override !== (local?.override || null)) scheduleNotifications(loginDate.toISOString());
    }
    return 'applied';
  },

  // Only the columns the merge above reads (and _isBlank checks).
  _PULL_COLS: 'log_date,login_time,logout_time,hours_worked,status,override_type,notes,updated_at',

  // Two-way sync: pull Supabase → local, then push any local entries
  // that Supabase doesn't have yet. Merge rule: newer updated_at wins.
  //
  // Full pull ({ full: true }: launch, the Sync button, or no cursor yet):
  // every row, and local days the cloud has never seen are pushed up.
  // Delta pull (everything else, e.g. coming back to the tab): only rows
  // changed since the last pull, so it stays small however long the history
  // gets. The cursor is the newest server updated_at seen (the server's
  // clock, not this device's), re-read with a 60 s overlap so a row stamped
  // just before a slow commit isn't missed; rows seen twice are skipped as
  // identical. It's per account and starts with wh_, so sign-out wipes it.
  async pullAll(opts) {
    if (DEV_SAMPLE) return false;
    try {
      const uid = await this._uid();
      if (!uid) return;
      const cursorKey = 'wh_pull_cursor_' + uid;
      const cursor = opts?.full ? null : localStorage.getItem(cursorKey);
      let q = window._sbClient.from('work_logs').select(this._PULL_COLS).eq('user_id', uid);
      if (cursor) q = q.gte('updated_at', new Date(Date.parse(cursor) - 60000).toISOString());
      const { data, error } = await q;
      if (error) {
        console.warn('[SbSync] pullAll:', error.message);
        return;
      }

      const toPush = [];
      const inCloud = new Set(); // dates that exist in Supabase (complete on a full pull only)
      let newest = cursor;

      (data || []).forEach(row => {
        inCloud.add(row.log_date);
        if (row.updated_at && (!newest || Date.parse(row.updated_at) > Date.parse(newest))) newest = row.updated_at;
        const how = this._merge(row);
        // Removed here and not sent yet (Store.remove): a blank record goes up, so
        // Supabase is cleared too rather than restoring the old entry.
        if (how === 'push' || how === 'reend')
          toPush.push([row.log_date, Store.getDay(row.log_date) || { lastUpdated: new Date().toISOString() }]);
      });

      // Push every local entry that Supabase has never seen
      // This is the missing piece: historical desktop data, offline edits, etc.
      // Full pulls only: a delta pull doesn't list unchanged days, so every
      // local day would look "missing" and be pushed again.
      if (!cursor) {
        Object.entries(Store.allDays()).forEach(([dk, entry]) => {
          if (!inCloud.has(dk)) toPush.push([dk, entry]);
        });
      }

      if (newest) localStorage.setItem(cursorKey, newest);
      if (toPush.length) toPush.forEach(([dk, entry]) => this.pushDay(dk, entry));
      return true; // pulled: local now holds the merged data
    } catch (e) {
      console.warn('[SbSync] pullAll failed:', e);
    }
  },

  // ── Settings sync (key-value JSONB) ──────────────────────────────
  // A nonce identifies writes made by THIS tab, so realtime echoes of our
  // own changes can be ignored (prevents update loops / edit clobbering).
  _clientId: window.crypto?.randomUUID?.() || 'c' + Math.random().toString(36).slice(2),

  // Immediate upsert of the whole config blob under key='config'. Returns true/false.
  async pushSettings(cfgObj) {
    if (DEV_SAMPLE) return true;
    try {
      const uid = await this._uid();
      if (!uid) {
        this._lastErr = 'No active session';
        return false;
      }
      const { error } = await window._sbClient.from('user_kv').upsert(
        {
          user_id: uid,
          key: 'config',
          value: { cfg: cfgObj, src: this._clientId },
          updated_at: new Date().toISOString()
        },
        { onConflict: 'user_id,key' }
      );
      if (error) {
        this._lastErr = error.code || error.message;
        console.warn('[SbSync] pushSettings:', error.message);
        return false;
      }
      return true;
    } catch (e) {
      this._lastErr = e.message || 'Network error';
      console.warn('[SbSync] pushSettings failed:', e);
      return false;
    }
  },

  // Fetch the stored config blob (or null if none yet)
  async pullSettings() {
    if (DEV_SAMPLE) return null;
    try {
      const uid = await this._uid();
      if (!uid) return null;
      const { data, error } = await window._sbClient
        .from('user_kv')
        .select('value')
        .eq('user_id', uid)
        .eq('key', 'config')
        .maybeSingle();
      if (error || !data?.value) return null;
      return data.value.cfg || null;
    } catch (e) {
      console.warn('[SbSync] pullSettings failed:', e);
      return null;
    }
  }
};

// Debounced persist hook — stamps lastSaved, refreshes UI label
let _persistTimer = null;
function persist() {
  if (_persistTimer) clearTimeout(_persistTimer);
  _persistTimer = setTimeout(() => {
    Store._touch();
    _persistTimer = null;
    _refreshLastSaved();
  }, 400);
}
// Live-update the "Last updated X ago" label every 30s
function _refreshLastSaved() {
  const lsEl = el('settingsLastSaved');
  if (lsEl) {
    const ls = Store.getLastSaved();
    if (ls) lsEl.textContent = timeAgo(ls);
  }
}
setInterval(_refreshLastSaved, 30000);

// Drive the sync button icon + label
let _syncResetTimer = null;
const _isNetErr = m => /failed to fetch|networkerror|load failed|network request failed|timed? ?out/i.test(m || '');
let _netToastShown = false;
let _syncLast = null; // last sync result, for bug reports
function _setSyncStatus(state) {
  if (state !== 'syncing' && state !== 'default') _syncLast = { state, at: Date.now() };
  const btn = el('syncBtn'),
    label = el('syncBtnLabel');
  if (!btn) return;
  if (_syncResetTimer) {
    clearTimeout(_syncResetTimer);
    _syncResetTimer = null;
  }

  // Hide all icons first
  el('syncIconDefault').style.display = 'none';
  el('syncIconSpinner').style.display = 'none';
  el('syncIconCheck').style.display = 'none';
  el('syncIconError').style.display = 'none';
  btn.classList.remove('syncing', 'synced', 'error');

  if (state === 'syncing') {
    el('syncIconSpinner').style.display = '';
    btn.classList.add('syncing');
    label.textContent = 'Syncing';
  } else if (state === 'failed') {
    el('syncIconError').style.display = '';
    btn.classList.add('error');
    label.textContent = 'Sync Error';
    // Return to default after 2s — but keep error state in backend
    _syncResetTimer = setTimeout(() => _setSyncStatus('default'), 2000);
  } else if (state === 'synced') {
    el('syncIconCheck').style.display = '';
    btn.classList.add('synced');
    label.textContent = 'Synced';
    _netToastShown = false;
    // Return to default after 2s
    _syncResetTimer = setTimeout(() => _setSyncStatus('default'), 2000);
  } else if (state === 'blocked') {
    // The network drops 5pm's requests. Stays until a sync goes through.
    el('syncIconError').style.display = '';
    btn.classList.add('error');
    label.textContent = 'Not Synced';
  } else {
    // default — idle state
    el('syncIconDefault').style.display = '';
    label.textContent = 'Sync';
  }
}

// Click handler: in error state → retry; in default → manual sync
function _onSyncBtnClick() {
  if (_lastFailedDays.length || _lastFailedCfg) {
    retrySyncNow();
  } else if (_hasPending()) {
    _syncNow();
  } else {
    // Nothing dirty — force a full pull+push cycle; reset cooldown timer
    _setSyncStatus('syncing');
    SbSync.pullAll({ full: true }).then(() => {
      localStorage.setItem('wh_last_pull', String(Date.now()));
      _setSyncStatus('synced');
      showToast('Synced', 'success');
    });
  }
}

// ══════════════════════════════════════════════════════
// SYNC ENGINE — dirty-state tracking + batched writes
// ══════════════════════════════════════════════════════
//
// Strategy:
//   Immediate  → start/end/pause/resume shift, edit/delete session
//   Debounced  → 20s idle after any change (safety net)
//   Lifecycle  → visibilitychange, pagehide, beforeunload
//   Reconnect  → online event flushes pending
//   Checkpoint → every 10 min while session active + dirty
//
// Local-first: UI updates localStorage instantly. Cloud is the
// backup + multi-device sync layer, never the source of truth
// for the active device.

let _applyingRemote = false;

// ── Local-write guard (survives reloads) ──────────────
// Marks a day key as having an unsent local write so pullAll never
// overwrites it with stale remote data. Cleared only after a
// successful Supabase push.
const _ND_KEY = 'wh_note_dirty'; // { dateKey: timestamp }
function _setNoteDirty(dk) {
  try {
    const d = JSON.parse(localStorage.getItem(_ND_KEY) || '{}');
    d[dk] = Date.now();
    localStorage.setItem(_ND_KEY, JSON.stringify(d));
  } catch {}
}
function _clearNoteDirty(dk) {
  try {
    const d = JSON.parse(localStorage.getItem(_ND_KEY) || '{}');
    if (!(dk in d)) return;
    delete d[dk];
    if (Object.keys(d).length) localStorage.setItem(_ND_KEY, JSON.stringify(d));
    else localStorage.removeItem(_ND_KEY);
  } catch {}
}
function _isNoteDirty(dk) {
  try {
    const d = JSON.parse(localStorage.getItem(_ND_KEY) || '{}');
    const ts = d[dk];
    return !!ts && Date.now() - ts < 300000; // 5-min guard window
  } catch {
    return false;
  }
}

// ── Dirty-state tracking ──────────────────────────────
const _dirtyDays = new Set(); // date keys with unsynced changes
let _dirtyCfg = false; // cfg changed since last push
let _idleSyncTimer = null; // 20s idle debounce
let _checkpointTimer = null; // 10 min periodic checkpoint
let _lastPushAt = 0; // last successful save (any trigger), for the checkpoint

function _markDirty(dk) {
  if (_applyingRemote) return;
  _dirtyDays.add(dk);
  _scheduleIdleSync();
}

// A settings change goes up within a couple of seconds (not the 20 s idle
// sync), and is remembered on this device until the cloud has it. Without
// that, closing the app right after a change lost it, and the next launch's
// pull put the old value back (Smart Timings "turning itself back on").
const CFG_UNSENT_KEY = 'wh_cfg_unsent';
let _cfgSyncTimer = null;
function _markCfgDirty() {
  if (_applyingRemote) return;
  _dirtyCfg = true;
  if (!DEV_SAMPLE) {
    try {
      localStorage.setItem(CFG_UNSENT_KEY, String(Date.now()));
    } catch {}
  }
  if (_cfgSyncTimer) clearTimeout(_cfgSyncTimer);
  _cfgSyncTimer = setTimeout(() => {
    _cfgSyncTimer = null;
    _flushSync({ silent: true });
  }, 1500);
  _scheduleIdleSync();
}
function _cfgUnsent() {
  try {
    return localStorage.getItem(CFG_UNSENT_KEY);
  } catch {
    return null;
  }
}

function _hasPending() {
  return _dirtyDays.size > 0 || _dirtyCfg;
}

// ── Flush: batch-push all dirty state ─────────────────
let _syncInFlight = false;
let _lastFailedDays = [];
let _lastFailedCfg = false;

async function _flushSync(opts) {
  _flushLiveLog();
  const silent = opts?.silent || false; // silent = no toasts (lifecycle flushes)
  if (!_hasPending() && !_lastFailedDays.length && !_lastFailedCfg) return;

  // Snapshot and clear before async — new mutations go into next batch
  const days = _lastFailedDays.length ? _lastFailedDays : [..._dirtyDays];
  const cfgDirty = _lastFailedCfg || _dirtyCfg;
  _dirtyDays.clear();
  _dirtyCfg = false;
  _lastFailedDays = [];
  _lastFailedCfg = false;

  if (!days.length && !cfgDirty) return;
  _syncInFlight = true;
  _setSyncStatus('syncing');
  SbSync._lastErr = '';

  let failed = false;
  const failedDays = [];

  // Batch day pushes — includes future dates (plans and notes on upcoming days)
  for (const dk of days) {
    const entry = Store.getDay(dk);
    // A deleted day goes up at once as a blank row, which every device
    // reads as "deleted" (see pullAll). One request per delete.
    const ok = await SbSync.pushDay(dk, entry || { lastUpdated: new Date().toISOString() });
    if (!ok) {
      failed = true;
      failedDays.push(dk);
    }
  }
  // Settings push
  if (cfgDirty) {
    const unsentAt = _cfgUnsent();
    const ok = await SbSync.pushSettings(cfg());
    if (!ok) {
      failed = true;
      _lastFailedCfg = true;
    }
    // Clear the marker only if nothing changed while this push was in flight.
    else if (unsentAt && _cfgUnsent() === unsentAt) {
      try {
        localStorage.removeItem(CFG_UNSENT_KEY);
      } catch {}
    }
  }

  _syncInFlight = false;

  if (failed && _isNetErr(SbSync._lastErr)) {
    // Offline, or a network (often a work VPN or firewall) that drops 5pm's
    // requests. Nothing to fix from here, so explain once, not every retry.
    _lastFailedDays = failedDays;
    _setSyncStatus('blocked');
    if (!silent && !_netToastShown) {
      _netToastShown = true;
      const online = navigator.onLine;
      showToast(
        online ? 'Not Syncing on This Network' : "You're Offline",
        'info',
        'Your hours are saved on this device and will sync once ' +
          (online ? 'this network lets 5pm through.' : "you're back online."),
        { label: 'Retry', onClick: retrySyncNow }
      );
    }
  } else if (failed) {
    _lastFailedDays = failedDays;
    _setSyncStatus('failed');
    // The sync chip already conveys success/in-progress; only surface failures,
    // with the error code and a one-tap retry.
    if (!silent)
      showToast('Sync failed', 'error', SbSync._lastErr || 'Please try again', {
        label: 'Retry',
        onClick: retrySyncNow
      });
  } else {
    _lastPushAt = Date.now();
    _setSyncStatus('synced');
    // Success / in-progress are shown via the sync chip — no toast (per design).
  }
}

// ── Retry (called from UI) ─────────────────────────────
function retrySyncNow() {
  // Re-mark anything that failed so _flushSync picks it up
  _flushSync();
}

// ── Immediate sync (important actions) ─────────────────
function _syncNow() {
  if (_idleSyncTimer) {
    clearTimeout(_idleSyncTimer);
    _idleSyncTimer = null;
  }
  _flushSync();
}

// ── Debounced idle sync (20s safety net) ───────────────
function _scheduleIdleSync() {
  if (_idleSyncTimer) clearTimeout(_idleSyncTimer);
  _idleSyncTimer = setTimeout(() => {
    _idleSyncTimer = null;
    _flushSync();
  }, 20000);
}

// ── Periodic checkpoint (while active + dirty) ──
// At most one save per 10 minutes, counted from the last successful save of
// any kind. A tab-hide or Pause save resets the clock, so the checkpoint
// never sends a second copy minutes later. Checks once a minute, so the
// cloud copy of a running session is never more than ~10 min behind.
const _CHECKPOINT_MS = 10 * 60 * 1000;
function _startCheckpoint() {
  if (_checkpointTimer) return;
  _checkpointTimer = setInterval(() => {
    if (_hasPending() && Date.now() - _lastPushAt >= _CHECKPOINT_MS) _flushSync({ silent: true });
  }, 60 * 1000);
}
function _stopCheckpoint() {
  if (_checkpointTimer) {
    clearInterval(_checkpointTimer);
    _checkpointTimer = null;
  }
}

// ── Lifecycle hooks ────────────────────────────────────
// visibilitychange: tab hidden / app minimized → flush silently
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') _flushSync({ silent: true });
  else _refreshFromCloud();
});
// pagehide: PWA close, navigation away
window.addEventListener('pagehide', () => {
  _flushSync({ silent: true });
});
// beforeunload: flush silently if dirty. Never block the unload. An active
// session already survives a reload (restoreSession + _startCheckpoint in
// init), so the "Leave site?" prompt only ever cost the user a click.
window.addEventListener('beforeunload', () => {
  if (_hasPending() || _syncInFlight) _flushSync({ silent: true });
});
// online: network reconnect → flush queued mutations
window.addEventListener('online', () => {
  if (_hasPending() || _lastFailedDays.length || _lastFailedCfg) {
    showToast('Back Online', 'info', '', null);
    _flushSync();
  }
});
// pageshow: bfcache restore (back/forward). init() does NOT re-run on a
// bfcache restore, so without this the app returns showing whatever was on
// screen when it was backgrounded.
window.addEventListener('pageshow', e => {
  if (e.persisted) _refreshFromCloud(true);
});

// ── Refresh from cloud ────────────────────────────────
// Pull latest, reconcile a session ended on another device, then re-render.
// Called on launch (force) and on every resume: tab refocus, PWA foreground,
// bfcache restore. Pulling only at launch left resumed tabs showing stale data.
// When today's log says the session ended, as a time today. checkoutTime has
// seconds; a pause only stores the display string.
function _logEndAt(log) {
  if (log?.checkoutTime) {
    const p = log.checkoutTime.split(':').map(Number);
    const d = new Date();
    d.setHours(p[0] || 0, p[1] || 0, p[2] || 0, 0);
    return d;
  }
  if (log?.pausedAt) return new Date(log.pausedAt);
  return log?.checkoutDisplay ? parse(log.checkoutDisplay) : null;
}

// ── Ended is ended ────────────────────────────────────
// Every device shows a running session, and each used to save "still running" with a
// newer time than the End pressed on another one, so ended sessions came back. Now an
// End wins over a running copy, whatever the clocks say; only Start or Continue reopens.
//
// Does this cloud row end (or pause, or delete) the session running here?
function _cloudEnded(row) {
  if (!row || row.log_date !== todayKey() || !loginDate || autoStopped || _claiming()) return false;
  const at = Date.parse(row.updated_at || '') || 0;
  if (at <= _claimAt) return false; // from before this device's own last save
  if (SbSync._isBlank(row)) return at > +loginDate;
  if (!row.logout_time) return false;
  // This session is already in the cloud as running (not _claiming), so an end there is
  // newer, whatever time it carries ("End at 5:00" pressed at 5:20). Right after a
  // restart, the device that runs it still checks the end isn't an old pause: it was
  // saved after this device's own copy, or is later than the start.
  const mine = Date.parse(Store.getDay(row.log_date)?.lastUpdated || '') || 0;
  return !_runHere() || _claimAt > 0 || at > mine || Date.parse(row.logout_time) > +loginDate;
}
// Take that end: today's copy, then the timer. A note not sent yet is kept.
function _endFromCloud(row) {
  const dk = row.log_date,
    local = Store.getDay(dk);
  let unsent = false;
  if (SbSync._isBlank(row)) Store.remove(KEY.day + dk);
  else {
    const day = SbSync._fromRow(row, local);
    unsent = _isNoteDirty(dk) && (local?.note || '') !== (day.note || '');
    if (unsent) day.note = local?.note || undefined;
    Store.setDay(dk, day);
  }
  if (unsent) _dirtyDays.add(dk);
  else {
    _dirtyDays.delete(dk);
    _clearNoteDirty(dk);
  }
  _stopFromRemote(Store.getDay(dk));
}
// Stop the timer because another device ended, paused or deleted today. Silent: no
// modals, no prompts.
function _stopFromRemote(log) {
  cancelScheduledNotifications();
  if (ticker) {
    clearInterval(ticker);
    ticker = null;
  }
  _stopCheckpoint();
  loginDate = null;
  autoStopped = false;
  wasDone = false;
  notifSent = false;
  // Paused: the hours so far, for Resume. Ended: the day's own log has them.
  _sessionAccSecs = log?.pausedAt ? Math.round((log.hoursWorked || 0) * 3600) : 0;
  Store.clearSession();
  _releaseRun();
  setCalcBtnState('start');
  el('shiftInputRow').classList.remove('active-state', 'hidden');
  el('shiftActiveLabel').textContent = '—';
  el('autostopBanner').classList.remove('show');
  // Close any modals that fired from stale local state before the end arrived
  el('dailyTargetReachedOverlay')?.classList.remove('open');
  el('endSessionOverlay')?.classList.remove('open');
}
// A "running" row for a day ended here, that just carries on the session we ended: a
// copy from a device that hasn't seen the End yet. Never restart from it. A session
// really continued elsewhere has a gap in its hours (or says "active" once our End is up).
function _staleRun(row, local) {
  if (!local || loginDate || row.log_date !== todayKey() || !row.login_time || row.logout_time) return false;
  if (!local.checkoutTime && !local.pausedAt) return false;
  if (row.status === 'active' && !local.endPending) return false;
  const sinceEnd = (Date.parse(row.updated_at) - _logEndAt(local)) / 1000;
  return (parseFloat(row.hours_worked) || 0) * 3600 >= (local.hoursWorked || 0) * 3600 + sinceEnd - 90;
}
// The session running here was changed on another device (its start corrected, or ended
// and continued there): its hours no longer match what this device is counting.
function _runMoved(row, local) {
  if (_claiming() || _syncInFlight || !row.login_time || row.logout_time) return false;
  const at = Date.parse(row.updated_at);
  // Not one of this device's own saves coming back, nor older than an unsent edit.
  if (!(at > (_claimAt || Date.parse(local?.lastUpdated) || 0))) return false;
  const ours = _sessionAccSecs + (at - loginDate) / 1000;
  return Math.abs((parseFloat(row.hours_worked) || 0) * 3600 - ours) > (_runHere() ? 120 : 30);
}
function _reanchorRun(dk) {
  loginDate = null;
  if (!_resumeFromLog(Store.getDay(dk))) return;
  persistSession();
  scheduleNotifications(loginDate.toISOString());
}
function _paintAfterRemote() {
  renderHistory();
  renderPenalties();
  if (loginDate && !autoStopped) render();
  else renderEmptyState();
}

let _lastPullAt = 0;
// full: download every row (launch). Otherwise only rows changed since the
// last pull (see SbSync.pullAll).
function _refreshFromCloud(force, full) {
  // ponytail: 30s throttle so ordinary tab-switching does not hammer Supabase.
  // Lower it if cross-device lag matters more than request volume.
  if (_dropStaleLive()) force = true;
  if (!force && Date.now() - _lastPullAt < 30000) return;
  _lastPullAt = Date.now();
  return SbSync.pullAll({ full }).then(pulled => {
    localStorage.setItem('wh_last_pull', String(Date.now()));
    // Only on merged data: closing a stale local copy offline would stamp it
    // newer than the other device's real hours and overwrite them.
    if (pulled) _closeStaleDays();

    // ── Cross-device session reconciliation ──────────────────────────────
    // If Supabase says today's session is ended (another device checked out)
    // but we still have a live local ticker running, force-stop silently —
    // no modals, no prompts. Whichever device has the latest timestamp wins.
    //
    // checkoutDisplay alone is NOT enough to conclude that. endSession()
    // (Pause) writes it too, and Resume does not clear it, so a paused-then-
    // resumed session sits there with a live loginDate AND a checkoutDisplay
    // left over from the pause. This used to force-stop that session on the
    // next resume-driven pull, which is every tab switch past the 30s
    // throttle: the session appeared to pause itself a few seconds after
    // being resumed, over and over.
    //
    // The discriminator is the end time itself: a genuine remote end is
    // after our current session began; a stale pause end is before it.
    // It used to compare lastUpdated, but a running session rewrites that
    // every 30s, so after any pause and resume the next refresh (a relaunch
    // after an update, showing the window) "ended" the session at a random
    // hour. (Relies on the two devices' clocks being roughly in step, which
    // is already true for everything else here.)
    //
    // pullAll already stopped a session its rows say has ended (_cloudEnded). This
    // catches a day whose saved copy was ended while the session was still open here.
    _liveHoldUntil = 0; // the cloud has answered (or can't be reached): saving may go on
    const _pulled = Store.getDay(todayKey());
    const _endAt = _logEndAt(_pulled);
    const _endedRemotely =
      !!loginDate && !autoStopped && !_claiming() && !!_endAt && _endAt.getTime() > loginDate.getTime();
    if (_endedRemotely) _stopFromRemote(_pulled);

    // And the other way round: a session started on another device since
    // this one last looked. Pick it up instead of showing an empty day.
    else if (!loginDate && !autoStopped && _resumeFromLog(_pulled)) _startCheckpoint();

    // Penalties live on the one-page layout now; nothing else renders them at launch.
    renderHistory();
    renderPenalties();
    // Don't call render() for auto-stopped sessions — the ticker is dead and
    // render() would incorrectly fire the Daily Target modal.
    if (!loginDate || autoStopped) renderEmptyState();
    else render();
  });
}

// Launch glance: the pill shows once the splash is gone and stays until the
// first pull is done, at least half a second so it reads as a glance, not a
// flicker. Capped at 8 s so a slow network can't leave it up.
function _syncGlance(pull) {
  const pill = el('syncPill');
  if (!pill || !pull || !navigator.onLine) return;
  const splashGone = new Promise(r => {
    const t = setInterval(() => {
      const l = el('appLoader');
      if (!l || l.classList.contains('app-loader-out')) {
        clearInterval(t);
        r();
      }
    }, 50);
  });
  splashGone.then(() => {
    pill.classList.add('show');
    const minShown = new Promise(r => setTimeout(r, 500));
    const done = Promise.race([pull.catch(() => {}), new Promise(r => setTimeout(r, 8000))]);
    Promise.all([minShown, done]).then(() => pill.classList.remove('show'));
  });
}

// ── saveDayLog / saveCfg — local-first, dirty-tracked ──
function saveDayLog(k, v) {
  Store.setDay(k, v);
  persist();
  _markDirty(k);
}

// Immediate sync variant — for important user actions
function saveDayLogAndSync(k, v) {
  Store.setDay(k, v);
  persist();
  _markDirty(k);
  _syncNow();
}

const saveCfg = v => {
  Store.setCfg(v);
  persist();
  _markCfgDirty();
};

// Immediate settings sync — for important changes
const saveCfgAndSync = v => {
  Store.setCfg(v);
  persist();
  _markCfgDirty();
  _syncNow();
};

// ── REAL-TIME SYNC ────────────────────────────────────────────────────────
// Streams this user's setting & work-log changes from Supabase to all their
// open devices using Postgres Changes, filtered to their own user_id (privacy
// + free-tier bandwidth). Incoming data is piped straight into local state.
let _sbRealtimeCh = null;
function initRealtimeSync() {
  if (DEV_SAMPLE) return; // Sample Data: no live updates from the real account
  SbSync._uid().then(uid => {
    if (!uid || _sbRealtimeCh) return;
    _sbRealtimeCh = window._sbClient
      .channel('user-sync-' + uid)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'user_kv', filter: 'user_id=eq.' + uid },
        _onRemoteSettings
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'work_logs', filter: 'user_id=eq.' + uid },
        _onRemoteWorkLog
      )
      .subscribe();
  });
}

// Apply a settings change pushed from another device into UI state
function _onRemoteSettings(payload) {
  const row = payload.new || {};
  // user_kv carries both the config blob and the devices map.
  if (row.key === 'devices') {
    _onRemoteDevices(row);
    return;
  }
  if (row.key !== 'config' || !row.value) return;
  if (row.value.src === SbSync._clientId) return; // ignore our own echo
  const remoteCfg = row.value.cfg;
  if (!remoteCfg || typeof remoteCfg !== 'object') return;
  _applyingRemote = true;
  try {
    Store.setCfg(remoteCfg);
    populateSettings();
    renderNotifs(); // update dismissed state immediately on this device
    if (loginDate) render();
    else renderEmptyState();
    showToast('Settings updated', 'info', 'Changes from another device were synced.');
  } finally {
    _applyingRemote = false;
  }
}

// Apply a work-log change pushed from another device into UI state
function _onRemoteWorkLog(payload) {
  const newRow = payload.new || {};
  const oldRow = payload.old || {};
  const dk = newRow.log_date || oldRow.log_date;
  if (!dk) return;
  _applyingRemote = true;
  try {
    if (payload.eventType === 'DELETE') {
      Store.remove(KEY.day + dk);
      if (dk === todayKey() && loginDate && !autoStopped && !_claiming()) _stopFromRemote(null);
    } else {
      const how = SbSync._merge(newRow);
      // It would have restarted the day ended here: send that End again.
      if (how === 'reend') {
        _dirtyDays.add(dk);
        setTimeout(_syncNow, 0);
      }
      if (how !== 'applied') return;
    }
    // A session just started on another device: run it here too.
    if (dk === todayKey() && !loginDate && !autoStopped && _resumeFromLog(Store.getDay(dk))) _startCheckpoint();
    renderHistory();
    if (!loginDate) renderEmptyState();
    else if (dk === todayKey() && !autoStopped) render(); // a new day type shows at once
  } finally {
    _applyingRemote = false;
  }
}

// Today's log has a start and no end: a session is running, here or on
// another device. Run its timer on this one. Launch, the pull when the app
// comes back to the foreground, and live updates all come through here, so
// a phone shows the desktop's session without a reload. False when the
// start time is still in the future.
function _resumeFromLog(tl) {
  if (!tl?.loginTime || tl.autostopped || tl.checkoutDisplay) return false;
  const pts = tl.loginTime.split(':').map(Number);
  const d = new Date();
  d.setHours(pts[0] || 0, pts[1] || 0, pts[2] || 0, 0);
  if (d <= new Date()) {
    // loginTime is the day's first start, so after a pause it doesn't
    // mark the running segment. The log's hours were current as of
    // lastUpdated, so carry on from there instead of counting the pause.
    const at = tl.lastUpdated ? new Date(tl.lastUpdated) : null;
    // (The server's clock may run a little ahead of this one.)
    if (tl.hoursWorked != null && at && !isNaN(at) && at >= d && at - Date.now() < 300000) {
      _sessionAccSecs = Math.round(tl.hoursWorked * 3600);
      loginDate = new Date(Math.min(+at, Date.now()));
    } else {
      _sessionAccSecs = 0;
      loginDate = d;
    }
    setCalcBtnState('running');
    el('shiftInputRow').classList.add('active-state');
    el('shiftActiveLabel').textContent = `Started at ${short(d)}`;
    render();
    if (ticker) clearInterval(ticker);
    ticker = setInterval(render, 1000);
    _elsePoll(true); // which device runs it, and is it still checking in? (#73)
    return true;
  }
  return false;
}

// Session state persistence
function persistSession() {
  if (!loginDate) {
    Store.clearSession();
    return;
  }
  Store.setSession({
    loginISO: loginDate.toISOString(),
    accSecs: _sessionAccSecs,
    sessionDate: todayKey(),
    autoStopped,
    sessionTag: 'realtime'
  });
}

function restoreSession() {
  const s = Store.getSession();
  if (!s || s.sessionDate !== todayKey()) {
    Store.clearSession();
    return;
  }
  _sessionAccSecs = s.accSecs || 0;
  if (s.loginISO && !s.autoStopped) {
    const d = new Date(s.loginISO);
    if (isNaN(d.getTime()) || d > new Date()) {
      Store.clearSession();
      return;
    }
    // The day was ended or paused after this session began: it stays that way.
    const end = _logEndAt(dayLog(todayKey()));
    if (end && end > d) {
      _sessionAccSecs = 0;
      Store.clearSession();
      return;
    }
    loginDate = d;
    setCalcBtnState('running');
    el('shiftInputRow').classList.add('active-state');
    el('shiftActiveLabel').textContent = `Started at ${short(loginDate)}`;
    el('autostopBanner').classList.remove('show');
    if (ticker) clearInterval(ticker);
    ticker = setInterval(render, 1000);
  } else if (_sessionAccSecs > 0) {
    setCalcBtnState('ended');
  }
}

// Export Backup — structured v2 JSON with user-friendly filename
// Returns the file name. The browser picks the folder (5pm can't see it); its default
// is the Downloads folder, which the toast names (#72).
function exportBackup(silent) {
  const snap = Store.snapshot();
  const c = cfg();
  const name = (c.name || '').trim().replace(/\s+/g, '_') || 'log';
  const date = new Date().toISOString().slice(0, 10);
  const file = `wh_${name}_${date}.json`;
  const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = file;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  if (silent !== true) showToast('Exported', 'success', `${file} is saved in your Downloads folder.`);
  return file;
}

// ── Backup & Restore: Import in place (#72, uiarc "file-upload") ──
// Import opens a drop field inside the row. A good file asks Merge (default: adds the
// backup's days, keeps yours) or Overwrite (replaces your log), with an optional copy of
// the current log downloaded first.
const _IMP_MAX = 5 * 1048576;
let _impSnap = null;
const _impSize = n =>
  n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;
const _IMP_X =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
const _IMP_FILE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>';
function _impReset() {
  _impSnap = null;
  const f = el('impFiles'),
    st = el('impStatus'),
    inp = el('logFileInput');
  if (f) f.innerHTML = '';
  if (st) {
    st.textContent = '';
    st.classList.remove('err');
  }
  if (inp) inp.value = '';
  _impCompact(false);
}
// Once a good file is in, the field folds into a slim "Choose another file" strip.
function _impCompact(on) {
  const d = el('impDrop');
  if (!d) return;
  d.classList.toggle('compact', on);
  el('impDropT').textContent = on ? 'Choose another file' : 'Import a backup';
  _impFitEdge();
}
// The dashed edge is an SVG rect sized to the field, so a drag can close its dashes.
function _impFitEdge() {
  const d = el('impDrop'),
    r = el('impEdge');
  if (!d || !r || !d.offsetWidth) return;
  const rad = d.classList.contains('compact') ? 12 : 16;
  r.setAttribute('width', d.offsetWidth - 1);
  r.setAttribute('height', d.offsetHeight - 1);
  r.setAttribute('rx', rad);
  r.setAttribute('ry', rad);
}
function _impSetOpen(open) {
  const slot = el('impSlot'),
    btn = el('impBtn');
  if (!slot || !btn) return;
  slot.classList.toggle('open', open);
  btn.setAttribute('aria-expanded', String(open));
  el('impDrop').tabIndex = open ? 0 : -1;
  if (!open) _impReset();
}
// A file row: name, size and what's happening ("Reading…" with a bar, "Ready", "Not accepted").
function _impFileRow(file, state) {
  const f = el('impFiles');
  f.innerHTML = `<div class="imp-file">${_IMP_FILE}<div class="imp-fc"><strong></strong><span class="${state === 'bad' ? 'err' : ''}" id="impFm"></span>${state === 'reading' ? '<div class="imp-trk"><i id="impBar"></i></div>' : ''}</div><span id="impOkSlot"></span><button type="button" class="imp-x">${_IMP_X}</button></div>`;
  f.querySelector('strong').textContent = file.name;
  f.querySelector('.imp-x').setAttribute('aria-label', `Remove ${file.name}`);
  f.querySelector('.imp-x').onclick = () => {
    _impReset();
    el('impDrop')?.focus();
  };
  el('impFm').textContent = `${_impSize(file.size)} · ${state === 'bad' ? 'Not accepted' : 'Reading…'}`;
  if (state === 'reading')
    requestAnimationFrame(() => {
      const b = el('impBar');
      if (b) b.style.width = '100%';
    });
}
function _impFail(file, msg) {
  _impSnap = null;
  _impFileRow(file, 'bad');
  const st = el('impStatus');
  st.textContent = msg;
  st.classList.add('err');
  el('logFileInput').value = '';
}
function importLogFile(file) {
  if (!file) return;
  _impReset();
  if (!/\.json$/i.test(file.name))
    return _impFail(file, "That isn't a 5pm backup. Pick a .json file you exported from 5pm.");
  if (file.size > _IMP_MAX) return _impFail(file, 'That file is larger than 5 MB.');
  _impFileRow(file, 'reading');
  const r = new FileReader();
  r.onload = ev => {
    let snap, days;
    try {
      snap = JSON.parse(ev.target.result);
      if (typeof snap !== 'object' || Array.isArray(snap) || snap === null) throw new Error('root');
      days = snap.tracking?.days || snap.days || snap;
      if (typeof days !== 'object' || Array.isArray(days)) throw new Error('days');
    } catch {
      return _impFail(file, "This file can't be read as a 5pm backup.");
    }
    const count = Object.keys(days).filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k)).length;
    if (!count) return _impFail(file, 'This backup has no days in it.');
    _impSnap = snap;
    const userName = snap.user?.name || snap.cfg?.name || '';
    const exportedAt = snap.exportedAt
      ? new Date(snap.exportedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
      : '';
    setTimeout(() => {
      if (_impSnap !== snap) return;
      el('impFm').textContent = `${_impSize(file.size)} · Ready`;
      el('impBar')?.parentElement.remove();
      el('impOkSlot').innerHTML =
        '<span class="imp-ok"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12.5l5 5L20 6.5"/></svg></span>';
      const card = document.createElement('div');
      _impCompact(true);
      card.className = 'imp-choice';
      card.setAttribute('role', 'group');
      card.setAttribute('aria-labelledby', 'impChT');
      card.innerHTML = `<b id="impChT">Merge or overwrite?</b><p></p>
            <label class="imp-keep"><input type="checkbox" id="impKeep" checked><span class="imp-cb" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg></span><span><b>Download my current log first</b><small>A copy of what's on this device now, just in case.</small></span></label>
            <div class="imp-acts"><button type="button" class="btn-danger-2" id="impOver">Overwrite</button><button type="button" class="btn btn-primary" id="impMerge">Merge</button></div>`;
      const who = userName ? `${userName}'s backup` : 'This backup';
      card.querySelector('p').innerHTML =
        `${_escHtml(who)} has ${count} day${count === 1 ? '' : 's'}${exportedAt ? `, exported ${_escHtml(exportedAt)}` : ''}. <b>Merge</b> adds them to your log and keeps what's already here; for a day in both, the newer one stays. <b>Overwrite</b> replaces your whole log with the backup.`;
      el('impFiles').appendChild(card);
      el('impMerge').onclick = () => _impApply('merge');
      el('impOver').onclick = () => _impApply('overwrite');
    }, 600);
  };
  r.onerror = () => _impFail(file, "This file couldn't be read.");
  r.readAsText(file);
}
function _impApply(mode) {
  const snap = _impSnap;
  if (!snap) return;
  const saved = el('impKeep')?.checked ? exportBackup(true) : null;
  const count = Store.importSnap(snap, mode);
  if (!count) {
    showToast("Couldn't import", 'error', 'No days in this backup could be read.');
    return;
  }
  SbSync.pushAll(); // sync the imported history (fire-and-forget)
  if (mode === 'overwrite') {
    Store.clearSession();
    loginDate = null;
    _sessionAccSecs = 0;
    _sessionCheckoutTime = null;
    autoStopped = false;
    wasDone = false;
    notifSent = false;
    if (ticker) {
      clearInterval(ticker);
      ticker = null;
    }
    selectedDayKey = todayKey();
    renderEmptyState();
    populateSettings();
  } else selectDay(todayKey());
  _impSetOpen(false);
  renderAnalytics();
  renderHistory();
  renderPenalties();
  renderSurplusCircles();
  const days = snap.tracking?.days || snap.days || {};
  const latest = Object.keys(days)
    .filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k))
    .sort()
    .pop();
  if (latest) _wfGoTo(new Date(latest + 'T00:00'), false);
  const old = saved ? ` Your old log is saved as ${saved} in your Downloads folder.` : '';
  if (mode === 'merge')
    showToast('Merged', 'success', `${count} day${count === 1 ? '' : 's'} from your backup are in your log.${old}`);
  else showToast('Overwritten', 'success', `Your log now matches the backup.${old}`);
}
(function _impInit() {
  const btn = el('impBtn'),
    drop = el('impDrop'),
    inp = el('logFileInput');
  if (!btn || !drop || !inp) return;
  btn.addEventListener('click', () => _impSetOpen(btn.getAttribute('aria-expanded') !== 'true'));
  drop.addEventListener('click', () => inp.click());
  drop.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      inp.click();
    }
  });
  inp.addEventListener('change', () => importLogFile(inp.files[0]));
  let depth = 0;
  const drag = on => {
    drop.classList.toggle('dragging', on);
    el('impDropT').textContent = on
      ? 'Drop to add a file'
      : drop.classList.contains('compact')
        ? 'Choose another file'
        : 'Import a backup';
  };
  const at = e => {
    const r = drop.getBoundingClientRect();
    drop.style.setProperty('--mx', `${e.clientX - r.left}px`);
    drop.style.setProperty('--my', `${e.clientY - r.top}px`);
  };
  if (window.ResizeObserver) new ResizeObserver(_impFitEdge).observe(drop);
  drop.addEventListener('dragenter', e => {
    e.preventDefault();
    depth++;
    drag(true);
    at(e);
  });
  drop.addEventListener('dragleave', () => {
    if (--depth <= 0) {
      depth = 0;
      drag(false);
    }
  });
  drop.addEventListener('dragover', e => {
    e.preventDefault();
    at(e);
  });
  drop.addEventListener('drop', e => {
    e.preventDefault();
    depth = 0;
    drag(false);
    importLogFile(e.dataTransfer?.files?.[0]);
  });
  el('impSlot').addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      _impSetOpen(false);
      btn.focus();
    }
  });
})();

// "Left at" as the moment you actually left: the first time after Started. A time typed
// without AM/PM ("12:20") used to be read as 12:20 PM and pushed to the next day when it
// came before the start, so 3:20 PM to "12:20" saved as 21h instead of 9h (bug, 1.2.36).
// AM/PM you type, and 24-hour mode, are kept as they are.
function _deEndAt(s, e, raw, h24) {
  const after = x => (x <= s ? new Date(+x + 864e5) : x);
  let best = after(e);
  if (!h24 && !/[ap]/i.test(raw || '')) {
    const other = after(new Date(+e + (e.getHours() < 12 ? 12 : -12) * 36e5));
    if (other - s < best - s) best = other;
  }
  return best;
}
function saveDayEditModal() {
  const key = _dayEditKey;
  if (!key) return;
  if (_isWkndNoteModal) {
    const ex = dayLog(key) || {};
    const noteVal = el('deNote')?.value.trim() || '';
    const ts = new Date().toISOString();
    _setNoteDirty(key); // guard against pullAll race before push lands
    if (noteVal) {
      saveDayLogAndSync(key, { ...ex, note: noteVal, lastUpdated: ts });
    } else {
      const u = { ...ex };
      delete u.note;
      u.lastUpdated = ts;
      saveDayLogAndSync(key, u);
    }
    closeDayEditModal();
    renderWeekendState(key, 'weekend');
    return;
  }
  const s = parse(el('deStart').value),
    e = parse(el('deEnd').value);
  // Seconds are kept only when you typed them ("09:02:37 AM"); otherwise :00.
  const withSecs = /\d:\d\d:\d\d/.test(`${el('deStart').value} ${el('deEnd').value}`);
  if (!withSecs) {
    s?.setSeconds(0, 0);
    e?.setSeconds(0, 0);
  }
  const c = cfg();
  const ex = dayLog(key) || {};
  const isToday = key === todayKey();

  // Check active override button
  let activeOverride = el('deHalfDay').classList.contains('active')
    ? 'halfday'
    : el('deHoliday').classList.contains('active')
      ? 'holiday'
      : el('deLeave').classList.contains('active')
        ? 'leave'
        : null;
  const _deNoteVal = el('deNote')?.value.trim() || '';

  // A future day is only planned: no times are asked for or checked.
  // Full Day clears the plan, keeping a note if one was written.
  if (key > todayKey() && !activeOverride) {
    // Nothing saved and nothing written: there's no plan to store.
    if (Object.keys(ex).length || _deNoteVal)
      saveDayLogAndSync(key, {
        ...ex,
        futurePlan: null,
        futureReason: _deNoteVal || null,
        lastUpdated: new Date().toISOString()
      });
    el('deErr').classList.remove('show');
    persist();
    closeDayEditModal();
    renderHistory();
    renderPenalties();
    renderSurplusCircles();
    if (key === selectedDayKey) selectDay(todayKey());
    return;
  }

  // Half-day demotion: if the half-day layout is active but the user has entered real
  // login + logout times that exceed half the daily target, treat it as a normal entry
  // (switch back to the default duration/target layout instead of the half-day card).
  // (Times left as they were keep the type you picked.)
  const sameTimes =
    !!ex.loginDisplay &&
    !!s &&
    short(s) === ex.loginDisplay &&
    (e ? short(e) === ex.checkoutDisplay : !ex.checkoutDisplay);
  if (activeOverride === 'halfday' && s && e && key <= todayKey() && !sameTimes) {
    const _eHd = _deEndAt(s, e, el('deEnd').value, cfg().use24h === true);
    if (Math.floor((_eHd - s) / 1000) > (c.dailyH * 3600) / 2) activeOverride = null;
  }

  // Today off, with the session still running: end it first, as the day-type menu asks.
  if (isToday && loginDate && !autoStopped && (activeOverride === 'holiday' || activeOverride === 'leave')) {
    el('deErr').textContent = "End today's session first.";
    el('deErr').classList.add('show');
    return;
  }
  // The day as it will be saved: a new type drops the old one's target and plan.
  const base =
    (ex.override || null) === activeOverride
      ? { ...ex, futurePlan: undefined, futureReason: undefined }
      : _withDayType(ex, activeOverride === 'halfday' ? 'halfday' : 'fullday');
  const _isFutureDay = new Date(key + 'T12:00') > new Date() && key !== todayKey();
  // Half Day with times typed in goes through the same saves as a Full Day below. It
  // used to ignore the times and store half the daily hours, worked or not.
  if (activeOverride === 'halfday' && (_isFutureDay || sameTimes || !s || (!e && !isToday))) {
    if (_isFutureDay) {
      saveDayLogAndSync(key, {
        ...ex,
        futurePlan: 'halfday',
        lastUpdated: new Date().toISOString(),
        ...(_deNoteVal ? { futureReason: _deNoteVal } : { futureReason: null })
      });
    } else {
      saveDayLogAndSync(key, {
        ...base,
        // No times: a past half day counts as half the hours; today has only what's worked.
        ...(isToday || ex.loginTime ? {} : { hoursWorked: c.dailyH / 2 }),
        sessionTag: isToday ? ex.sessionTag : 'edited',
        lastUpdated: new Date().toISOString(),
        ...(_deNoteVal ? { note: _deNoteVal } : { note: null })
      });
      if (isToday && loginDate) scheduleNotifications(loginDate.toISOString());
    }
  } else if (activeOverride === 'holiday' || activeOverride === 'leave') {
    if (_isFutureDay) {
      saveDayLogAndSync(key, {
        ...ex,
        futurePlan: activeOverride,
        lastUpdated: new Date().toISOString(),
        ...(_deNoteVal ? { futureReason: _deNoteVal } : { futureReason: null })
      });
      setTimeout(() => _payrollCheck('dayoff', key), 0); // Penalty Reminders, rung 1
    } else {
      saveDayLogAndSync(key, {
        ...base,
        hoursWorked: 0,
        override: activeOverride,
        sessionTag: 'edited',
        lastUpdated: new Date().toISOString(),
        ...(_deNoteVal ? { note: _deNoteVal } : { note: null })
      });
    }
  } else if (s && !e && isToday) {
    // Today — end time is optional (session may not be done yet)
    if (loginDate) {
      // Session active: the corrected start moves the hours with it.
      _moveDayStart(s);
      el('shiftActiveLabel').textContent = `Started at ${short(s)}`;
      persistSession();
    } else {
      // No active session — start one from the given time, counting from zero
      // (hours from an earlier pause used to be added on top).
      _sessionAccSecs = 0;
      loginDate = s;
      _markRunHere();
      wasDone = false;
      notifSent = false;
      autoStopped = false;
      setCalcBtnState('running');
      el('shiftInputRow').classList.add('active-state');
      el('shiftActiveLabel').textContent = `Started at ${short(s)}`;
      persistSession();
      if (ticker) clearInterval(ticker);
      ticker = setInterval(render, 1000);
      _startCheckpoint();
    }
    saveDayLogAndSync(key, {
      ...base,
      checkoutTime: undefined, // running: no end
      checkoutDisplay: undefined,
      pausedAt: undefined,
      autostopped: false,
      loginTime: `${s.getHours()}:${s.getMinutes()}:${s.getSeconds()}`,
      loginDisplay: short(s),
      sessionTag: 'edited',
      withSecs: withSecs || undefined,
      lastUpdated: new Date().toISOString(),
      override: activeOverride,
      ...(_deNoteVal ? { note: _deNoteVal } : { note: null })
    });
    scheduleNotifications(loginDate.toISOString());
    el('deErr').classList.remove('show');
    persist();
    closeDayEditModal();
    renderHistory();
    renderPenalties();
    renderSurplusCircles();
    selectDay(key);
    return;
  } else {
    if (!s) {
      el('deErr').textContent = 'Enter a start time.';
      el('deErr').classList.add('show');
      return;
    }
    if (!e) {
      el('deErr').textContent = 'Enter an end time.';
      el('deErr').classList.add('show');
      return;
    }
    // The first time after the start (overnight goes to the next day).
    const eAdj = _deEndAt(s, e, el('deEnd').value, c.use24h === true);
    el('deErr').classList.remove('show');
    const worked = Math.floor((eAdj - s) / 1000);
    // Exit time was explicitly set for today → end any active session, before saving:
    // the save syncs at once, and that rewrote the day as still running.
    // Also covers a *paused* day (loginDate already null, but _sessionAccSecs
    // still holds the accumulated time): renderEmptyState reads _sessionAccSecs
    // in preference to the saved log, so leaving it stale here would make the
    // edit appear to do nothing.
    if (isToday && (loginDate || _sessionAccSecs > 0)) {
      cancelScheduledNotifications();
      if (ticker) {
        clearInterval(ticker);
        ticker = null;
      }
      _stopCheckpoint();
      loginDate = null;
      autoStopped = false;
      _sessionAccSecs = 0;
      Store.clearSession();
      _releaseRun();
      setCalcBtnState('ended');
      el('shiftInputRow').classList.remove('active-state', 'hidden');
      el('shiftActiveLabel').textContent = '—';
      el('autostopBanner').classList.remove('show');
    }
    saveDayLogAndSync(key, {
      ...base,
      pausedAt: undefined,
      endPending: isToday || undefined,
      loginTime: `${s.getHours()}:${s.getMinutes()}:${s.getSeconds()}`,
      loginDisplay: short(s),
      checkoutTime: `${p2(eAdj.getHours())}:${p2(eAdj.getMinutes())}:${p2(eAdj.getSeconds())}`,
      checkoutDisplay: short(eAdj),
      withSecs: withSecs || undefined,
      hoursWorked: worked / 3600,
      lastUpdated: new Date().toISOString(),
      sessionTag: 'edited',
      override: activeOverride,
      ...(_deNoteVal ? { note: _deNoteVal } : { note: null })
    });
  }

  persist();
  closeDayEditModal();
  renderHistory();
  renderPenalties();
  renderSurplusCircles();
  // Always refresh the overview when editing today, regardless of session state
  if (key === todayKey()) {
    selectDay(key); // also removes weekend-mode if override was cleared
  } else if (key === selectedDayKey) {
    const _isFutureSave = new Date(key + 'T12:00') > new Date() && key !== todayKey();
    if (_isFutureSave) selectDay(todayKey());
    else selectDay(key);
  }
}

// ── WEEK PLAN MODAL ────────────────────────────────
const WP_DISMISSED_KEY = 'wh_wp_dismissed';
function getWpDismissedWeek() {
  try {
    return localStorage.getItem(WP_DISMISSED_KEY) || '';
  } catch {
    return '';
  }
}
function currentWeekId() {
  const wk = week(0);
  return wk[0].key;
}
function shouldShowWeekPlan() {
  if (new Date().getDay() !== 1) return false; // only on Mondays
  if (getWpDismissedWeek() === currentWeekId()) return false;
  return true;
}
function openWeekPlanModal() {
  const c = cfg(),
    wk = week(0),
    tk = todayKey();
  // weekRangeLabel names both months when the week runs into a new one.
  el('wpWeekRange').textContent = `${weekRangeLabel(0)} · Confirm your schedule`;

  // One dropdown per day. A change saves straight away, as before.
  const rows = el('wpDayRows');
  rows.innerHTML = _wpDayRowsHtml(wk, tk, 'wpSel');
  rows.onchange = _wpOnChange;
  window.MenuSelect?.enhance(rows); // same menu on every device

  // Early Leave and Stay Late: any number of days each, as in Settings.
  // To-do lists in two collapsible sections, both collapsed on open.
  const row = (name, value, on, label) =>
    `<label class="wp-todo-row"><input type="checkbox" name="${name}" value="${value}"${on ? ' checked' : ''}><span class="wp-todo-box" aria-hidden="true"></span>${label}</label>`;
  const earlyDays = c.earlyLeaveDays || (c.targetDay != null ? [c.targetDay] : []);
  el('wpTargetDay').innerHTML = FULL_DAY_NAMES.map((n, i) => row('wpEarly', i + 1, earlyDays.includes(i + 1), n)).join(
    ''
  );
  el('wpLateDays').innerHTML = FULL_DAY_NAMES.map((n, i) => row('wpLate', i, (c.lateDays || []).includes(i), n)).join(
    ''
  );
  el('wpTargetDay').onchange = _wpMoreSummary;
  el('wpLateDays').onchange = _wpMoreSummary;
  ['wpEarlyAcc', 'wpLateAcc'].forEach(id => {
    const acc = el(id),
      head = acc.querySelector('.wp-acc-head'),
      body = acc.querySelector('.wp-acc-body');
    const set = open => {
      acc.classList.toggle('open', open);
      head.setAttribute('aria-expanded', String(open));
      body.inert = !open;
    };
    set(false);
    head.onclick = () => set(!acc.classList.contains('open'));
  });
  _wpMoreSummary();

  // Apply recommend timings visibility
  const rec = cfg().recommendTimings !== false;
  const wpBlock = el('wpRecommendBlock');
  if (wpBlock) wpBlock.style.display = rec ? '' : 'none';
  el('weekPlanOverlay').classList.add('open');
}

// Day plan rows (Plan Your Week and onboarding): a label and a dropdown per day.
function _wpDayRowsHtml(wk, tk, idPrefix) {
  const opts = [
    ['fullday', 'Full Day'],
    ['halfday', 'Half Day'],
    ['leave', 'Leave'],
    ['holiday', 'Holiday']
  ];
  return wk
    .map(day => {
      // What's confirmed on the day, else what's planned.
      const type = _dayTypeOf(day.key),
        ov = opts.some(([v]) => v === type) ? type : 'fullday';
      const isToday = day.key === tk,
        id = `${idPrefix}-${day.key}`;
      return `<div class="wp-day-row">
          <label class="wp-day-name${isToday ? ' today' : ''}" for="${id}">${day.name}${isToday ? ' (Today)' : ''}</label>
          <select class="wp-select" id="${id}" data-wp-key="${day.key}">
            ${opts.map(([v, l]) => `<option value="${v}"${v === ov ? ' selected' : ''}>${l}</option>`).join('')}
          </select>
        </div>`;
    })
    .join('');
}
function _wpOnChange(e) {
  const s = e.target.closest('[data-wp-key]');
  if (s) wpSetOverride(s.dataset.wpKey, s.value);
}

// Settings › Advanced: each collapsed header shows its picked days.
function _setDaysSummary() {
  const pick = id =>
    [...(el(id)?.querySelectorAll('.plan-btn.selected') || [])].map(b => b.textContent.trim().slice(0, 3));
  if (el('setShortSum')) el('setShortSum').textContent = pick('targetDayPicker').join(', ') || 'None';
  if (el('setLongSum')) el('setLongSum').textContent = pick('dayPicker').join(', ') || 'None';
}

// Each collapsed header shows its pick, e.g. "Fri" or "Tue, Thu".
function _wpMoreSummary() {
  const short3 = i => FULL_DAY_NAMES[i].slice(0, 3);
  const early = [...el('wpTargetDay').querySelectorAll('input:checked')].map(x => short3(+x.value - 1));
  const late = [...el('wpLateDays').querySelectorAll('input:checked')].map(x => short3(+x.value));
  el('wpEarlySum').textContent = early.join(', ') || 'None';
  el('wpLateSum').textContent = late.join(', ') || 'None';
}

// A day still to come is only planned (the plan becomes its type on the day). Half Day
// here used to credit half the hours at once, and Full Day left an earlier plan in place.
function wpSetOverride(key, type) {
  const tk = todayKey(),
    ex = dayLog(key) || {};
  if (key > tk) {
    const { override: _o, autoHalf: _a, todayTargetH: _t, hoursWorked: _h, ...u } = ex;
    if (type === 'fullday' && !_dayTypeOf(key)) return;
    saveDayLogAndSync(key, {
      ...u,
      futurePlan: type === 'fullday' ? null : type,
      lastUpdated: new Date().toISOString()
    });
    return;
  }
  const off = type === 'leave' || type === 'holiday';
  if (key === tk && off && _tdHasHours()) {
    showToast("End or clear today's hours first", 'info');
    const s = document.querySelector(`select[data-wp-key="${key}"]`);
    if (s) {
      s.value = _dayTypeOf(key) || 'fullday';
      window.MenuSelect?.sync(s);
    }
    return;
  }
  const u = _withDayType(ex, type);
  if (off) Object.assign(u, { override: type, hoursWorked: 0, sessionTag: 'edited' });
  // A past half day with no times counts as half the hours, as in Update Entry.
  else if (type === 'halfday' && key < tk && !ex.loginTime)
    Object.assign(u, { hoursWorked: cfg().dailyH / 2, sessionTag: 'edited' });
  saveDayLogAndSync(key, u);
  if (key !== tk) return;
  if (loginDate) scheduleNotifications(loginDate.toISOString());
  _tdSyncPlan();
  selectDay(tk);
}

function saveWeekPlan() {
  const c = cfg();
  // Saved the way Settings saves it: the list, plus the first day as targetDay
  // (the leave-time hint reads that one).
  const earlyLeaveDays = [...el('wpTargetDay').querySelectorAll('input:checked')].map(b => +b.value);
  const targetDay = earlyLeaveDays.length ? earlyLeaveDays[0] : null;
  const lateDays = [...el('wpLateDays').querySelectorAll('input:checked')].map(b => +b.value);
  saveCfg({ ...c, earlyLeaveDays, targetDay, lateDays });
  localStorage.setItem(WP_DISMISSED_KEY, currentWeekId());
  el('weekPlanOverlay').classList.remove('open');
  if (loginDate) render();
  else renderEmptyState();
}

function dismissWeekPlan() {
  localStorage.setItem(WP_DISMISSED_KEY, currentWeekId());
  el('weekPlanOverlay').classList.remove('open');
}

// ── AUTO-STOP RECOVERY ─────────────────────────────
// Offers a one-tap end-time correction for a session that was
// automatically stopped after exceeding the daily limit.
let _asrDayKey = null; // day being corrected (null = demo/dev)
let _asrOriginal = ''; // prefilled value; Update enabled only when changed

// Scan recent days for an auto-stopped session not yet acknowledged.
function checkAutoStopRecovery() {
  const candidate = Object.entries(Store.allDays())
    .filter(([k, v]) => v && v.autostopped && !_asrSeen(k))
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))[0]; // newest first
  if (candidate) {
    openAutoStopRecovery(candidate[0]);
    return true;
  }
  return false;
}
function _asrSeen(k) {
  try {
    return localStorage.getItem('wh_asr_seen_' + k);
  } catch {
    return false;
  }
}
function _asrMarkSeen(k) {
  if (k) {
    try {
      localStorage.setItem('wh_asr_seen_' + k, '1');
    } catch {}
  }
}

// Daily Target Reached modal — persisted per-day, separate from the in-memory
// `wasDone` flag. `wasDone` resets to false on every script reload (module load),
// but on mobile a PWA gets backgrounded/killed and reopened constantly. Once the
// user has resolved the modal (Keep Going or End Session) for a day, `worked` stays
// >= target for the rest of that day's overtime — so on the next reload `isDone`
// is true again with a fresh `wasDone === false`, and without this flag the modal
// (and its ticker-pausing side effect) would re-fire every single reopen.
function _dtrSeen(k) {
  try {
    return localStorage.getItem('wh_dtr_seen_' + k) === '1';
  } catch {
    return false;
  }
}
function _dtrMarkSeen(k) {
  if (k) {
    try {
      localStorage.setItem('wh_dtr_seen_' + k, '1');
    } catch {}
  }
}

// Open the recovery modal. dayKey omitted → demo mode (dev trigger).
function openAutoStopRecovery(dayKey) {
  _asrDayKey = dayKey || null;
  const log = dayKey ? dayLog(dayKey) || {} : null;
  const stopStr = log && log.checkoutDisplay ? log.checkoutDisplay : '10:00 PM';
  _asrOriginal = stopStr;
  el('asrErr').classList.remove('show');
  const dayName = dayKey ? FULL_DAYS_EN[new Date(dayKey + 'T12:00').getDay()] : 'Today';
  const buf = durWorked((cfg().autoStopBuf ?? 2) * 3600).replace(' 00m', '');
  el('asrDesc').textContent =
    `${dayName}'s session was still running at ${stopStr}, ${buf} past your target, so 5pm stopped it.`;
  el('asrKeepBtn').textContent = `Keep ${stopStr}`;
  // The wheel opens on when this device last saw you working (the same estimate
  // Update Entry uses), not on the stop time; the stop time if there's no signal.
  const stop = parse(stopStr);
  let start = stop;
  if (dayKey && log?.loginTime) {
    const est = _estimateDayEnd(dayKey, { ...log, checkoutDisplay: null, checkoutTime: null })?.end;
    if (est && stop && est < stop) start = est;
  }
  const startMins = start ? start.getHours() * 60 + start.getMinutes() : 22 * 60;
  const loginMins = (() => {
    const p = (log?.loginTime || '').split(':').map(Number);
    return p.length > 1 ? p[0] * 60 + p[1] : null;
  })();
  const paintAsr = mins => {
    const d = new Date();
    d.setHours(Math.floor(mins / 60), mins % 60, 0, 0);
    el('asrEndTime').value = short(d);
    const changed = el('asrEndTime').value !== _asrOriginal;
    el('asrUpdateBtn').textContent = changed ? `Save ${short(d)}` : 'Save';
    el('asrUpdateBtn').disabled = !changed;
    el('asrCalc').innerHTML =
      loginMins != null
        ? `That makes ${dayName} <b>${durWorked(Math.max(0, ((mins - loginMins + 1440) % 1440) * 60))}</b>`
        : '';
  };
  _miniWheel(el('asrWheel'), startMins, paintAsr);
  paintAsr(startMins);
  _asrMarkSeen(dayKey); // shows once per auto-stopped session
  el('autoStopRecoveryOverlay').classList.add('open');
}
// A one-minute iOS-style wheel: hour · minute · AM/PM, scroll-snapped.
// onChange(minutesSinceMidnight) fires as it settles.
function _miniWheel(box, mins, onChange) {
  const R = 36,
    col = (n, f) =>
      `<div class="am-col"><div class="pad"></div>${Array.from({ length: n }, (_, i) => `<div>${f(i)}</div>`).join('')}<div class="pad"></div></div>`;
  box.innerHTML = col(12, i => i + 1) + col(60, i => String(i).padStart(2, '0')) + col(2, i => (i ? 'PM' : 'AM'));
  const [h, m, a] = box.querySelectorAll('.am-col');
  const set = v => {
    h.scrollTop = ((Math.floor(v / 60) % 12 || 12) - 1) * R;
    m.scrollTop = (v % 60) * R;
    a.scrollTop = (v >= 720 ? 1 : 0) * R;
  };
  requestAnimationFrame(() => set(mins));
  let t = 0;
  const read = () => {
    clearTimeout(t);
    t = setTimeout(
      () =>
        onChange(
          (((Math.round(h.scrollTop / R) + 1) % 12) + (Math.round(a.scrollTop / R) ? 12 : 0)) * 60 +
            Math.round(m.scrollTop / R)
        ),
      80
    );
  };
  [h, m, a].forEach(c => c.addEventListener('scroll', read, { passive: true }));
}
function closeAutoStopRecovery() {
  el('autoStopRecoveryOverlay').classList.remove('open');
}
// Enable Update only when the value is a valid time AND differs from prefill
function _asrOnTimeChange() {
  const v = el('asrEndTime').value.trim();
  const ok = parse(v) !== null && v !== _asrOriginal;
  el('asrUpdateBtn').disabled = !ok;
  el('asrErr').classList.remove('show');
}
function _asrUpdate() {
  const e = parse(el('asrEndTime').value);
  if (!e) {
    el('asrErr').classList.add('show');
    return;
  }
  const dk = _asrDayKey;
  if (!dk) {
    closeAutoStopRecovery();
    showToast('Timer Auto Ended', 'success');
    return;
  } // demo

  const log = dayLog(dk) || {};
  // Reconstruct login datetime from the day key + stored loginTime
  let s = null;
  if (log.loginTime) {
    const pts = log.loginTime.split(':').map(Number);
    s = new Date(dk + 'T00:00:00');
    s.setHours(pts[0] || 0, pts[1] || 0, pts[2] || 0, 0);
  }
  // End datetime on the same calendar day (handle overnight)
  let end = new Date(dk + 'T00:00:00');
  end.setHours(e.getHours(), e.getMinutes(), e.getSeconds(), 0);
  if (s && end <= s) end = new Date(end.getTime() + 86400000);
  const worked = s ? Math.max(0, Math.floor((end - s) / 1000)) : Math.round((log.hoursWorked || 0) * 3600);

  saveDayLogAndSync(dk, {
    ...log,
    checkoutDisplay: short(end),
    hoursWorked: worked / 3600,
    autostopped: false, // user corrected it — no longer an auto-stop
    sessionTag: 'edited',
    lastUpdated: new Date().toISOString()
  });

  // If correcting today's session, fully clear the live auto-stop state so
  // subsequent render() calls don't re-trigger the Daily Target modal.
  if (dk === todayKey()) {
    autoStopped = false;
    wasDone = false;
    if (ticker) {
      clearInterval(ticker);
      ticker = null;
    }
    loginDate = null; // session is over — prevent render() from running again
    Store.clearSession();
    el('autostopBanner').classList.remove('show');
    setCalcBtnState('ended');
    renderEmptyState();
  }
  renderHistory();
  closeAutoStopRecovery();
  showToast('Timer Auto Ended', 'success');
}

// ── THEME ──────────────────────────────────────────
const _faviconLight = '/icons/favicon-light.svg';
const _faviconDark = '/icons/favicon-dark.svg';
// pref is what gets remembered: 'auto', 'light' or 'dark'. It is passed
// explicitly when following the system, so a system-driven switch to dark
// is not recorded as the user choosing dark.
function applyTheme(d, pref) {
  dark = d;
  document.documentElement.classList.toggle('dark', d);
  localStorage.setItem('wh_theme', pref || (d ? 'dark' : 'light'));
  _renderThemeTabs();
  const fav = document.getElementById('favicon');
  if (fav) fav.href = d ? _faviconDark : _faviconLight;
  const logoSrc = d ? '/icons/brand-dark.svg' : '/icons/brand-light.svg';
  const mobLogo = document.getElementById('mobLogo');
  if (mobLogo) mobLogo.src = logoSrc;
  const navLogo = document.getElementById('navLogo');
  if (navLogo) navLogo.src = logoSrc;
  const installLogo = document.getElementById('installPromptLogo');
  if (installLogo) installLogo.src = logoSrc;
}
// ── MagicUI Animated Theme Toggler (verbatim port) ─────────────────────────
// Source: https://magicui.design/r/animated-theme-toggler
function _mgPolygonCollapsed(cx, cy, vertexCount) {
  const pairs = Array.from({ length: vertexCount }, () => `${cx}px ${cy}px`).join(', ');
  return `polygon(${pairs})`;
}
function _mgGetClipPaths(variant, cx, cy, maxRadius, vw, vh) {
  switch (variant) {
    case 'circle':
      return [`circle(0px at ${cx}px ${cy}px)`, `circle(${maxRadius}px at ${cx}px ${cy}px)`];
    case 'square': {
      const halfW = Math.max(cx, vw - cx),
        halfH = Math.max(cy, vh - cy);
      const halfSide = Math.max(halfW, halfH) * 1.05;
      const end = [
        `${cx - halfSide}px ${cy - halfSide}px`,
        `${cx + halfSide}px ${cy - halfSide}px`,
        `${cx + halfSide}px ${cy + halfSide}px`,
        `${cx - halfSide}px ${cy + halfSide}px`
      ].join(', ');
      return [_mgPolygonCollapsed(cx, cy, 4), `polygon(${end})`];
    }
    case 'triangle': {
      const scale = maxRadius * 2.2,
        dx = (Math.sqrt(3) / 2) * scale;
      const verts = [
        `${cx}px ${cy - scale}px`,
        `${cx + dx}px ${cy + 0.5 * scale}px`,
        `${cx - dx}px ${cy + 0.5 * scale}px`
      ].join(', ');
      return [_mgPolygonCollapsed(cx, cy, 3), `polygon(${verts})`];
    }
    case 'diamond': {
      const R = maxRadius * Math.SQRT2;
      const end = [`${cx}px ${cy - R}px`, `${cx + R}px ${cy}px`, `${cx}px ${cy + R}px`, `${cx - R}px ${cy}px`].join(
        ', '
      );
      return [_mgPolygonCollapsed(cx, cy, 4), `polygon(${end})`];
    }
    case 'hexagon': {
      const R = maxRadius * Math.SQRT2,
        verts = [];
      for (let i = 0; i < 6; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 3;
        verts.push(`${cx + R * Math.cos(a)}px ${cy + R * Math.sin(a)}px`);
      }
      return [_mgPolygonCollapsed(cx, cy, 6), `polygon(${verts.join(', ')})`];
    }
    case 'rectangle': {
      const halfW = Math.max(cx, vw - cx),
        halfH = Math.max(cy, vh - cy);
      const end = [
        `${cx - halfW}px ${cy - halfH}px`,
        `${cx + halfW}px ${cy - halfH}px`,
        `${cx + halfW}px ${cy + halfH}px`,
        `${cx - halfW}px ${cy + halfH}px`
      ].join(', ');
      return [_mgPolygonCollapsed(cx, cy, 4), `polygon(${end})`];
    }
    case 'star': {
      const R = maxRadius * Math.SQRT2 * 1.03,
        innerRatio = 0.42;
      const starPolygon = radius => {
        const v = [];
        for (let i = 0; i < 5; i++) {
          const outerA = -Math.PI / 2 + (i * 2 * Math.PI) / 5;
          v.push(`${cx + radius * Math.cos(outerA)}px ${cy + radius * Math.sin(outerA)}px`);
          const innerA = outerA + Math.PI / 5;
          v.push(`${cx + radius * innerRatio * Math.cos(innerA)}px ${cy + radius * innerRatio * Math.sin(innerA)}px`);
        }
        return `polygon(${v.join(', ')})`;
      };
      return [starPolygon(Math.max(2, R * 0.025)), starPolygon(R)];
    }
    default:
      return [`circle(0px at ${cx}px ${cy}px)`, `circle(${maxRadius}px at ${cx}px ${cy}px)`];
  }
}
// originEl is what the reveal expands from, so the animation reads as coming
// out of the control the user actually pressed.
function _applyThemeAnimated(nextDark, pref, originEl) {
  const DURATION = 260;
  const VARIANT = 'circle'; // circle | square | triangle | diamond | hexagon | rectangle | star

  if (typeof document.startViewTransition !== 'function') {
    applyTheme(nextDark, pref);
    return;
  }

  const btn = originEl;
  const vw = window.visualViewport?.width ?? window.innerWidth;
  const vh = window.visualViewport?.height ?? window.innerHeight;
  let cx, cy;
  if (btn) {
    const r = btn.getBoundingClientRect();
    cx = r.left + r.width / 2;
    cy = r.top + r.height / 2;
  } else {
    cx = vw / 2;
    cy = vh / 2;
  }
  const maxRadius = Math.hypot(Math.max(cx, vw - cx), Math.max(cy, vh - cy));
  const clipPath = _mgGetClipPaths(VARIANT, cx, cy, maxRadius, vw, vh);

  const root = document.documentElement;
  root.dataset.magicuiThemeVt = 'active';
  root.style.setProperty('--magicui-theme-toggle-vt-duration', `${DURATION}ms`);
  root.style.setProperty('--magicui-theme-vt-clip-from', clipPath[0]);

  const transition = document.startViewTransition(() => {
    applyTheme(nextDark, pref);
  });

  const cleanup = () => {
    delete root.dataset.magicuiThemeVt;
    root.style.removeProperty('--magicui-theme-toggle-vt-duration');
    root.style.removeProperty('--magicui-theme-vt-clip-from');
  };
  if (typeof transition?.finished?.finally === 'function') {
    transition.finished.finally(cleanup);
  } else {
    cleanup();
  }

  if (transition?.ready && typeof transition.ready.then === 'function') {
    transition.ready.then(() => {
      document.documentElement.animate(
        { clipPath },
        {
          duration: DURATION,
          easing: VARIANT === 'star' ? 'linear' : 'ease-in-out',
          fill: 'forwards',
          pseudoElement: '::view-transition-new(root)'
        }
      );
    });
  }
}

const _systemDark = window.matchMedia('(prefers-color-scheme:dark)');

function themePref() {
  const stored = localStorage.getItem('wh_theme');
  return stored === 'light' || stored === 'dark' ? stored : 'auto';
}

function _renderThemeTabs() {
  const pref = themePref();
  ['auto', 'light', 'dark'].forEach(p => {
    const tab = el('themeTab' + p[0].toUpperCase() + p.slice(1));
    if (tab) {
      tab.classList.toggle('active', p === pref);
      tab.setAttribute('aria-checked', String(p === pref));
    }
  });
  _placeThemeRing();
}
// The selection fill glides to the chosen card. Measured, so it follows the grid / list
// switch; placed without animation the first time it becomes visible.
let _themeRingShown = false;
function _placeThemeRing() {
  const wrap = el('themeTabs'),
    ring = wrap?.querySelector('.rc-ring'),
    on = wrap?.querySelector('.rc-card.active');
  if (!ring || !on || !on.offsetWidth) return; // Settings not on screen yet
  if (!_themeRingShown) wrap.classList.add('no-anim');
  // The fill sits exactly behind the chosen card (it used to be a ring around it).
  ring.style.transform = `translate(${on.offsetLeft}px, ${on.offsetTop}px)`;
  ring.style.width = on.offsetWidth + 'px';
  ring.style.height = on.offsetHeight + 'px';
  wrap.classList.add('ringed');
  if (!_themeRingShown) {
    _themeRingShown = true;
    void wrap.offsetWidth;
    wrap.classList.remove('no-anim');
  }
}
if (window.ResizeObserver && el('themeTabs'))
  new ResizeObserver(() => {
    _themeRingShown = false;
    _placeThemeRing();
  }).observe(el('themeTabs'));

function setAppTheme(pref, originEl) {
  const nextDark = pref === 'auto' ? _systemDark.matches : pref === 'dark';
  // Only animate a real change, and only when a control was pressed. The
  // call on load has neither.
  if (originEl && nextDark !== dark) _applyThemeAnimated(nextDark, pref, originEl);
  else applyTheme(nextDark, pref);
}

// Auto keeps tracking the OS while the app is open, not only at load.
_systemDark.addEventListener('change', ev => {
  if (themePref() === 'auto') applyTheme(ev.matches, 'auto');
});

setAppTheme(themePref());
initServiceWorker(); // register service worker for Web Push
scheduleMorningReminder(); // schedule next-day 9am nudge if not yet logged in

// SW postMessage → end session when a push notification is clicked
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', e => {
    if (e.data?.type !== 'notification_click') return;
    window.focus();
    if (loginDate) {
      // End the active session — confirms checkout on notification tap
      switchTab('home');
      openEndSessionModal();
    } else {
      // Session already ended — navigate home so the user sees the completed record
      switchTab('home');
    }
  });
}

// ── EVENTS ─────────────────────────────────────────
document.querySelectorAll('.nav-tab').forEach(tab => {
  tab.addEventListener('click', () => switchTab(tab.dataset.view));
});
// Mobile nav tabs
document.querySelectorAll('.mob-tab').forEach(tab => {
  tab.addEventListener('click', () => switchTab(tab.dataset.view));
});
requestAnimationFrame(_updatePillIndicator);
// Mobile theme + notif
el('mobNotifBtn')?.addEventListener('click', toggleNotifPanel);
el('notifBtn').addEventListener('click', toggleNotifPanel);
['inpDailyH', 'inpDailyM'].forEach(id => {
  el(id)?.addEventListener('change', autoSaveSettings);
  el(id)?.addEventListener('input', autoSaveSettings);
});
['inpShiftStart', 'inpShiftEnd'].forEach(id => {
  el(id)?.addEventListener('change', autoSaveSettings);
});
['inpDisplay', 'inpCompany', 'inpPosition'].forEach(id => {
  el(id)?.addEventListener('input', autoSaveSettings);
  el(id)?.addEventListener('change', autoSaveSettings);
});
['inpWeeklyH', 'inpWeeklyM'].forEach(id => {
  el(id)?.addEventListener('change', autoSaveSettings);
  el(id)?.addEventListener('input', autoSaveSettings);
});
/* inpWeeklyOn is a hidden checkbox now toggled via switchStTab — no direct listener needed */
// inpNotifOn change handled by onNotifToggleChange() inline
// Short Days / Long Days: one handler per list. The lists are re-drawn when
// Settings opens and when the work week changes; per-button listeners were
// lost on each re-draw (and the re-drawn ones didn't save).
['targetDayPicker', 'dayPicker'].forEach(id =>
  el(id)?.addEventListener('click', e => {
    const btn = e.target.closest('.plan-btn');
    if (!btn) return;
    btn.classList.toggle('selected');
    _setDaysSummary();
    autoSaveSettings();
  })
);
// Their sections open and close like Plan Your Week's.
document.querySelectorAll('.set-acc').forEach(acc => {
  const head = acc.querySelector('.wp-acc-head'),
    body = acc.querySelector('.wp-acc-body');
  head.addEventListener('click', () => {
    const open = !acc.classList.contains('open');
    acc.classList.toggle('open', open);
    head.setAttribute('aria-expanded', String(open));
    body.inert = !open;
  });
});
// Shift presets handled by renderShiftPresets() / applyShiftPreset()
// The info bar's Resume does exactly what the main Resume button does
// (including the "Continue working?" check).
el('autostopResumeBtn')?.addEventListener('click', () => el('calcBtn').click());
el('calcBtn').addEventListener('click', () => {
  const state = el('calcBtn').dataset.state || 'start';
  if (state === 'running') {
    if (cfg().breakTime !== false)
      endSession(); // Pause mode
    else confirmEndSession(); // Direct End Session (no break time)
  } else if (state === 'done') {
    confirmEndSession(); // Target done — End ends the session
  } else if (_st.open)
    _stGo(); // "Already working?" is open: start from that time
  else calculate();
});

// Split button: chevron toggles End Session dropdown
el('calcBtnChevron').addEventListener('click', e => {
  e.stopPropagation();
  const dd = el('calcBtnDropdown');
  if (!dd) return;
  const willOpen = dd.style.display === 'none';
  if (willOpen) {
    const rect = el('calcBtnWrap').getBoundingClientRect();
    dd.style.top = rect.bottom + 6 + 'px';
    dd.style.right = window.innerWidth - rect.right + 'px';
  }
  dd.style.display = willOpen ? '' : 'none';
});
document.addEventListener('click', () => {
  const dd = el('calcBtnDropdown');
  if (dd) dd.style.display = 'none';
});
el('endSessionBtn').addEventListener('click', e => {
  e.stopPropagation();
  const dd = el('calcBtnDropdown');
  if (dd) dd.style.display = 'none';
  confirmEndSession(); // no confirmation step — End Session is never accidental enough to warrant it
});
el('coDone').addEventListener('click', closeCheckoutModal);
el('checkoutOverlay').addEventListener('click', e => {
  if (e.target === el('checkoutOverlay')) closeCheckoutModal();
});
// Week card feed (#55): calendar, Today, overlay scrollbar.
_wfInit();

el('emailModalClose').addEventListener('click', closeEmailModal);
el('emailModalOverlay').addEventListener('click', e => {
  if (e.target === el('emailModalOverlay')) closeEmailModal();
});
window.MenuSelect?.enhance(el('emailPreviewPane'));
el('emailTone').addEventListener('change', e => {
  saveCfg({ ...cfg(), emailFormat: e.target.value });
  _emailToneSwap();
});
// Phones: the Email Draft sheet drags down to close, like the other sheets.
{
  const ov = el('emailModalOverlay'),
    sheet = ov.querySelector('.email-modal');
  window.Sheet?.attach(sheet, {
    close: closeEmailModal,
    isOpen: () => ov.classList.contains('open'),
    // Report a Bug scrolls only its preview; email drafts scroll the sheet.
    scroller: () => (ov.classList.contains('is-bug') ? sheet.querySelector('.email-pv-scroll') : sheet)
  });
}
el('emailCustomiseBtn').addEventListener('click', _emailCustomise);
// Copy the email (subject and body), like a code block's copy button.
el('emailCopyBtn').addEventListener('click', () => {
  const btn = el('emailCopyBtn');
  navigator.clipboard
    ?.writeText(`Subject: ${el('emailPvSubject').textContent}\n\n${el('emailPvBody').textContent}`)
    .then(() => {
      btn.classList.add('copied');
      btn.setAttribute('aria-label', 'Copied');
      btn.title = 'Copied';
      clearTimeout(btn._t);
      btn._t = setTimeout(() => {
        btn.classList.remove('copied');
        btn.setAttribute('aria-label', 'Copy email');
        btn.title = 'Copy';
      }, 1600);
    })
    .catch(() => {});
});
el('emailBugDesc').addEventListener('input', _emailUpdate);
// Back: the day's Raise Dispute tab slides back in, as it was left.
el('emailBackBtn').addEventListener('click', () => {
  if (_deEmailInline) _dePageTo('main');
});
el('reportBugBtn')?.addEventListener('click', openBugReport);
// What's New: Settings › About card, the modal's own controls, phone drag.
el('whatsNewBtn')?.addEventListener('click', () => openWhatsNew());
{
  if (el('whatsNewTitle')) el('whatsNewTitle').textContent = 'Version ' + APP_VERSION;
  const ov = el('whatsNewOverlay');
  el('wnContinue').addEventListener('click', closeWhatsNew);
  el('wnClose').addEventListener('click', closeWhatsNew);
  ov.addEventListener('click', e => {
    if (e.target === ov) closeWhatsNew();
  });
  window.Sheet?.attach(ov.querySelector('.email-modal'), {
    close: closeWhatsNew,
    isOpen: () => ov.classList.contains('open'),
    scroller: ov.querySelector('.wn-body')
  });
  // After launch modals (recovery, week plan) have had their turn.
  setTimeout(_wnMaybeShow, 2500);
}

// Update Entry modal: Update Entry | Raise Dispute tabs.
function _deTab(which) {
  el('deTabs')
    .querySelectorAll('[data-de-tab]')
    .forEach(b => {
      const on = b.dataset.deTab === which;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
  // The underline slides to the active tab, as in Settings.
  const active = el('deTabs').querySelector('.set-tab.active'),
    ind = el('deTabs').querySelector('.set-tab-ind');
  if (active && ind) {
    ind.style.left = active.offsetLeft + 'px';
    ind.style.width = active.offsetWidth + 'px';
  }
  el('deEditPane').hidden = which !== 'edit';
  el('deDisputePane').hidden = which !== 'dispute';
  // The title names the tab you're on.
  const t = el('dayEditDesc');
  t.textContent = which === 'dispute' ? 'Ask HR to fix this day.' : t.dataset.editDesc || '';
  el('dayEditDeleteBtn').style.visibility = which === 'edit' && _deCanDelete ? '' : 'hidden';
}
el('deTabs').addEventListener('click', e => {
  const b = e.target.closest('[data-de-tab]');
  if (b) _deTab(b.dataset.deTab);
});
// One chip at a time; writing your own reason clears the chips, and
// picking a chip clears what was written.
function _deChip(reason) {
  el('deDisputeReasons')
    .querySelectorAll('.de-chip')
    .forEach(c => c.setAttribute('aria-checked', String(c.dataset.reason === reason)));
}
el('deDisputeReasons').addEventListener('click', e => {
  const chip = e.target.closest('.de-chip');
  if (!chip) return;
  _deChip(chip.dataset.reason);
  el('deDisputeOther').value = '';
});
el('deDisputeOther').addEventListener('input', () => {
  if (el('deDisputeOther').value.trim()) _deChip(null);
});
el('deDisputeCancel').addEventListener('click', closeDayEditModal);
el('deDisputeNext').addEventListener('click', () => {
  const key = _dayEditKey || todayKey();
  const pick = el('deDisputeReasons').querySelector('[aria-checked="true"]')?.dataset.reason;
  const own = el('deDisputeOther').value.trim().replace(/[.]$/, '');
  if (!pick && !own) {
    el('deDisputeOther').focus();
    return;
  }
  const reasonText = own || DISPUTE_REASONS[pick];
  _openEmailFor({ type: 'dispute', key, date: new Date(key + 'T12:00'), log: dayLog(key) || {}, reasonText });
});
el('emailEditCancel').addEventListener('click', _emailCancel);
el('emailEditSave').addEventListener('click', _emailSave);
// Developer Mode: sample penalties on/off, and Plan Your Week on demand.
el('devSamplePenalties').addEventListener('change', e => {
  _devSamplePenalties = e.target.checked;
  ['sample-d1', 'sample-d2', 'sample-w1'].forEach(k => _discardedPenalties.delete(k));
  _sampleNotifDismissed.clear();
  renderPenalties();
  renderNotifs();
  showToast(_devSamplePenalties ? 'Sample penalties added' : 'Sample penalties removed', 'info');
});
// Developer Mode: Sample Data on/off. Reloads, because the sandbox has to be in
// place before the app reads anything (see DEV_SAMPLE).
function _setDevSampleData(on) {
  try {
    on ? localStorage.setItem('wh_dev_sample', '1') : localStorage.removeItem('wh_dev_sample');
  } catch {}
  location.reload();
}
if (el('devSampleData')) {
  el('devSampleData').checked = DEV_SAMPLE;
  el('devSampleData').addEventListener('change', e => _setDevSampleData(e.target.checked));
}
el('devPreviewWeekPlan').addEventListener('click', openWeekPlanModal);
el('devPreviewWhatsNew').addEventListener('click', () => openWhatsNew());
// The desktop app's webview doesn't hand mailto: links to Windows; its shell does.
el('emailSendBtn').addEventListener('click', e => {
  // Not ready yet (e.g. a bug report under the minimum): a link still opens on Enter.
  if (el('emailSendBtn').getAttribute('aria-disabled') === 'true') {
    e.preventDefault();
    return;
  }
  if (!window.__TAURI__) return;
  e.preventDefault();
  window.__TAURI__.core.invoke('open_external', { url: el('emailSendBtn').href }).catch(() => {});
});
el('outsideShiftOverlay').addEventListener('click', e => {
  if (e.target === el('outsideShiftOverlay')) closeOutsideShiftModal();
});

// ── Dev mode unlock: 5 taps on the Version row in Settings › About, like
// Android's build number. The What's New button keeps its own action.
(function () {
  let _devTaps = 0,
    _devTimer = null;
  const devCard = el('versionRow');
  if (!devCard) return;
  devCard.addEventListener('click', e => {
    // Buttons and links have their own actions — don't count those
    if (e.target.closest('button, a')) return;
    _devTaps++;
    if (_devTimer) clearTimeout(_devTimer);
    _devTimer = setTimeout(() => {
      _devTaps = 0;
    }, 2000);
    const left = 5 - _devTaps;
    if (_devTaps >= 1 && _devTaps < 5) {
      showToast(`${left} more tap${left === 1 ? '' : 's'} to unlock Developer Mode`, 'none');
    } else if (_devTaps >= 5) {
      _devTaps = 0;
      const testCard = el('notifTestCard');
      if (testCard) {
        // Open the same way disableDevMode closes: height + opacity.
        testCard.style.transition = '';
        testCard.style.overflow = 'hidden';
        testCard.style.maxHeight = '0';
        testCard.style.opacity = '0';
        testCard.style.display = '';
        requestAnimationFrame(() => {
          testCard.style.transition = 'max-height .35s cubic-bezier(.4,0,.2,1), opacity .25s ease';
          testCard.style.maxHeight = testCard.scrollHeight + 'px';
          testCard.style.opacity = '1';
        });
        setTimeout(() => {
          testCard.style.maxHeight = '';
          testCard.style.overflow = '';
          testCard.style.transition = '';
        }, 400);
        const tgl = el('devModeToggle');
        if (tgl) tgl.checked = true;
        // Show User ID on profile card in dev mode
        const uidRow = el('profileUidRow');
        if (uidRow) uidRow.style.display = '';
        try {
          localStorage.setItem('wh_dev_on', '1');
        } catch {}
        showToast('Welcome, Developer', 'none');
        testCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }
  });
})();

// ── Dev Mode: Date Override ──────────────────────────
const _DEV_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function _devDateLabel(val) {
  const [y, m, d] = val.split('-').map(Number);
  return `${d} ${_DEV_MONTHS[m - 1]} ${y}`;
}
function setDevDateOverride(val) {
  if (!val) {
    clearDevDateOverride();
    return;
  }
  _devDateOverride = val;
  const lbl = el('devDatePickerLabel');
  if (lbl) lbl.textContent = _devDateLabel(val);
  _applyDevDateOverride();
  showToast(`Date set to ${_devDateLabel(val)}`, 'none');
}
function clearDevDateOverride() {
  _devDateOverride = null;
  const lbl = el('devDatePickerLabel');
  if (lbl) lbl.textContent = 'Pick a Date';
  _applyDevDateOverride();
  showToast('Date reset to today', 'info');
}
function _applyDevDateOverride() {
  daySelectorWeekOffset = 0;
  selectDay(todayKey());
}
function openDevDatePicker(triggerEl) {
  if (triggerEl?.classList.contains('picker-open')) {
    closeWeekPicker();
    return;
  }
  triggerEl?.classList.add('picker-open');
  _wpContext = 'devDate';
  const refDate = _devDateOverride ? new Date(_devDateOverride + 'T12:00') : new Date();
  _wpYear = refDate.getFullYear();
  _wpMonth = refDate.getMonth();
  _wpRenderCal();
  const overlay = el('wpPickerOverlay');
  overlay.classList.add('open');
  _wpPlace(triggerEl);
  setTimeout(() => {
    document.addEventListener('click', _wpOutsideClick, { once: true, capture: true });
  }, 0);
}

// ── Developer Mode extras ──
// Stays unlocked on this device; an "Active Overrides" row while a test
// date or sample penalties are on, with Reset All; Replay as New User;
// Build Info with a copy button.
(function devExtras() {
  const card = el('notifTestCard');
  if (!card) return;
  try {
    if (localStorage.getItem('wh_dev_on') === '1') {
      card.style.display = '';
      const tgl = el('devModeToggle');
      if (tgl) tgl.checked = true;
      const uidRow = el('profileUidRow');
      if (uidRow) uidRow.style.display = '';
    }
  } catch {}

  const paint = () => {
    const parts = [];
    if (_devDateOverride) parts.push('Test date ' + _devDateLabel(_devDateOverride));
    if (_devSamplePenalties) parts.push('Sample penalties on');
    if (DEV_SAMPLE) parts.push('Sample data on');
    const row = el('devOverridesRow');
    if (row) row.hidden = !parts.length;
    if (el('devOverridesText')) el('devOverridesText').textContent = parts.join(' · ');
  };
  setInterval(() => {
    if (card.offsetParent) paint();
  }, 800);
  el('devResetAll')?.addEventListener('click', () => {
    if (_devDateOverride) clearDevDateOverride();
    if (_devSamplePenalties) el('devSamplePenalties')?.click();
    if (DEV_SAMPLE) {
      _setDevSampleData(false);
      return;
    }
    paint();
  });

  el('devReplayBtn')?.addEventListener('click', () => {
    try {
      localStorage.removeItem(OB_DONE_KEY);
      ['mouseStarts', 'drafts'].forEach(k => localStorage.removeItem('wh_tipc_' + k));
    } catch {}
    saveCfg({ ...cfg(), tourDone: false, tipsSeen: [], tipsIntroduced: [], tipIntro: null });
    switchTab('home');
    setTimeout(openOnboarding, 350);
  });

  let buildText = '';
  (async () => {
    let uid = '';
    try {
      uid = (await window._sbClient.auth.getSession()).data.session?.user?.id || '';
    } catch {}
    const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    let device = '';
    try {
      device = localStorage.getItem('wh_device_id') || '';
    } catch {}
    const project = (window.__SB_URL || '').replace(/^https?:\/\//, '').split('.')[0];
    buildText = [
      `App: 5pm ${APP_VERSION}, ${window.__TAURI__ ? 'Windows App' : installed ? 'Web App' : 'Website'}`,
      `User ID: ${uid || 'Signed out'}`,
      device && `Device ID: ${device}`,
      project && `Supabase: ${project}`
    ]
      .filter(Boolean)
      .join('\n');
    if (el('devBuildText')) el('devBuildText').textContent = buildText;
  })();
  el('devBuildCopy')?.addEventListener('click', e => {
    const btn = e.currentTarget;
    navigator.clipboard
      ?.writeText(buildText)
      .then(() => {
        btn.textContent = 'Copied';
        setTimeout(() => {
          btn.textContent = 'Copy';
        }, 1500);
      })
      .catch(() => {});
  });
})();

// Toggle off Developer Mode — collapse the panel away smoothly, then hide it.
function disableDevMode() {
  const card = el('notifTestCard');
  if (!card) return;
  try {
    localStorage.removeItem('wh_dev_on');
  } catch {}
  // Reset date override when leaving dev mode
  if (_devDateOverride) {
    _devDateOverride = null;
    _applyDevDateOverride();
  }
  if (_devSamplePenalties) {
    _devSamplePenalties = false;
    el('devSamplePenalties').checked = false;
    renderPenalties();
    renderNotifs();
  }
  // Sample Data lives only while Developer Mode is on: back to the real data.
  if (DEV_SAMPLE) {
    _setDevSampleData(false);
    return;
  }
  const lbl = el('devDatePickerLabel');
  if (lbl) lbl.textContent = 'Pick a Date';
  // Hide the dev-only User ID row immediately
  const uidRow = el('profileUidRow');
  if (uidRow) uidRow.style.display = 'none';
  // Animate height + opacity from current size → 0
  card.style.overflow = 'hidden';
  card.style.maxHeight = card.scrollHeight + 'px';
  requestAnimationFrame(() => {
    card.style.transition = 'max-height .35s cubic-bezier(.4,0,.2,1), opacity .25s ease, margin .35s ease';
    card.style.maxHeight = '0';
    card.style.opacity = '0';
    card.style.marginTop = '0';
    card.style.marginBottom = '0';
  });
  const done = () => {
    card.style.display = 'none';
    // Reset so a future unlock starts clean
    card.style.maxHeight = '';
    card.style.opacity = '';
    card.style.overflow = '';
    card.style.transition = '';
    card.style.marginTop = '';
    card.style.marginBottom = '';
    card.removeEventListener('transitionend', done);
  };
  card.addEventListener('transitionend', done, { once: true });
  setTimeout(done, 450); // fallback if transitionend doesn't fire
  showToast('Developer Mode off', 'info');
}
// Auto-stop recovery: live-validate the end-time input
el('asrEndTime')?.addEventListener('input', _asrOnTimeChange);

// Day edit modal
el('dayEditSave').addEventListener('click', saveDayEditModal);
el('dayEditCancel').addEventListener('click', closeDayEditModal);
_deTypeInit();
_scInit();
window.__appLoader?.step(420); // page loader: the app has started
_ctInit();
_bkInit();
['deStart', 'deEnd'].forEach(id => el(id).addEventListener('input', _deUpdateLive));
// Phones: a bottom sheet that follows your finger; the body scrolls, the
// footer stays pinned (#34).
window.Sheet?.attach(el('dayEditOverlay').querySelector('.dialog'), {
  close: closeDayEditModal,
  scroller: () => el('dayEditOverlay').querySelector('.de-pane:not([hidden]) .de-body'),
  isOpen: () => el('dayEditOverlay').classList.contains('open')
});
el('dayEditOverlay').addEventListener('click', e => {
  if (e.target === el('dayEditOverlay')) closeDayEditModal();
});
// Desktop sheet: a round close button (Cancel is hidden there).
(() => {
  const head = el('dayEditOverlay')?.querySelector('#deMainPage .dialog-head');
  if (!head) return;
  const x = document.createElement('button');
  x.type = 'button';
  x.className = 'sheet-close';
  x.setAttribute('aria-label', 'Close');
  x.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
  x.addEventListener('click', () => closeDayEditModal());
  head.appendChild(x);
})();
el('dayEditDeleteBtn').addEventListener('click', deleteDayEntry);

// End Session modal
el('endSessionCancelBtn').addEventListener('click', () => el('endSessionOverlay').classList.remove('open'));
// The "Leave early?" sheet already showed the hours and what's left, and the
// Home summary line keeps them: no second sheet after it (same as Done → End).
el('endSessionConfirmBtn').addEventListener('click', () => {
  _skipDaySummary = true;
  confirmEndSession();
});
el('endSessionOverlay').addEventListener('click', e => {
  if (e.target === el('endSessionOverlay')) el('endSessionOverlay').classList.remove('open');
});

// Toast undo button

// Week plan modal
el('weekPlanSave').addEventListener('click', saveWeekPlan);
el('weekPlanSkip').addEventListener('click', dismissWeekPlan);
el('weekPlanOverlay').addEventListener('click', e => {
  if (e.target === el('weekPlanOverlay')) dismissWeekPlan();
});

// Continue Working modal
el('continueWorkingCancelBtn').addEventListener('click', () => {
  el('continueWorkingOverlay').classList.remove('open');
  _cwPendingLogin = null;
});
el('continueWorkingProceedBtn').addEventListener('click', () => {
  el('continueWorkingOverlay').classList.remove('open');
  const p = _cwPendingLogin || new Date();
  _cwPendingLogin = null;
  // Restore accumulated hours from today's log if not already set
  const todayLog = dayLog(todayKey());
  if (_sessionAccSecs === 0 && todayLog?.hoursWorked) {
    _sessionAccSecs = Math.round(todayLog.hoursWorked * 3600);
  }
  _startSession(p);
});

// Daily Target Reached modal (Recommend Timings OFF)
function _openDayDone(workedSecs) {
  const hero = el('dtrHero');
  hero.innerHTML = hero.innerHTML; // replays the pop and the drawn check
  el('dtrTitle').textContent = `That's your ${durWorked(workedSecs)}.`;
  // Same facts as the Today card's Clock tab, plus today's total (a daily
  // modal, so no week figure): Started · Done at · Total.
  el('dtrStart').textContent = _dayStartDisplay();
  // #75: the device running the session went quiet, so this sheet asks the one
  // question: end at its last check-in, or keep working here.
  const q = _elseQuiet(),
    qAt = q ? new Date(q.seen) : null;
  el('dtrQuiet').hidden = !q;
  if (q) el('dtrQuietTxt').textContent = `${q.name} went quiet at ${short(qAt)}`;
  el('dtrDoneK').textContent = q ? 'Last check-in' : 'Done at';
  el('dtrDoneAt').textContent = q ? short(qAt) : loginDate ? short(_leaveAt(effSecs())) : short(new Date());
  const upTo = q && loginDate ? _sessionAccSecs + Math.max(0, Math.floor((qAt - loginDate) / 1000)) : workedSecs;
  el('dailyTargetHours').textContent = durWorked(upTo);
  el('dailyTargetEndBtn').textContent = q ? `End at ${short(qAt)}` : 'End for today';
  el('dailyTargetEndBtn').dataset.quiet = q ? '1' : '';
  el('dailyTargetReachedOverlay').classList.add('open');
  _elseKey = null;
  _paintElsewhere(); // the card stops asking while the sheet does
}
// Phones: the Apple-style sheets follow your finger; pulling one down does what
// its quiet button does (data-dismiss).
document.querySelectorAll('.overlay.am-host').forEach(ov =>
  window.Sheet?.attach(ov.querySelector('.dialog'), {
    close: () => {
      const b = el(ov.dataset.dismiss);
      if (b) b.click();
      else ov.classList.remove('open');
    },
    isOpen: () => ov.classList.contains('open')
  })
);
el('dailyTargetCancelBtn').addEventListener('click', () => {
  // "Keep working". Still running (Recommend Timings on): just close.
  el('dailyTargetReachedOverlay').classList.remove('open');
  // #75: keeping it means "don't ask about the quiet device again" until it checks in.
  if (el('dailyTargetEndBtn').dataset.quiet === '1' && _else) _elseKept = String(_else.seen);
  _elseKey = null;
  _paintElsewhere();
  if (loginDate) return;
  // Paused at the target (Recommend Timings off): resume from now; the gap isn't counted.
  loginDate = new Date();
  _markRunHere();
  persistSession(); // save the new post-pause loginDate so a reload restores overtime, not the stale pre-pause session
  if (ticker) clearInterval(ticker);
  ticker = setInterval(render, 1000);
});
el('dailyTargetEndBtn').addEventListener('click', () => {
  el('dailyTargetReachedOverlay').classList.remove('open');
  // #75: end at the quiet device's last check-in, the same End as the card's.
  if (el('dailyTargetEndBtn').dataset.quiet === '1' && loginDate && _else) {
    _skipDaySummary = true;
    _endAtCheckIn();
    return;
  }
  // Still running: end it the usual way, without a second "day done" sheet.
  if (loginDate) {
    _skipDaySummary = true;
    checkout();
    return;
  }
  // Paused at the target (Recommend Timings off): save the log silently.
  cancelScheduledNotifications();
  const now = new Date();
  const tk = todayKey(),
    ex = dayLog(tk) || {};
  saveDayLogAndSync(tk, {
    ...ex,
    checkoutDisplay: short(now),
    checkoutTime: `${p2(now.getHours())}:${p2(now.getMinutes())}:${p2(now.getSeconds())}`,
    pausedAt: undefined,
    hoursWorked: _sessionAccSecs / 3600,
    lastUpdated: now.toISOString(),
    endPending: true,
    sessionTag: ex.sessionTag || 'realtime'
  });
  _releaseRun();
  persist();
  _sessionAccSecs = 0;
  _sessionCheckoutTime = null;
  loginDate = null;
  autoStopped = false;
  wasDone = false;
  persistSession(); // clears the stored session — otherwise a reload restores the ended session as still running
  setCalcBtnState('start');
  el('shiftInputRow').classList.remove('active-state', 'hidden');
  el('shiftActiveLabel').textContent = '—';
  el('autostopBanner').classList.remove('show');
  renderEmptyState();
});

el('npSave').addEventListener('click', saveNewPlan);
el('npCancel').addEventListener('click', closeNewPlanModal);
el('newPlanOverlay').addEventListener('click', e => {
  if (e.target === el('newPlanOverlay')) closeNewPlanModal();
});
el('npStartTime').addEventListener('input', updateNpCalc);
el('npEndTime').addEventListener('input', updateNpCalc);
el('manualExportBtn').addEventListener('click', exportBackup);

// Inline edit Enter-key handlers (delegated — elements are created dynamically)
document.addEventListener('keydown', ev => {
  if (ev.key === 'Enter') {
    if (document.activeElement?.id === 'inTimeEditInput') {
      ev.preventDefault();
      saveInTimeEdit();
    }
    if (document.activeElement?.id === 'outTargetEditInput') {
      ev.preventDefault();
      saveOutTargetEdit();
    }
  }
});

// Shift time picker → text field sync (already handled in openTimePicker via oninput,
// but ensure Settings auto-save fires when picker values are committed via direct input)
// Sync daily hours when shift times are manually typed and committed
['inpShiftStart', 'inpShiftEnd'].forEach(id => {
  el(id)?.addEventListener('blur', () => {
    syncShiftTimesToHours();
    autoSaveSettings();
  });
});

['inpShiftStartPicker', 'inpShiftEndPicker'].forEach(id => {
  el(id)?.addEventListener('change', () => {
    const textId = id === 'inpShiftStartPicker' ? 'inpShiftStart' : 'inpShiftEnd';
    const picker = el(id),
      txt = el(textId);
    if (!picker?.value || !txt) return;
    const [hh, mm] = picker.value.split(':').map(Number);
    const d = new Date();
    d.setHours(hh, mm, 0, 0);
    txt.value = short(d);
    autoSaveSettings();
  });
});

// Clear button (removed in combo design — no longer needed)

// Escape closes one layer a press, the one on top, the way its own quiet button does
// (the time picker over Update Entry closes alone, so the entry keeps its edits).
// Only setup (#obOverlay) and "Logging Out" stay: neither can be skipped.
// A new dialog goes in this list; a test checks that none is missing.
const _escHide = id => () => el(id).classList.remove('open');
const _escClick = id => () => el(id).click();
const _ESC_LAYERS = [
  ['signingOutOverlay', () => {}],
  ['tpModal', closeTpModal],
  ['wpPickerOverlay', closeWeekPicker],
  ['createPwdOverlay', closeCreatePwdModal],
  ['upwdOverlay', closeUpwdModal],
  ['autoStopRecoveryOverlay', closeAutoStopRecovery],
  ['emailModalOverlay', closeEmailModal],
  ['dayEditOverlay', closeDayEditModal],
  ['newPlanOverlay', closeNewPlanModal],
  ['weekReportOverlay', closeWeekReport],
  ['weekPlanOverlay', dismissWeekPlan],
  [
    'salaryOverlay',
    () => {
      closeSalaryCycle();
      el('scRow')?.focus();
    }
  ],
  ['supportOverlay', () => (el('ctApps').hasAttribute('hidden') ? closeSupportModal() : _ctCloseApps())],
  ['bugOverlay', closeBugReport],
  ['whatsNewOverlay', closeWhatsNew],
  ['deleteProfileOverlay', closeDeleteModal],
  ['pkRemoveOverlay', _escHide('pkRemoveOverlay')],
  ['logoutOverlay', _escHide('logoutOverlay')],
  ['cancelPlanOverlay', _escHide('cancelPlanOverlay')],
  ['endSessionOverlay', _escHide('endSessionOverlay')],
  ['outsideShiftOverlay', closeOutsideShiftModal],
  ['continueWorkingOverlay', _escClick('continueWorkingCancelBtn')],
  ['dailyTargetReachedOverlay', _escClick('dailyTargetCancelBtn')],
  ['checkoutOverlay', closeCheckoutModal],
  ['iosInstallSheet', () => window.dismissIosInstall()]
];
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const top = _ESC_LAYERS.find(([id]) => el(id)?.classList.contains('open'));
  if (top) top[1]();
});
// ── Quick Start shortcut recorder (Settings Advanced) ────────────────────
let _qsRecording = false;

function _updateQsResetBtn(hasShortcut) {
  const btn = el('qsShortcutResetBtn');
  if (!btn) return;
  if (hasShortcut) {
    btn.style.maxWidth = '28px';
    btn.style.opacity = '1';
    btn.style.pointerEvents = '';
  } else {
    btn.style.maxWidth = '0';
    btn.style.opacity = '0';
    btn.style.pointerEvents = 'none';
  }
}

function _renderQsDisplay(sc) {
  const disp = el('qsShortcutDisplay');
  if (!disp) return;
  if (!sc || !sc.key) {
    disp.innerHTML = '<span style="color:var(--muted-fg)">Type a shortcut</span>';
    _updateQsResetBtn(false);
    return;
  }
  const modLabel = sc.mod === 'cmd' ? 'Cmd' : sc.mod === 'alt' ? 'Alt' : 'Ctrl';
  const keyLabel = sc.key.length === 1 ? sc.key.toUpperCase() : sc.key;
  const parts = ['<span class="qs-capsule">' + modLabel + '</span>'];
  if (sc.shift) parts.push('<span class="qs-capsule">Shift</span>');
  parts.push('<span class="qs-capsule">' + keyLabel + '</span>');
  const sep = '<span style="color:var(--muted-fg);font-size:12px;font-weight:400;padding:0 1px">+</span>';
  disp.innerHTML = '<span style="display:inline-flex;align-items:center;gap:3px">' + parts.join(sep) + '</span>';
  _updateQsResetBtn(true);
}

function startQsRecording() {
  _qsRecording = true;
  const inp = el('qsShortcutInput');
  if (!inp) return;
  const disp = el('qsShortcutDisplay');
  if (disp) disp.innerHTML = '<span style="color:var(--muted-fg);font-style:italic">Press your shortcut</span>';
  inp.classList.add('recording');
  inp.focus();
  inp.onkeydown = _qsRecordKeydown;
}

function _qsRecordKeydown(e) {
  e.preventDefault();
  e.stopPropagation();
  if (e.repeat) return;
  if (['Control', 'Meta', 'Alt', 'Shift'].includes(e.key)) {
    const disp = el('qsShortcutDisplay');
    if (disp)
      disp.innerHTML =
        '<span style="color:var(--muted-fg);font-size:12px">Press Ctrl, Cmd, or Alt, then type a key.</span>';
    return;
  }
  if (!e.ctrlKey && !e.metaKey && !e.altKey) {
    const errEl = el('qsShortcutError');
    if (errEl) {
      errEl.style.maxHeight = '40px';
      errEl.style.marginTop = '6px';
      errEl.textContent = 'Shortcut must begin with Ctrl, Cmd, or Alt.';
    }
    return;
  }
  if (el('qsShortcutError')) {
    el('qsShortcutError').style.maxHeight = '0';
    el('qsShortcutError').style.marginTop = '0';
  }
  const mod = e.metaKey ? 'cmd' : e.ctrlKey ? 'ctrl' : 'alt';
  const key = e.key.toLowerCase();
  const shift = e.shiftKey;
  const sc = { mod, key, shift };
  saveCfg({ ...cfg(), qsShortcut: sc });
  _renderQsDisplay(sc);
  _qsRecording = false;
  const inp = el('qsShortcutInput');
  if (inp) {
    inp.classList.remove('recording');
    inp.onkeydown = null;
  }
}

function _qsOnBlur() {
  if (!_qsRecording) return;
  _qsRecording = false;
  const inp = el('qsShortcutInput');
  if (inp) {
    inp.classList.remove('recording');
    inp.onkeydown = null;
  }
  _renderQsDisplay(cfg().qsShortcut);
}

function resetQsShortcut() {
  saveCfg({ ...cfg(), qsShortcut: {} });
  _renderQsDisplay(null);
  if (el('qsShortcutError')) {
    el('qsShortcutError').style.maxHeight = '0';
    el('qsShortcutError').style.marginTop = '0';
  }
  _qsRecording = false;
  const inp = el('qsShortcutInput');
  if (inp) {
    inp.classList.remove('recording');
    inp.onkeydown = null;
  }
}

// ── Quick Start keyboard shortcut ────────────────────────────────────────
document.addEventListener('keydown', function _qsShortcutHandler(e) {
  if (_qsRecording) return;
  const tag = e.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target.isContentEditable) return;
  const sc = cfg().qsShortcut;
  if (!sc || !sc.key) return;
  const mod = sc.mod || 'ctrl';
  const key = sc.key.toLowerCase();
  const modMatch =
    (mod === 'ctrl' && (e.ctrlKey || e.metaKey)) ||
    (mod === 'cmd' && (e.ctrlKey || e.metaKey)) ||
    (mod === 'alt' && e.altKey);
  if (!modMatch || e.key.toLowerCase() !== key) return;
  if (sc.shift && !e.shiftKey) return;
  const btn = el('calcBtn');
  if (!btn || btn.dataset.state !== 'start' || btn.disabled) return;
  e.preventDefault();
  btn.click();
});

// ── tc-r7m2 activate/deactivate (autofill shield) ──────────────────────────
// Safari autofill scanner only attaches to rendered, interactive inputs.
// We keep the real input display:none at rest; only swap it in on explicit tap.
var _tcLabel = 'Enter Login Time',
  _tcNarrow = window.matchMedia('(max-width: 409px)');
_tcNarrow.addEventListener('change', () => _tcSetLabel(_tcLabel));
function _tcSetLabel(label) {
  _tcLabel = label;
  // The field beside Start / End: "Enter Login Time", or "Update Login
  // Time" once a session is running or paused.
  // Phones under 410px have no room for the long one beside Pause.
  const free = el('tpFreeInput');
  if (free) free.placeholder = _tcNarrow.matches ? label.replace('Login ', '') : label;
  const ph = el('tc-r7m2-ph');
  if (ph && !ph.classList.contains('tc-ph-has-val')) ph.textContent = label;
}
function _tcDeactivate() {
  const ph = el('tc-r7m2-ph'),
    inp = el('tc-r7m2');
  if (!ph || !inp) return;
  // Keep input visible while there's an active error state
  if (inp.classList.contains('err')) return;
  const val = inp.value.trim();
  inp.style.display = 'none';
  ph.style.display = '';
  // Show entered value in foreground colour, otherwise show the contextual label
  ph.textContent = val || _tcLabel;
  ph.classList.toggle('tc-ph-has-val', !!val);
}

el('tc-r7m2').addEventListener('keydown', e => {
  if (e.key === 'Enter') calculate();
});
el('tc-r7m2').addEventListener('input', () => {
  el('tc-r7m2').classList.remove('err');
  el('errMsg').classList.remove('show');
  // Show hint if entered AP conflicts with shift default
  const raw = el('tc-r7m2').value.trim().toUpperCase();
  const hint = el('loginApHint');
  if (hint) {
    const defAP = shiftDefaultAP();
    const enteredAP = raw.includes('PM') ? 'PM' : raw.includes('AM') ? 'AM' : null;
    if (enteredAP && enteredAP !== defAP) {
      hint.textContent = `Your shift begins at ${cfg().shiftStart || '09:00 AM'}`;
      hint.style.display = '';
    } else {
      hint.style.display = 'none';
    }
  }
});
el('tc-r7m2').addEventListener('blur', () => {
  el('tc-r7m2').classList.remove('err');
  el('errMsg').classList.remove('show');
  const raw = el('tc-r7m2').value.trim();
  // Auto-format bare digits before deactivating
  if (raw && !raw.includes(':')) {
    const digits = raw.replace(/\D/g, '');
    if (digits) {
      let h, m;
      if (digits.length === 1) {
        h = +digits;
        m = 0;
      } else if (digits.length === 2) {
        h = +digits;
        m = 0;
      } else if (digits.length === 3) {
        h = +digits[0];
        m = +digits.slice(1);
      } else {
        h = +digits.slice(0, 2);
        m = +digits.slice(2, 4);
      }
      if (h <= 23 && m <= 59) {
        const suffix = h >= 13 ? '' : h === 12 ? ' PM' : ' AM';
        el('tc-r7m2').value = `${p2(h)}:${p2(m)}${suffix}`;
      }
    }
  }
  // Swap input back to invisible placeholder div
  setTimeout(_tcDeactivate, 80);
});

// ── TAB TITLE COUNTDOWN / OVERTIME ALERT ─────────
// While the tab is hidden and a session is running, show a live countdown in the
// browser tab title. Once the target's reached, alternate the title between an
// alert ("Target Reached!" / "Overtime 5mins") and the base title every tick —
// the same flashing-title technique chat/mail apps use for unread messages, so
// it catches the eye of someone who's tabbed away. Only ever runs while hidden;
// a visible tab already shows this live on the card, no need to flash it too.
// Uses Date.now() to stay accurate even when the interval is throttled.
const _baseTitle = '5pm - Work Hour Tracker';
let _tabTitleTimer = null;
let _tabFlashPhase = false;

function _formatTabTitle() {
  if (!loginDate) {
    _stopTitleFlash();
    return;
  }
  const nowMs = Date.now();
  const worked = _sessionAccSecs + Math.floor((nowMs - loginDate.getTime()) / 1000);
  const target = effSecs();
  const remSecs = target - worked; // unclamped — negative once overtime begins
  if (remSecs > 0) {
    _tabFlashPhase = false; // so a later "done" phase always starts on the alert
    const h = Math.floor(remSecs / 3600),
      m = Math.floor((remSecs % 3600) / 60);
    document.title = h > 0 ? `${h}hr ${m}mins left` : `${m}mins left`;
    return;
  }
  // durWorked() rounds to the minute, so this only visibly changes about once a
  // minute even though it's recomputed every tick — no separate refresh timer needed.
  const otSecs = -remSecs;
  _tabFlashPhase = !_tabFlashPhase;
  document.title = _tabFlashPhase ? (otSecs < 60 ? 'Target Reached!' : 'Overtime ' + durWorked(otSecs)) : _baseTitle;
}

function _stopTitleFlash() {
  if (_tabTitleTimer) {
    clearInterval(_tabTitleTimer);
    _tabTitleTimer = null;
  }
  _tabFlashPhase = false;
  document.title = _baseTitle;
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (loginDate) {
      // only show countdown when a session is active
      _tabFlashPhase = false;
      _formatTabTitle();
      _tabTitleTimer = setInterval(_formatTabTitle, 1000);
    }
  } else {
    _stopTitleFlash();
  }
});

// ── ONBOARDING ──────────────────────────────────
const OB_DONE_KEY = 'wh_ob_done';

// ── Sign-In Methods ──────────────────────────────────────────────────────
// Everything Security shows is fetched at once and swapped in one step, and
// the current rows stay up until then, so returning from a nested page
// doesn't blank the list and refill it a card at a time.
let _simRun = 0;
async function hydrateSignInMethods() {
  const list = el('simList');
  if (!list) return;
  const run = ++_simRun;
  if (!list.children.length) list.innerHTML = '<div style="font-size:13px;color:var(--muted-fg)">Loading…</div>';
  try {
    const sb = window._sbClient.auth;
    const [
      {
        data: { user }
      },
      pkRes,
      mfaRes,
      devRows
    ] = await Promise.all([
      sb.getUser(),
      sb.passkey.list().catch(() => ({})),
      sb.mfa.listFactors().catch(() => ({})),
      Devices.list().catch(() => null)
    ]);
    if (run !== _simRun) return; // a newer refresh is already on its way
    if (!user) {
      list.innerHTML = '';
      return;
    }
    const identities = user.identities || [];
    const emailId = identities.find(i => i.provider === 'email');
    const googleId = identities.find(i => i.provider === 'google');
    const githubId = identities.find(i => i.provider === 'github');
    const connectedCount = [emailId, googleId, githubId].filter(Boolean).length;
    const rows = [];
    // Saved Logins row (Account): how many devices, e.g. "3 Devices".
    const devN = devRows ? devRows.filter(r => !r.revoked_at).length : 0,
      devSub = el('devCountSub');
    if (devSub && devN) devSub.textContent = devN + (devN === 1 ? ' Device' : ' Devices');

    // Sign-In Methods, option C (approved 2026-11-13): a badge only when
    // something is on; one action = a plain button, two or more = a ⋯ menu;
    // destructive items only inside menus.
    const lastWay = connectedCount <= 1;
    const NOT_LAST = 'Add another way to sign in first.';
    const _gIcon = `<svg viewBox="0 0 24 24"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z" fill="#FBBC05"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/></svg>`;
    const _ghIcon = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"/></svg>`;
    const line = d =>
      `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
    const provider = (key, label, id, icon, account) =>
      id
        ? _simBuildRow({
            icon,
            name: label,
            status: account,
            badge: 'Connected',
            menu: [
              {
                label: 'Switch account',
                icon: 'refresh',
                disabled: lastWay,
                why: NOT_LAST,
                onClick: () => _switchProvider(key, id, connectedCount)
              },
              {
                label: 'Disconnect',
                icon: 'unlink',
                danger: true,
                disabled: lastWay,
                why: NOT_LAST,
                onClick: () => _disconnectProvider(key, id, connectedCount)
              }
            ]
          })
        : _simBuildRow({
            icon,
            name: label,
            status: 'Not connected',
            action: 'Connect',
            onAction: () => _connectProvider(key)
          });

    // Password: when it was last changed, never a badge.
    rows.push(
      _simBuildRow({
        icon: line('<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>'),
        name: 'Password',
        status: emailId ? _simChanged(emailId.updated_at) || 'Set' : 'Not set',
        action: emailId ? 'Change' : 'Set password',
        onAction: emailId ? openUpwdModal : openCreatePwdModal
      })
    );
    rows.push(provider('google', 'Google', googleId, _gIcon, googleId?.identity_data?.email || 'Connected'));
    const ghHandle = githubId && (githubId.identity_data?.user_name || githubId.identity_data?.preferred_username);
    rows.push(provider('github', 'GitHub', githubId, _ghIcon, ghHandle ? '@' + ghHandle : 'Connected'));

    // Passkeys: the count says it, no badge. A passkey never counts toward
    // connectedCount, so removing one can't leave you without a way in.
    const pkOff = pkRes.error?.code === 'passkey_disabled'; // switched off for the project: no row
    const pkCount = (pkRes.data || []).length;
    if (!pkOff)
      rows.push(
        pkCount
          ? _simBuildRow({
              icon: _PK_ICON,
              name: 'Passkeys',
              status: pkCount + (pkCount === 1 ? ' passkey' : ' passkeys'),
              menu: [
                { label: 'Add a passkey', icon: 'plus', onClick: openPasskeysPage },
                { label: 'Manage passkeys', icon: 'list', onClick: openPasskeysPage }
              ]
            })
          : _simBuildRow({
              icon: _PK_ICON,
              name: 'Passkeys',
              status: 'Fingerprint or Face ID',
              action: 'Add',
              onAction: openPasskeysPage
            })
      );

    // Authenticator (TOTP 2FA): a second factor, not a way in.
    const totpFactor = (mfaRes.data?.totp || []).find(x => x.status === 'verified') || null;
    const shieldIcon = line(
      '<path d="M12 2l8 4v5c0 5-3.4 8.5-8 11-4.6-2.5-8-6-8-11V6l8-4z"/><path d="M9 12l2 2 4-4"/>'
    );
    rows.push(
      totpFactor
        ? _simBuildRow({
            icon: shieldIcon,
            name: 'Authenticator',
            status: totpFactor.created_at
              ? 'Added ' +
                new Date(totpFactor.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
              : 'On',
            badge: 'On',
            menu: [
              { label: 'Backup codes', icon: 'file', onClick: () => openMfaManage(totpFactor) },
              {
                label: 'Turn off',
                icon: 'power',
                danger: true,
                onClick: () => {
                  openMfaManage(totpFactor);
                  mfaShowDisable();
                }
              }
            ]
          })
        : _simBuildRow({
            icon: shieldIcon,
            name: 'Authenticator',
            status: 'Two-step verification codes',
            action: 'Set up',
            onAction: openMfaSetup
          })
    );
    list.replaceChildren(...rows);
  } catch (e) {
    if (run !== _simRun) return;
    // Keep rows already on screen; only an empty list shows the error.
    if (!list.querySelector('.sim-row'))
      list.innerHTML = '<div style="font-size:13px;color:var(--muted-fg)">Failed to load sign-in methods.</div>';
  }
}

// "Changed 5 days ago" for the Password row.
function _simChanged(dateStr) {
  if (!dateStr) return null;
  const days = Math.floor((Date.now() - new Date(dateStr)) / 86400000);
  return days < 1 ? 'Changed today' : days === 1 ? 'Changed yesterday' : `Changed ${days} days ago`;
}

const _SIM_MENU_ICONS = {
  refresh:
    '<path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 21v-5h5"/><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5"/>',
  unlink:
    '<path d="m18.8 13.3 1.9-1.9a5 5 0 0 0-7.1-7.1l-1.9 1.9M5.2 10.7l-1.9 1.9a5 5 0 0 0 7.1 7.1l1.9-1.9M8 2v3M2 8h3M16 22v-3M22 16h-3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
  power: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.8 0"/>'
};
// One Sign-In Methods row: a 20px mark, the name and a status line, then
// either one plain button, or a badge plus a ⋯ menu when there are 2+ actions.
function _simBuildRow({ icon, name, status, badge, action, onAction, menu }) {
  const row = document.createElement('div');
  row.className = 'sim-row';
  row.innerHTML = `<div class="sim-provider"><div class="sim-icon">${icon}</div><div style="min-width:0"><div class="sim-name"></div><div class="sim-status muted"></div></div></div>`;
  row.querySelector('.sim-name').textContent = name;
  row.querySelector('.sim-status').textContent = status;
  if (badge) row.insertAdjacentHTML('beforeend', `<span class="sim-badge"><i></i>${badge}</span>`);
  if (menu) {
    const wrap = document.createElement('div');
    wrap.className = 'sim-more';
    wrap.innerHTML = `<button type="button" class="sim-kebab" aria-haspopup="menu" aria-expanded="false" aria-label="${name} options"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg></button><div class="sim-menu" role="menu"></div>`;
    const box = wrap.querySelector('.sim-menu'),
      kebab = wrap.querySelector('.sim-kebab');
    menu.forEach((m, k) => {
      if (k && m.danger) box.insertAdjacentHTML('beforeend', '<hr>');
      const it = document.createElement('button');
      it.type = 'button';
      it.role = 'menuitem';
      it.className = 'sim-mi' + (m.danger ? ' danger' : '');
      it.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${_SIM_MENU_ICONS[m.icon] || ''}</svg><span></span>`;
      it.querySelector('span').textContent = m.label;
      box.appendChild(it);
      if (m.disabled) {
        // Disabled items say why under them (e.g. your only way to sign in).
        it.disabled = true;
        const why = document.createElement('p');
        why.className = 'sim-why';
        why.textContent = m.why || '';
        box.appendChild(why);
      } else
        it.addEventListener('click', () => {
          _simCloseMenus();
          m.onClick();
        });
    });
    kebab.addEventListener('click', e => {
      e.stopPropagation();
      const open = !wrap.classList.contains('open');
      _simCloseMenus();
      wrap.classList.remove('up');
      wrap.classList.toggle('open', open);
      kebab.setAttribute('aria-expanded', String(open));
      if (!open) return;
      // The card clips what leaves it, so the last row's menu opens upwards.
      const card = row.parentElement.getBoundingClientRect(),
        m = box.getBoundingClientRect(),
        k = kebab.getBoundingClientRect();
      const noRoomBelow = m.bottom > Math.min(card.bottom, window.innerHeight),
        roomAbove = k.top - 4 - m.height >= Math.max(card.top, 0);
      wrap.classList.toggle('up', noRoomBelow && roomAbove);
    });
    row.appendChild(wrap);
  } else if (action) {
    const btn = document.createElement('button');
    btn.className = 'btn-secondary sim-btn';
    btn.textContent = action;
    if (onAction) btn.addEventListener('click', onAction);
    row.appendChild(btn);
  }
  return row;
}
function _simCloseMenus() {
  document.querySelectorAll('.sim-more.open').forEach(w => {
    w.classList.remove('open');
    w.querySelector('.sim-kebab')?.setAttribute('aria-expanded', 'false');
  });
}
document.addEventListener('click', e => {
  if (!e.target.closest('.sim-more')) _simCloseMenus();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') _simCloseMenus();
});

// Switch account: unlink this one, then link another (Google shows its picker).
async function _switchProvider(provider, identity, connectedCount) {
  if (connectedCount <= 1) return;
  try {
    const { error } = await window._sbClient.auth.unlinkIdentity(identity);
    if (error) throw error;
    _connectProvider(provider);
  } catch (e) {
    showToast("Couldn't switch account", 'error', e.message || 'Please try again.');
  }
}

async function _connectProvider(provider) {
  try {
    const { error } = await window._sbClient.auth.linkIdentity({
      provider,
      options: {
        redirectTo: window.location.origin + window.location.pathname,
        // Always show Google's account picker so the right account gets
        // linked, even when only one is signed in to the browser.
        queryParams: String(provider).toLowerCase() === 'google' ? { prompt: 'select_account' } : undefined
      }
    });
    if (error) throw error;
    // Page navigates away to OAuth provider — nothing else to do here
  } catch (e) {
    showToast('Connection Failed', 'error', e.message || 'Could not connect ' + provider + '. Please try again.');
  }
}

async function _disconnectProvider(provider, identity, connectedCount) {
  if (connectedCount <= 1) {
    showToast("Can't Disconnect", 'error', 'You need at least one sign-in method to access your account.');
    return;
  }
  try {
    const { error } = await window._sbClient.auth.unlinkIdentity(identity);
    if (error) throw error;
    showToast(
      provider.charAt(0).toUpperCase() + provider.slice(1) + ' Disconnected',
      'success',
      'Sign-in method removed from your account.'
    );
    hydrateSignInMethods();
  } catch (e) {
    showToast('Disconnect Failed', 'error', e.message || 'Could not disconnect. Please try again.');
  }
}

// ── Passkeys page ────────────────────────────────────────────────────────
// Supabase stores them (auth.passkey, experimental). A passkey is bound to
// whtracker.vercel.app, so the desktop app (another origin) can list,
// rename and remove them but not create one.
const _PK_ICON =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="4.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/></svg>';
let _pkRemoving = null;

// ── Nested Settings pages ────────────────────────────────────────────────
// A page replaces the tabs: back button, title, description, content.
// build() runs once and may move an old modal's markup in, so every id and
// handler that markup had keeps working.
function _setPage(id, title, desc, build) {
  const wrap = document.querySelector('#viewSettings .settings-panel');
  if (!wrap) return null;
  let page = el(id);
  if (!page) {
    page = document.createElement('div');
    page.id = id;
    page.className = 'set-page';
    page.innerHTML =
      '<div class="set-page-head">' +
      '<button class="back-btn" title="Back" aria-label="Back"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg></button>' +
      '<div><div class="settings-title"></div><div class="form-sub"></div></div>' +
      '</div>';
    page.querySelector('.back-btn').onclick = closeSetPage;
    build(page);
    wrap.appendChild(page);
  }
  _setPageHead(page, title, desc);
  wrap.querySelectorAll('.set-page').forEach(p => p.classList.toggle('on', p === page));
  wrap.classList.add('page-open');
  window.scrollTo(0, 0);
  return page;
}
function _setPageHead(page, title, desc) {
  page.querySelector('.settings-title').textContent = title;
  const sub = page.querySelector('.set-page-head .form-sub');
  sub.textContent = desc || '';
  sub.style.display = desc ? '' : 'none';
}
function closeSetPage() {
  const wrap = document.querySelector('#viewSettings .settings-panel');
  if (!wrap || !wrap.classList.contains('page-open')) return;
  wrap.classList.remove('page-open');
  hydrateSignInMethods(); // counts on the rows that open pages
}

function openPasskeysPage() {
  _setPage('pkPage', 'Passkeys', 'Sign in with your face, fingerprint or device PIN.', page => {
    page.insertAdjacentHTML(
      'beforeend',
      '<div id="pkList" class="settings-group tile-list"></div>' +
        '<div id="pkEmpty" class="pk-empty" style="display:none">No passkeys added yet</div>' +
        '<button class="btn btn-primary" id="pkAddBtn" data-on-click="hb85c95a0ae"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>Add Passkey</button>' +
        (window.__TAURI__ ? '<div class="set-note">Opens 5pm in your browser, where passkeys are added.</div>' : '')
    );
  });
  renderPasskeys();
}

async function renderPasskeys() {
  const list = el('pkList'),
    empty = el('pkEmpty');
  if (!list) return;
  if (!list.children.length) {
    list.style.display = '';
    list.innerHTML = '<div style="font-size:13px;color:var(--muted-fg)">Loading…</div>';
  }
  try {
    const { data, error } = await window._sbClient.auth.passkey.list();
    if (error) throw error;
    const keys = (data || []).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    list.innerHTML = '';
    keys.forEach(k => list.appendChild(_pkBuildRow(k)));
    list.style.display = keys.length ? '' : 'none';
    empty.style.display = keys.length ? 'none' : '';
  } catch (e) {
    list.style.display = '';
    list.innerHTML = '<div style="font-size:13px;color:var(--muted-fg)">Couldn\'t load passkeys.</div>';
    empty.style.display = 'none';
  }
}

function _pkBuildRow(k) {
  const row = document.createElement('div');
  row.className = 'dev-row';
  row.innerHTML =
    '<div class="dev-left"><div class="dev-icon">' +
    _PK_ICON +
    '</div><div class="dev-info">' +
    '<input class="dev-name" type="text" maxlength="60" spellcheck="false" autocomplete="off" data-lpignore="true" data-1p-ignore="true" aria-label="Passkey name">' +
    '<div class="dev-sub"></div></div></div>' +
    '<button class="btn-danger-2 sm">Remove</button>';
  const name = row.querySelector('.dev-name');
  name.value = k.friendly_name || 'Passkey';
  const d = new Date(k.created_at);
  const added = d.toLocaleDateString(
    undefined,
    d.getFullYear() === new Date().getFullYear()
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric', year: 'numeric' }
  );
  row.querySelector('.dev-sub').textContent =
    'Added ' + added + ' · ' + (k.last_used_at ? 'Used ' + _devAgo(k.last_used_at) : 'Not used yet');

  // Rename in place: Enter or leaving the field saves, Esc restores.
  let last = name.value;
  name.addEventListener('blur', async () => {
    const v = name.value.trim().slice(0, 60);
    if (!v || v === last) {
      name.value = last;
      return;
    }
    name.value = v;
    try {
      const { error } = await window._sbClient.auth.passkey.update({ passkeyId: k.id, friendlyName: v });
      if (error) throw error;
      last = v;
      showToast('Passkey Renamed', 'success');
    } catch (e) {
      name.value = last;
      showToast("Couldn't Rename Passkey", 'error', e.message || 'Please try again.');
    }
  });
  name.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      name.blur();
    }
    if (e.key === 'Escape') {
      name.value = last;
      name.blur();
    }
  });

  row.querySelector('button').addEventListener('click', () => {
    _pkRemoving = k;
    el('pkRemoveName').textContent = name.value;
    el('pkRemoveOverlay').classList.add('open');
  });
  return row;
}

// Destructive button loading state (#43): spinner + the label, e.g. "Logging Out".
function _btnBusy(btn, label) {
  if (!btn) return;
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  btn.textContent = label;
}
function _btnIdle(btn, label) {
  if (!btn) return;
  btn.disabled = false;
  btn.removeAttribute('aria-busy');
  btn.textContent = label;
}
async function confirmRemovePasskey() {
  if (!_pkRemoving) return;
  const btn = el('pkRemoveBtn');
  _btnBusy(btn, 'Removing');
  try {
    const { error } = await window._sbClient.auth.passkey.delete({ passkeyId: _pkRemoving.id });
    if (error) throw error;
    el('pkRemoveOverlay').classList.remove('open');
    showToast('Passkey Removed', 'success');
    renderPasskeys();
  } catch (e) {
    showToast("Couldn't Remove Passkey", 'error', e.message || 'Please try again.');
  }
  _btnIdle(btn, 'Remove');
}

async function addPasskey() {
  // Desktop: a passkey belongs to whtracker.vercel.app, so it's added there.
  if (window.__TAURI__) {
    window.__TAURI__.core
      .invoke('open_external', { url: 'https://whtracker.vercel.app/index.html#passkeys' })
      .catch(e => showToast("Couldn't Open Browser", 'error', String(e)));
    return;
  }
  const btn = el('pkAddBtn');
  btn.disabled = true;
  try {
    const { error } = await window._sbClient.auth.registerPasskey();
    if (error) throw error;
    showToast('Passkey Added', 'success', 'Next time, sign in with your face, fingerprint or device PIN.');
    renderPasskeys();
  } catch (e) {
    const code = e.code || '',
      text = (e.name || '') + ' ' + (e.message || '') + ' ' + code;
    // Closing the system prompt is a choice, not an error.
    if (!/NotAllowed|cancel|abort/i.test(text)) {
      showToast(
        "Couldn't Add Passkey",
        'error',
        code === 'webauthn_credential_exists'
          ? 'This device already has a passkey for 5pm.'
          : code === 'too_many_passkeys'
            ? 'You can save up to 10 passkeys. Remove one first.'
            : e.message || 'Please try again.'
      );
    }
  }
  btn.disabled = false;
}

// Password reset links. The email opens in a browser, so the Windows app
// points them at the website, and asks without PKCE: the browser can't
// finish a sign-in that the app started. login.js does the same.
const RESET_TO = (window.__TAURI__ ? 'https://whtracker.vercel.app' : location.origin) + '/index.html';
const resetClient = () =>
  window.supabase.createClient(window.__SB_URL, window.__SB_ANON_KEY, {
    auth: { flowType: 'implicit', persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });

// Called once the app is up (index-auth-gate.js): a working reset link
// opens Set New Password; a used or expired one says so.
window._afterAuthLink = () => {
  let recovery = false,
    linkError = null;
  try {
    recovery = sessionStorage.getItem('wh_pw_recovery') === '1';
    linkError = sessionStorage.getItem('wh_link_error');
    sessionStorage.removeItem('wh_pw_recovery');
    sessionStorage.removeItem('wh_link_error');
  } catch {}
  if (location.hash.includes('error_code=')) history.replaceState(null, '', location.pathname);
  if (recovery) openCreatePwdModal(true);
  else if (linkError)
    showToast('This Link Has Expired', 'error', 'Reset links work once, for an hour. Request a new one from Settings.');
};

function openCreatePwdModal(reset = false) {
  const inp = el('createPwdInput'),
    conf = el('createPwdConfirm');
  if (inp) inp.value = '';
  if (conf) conf.value = '';
  const err = el('createPwdErr');
  if (err) {
    err.textContent = '';
    err.style.display = 'none';
  }
  const btn = el('createPwdBtn');
  if (btn) {
    btn.disabled = false;
    btn.textContent = 'Set Password';
    btn.style.opacity = '';
  }
  // Same window for a first password and for a reset link.
  const [title, desc] = el('createPwdViewForm').querySelectorAll('.dialog-title, .dialog-desc');
  const [doneTitle, doneDesc] = el('createPwdViewDone').querySelectorAll('.dialog-title, .dialog-desc');
  title.textContent = reset ? 'Set New Password' : 'Create Password';
  desc.textContent = reset
    ? 'Choose a new password for your account.'
    : 'Add email & password sign-in to your account.';
  doneTitle.textContent = reset ? 'Password Updated' : 'Password Created';
  doneDesc.textContent = reset
    ? 'Use your new password next time you sign in.'
    : 'You can now sign in with your email and password.';
  el('createPwdViewForm').style.display = '';
  el('createPwdViewDone').style.display = 'none';
  el('createPwdOverlay').classList.add('open');
}
function closeCreatePwdModal() {
  el('createPwdOverlay').classList.remove('open');
}
async function submitCreatePwd() {
  const pwd = el('createPwdInput')?.value?.trim() || '';
  const conf = el('createPwdConfirm')?.value?.trim() || '';
  const err = el('createPwdErr');
  const btn = el('createPwdBtn');
  const showErr = msg => {
    if (err) {
      err.textContent = msg;
      err.style.display = '';
    }
  };
  if (pwd.length < 8) {
    showErr('Use at least 8 characters for your password.');
    return;
  }
  if (pwd !== conf) {
    showErr('Passwords do not match.');
    return;
  }
  if (err) {
    err.style.display = 'none';
  }
  btn.disabled = true;
  btn.textContent = 'Setting…';
  btn.style.opacity = '.7';
  try {
    const { error } = await window._sbClient.auth.updateUser({ password: pwd });
    if (error) throw error;
    el('createPwdViewForm').style.display = 'none';
    el('createPwdViewDone').style.display = '';
    hydrateSignInMethods();
  } catch (e) {
    btn.disabled = false;
    btn.textContent = 'Set Password';
    btn.style.opacity = '';
    showErr(e.message || 'Failed to set password. Please try again.');
  }
}

// ── Authenticator (TOTP 2FA) ─────────────────────────────────────────────
let _mfaFactorId = null,
  _mfaBackupCodes = [],
  _mfaManageFactor = null;

// The old modal's views live in one card on the Authenticator App page. The
// page header takes each view's own title and description.
function _mfaOpenPage() {
  _setPage('pageMfa', 'Authenticator App', '', page => {
    const card = document.createElement('div');
    card.className = 'set-card';
    card.append(...el('mfaOverlay').querySelector('.dialog').children);
    page.appendChild(card);
    el('mfaOverlay').remove();
  });
}
function _mfaShowView(id) {
  [
    'mfaViewSetup',
    'mfaViewVerifying',
    'mfaViewBackup',
    'mfaViewSuccess',
    'mfaViewManage',
    'mfaViewDisable',
    'mfaViewLow',
    'mfaViewRegen'
  ].forEach(v => {
    const e = el(v);
    if (e) e.style.display = v === id ? '' : 'none';
  });
  const head = el(id)?.querySelector('.dialog-head'),
    page = el('pageMfa');
  if (!page) return;
  if (head)
    _setPageHead(
      page,
      head.querySelector('.dialog-title').textContent,
      head.querySelector('.dialog-desc')?.textContent
    );
  else _setPageHead(page, 'Authenticator App', ''); // Verifying / Success carry their own text
}
function closeMfaModal() {
  closeSetPage();
  _btnIdle(el('mfaDisableBtn'), 'Disable');
}
function _mfaSetupError(msg) {
  const e = el('mfaSetupErr');
  if (e) {
    e.textContent = msg;
    e.style.display = '';
  }
}

// Normalize + hash a backup code (shared shape with login.js verification)
function _normalizeBackupCode(c) {
  return (c || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}
async function _sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
function _genBackupCodes() {
  const alphabet = '23456789abcdefghjkmnpqrstuvwxyz'; // no ambiguous 0/1/i/l/o
  const codes = [];
  for (let n = 0; n < 10; n++) {
    const buf = new Uint8Array(8);
    crypto.getRandomValues(buf);
    let s = '';
    for (let i = 0; i < 8; i++) s += alphabet[buf[i] % alphabet.length];
    codes.push(s.slice(0, 4) + '-' + s.slice(4));
  }
  return codes;
}
async function _storeBackupCodes(codes) {
  const {
    data: { user }
  } = await window._sbClient.auth.getUser();
  if (!user) throw new Error('Not authenticated');
  const hashes = await Promise.all(codes.map(c => _sha256Hex(_normalizeBackupCode(c))));
  await window._sbClient.from('mfa_backup_codes').delete().eq('user_id', user.id);
  const rows = hashes.map(h => ({ user_id: user.id, code_hash: h }));
  const { error } = await window._sbClient.from('mfa_backup_codes').insert(rows);
  if (error) throw error;
}
function _renderBackupCodes(codes) {
  const grid = el('mfaCodesGrid');
  if (!grid) return;
  grid.innerHTML = '';
  codes.forEach(c => {
    const d = document.createElement('li');
    d.textContent = c;
    grid.appendChild(d);
  });
}

async function openMfaSetup() {
  _mfaOpenPage();
  _mfaShowView('mfaViewSetup');
  el('mfaQrImg').removeAttribute('src');
  el('mfaSecret').textContent = '…';
  el('mfaCodeInput').value = '';
  el('mfaVerifyBtn').disabled = true;
  _mfaSetupError('');
  el('mfaSetupErr').style.display = 'none';
  try {
    const mfa = window._sbClient.auth.mfa;
    // Clean up any stale unverified TOTP factors so enroll doesn't conflict
    const { data: f } = await mfa.listFactors();
    const stale = (f?.all || []).filter(x => x.factor_type === 'totp' && x.status !== 'verified');
    for (const s of stale) {
      try {
        await mfa.unenroll({ factorId: s.id });
      } catch (_) {}
    }
    // issuer = the name authenticator apps show (default was the Supabase site address)
    const { data, error } = await mfa.enroll({ factorType: 'totp', issuer: '5pm' });
    if (error) throw error;
    _mfaFactorId = data.id;
    el('mfaQrImg').src = data.totp.qr_code;
    el('mfaSecret').textContent = data.totp.secret;
  } catch (e) {
    const m = e.message || '';
    _mfaSetupError(
      /disabled|not enabled/i.test(m)
        ? 'TOTP is disabled for this project. Enable it in Supabase → Authentication → MFA.'
        : m || 'Could not start setup. Please try again.'
    );
  }
}

async function mfaVerifyEnroll() {
  const code = (el('mfaCodeInput').value || '').replace(/\D/g, '');
  if (code.length < 6 || !_mfaFactorId) return;
  _mfaShowView('mfaViewVerifying');
  try {
    const { error } = await window._sbClient.auth.mfa.challengeAndVerify({ factorId: _mfaFactorId, code });
    if (error) throw error;
    try {
      sessionStorage.setItem('wh_mfa_ok', '1');
    } catch (_) {}
    // Verified — now generate and store backup codes
    try {
      _mfaBackupCodes = _genBackupCodes();
      await _storeBackupCodes(_mfaBackupCodes);
      _renderBackupCodes(_mfaBackupCodes);
      _bkShowSave();
    } catch (storeErr) {
      // Factor is live, but codes failed to save — warn and continue
      showToast('Backup codes not saved', 'error', 'Two-factor is on, but save backup codes failed. Regenerate later.');
      mfaShowSuccess();
    }
    hydrateSignInMethods();
  } catch (e) {
    _mfaShowView('mfaViewSetup');
    el('mfaCodeInput').value = '';
    el('mfaVerifyBtn').disabled = true;
    _mfaSetupError(
      /invalid|incorrect/i.test(e.message || '') ? 'Incorrect code. Try again.' : e.message || 'Verification failed.'
    );
  }
}

function mfaShowSuccess() {
  _mfaShowView('mfaViewSuccess');
}

// ── Backup codes screens (#8 design) ──
// Save: numbered list, Copy / Download confirm with a drawn check and a
// tooltip (the label never changes), and Done unlocks once "I've saved my
// backup codes" is ticked. Running low: offered from the Home notice after a
// backup-code sign-in. Make new codes: the old ones stop working.
function _bkFile(codes, email) {
  const d = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const rows = [];
  for (let i = 0; i < codes.length; i += 2)
    rows.push(`  ${String(i + 1).padStart(2)}.  ${codes[i]}      ${String(i + 2).padStart(2)}.  ${codes[i + 1] || ''}`);
  return [
    '5pm backup codes',
    '',
    `Account   ${email || ''}`,
    `Made on   ${d}`,
    '',
    'If you can’t use your authenticator app, each code signs you in once.',
    'Keep this file somewhere safe, like a password manager.',
    '',
    ...rows,
    '',
    'Used some? Make new codes in 5pm › Settings › Security.',
    ''
  ].join('\r\n');
}
function _bkConfirm(btn, text) {
  const ic = btn.querySelector('.bk-ic'),
    keep = ic.innerHTML;
  ic.innerHTML =
    '<svg class="ok" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  btn.querySelector('.bk-tip')?.remove();
  const tip = document.createElement('span');
  tip.className = 'bk-tip';
  tip.setAttribute('role', 'status');
  tip.textContent = text;
  btn.appendChild(tip);
  requestAnimationFrame(() => tip.classList.add('on'));
  clearTimeout(btn._bkT);
  btn._bkT = setTimeout(() => {
    tip.remove();
    ic.innerHTML = keep;
  }, 1600);
}
function _copyBackupCodes() {
  navigator.clipboard?.writeText(_mfaBackupCodes.join('\n')).then(
    () => _bkConfirm(el('bkCopyBtn'), 'Codes copied'),
    () => {}
  );
}
async function _downloadBackupCodes() {
  let email = '';
  try {
    email = (await window._sbClient.auth.getUser()).data?.user?.email || '';
  } catch (_) {}
  const url = URL.createObjectURL(new Blob([_bkFile(_mfaBackupCodes, email)], { type: 'text/plain' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = '5pm-backup-codes.txt';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  _bkConfirm(el('bkDownloadBtn'), 'Saved as 5pm-backup-codes.txt');
}
function _bkShowSave() {
  el('bkSaved').checked = false;
  el('bkDoneBtn').disabled = true;
  _mfaShowView('mfaViewBackup');
}
let _bkFromRegen = false;
async function _bkRegen() {
  const btn = el('bkRegenBtn');
  _btnBusy(btn, 'Making Codes');
  try {
    _mfaBackupCodes = _genBackupCodes();
    await _storeBackupCodes(_mfaBackupCodes);
    _renderBackupCodes(_mfaBackupCodes);
    _bkFromRegen = true;
    try {
      localStorage.removeItem('wh_backup_left');
    } catch (_) {}
    renderNotifs();
    _bkShowSave();
  } catch (e) {
    showToast("Couldn't Make New Codes", 'error', e.message || 'Please try again.');
  } finally {
    _btnIdle(btn, 'Make New Codes');
  }
}
// "N backup codes left" (manage view and the Running low view).
async function _bkLeft() {
  try {
    const { data, error } = await window._sbClient.rpc('backup_codes_left');
    return error ? null : data;
  } catch (_) {
    return null;
  }
}
function _bkLeftText(n) {
  return n === 1 ? '1 backup code left' : `${n} backup codes left`;
}
async function openMfaLow() {
  _mfaOpenPage();
  const n = await _bkLeft();
  if (n != null) el('bkLowTitle').textContent = _bkLeftText(n);
  _mfaShowView('mfaViewLow');
}
// After a sign-in with a backup code (login.js sets 5pm_backup_used): keep
// the count for the Home notice ("You have N backup codes left").
async function _bkAfterBackupSignIn() {
  let used = null;
  try {
    used = localStorage.getItem('5pm_backup_used');
  } catch (_) {}
  if (!used) return;
  try {
    localStorage.removeItem('5pm_backup_used');
  } catch (_) {}
  const n = await _bkLeft();
  if (n == null) return;
  try {
    localStorage.setItem('wh_backup_left', String(n));
  } catch (_) {}
  renderNotifs();
}
function _bkNotice(n) {
  if (!(n >= 0)) return null;
  const text = `You have ${_bkLeftText(n).replace(' left', '')} left.${n <= 2 ? ' Make new ones in Settings › Security.' : ''}`;
  return {
    id: `backup-left-${n}`,
    type: n <= 2 ? 'warn' : 'info',
    text,
    title: n === 1 ? '1 Backup Code Left' : `${n} Backup Codes Left`,
    pv: n <= 2 ? 'Make new codes before you run out.' : 'Each code works once.',
    more: text,
    time: 'Today',
    cta: 'Make New Codes',
    ctaWeekKey: 'mfa:low'
  };
}
function _bkInit() {
  el('bkCopyBtn')?.addEventListener('click', _copyBackupCodes);
  el('bkDownloadBtn')?.addEventListener('click', _downloadBackupCodes);
  el('bkSaved')?.addEventListener('change', e => {
    el('bkDoneBtn').disabled = !e.target.checked;
  });
  el('bkDoneBtn')?.addEventListener('click', () => {
    if (_bkFromRegen) {
      _bkFromRegen = false;
      closeMfaModal();
      showToast('New Backup Codes Saved', 'success');
    } else mfaShowSuccess();
  });
  el('bkLowMake')?.addEventListener('click', () => _mfaShowView('mfaViewRegen'));
  el('bkLowLater')?.addEventListener('click', () => closeMfaModal());
  el('bkRegenBtn')?.addEventListener('click', _bkRegen);
  el('bkRegenCancel')?.addEventListener('click', () => {
    if (_mfaManageFactor) mfaShowManage();
    else closeMfaModal();
  });
  el('mfaMakeCodes')?.addEventListener('click', () => _mfaShowView('mfaViewRegen'));
  setTimeout(_bkAfterBackupSignIn, 1500);
}
let _mfaSecretResetTimer = null;
function _copyMfaSecret() {
  navigator.clipboard?.writeText(el('mfaSecret').textContent || '');
  el('mfaSecretCopyIcon').style.display = 'none';
  el('mfaSecretCheckIcon').style.display = '';
  if (_mfaSecretResetTimer) clearTimeout(_mfaSecretResetTimer);
  _mfaSecretResetTimer = setTimeout(() => {
    el('mfaSecretCopyIcon').style.display = '';
    el('mfaSecretCheckIcon').style.display = 'none';
  }, 1600);
}

function openMfaManage(factor) {
  _mfaManageFactor = factor;
  _mfaOpenPage();
  _mfaShowView('mfaViewManage');
  el('mfaLeft').textContent = '';
  _bkLeft().then(n => {
    if (n != null && el('mfaLeft')) el('mfaLeft').innerHTML = `<b>${_bkLeftText(n)}</b> · each one signs you in once.`;
  });
}
function mfaShowManage() {
  _mfaShowView('mfaViewManage');
}
function mfaShowDisable() {
  _mfaShowView('mfaViewDisable');
}
async function mfaConfirmDisable() {
  const btn = el('mfaDisableBtn');
  _btnBusy(btn, 'Disabling');
  try {
    const fid = _mfaManageFactor?.id;
    if (fid) {
      const { error } = await window._sbClient.auth.mfa.unenroll({ factorId: fid });
      if (error) throw error;
    }
    const {
      data: { user }
    } = await window._sbClient.auth.getUser();
    if (user) await window._sbClient.from('mfa_backup_codes').delete().eq('user_id', user.id);
    try {
      sessionStorage.removeItem('wh_mfa_ok');
    } catch (_) {}
    closeMfaModal();
    showToast('Two-Factor Disabled', 'success', 'Authenticator app removed from your account.');
    hydrateSignInMethods();
  } catch (e) {
    _btnIdle(btn, 'Disable');
    showToast('Could not disable', 'error', e.message || 'Please try again.');
  }
}

// ── Update Password ──────────────────────────────────────────────────────
function openUpwdModal() {
  // Populate email from current session
  window._sbClient.auth.getUser().then(({ data }) => {
    const email = data?.user?.email || '—';
    el('upwdUserEmail').textContent = email;
  });
  el('upwdViewSend').style.display = '';
  el('upwdViewSent').style.display = 'none';
  const btn = el('upwdSendLinkBtn');
  if (btn) {
    btn.disabled = false;
    btn.textContent = 'Send Reset Link';
    btn.style.opacity = '';
  }
  el('upwdOverlay').classList.add('open');
}
// "5pm for Windows" promo card under About Developer: only in a browser on a
// Windows computer with a mouse or trackpad (not the desktop app, phones,
// tablets or Macs). Added after the shell has arranged Settings, so it
// lands in the About tab right below the developer card.
// Windows can switch alerts off for an app, or hold them all with Do Not
// Disturb, and neither shows up to the page. So Windows users get a tip.
document.addEventListener('DOMContentLoaded', () => {
  const tip = el('notifWinTip');
  if (!tip || !(window.__TAURI__ || /Windows NT/.test(navigator.userAgent))) return;
  tip.textContent =
    'Not seeing alerts? In Windows Settings › System › Notifications, make sure ' +
    (window.__TAURI__ ? '5pm' : 'your browser') +
    ' is on and Do Not Disturb is off.';
  tip.style.display = '';
});

document.addEventListener('DOMContentLoaded', () => {
  const dev = el('devAboutCard');
  if (!dev || window.__TAURI__ || !/Windows NT/.test(navigator.userAgent) || !matchMedia('(pointer: fine)').matches)
    return;
  const card = document.createElement('div');
  card.className = 'win-promo';
  card.innerHTML = `
        <div class="win-promo-icon" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M3 5.5 10.5 4.5v7H3zM11.5 4.4 21 3v8.5h-9.5zM3 12.5h7.5v7L3 18.5zM11.5 12.5H21V21l-9.5-1.4z"/></svg>
        </div>
        <div class="win-promo-text">
          <div class="form-label" style="font-size:13px;font-weight:600;color:var(--foreground);line-height:1.2">5pm for Windows</div>
          <div class="form-sub" style="margin-top:1px">Get the most out of 5pm with the app for Windows.</div>
        </div>
        <button class="btn btn-primary win-promo-cta" data-on-click="hcc56d74386">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/></svg>
          Download
        </button>`;
  // Last row of the About tiles, under Report a Bug.
  el('aboutTiles').querySelector('.settings-group').appendChild(card);
});
async function downloadForWindows(btn) {
  const page = 'https://github.com/rosshanmohapatra/5pm-workhour-tracker/releases/latest';
  btn.disabled = true;
  let url = page;
  try {
    const r = await fetch('https://api.github.com/repos/rosshanmohapatra/5pm-workhour-tracker/releases/latest');
    const asset = r.ok && ((await r.json()).assets || []).find(a => /^5pm-Standalone-.*\.exe$/.test(a.name));
    if (asset) url = asset.browser_download_url;
  } catch (_) {
    /* offline or rate-limited: the releases page still works */
  }
  btn.disabled = false;
  if (url === page) window.open(page, '_blank', 'noopener');
  else window.location.href = url; // starts the download, stays on 5pm
  showToast(
    'Downloading 5pm for Windows',
    'success',
    'Windows may ask you to confirm the first install. Choose More info, then Run anyway.'
  );
}

// The policy lives on the website; the desktop app opens it in the browser.
// The desktop app opens it in the browser, which has its own Back. On the
// web it's a Settings page with the usual back button: a new tab from an
// installed phone app opened full screen with no way back. privacy.html
// stays the one copy of the text; this page shows its <main>.
function openPrivacyPolicy() {
  const url = 'https://whtracker.vercel.app/privacy.html';
  if (window.__TAURI__) {
    window.__TAURI__.core.invoke('open_external', { url }).catch(() => {});
    return;
  }
  const page = _setPage('pagePrivacy', 'Privacy Policy', '', pg => {
    pg.insertAdjacentHTML(
      'beforeend',
      '<div class="settings-section privacy-body" id="privacyBody"><div class="form-sub">Loading…</div></div>'
    );
  });
  if (!page) {
    window.open(url, '_blank', 'noopener');
    return;
  }
  const body = el('privacyBody');
  if (body.dataset.loaded) return;
  fetch('/privacy.html')
    .then(r => {
      if (!r.ok) throw new Error(r.status);
      return r.text();
    })
    .then(html => {
      const main = new DOMParser().parseFromString(html, 'text/html').querySelector('main');
      if (!main) throw new Error('no content');
      const updated = main.querySelector('.updated')?.textContent || '';
      main.querySelector('header')?.remove();
      body.replaceChildren(...main.childNodes);
      body.dataset.loaded = '1';
      _setPageHead(page, 'Privacy Policy', updated);
    })
    .catch(() => {
      body.innerHTML =
        '<div class="form-sub">Couldn’t load the policy. <a href="' +
        url +
        '" target="_blank" rel="noopener">Open it in a new tab</a>.</div>';
    });
}

// ── Contribute (#57, approved 2026-11-15) ──────────────────────────────
// Two views in one dialog: pick an amount (presets + a money input), then pay
// (a UPI QR for that amount, Copy UPI ID, and on phones Pay with UPI → app picker).
// Payments are critical: the link format is fixed and covered by tests.
const _UPI_ID = 'roshan.394@superyes',
  _UPI_NAME = 'Roshan Mohapatra';
const _CT_MIN = 10,
  _CT_MAX = 100000,
  _CT_PRESETS = [199, 499, 999];
let _ctAmt = 499,
  _ctView = 'pick';
// NPCI style: pa stays plain (the @ is not encoded), the amount has 2 decimals, INR.
function _upiQuery(amt) {
  return `pa=${_UPI_ID}&pn=${encodeURIComponent(_UPI_NAME)}&am=${(+amt).toFixed(2)}&cu=INR`;
}
function upiLink(amt) {
  return `upi://pay?${_upiQuery(amt)}`;
}
// A chosen app, skipping the device's default UPI handler. Android: an intent
// naming the package. iPhone: the app's own scheme. Other = the plain link.
const _UPI_APPS = {
  gpay: ['com.google.android.apps.nbu.paisa.user', 'gpay://upi/pay'],
  phonepe: ['com.phonepe.app', 'phonepe://pay'],
  paytm: ['net.one97.paytm', 'paytmmp://pay']
};
function _upiAppLink(amt, app, platform) {
  const q = _upiQuery(amt),
    a = _UPI_APPS[app];
  if (!a) return `upi://pay?${q}`;
  return platform === 'android' ? `intent://pay?${q}#Intent;scheme=upi;package=${a[0]};end` : `${a[1]}?${q}`;
}
const _ctFmt = n => new Intl.NumberFormat('en-IN').format(n);
const _ctOk = n => n >= _CT_MIN && n <= _CT_MAX;
function _ctRender() {
  const pick = _ctView === 'pick';
  el('ctPick').hidden = !pick;
  el('ctPay').hidden = pick;
  el('ctBack').hidden = pick;
  el('ctFootPick').hidden = !pick;
  el('ctFootPay').hidden = pick;
  const inp = el('ctAmount');
  if (document.activeElement !== inp) inp.value = _ctAmt ? _ctFmt(_ctAmt) : '';
  el('ctPresets')
    .querySelectorAll('[data-amt]')
    .forEach(b =>
      b.setAttribute(
        'aria-pressed',
        String(b.dataset.amt === 'custom' ? !_CT_PRESETS.includes(_ctAmt) : +b.dataset.amt === _ctAmt)
      )
    );
  const bad = !_ctOk(_ctAmt);
  el('ctHint').textContent = !_ctAmt
    ? ''
    : _ctAmt < _CT_MIN
      ? `The smallest amount is ₹${_CT_MIN}.`
      : _ctAmt > _CT_MAX
        ? `The largest amount is ₹${_ctFmt(_CT_MAX)}.`
        : '';
  el('ctDonate').disabled = bad;
  el('ctPayAmt').textContent = `₹${_ctFmt(_ctAmt)}`;
}
function _ctQr() {
  const wrap = el('ctQr');
  if (!wrap) return;
  wrap.querySelector('.ct-qr-code')?.remove();
  const box = document.createElement('div');
  box.className = 'ct-qr-code';
  wrap.prepend(box);
  _loadLib('qrcode')
    .then(() => {
      // High error correction so the 5pm icon in the middle never breaks the scan.
      new QRCode(box, {
        text: upiLink(_ctAmt),
        width: 512,
        height: 512,
        colorDark: '#0c0e13',
        colorLight: '#ffffff',
        correctLevel: QRCode.CorrectLevel.H
      });
    })
    .catch(() => {
      box.innerHTML = '<p class="ct-qr-err">Couldn’t load the QR code. Copy the UPI ID instead.</p>';
    });
}
function openSupportModal() {
  _ctView = 'pick';
  _ctAmt = 499;
  _ctRender();
  el('supportOverlay').classList.add('open');
}
function closeSupportModal() {
  el('supportOverlay').classList.remove('open');
  _ctCloseApps();
}
let _upiResetTimer = null;
function _copyUpi() {
  navigator.clipboard?.writeText(_UPI_ID);
  const b = el('upiCopyBtn');
  b.classList.add('done');
  if (_upiResetTimer) clearTimeout(_upiResetTimer);
  _upiResetTimer = setTimeout(() => b.classList.remove('done'), 1600);
}
function _ctCloseApps() {
  el('ctApps')?.setAttribute('hidden', '');
  el('ctPayUpi')?.setAttribute('aria-expanded', 'false');
}
function _ctInit() {
  const ov = el('supportOverlay');
  if (!ov) return;
  const plat = /Android/i.test(navigator.userAgent)
    ? 'android'
    : /iPhone|iPad|iPod/i.test(navigator.userAgent)
      ? 'ios'
      : '';
  el('ctPayUpi').hidden = !plat; // phones only; on a computer the QR is the way
  el('ctPresets').addEventListener('click', e => {
    const b = e.target.closest('[data-amt]');
    if (!b) return;
    if (b.dataset.amt === 'custom') {
      _ctAmt = 0;
      _ctRender();
      el('ctAmount').value = '';
      el('ctAmount').focus();
      return;
    }
    _ctAmt = +b.dataset.amt;
    _ctRender();
  });
  el('ctAmount').addEventListener('input', e => {
    const digits = e.target.value.replace(/[^\d]/g, '').slice(0, 7);
    _ctAmt = digits ? +digits : 0;
    e.target.value = digits ? _ctFmt(_ctAmt) : '';
    _ctRender();
  });
  el('ctAmount').addEventListener('keydown', e => {
    if (e.key === 'Enter' && _ctOk(_ctAmt)) el('ctDonate').click();
  });
  el('ctDonate').addEventListener('click', () => {
    if (!_ctOk(_ctAmt)) return;
    _ctView = 'pay';
    _ctRender();
    _ctQr();
  });
  el('ctBack').addEventListener('click', () => {
    _ctView = 'pick';
    _ctCloseApps();
    _ctRender();
  });
  el('ctPayUpi').addEventListener('click', e => {
    e.stopPropagation();
    const m = el('ctApps'),
      open = m.hasAttribute('hidden');
    if (open) {
      m.querySelectorAll('[data-app]').forEach(a => {
        a.href = _upiAppLink(_ctAmt, a.dataset.app, plat);
      });
      m.removeAttribute('hidden');
    } else m.setAttribute('hidden', '');
    el('ctPayUpi').setAttribute('aria-expanded', String(open));
  });
  ov.addEventListener('click', e => {
    if (!e.target.closest('#ctApps, #ctPayUpi')) _ctCloseApps();
  });
}

function closeUpwdModal() {
  el('upwdOverlay').classList.remove('open');
}
// Real Supabase password-reset flow
async function upwdSendResetLink() {
  const btn = el('upwdSendLinkBtn');
  btn.disabled = true;
  btn.textContent = 'Sending…';
  btn.style.opacity = '.7';
  try {
    const { data: userData } = await window._sbClient.auth.getUser();
    const email = userData?.user?.email;
    if (!email) throw new Error('Could not determine account email.');
    const { error } = await resetClient().auth.resetPasswordForEmail(email, { redirectTo: RESET_TO });
    if (error) throw error;
    el('upwdSentEmail').textContent = email;
    el('upwdViewSend').style.display = 'none';
    el('upwdViewSent').style.display = '';
  } catch (e) {
    btn.disabled = false;
    btn.textContent = 'Send Reset Link';
    btn.style.opacity = '';
    showToast("Couldn't Send Reset Link", 'error', e.message || 'Please try again.');
  }
}
// ══════════════════════════════════════════════════════
// MANAGE DEVICES
// ══════════════════════════════════════════════════════
//
// Stored in the existing user_kv table under key='devices' as one JSONB
// map { deviceId: { n, p, r, s } }. No new table, so no migration: user_kv
// already carries own-rows-only RLS, the right grants, Realtime and
// REPLICA IDENTITY FULL.
//
// Each device carries two identities on purpose:
//   n (name)     — user-facing, renameable, seeded from DEVICE_NAMES
//   p (platform) — "Chrome on Windows", never editable, so a renamed
//                  device stays recognisable
//   r (revoked)  — ISO timestamp, or null while active
//   s (seen)     — last launch/resume
//
// Revoking another device sets r; that device signs itself out over
// Realtime, or on its next launch if it was offline. The client SDK has no
// API to kill one specific remote session, so a closed device stays
// technically signed in until it next opens. "Log out others" is the
// exception — auth.signOut({ scope: 'others' }) revokes those refresh
// tokens server-side, immediately.

const DEVICE_NAMES = [
  'Orange Cat',
  'Little Peanut',
  'Lemon Squeezy',
  'Cozy Couch',
  'Work Bunny',
  'Nerdy Glasses',
  'Sleepy Owl',
  'Water Baby',
  'Coffee Bean',
  'Desk Potato',
  'Sleepy Bunny',
  'Tiny Intern',
  'Busy Baddie'
];

const DEV_KV_KEY = 'devices';
const DEV_ID_KEY = 'wh_device_id'; // survives logout — identifies the browser, not the account
const IOS_SEEN_KEY = 'wh_ios_install_seen'; // likewise: a choice about this browser, not the account
const DEV_SINCE_KEY = 'wh_dev_since'; // when this browser last signed in

function _deviceId() {
  let id = null;
  try {
    id = localStorage.getItem(DEV_ID_KEY);
  } catch {}
  if (!id) {
    id = window.crypto?.randomUUID?.() || 'd' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    try {
      localStorage.setItem(DEV_ID_KEY, id);
    } catch {}
  }
  return id;
}

// Form factor, stored per device so other devices render the right icon.
// iPadOS reports itself as Macintosh, hence the touch-point check.
function _deviceKind(ua) {
  ua = ua || '';
  if (/iPad/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))) return 'tablet';
  if (/Macintosh/.test(ua) && (navigator.maxTouchPoints || 0) > 1) return 'tablet';
  if (/iPhone|iPod|Android|Mobile/.test(ua)) return 'mobile';
  return 'desktop';
}

function _devAgo(iso) {
  if (!iso) return '';
  const secs = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (!isFinite(secs) || secs < 0) return '';
  const unit = (n, word) => n + ' ' + word + (n === 1 ? '' : 's') + ' ago';
  if (secs < 60) return 'just now';
  if (secs < 3600) return unit(Math.floor(secs / 60), 'min');
  if (secs < 86400) return unit(Math.floor(secs / 3600), 'hr');
  return unit(Math.floor(secs / 86400), 'day');
}

// Supabase puts a session_id claim in every access token. It identifies the
// login, not the browser, so it changes on each fresh sign-in and is what
// public.revoke_session() needs in order to end one specific session.
async function _sessionId() {
  try {
    const {
      data: { session }
    } = await window._sbClient.auth.getSession();
    const jwt = session?.access_token;
    if (!jwt) return null;
    const body = jwt.split('.')[1];
    if (!body) return null;
    const claims = JSON.parse(atob(body.replace(/-/g, '+').replace(/_/g, '/')));
    return claims.session_id || null;
  } catch {
    return null;
  }
}

function _devicePlatform() {
  const ua = navigator.userAgent || '';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : 'Browser';
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /iPhone|iPad|iPod/.test(ua)
      ? 'iOS'
      : /Android/.test(ua)
        ? 'Android'
        : /Mac OS X|Macintosh/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : 'Unknown OS';
  return browser + ' on ' + os;
}

// Prefer a name this account isn't already using.
function _pickDeviceName(taken) {
  const free = DEVICE_NAMES.filter(n => !taken.has(n));
  const pool = free.length ? free : DEVICE_NAMES;
  return pool[Math.floor(Math.random() * pool.length)];
}

const Devices = {
  async _read() {
    const uid = await SbSync._uid();
    if (!uid) return { uid: null, map: {} };
    const { data, error } = await window._sbClient
      .from('user_kv')
      .select('value')
      .eq('user_id', uid)
      .eq('key', DEV_KV_KEY)
      .maybeSingle();
    if (error) throw error;
    return { uid, map: data?.value?.d || {} };
  },

  // ponytail: read-modify-write of a single JSONB blob, so two devices
  // writing at the same instant is last-write-wins. Fine for a handful of
  // devices doing occasional heartbeats; give each device its own row if
  // that stops being true.
  async _write(uid, map) {
    if (DEV_SAMPLE) return; // Sample Data: the device list isn't touched either
    const { error } = await window._sbClient.from('user_kv').upsert(
      {
        user_id: uid,
        key: DEV_KV_KEY,
        value: { d: map, src: SbSync._clientId },
        updated_at: new Date().toISOString()
      },
      { onConflict: 'user_id,key' }
    );
    if (error) throw error;
  },

  // Fresh read immediately before the write narrows the clobber window.
  async _mutate(fn) {
    const { uid, map } = await this._read();
    if (!uid) throw new Error('Not signed in.');
    fn(map);
    await this._write(uid, map);
    return map;
  },

  // #73: the device running today's session checks in (run = today, s = now);
  // run is removed when nothing runs here any more.
  async beat(run) {
    if (DEV_SAMPLE) return;
    await this._mutate(map => {
      const me = map[_deviceId()];
      if (!me) return;
      me.s = new Date().toISOString();
      if (run) me.run = run;
      else delete me.run;
      // The Windows app stays alive in the tray, so its silence means the PC went off.
      // Phones and browser tabs pause when locked or closed: they never "go quiet" (#76).
      if (window.__TAURI__) me.a = 1;
      else delete me.a;
    });
  },

  // Record this device, and decide whether it has been kicked.
  async register() {
    try {
      const { uid, map } = await this._read();
      if (!uid) return;
      const id = _deviceId();
      const mine = map[id];
      const since = Number(localStorage.getItem(DEV_SINCE_KEY) || 0);

      // Revoked after this session began → this device has been pulled.
      if (since && mine?.r && Date.parse(mine.r) > since) {
        _kickThisDevice();
        return;
      }

      // No local session stamp means a fresh sign-in on this browser: adopt
      // now as the start, which also clears any stale revocation below.
      if (!since) localStorage.setItem(DEV_SINCE_KEY, String(Date.now()));

      map[id] = {
        n: mine?.n || _pickDeviceName(new Set(Object.values(map).map(d => d.n))),
        p: _devicePlatform(),
        k: _deviceKind(navigator.userAgent),
        // Refreshed on every launch: a new sign-in on this browser mints a
        // new session, and a stale id would revoke nothing.
        sid: (await _sessionId()) || mine?.sid || null,
        r: null,
        s: new Date().toISOString(),
        // Keep what the check-ins say (#73, #76): a relaunch mid-session (the Windows app
        // at sign-in) used to drop them, and other devices lost the status until the next beat.
        ...(mine?.run ? { run: mine.run } : {}),
        ...(window.__TAURI__ ? { a: 1 } : {})
      };
      await this._write(uid, map);
    } catch (e) {
      console.warn('[Devices] register failed:', e);
    }
  },

  async list() {
    const { map } = await this._read();
    return Object.entries(map)
      .map(([device_id, d]) => ({ device_id, name: d.n, platform: d.p, kind: d.k, revoked_at: d.r, last_seen_at: d.s }))
      .sort((a, b) => String(b.last_seen_at || '').localeCompare(String(a.last_seen_at || '')));
  },

  // Clamp here, not just in the input: user_kv has no CHECK constraint, so
  // this method is the only thing standing between any caller and a stored
  // name that breaks the row layout.
  rename(deviceId, name) {
    const n = String(name ?? '')
      .trim()
      .slice(0, 40);
    if (!n) throw new Error('Device name cannot be empty.');
    return this._mutate(m => {
      if (m[deviceId]) m[deviceId].n = n;
    });
  },

  // Two halves, and both are needed.
  //   1. public.revoke_session() deletes that device's row from
  //      auth.sessions, which kills its refresh token for real.
  //   2. The revoked flag, because deleting a session cannot reach into
  //      that device's localStorage to clear the cached hours.
  // Devices registered before session ids were recorded have no sid, and
  // fall back to half 2 alone, exactly as before.
  async revoke(deviceId) {
    const { uid, map } = await this._read();
    if (!uid) throw new Error('Not signed in.');
    const sid = map[deviceId]?.sid;
    if (sid) {
      const { error } = await window._sbClient.rpc('revoke_session', { target_session: sid });
      // PGRST202 means the function is not in the schema yet. Degrade to the
      // cooperative flag rather than failing the whole action, so this works
      // both before and after the migration is applied.
      if (error && error.code !== 'PGRST202' && !/not find the function|does not exist/i.test(error.message || '')) {
        throw error;
      }
      if (error) console.warn('[Devices] revoke_session unavailable, using flag only:', error.message);
    }
    map[deviceId] = { ...(map[deviceId] || {}), r: new Date().toISOString() };
    await this._write(uid, map);
  },

  // True server-side revocation. The map update is so those devices also
  // wipe their local cache when they next open.
  async revokeOthers() {
    const { error } = await window._sbClient.auth.signOut({ scope: 'others' });
    if (error) throw error;
    const me = _deviceId(),
      now = new Date().toISOString();
    await this._mutate(m => {
      Object.keys(m).forEach(k => {
        if (k !== me) m[k].r = now;
      });
    });
  },

  // Explicit logout on this device: hide it from the list without losing
  // the user's rename. register() clears this on the next sign-in.
  async markSignedOut() {
    try {
      const me = _deviceId();
      await this._mutate(m => {
        if (m[me]) m[me].r = new Date().toISOString();
      });
    } catch (_) {
      /* best-effort — never block sign-out */
    }
  }
};

// Local sign-out forced by a revoke. Mirrors confirmLogout's wipe so no
// cached work data is left on a device the user has cut off.
let _kicking = false,
  _selfLogout = false;
// Set by Log Out (not a wh_ key, so the sign-out wipe keeps it for the other tabs).
const SELF_LOGOUT_KEY = '5pm_self_logout';
function _selfLogoutRecent(now = Date.now()) {
  let t = 0;
  try {
    t = Number(localStorage.getItem(SELF_LOGOUT_KEY) || 0);
  } catch (_) {}
  return t > 0 && now - t < 60000;
}
function _kickThisDevice() {
  // Our own Log Out marks this device signed out in the devices map; that
  // change comes straight back here and must not read as "signed out from
  // another device" (user bug, 2026-11-19).
  if (_kicking || _selfLogout) return;
  _kicking = true;
  if (ticker) {
    clearInterval(ticker);
    ticker = null;
  }
  const t = el('signingOutTitle');
  if (t) t.textContent = 'Signed Out';
  el('signingOutOverlay')?.classList.add('open');
  const delay = new Promise(r => setTimeout(r, 1200));
  // Same rule as confirmLogout: flush while the session still works, then
  // sign out, then wipe.
  const work = _flushSync({ silent: true })
    .catch(() => {})
    .then(_sbSignOut);
  Promise.all([work, delay]).finally(() => {
    localStorage.removeItem('wh_auth');
    Object.keys(localStorage)
      .filter(k => k.startsWith('wh_') && k !== 'wh_theme' && k !== DEV_ID_KEY && k !== IOS_SEEN_KEY && k !== RATE_KEY)
      .forEach(k => localStorage.removeItem(k));
    window.location.href = _selfLogoutRecent() ? 'login.html' : 'login.html?reason=elsewhere';
  });
}

const _DEV_ICONS = {
  // monitor
  desktop: '<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
  // tablet — wider body than the phone, same proportions otherwise
  tablet: '<rect x="5" y="2" width="14" height="20" rx="2"/><path d="M12 18h.01"/>',
  // phone
  mobile: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>'
};
// kind is stored per device; entries written before that existed fall back
// to a guess from the platform string.
const _devIcon = (kind, platform) => {
  const k = _DEV_ICONS[kind] ? kind : /iOS|Android/.test(platform || '') ? 'mobile' : 'desktop';
  return (
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
    _DEV_ICONS[k] +
    '</svg>'
  );
};

async function renderDevices() {
  const list = el('devList');
  if (!list) return;
  const othersWrap = el('devOthersWrap');
  const page = el('pageDevices');
  // The last list stays up while the fresh one loads, then swaps in whole.
  if (!list.children.length) list.innerHTML = '<div class="sl-msg">Loading…</div>';
  try {
    // Revoked entries stay in the map (so a rename survives) but are hidden —
    // they come back when that device signs in again.
    const rows = (await Devices.list()).filter(r => !r.revoked_at);
    const me = _deviceId();
    if (!rows.length) {
      list.innerHTML = '<div class="sl-msg">No devices yet.</div>';
      if (othersWrap) othersWrap.style.display = 'none';
      return;
    }
    rows.sort((a, b) => (b.device_id === me) - (a.device_id === me)); // current device first
    const mine = rows.filter(r => r.device_id === me),
      others = rows.filter(r => r.device_id !== me);
    if (page) _setPageHead(page, 'Saved Logins', _devCountLine(rows.length));
    const frag = [];
    if (mine.length) frag.push(_slLabel('This device'), _devBuildRow(mine[0], true));
    if (others.length) {
      frag.push(_slLabel(`Other devices · ${others.length}`));
      const grid = document.createElement('div');
      grid.className = 'sl-grid';
      grid.append(...others.map(r => _devBuildRow(r, false)));
      frag.push(grid);
    }
    list.replaceChildren(...frag);
    if (othersWrap) {
      othersWrap.style.display = others.length ? '' : 'none';
      if (others.length) _slHoldInit(el('devRevokeOthersBtn'), _devHoldLabel(others.length), devRevokeOthers);
    }
  } catch (e) {
    list.innerHTML = '<div class="sl-msg">Couldn\'t load devices.</div>';
    if (othersWrap) othersWrap.style.display = 'none';
  }
}
// "You're signed in on 7 devices." / "… on 1 device."
function _devCountLine(n) {
  return `You're signed in on ${n} device${n === 1 ? '' : 's'}.`;
}
function _devHoldLabel(n) {
  return n === 1 ? 'Hold to Log Out 1 Device' : `Hold to Log Out ${n} Devices`;
}
// "5 hrs ago" → "5h ago", "12 mins ago" → "12m ago", "3 days ago" → "3d ago".
function _devAgoShort(iso) {
  const t = _devAgo(iso);
  return t.replace(/^(\d+) (min|hr|day)s? ago$/, (_, n, u) => n + { min: 'm', hr: 'h', day: 'd' }[u] + ' ago');
}
function _slLabel(text) {
  const d = document.createElement('div');
  d.className = 'sl-label';
  d.textContent = text;
  return d;
}

// This device = a larger hero card; other devices = G1 tall cards in a
// 2-column grid (approved 2026-11-14). On a card, the time sits top-right
// and turns into Log Out on hover; on touch, Log Out is always there.
function _devBuildRow(row, isCurrent) {
  const card = document.createElement('div');
  card.className = isCurrent ? 'sl-hero' : 'sl-card';
  const icon = document.createElement('div');
  icon.className = 'sl-icon';
  icon.innerHTML = _devIcon(row.kind, row.platform);
  const info = document.createElement('div');
  info.className = 'sl-info';

  // The name stays editable in place.
  const nameInput = document.createElement('input');
  nameInput.className = 'dev-name sl-name';
  nameInput.type = 'text';
  nameInput.value = row.name || 'Device';
  nameInput.maxLength = 40;
  nameInput.spellcheck = false;
  nameInput.setAttribute('aria-label', 'Device name');
  nameInput.setAttribute('autocomplete', 'off');
  nameInput.setAttribute('data-lpignore', 'true');
  nameInput.setAttribute('data-1p-ignore', 'true');
  let last = nameInput.value;
  const save = async () => {
    const v = nameInput.value.trim().slice(0, 40);
    if (!v) {
      nameInput.value = last;
      return;
    }
    if (v === last) {
      nameInput.value = v;
      return;
    }
    nameInput.value = v;
    try {
      await Devices.rename(row.device_id, v);
      last = v;
      showToast('Device Renamed', 'success');
    } catch (e) {
      nameInput.value = last;
      showToast("Couldn't Rename Device", 'error', e.message || 'Please try again.');
    }
  };
  nameInput.addEventListener('blur', save);
  nameInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      nameInput.blur();
    }
    if (e.key === 'Escape') {
      nameInput.value = last;
      nameInput.blur();
    }
  });

  const sub = document.createElement('div');
  sub.className = 'sl-sub';
  sub.textContent = (row.platform || 'Unknown device') + (isCurrent ? ' · This device' : '');
  info.append(nameInput, sub);

  if (isCurrent) {
    const live = document.createElement('span');
    live.className = 'sl-live';
    live.innerHTML = '<i aria-hidden="true"></i>Active now';
    card.append(icon, info, live);
    return card;
  }
  const ago = _devAgoShort(row.last_seen_at);
  if (ago) {
    const t = document.createElement('span');
    t.className = 'sl-ago-t';
    t.textContent = ' · ' + ago;
    sub.appendChild(t);
  }
  const top = document.createElement('div');
  top.className = 'sl-top';
  const corner = document.createElement('div');
  corner.className = 'sl-corner';
  const time = document.createElement('span');
  time.className = 'sl-time';
  time.textContent = ago;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn-danger-2 sm sl-out';
  btn.textContent = 'Log Out';
  btn.setAttribute('aria-label', 'Log out ' + (row.name || 'device'));
  btn.addEventListener('click', () => devRevoke(row.device_id, row.name, btn));
  corner.append(time, btn);
  top.append(icon, corner);
  card.append(top, info);
  return card;
}

// Hold to confirm (adapted from uiarc hold-to-confirm, danger tone): the
// fill tracks a 1.2 s hold on a linear timeline; letting go early rewinds
// it; finishing runs the action. Space / Enter can be held too.
function _slHoldInit(btn, label, onConfirm, ms = 1200) {
  if (!btn) return;
  btn.dataset.label = label;
  btn.setAttribute('aria-label', label);
  const face = t => `<span class="sl-face">${t}</span>`;
  btn.innerHTML = face(label) + `<span class="sl-fill" aria-hidden="true">${face(label)}</span>`;
  btn.style.setProperty('--p', '0');
  if (btn._hold) return; // listeners once; the label refreshes above
  let t0 = 0,
    raf = 0,
    holding = false,
    done = false;
  const fill = () => btn.querySelector('.sl-fill');
  const step = now => {
    const p = Math.min(1, (now - t0) / ms);
    btn.style.setProperty('--p', p.toFixed(4));
    if (p < 1) {
      raf = requestAnimationFrame(step);
      return;
    }
    holding = false;
    done = true;
    btn.classList.remove('holding');
    btn._holdDone();
  };
  const start = () => {
    if (holding || done || btn.disabled) return;
    holding = true;
    t0 = performance.now();
    btn.classList.add('holding');
    fill().style.transition = 'none';
    raf = requestAnimationFrame(step);
  };
  const stop = () => {
    if (!holding) return;
    holding = false;
    cancelAnimationFrame(raf);
    btn.classList.remove('holding');
    fill().style.transition = ''; // rewinds on the CSS transition
    btn.style.setProperty('--p', '0');
  };
  btn._holdDone = async () => {
    try {
      await onConfirm();
    } finally {
      done = false;
      fill().style.transition = '';
      btn.style.setProperty('--p', '0');
    }
  };
  btn._hold = true;
  btn.addEventListener('pointerdown', e => {
    if (e.button === 0) {
      try {
        btn.setPointerCapture(e.pointerId);
      } catch (_) {}
      start();
    }
  });
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(ev => btn.addEventListener(ev, stop));
  btn.addEventListener('keydown', e => {
    if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
      e.preventDefault();
      start();
    }
  });
  btn.addEventListener('keyup', e => {
    if (e.key === ' ' || e.key === 'Enter') stop();
  });
  btn.addEventListener('blur', stop);
  btn.addEventListener('contextmenu', e => e.preventDefault());
}

async function devRevoke(deviceId, name, btn) {
  _btnBusy(btn, 'Logging Out');
  try {
    await Devices.revoke(deviceId);
    showToast('Device Logged Out', 'success', (name || 'That device') + ' will sign out and clear its local data.');
    renderDevices();
  } catch (e) {
    _btnIdle(btn, 'Log Out');
    showToast("Couldn't Log Out Device", 'error', e.message || 'Please try again.');
  }
}

async function devRevokeOthers() {
  const btn = el('devRevokeOthersBtn');
  _btnBusy(btn, 'Logging Out');
  try {
    await Devices.revokeOthers();
    showToast('Other Devices Logged Out', 'success', 'Every session except this one has ended.');
    renderDevices();
  } catch (e) {
    showToast("Couldn't Log Out Others", 'error', e.message || 'Please try again.');
  } finally {
    _btnIdle(btn, '');
    _slHoldInit(btn, btn.dataset.label || 'Hold to Log Out Other Devices', devRevokeOthers);
  }
}

// The devices map changing elsewhere: sign out immediately if this device
// was revoked, otherwise just keep the Settings list honest. Absence is not
// treated as a revoke — a device simply may not have registered yet.
function _onRemoteDevices(row) {
  const mine = row?.value?.d?.[_deviceId()];
  const since = Number(localStorage.getItem(DEV_SINCE_KEY) || 0);
  if (since && mine?.r && Date.parse(mine.r) > since) {
    _kickThisDevice();
    return;
  }
  if (el('devList')?.offsetParent) renderDevices(); // Saved Logins is on screen
}

// ── Supabase sign-out (window._sbClient is always ready — init'd in <head>) ──
async function _sbSignOut() {
  try {
    await window._sbClient.auth.signOut();
  } catch (_) {
    /* best-effort */
  }
}

// ── Danger Zone ─────────────────────────────────────────────────────────
function openLogoutModal() {
  el('logoutOverlay').classList.add('open');
}
function confirmLogout() {
  _selfLogout = true;
  // Other tabs of this browser hear the same change: tell them it was us.
  try {
    localStorage.setItem(SELF_LOGOUT_KEY, String(Date.now()));
  } catch (_) {}
  el('logoutOverlay').classList.remove('open');
  if (ticker) {
    clearInterval(ticker);
    ticker = null;
  }
  el('signingOutTitle').textContent = 'Logging Out';
  el('signingOutOverlay').classList.add('open');
  // Run sign-out and the 2 s animation delay in parallel; navigate when both finish
  const delay = new Promise(r => setTimeout(r, 2000));
  // Ordering matters and every step needs the session to still be valid:
  // push anything unsynced FIRST, because the wipe below clears the very
  // localStorage entries _flushSync reads from (it skips any day whose
  // Store.getDay() comes back empty), then mark this device signed out,
  // then end the session.
  const work = _flushSync({ silent: true })
    .catch(() => {}) // a failed push must not strand the user mid-logout
    .then(() => Devices.markSignedOut())
    .then(_sbSignOut);
  Promise.all([work, delay]).finally(() => {
    localStorage.removeItem('wh_auth');
    // Clear cached account data (day logs, session, config) so whoever signs
    // in next on this device — even the same person — starts from a clean
    // pull instead of silently inheriting this account's local cache.
    // wh_device_id is kept: it identifies the browser, not the account, so
    // signing back in reuses the same entry (and its rename).
    Object.keys(localStorage)
      .filter(k => k.startsWith('wh_') && k !== 'wh_theme' && k !== DEV_ID_KEY && k !== IOS_SEEN_KEY && k !== RATE_KEY)
      .forEach(k => localStorage.removeItem(k));
    window.location.href = 'login.html';
  });
}

function openDeleteModal() {
  el('delViewFeedback').style.display = '';
  el('delViewPassword').style.display = 'none';
  el('delChips')
    ?.querySelectorAll('.del-chip')
    .forEach(c => c.classList.remove('selected'));
  const txt = el('delFeedbackText');
  if (txt) {
    txt.value = '';
    txt.style.height = '';
  }
  el('deleteProfileOverlay').classList.add('open');
}
function closeDeleteModal() {
  el('deleteProfileOverlay').classList.remove('open');
}
function toggleDelChip(chip) {
  chip.classList.toggle('selected');
}
function autoExpandTa(ta) {
  ta.style.height = 'auto';
  ta.style.height = ta.scrollHeight + 'px';
}
function goToDeletePwd() {
  // Collect feedback and email it before proceeding
  const chips = [...(el('delChips')?.querySelectorAll('.del-chip.selected') || [])]
    .map(c => c.textContent.trim())
    .join(', ');
  const details = el('delFeedbackText')?.value?.trim() || '';
  // Saved to Supabase (deletion_feedback: insert-only, read in the
  // dashboard). Fire-and-forget: feedback never blocks the deletion.
  if (chips || details) {
    Promise.resolve(
      window._sbClient.from('deletion_feedback').insert({ reasons: chips || null, details: details || null })
    )
      .then(r => {
        if (r && r.error) console.warn('[delete] feedback not saved:', r.error.message);
      })
      .catch(() => {});
  }

  el('delViewFeedback').style.display = 'none';
  el('delViewPassword').style.display = '';
  const inp = el('deleteConfirmInput');
  if (inp) {
    inp.value = '';
    inp.classList.remove('unmasked');
  }
  el('delEyeOpen') && (el('delEyeOpen').style.display = '');
  el('delEyeClose') && (el('delEyeClose').style.display = 'none');
  el('delPwdContinueBtn').disabled = true;
  setTimeout(() => inp?.focus(), 50);
}
function backToDeleteFeedback() {
  el('delViewPassword').style.display = 'none';
  el('delViewFeedback').style.display = '';
}
function toggleDeletePwd() {
  const inp = el('deleteConfirmInput');
  const isUnmasked = inp.classList.toggle('unmasked');
  el('delEyeOpen').style.display = isUnmasked ? 'none' : '';
  el('delEyeClose').style.display = isUnmasked ? '' : 'none';
}
function confirmDeleteProfile() {
  closeDeleteModal();
  el('signingOutTitle').textContent = 'Deleting Account';
  el('signingOutOverlay').classList.add('open');
  const delay = new Promise(r => setTimeout(r, 2000));
  Promise.all([_sbSignOut(), delay]).finally(() => {
    localStorage.clear();
    window.location.href = 'login.html';
  });
}

// Close modals on backdrop click
el('logoutOverlay')?.addEventListener('click', ev => {
  if (ev.target === el('logoutOverlay')) el('logoutOverlay').classList.remove('open');
});
el('deleteProfileOverlay')?.addEventListener('click', ev => {
  if (ev.target === el('deleteProfileOverlay')) closeDeleteModal();
});

function obFinish() {
  localStorage.setItem(OB_DONE_KEY, '1');
  el('obOverlay').style.display = 'none';
  populateSettings();
  renderEmptyState();
  renderHistory();
  window.Tour?.afterOnboarding(); // the Product Tour, once per account (lib/pages/tour.js)
}

// ── ONBOARDING (approved 2026-11-14) ───────────────────────────────────────
// Intro → one question per screen → outro. Tapping an answer moves on; the
// back chevron returns to the last screen with its answer still checked.
// Nothing previews the answers: onboarding only collects what 5pm needs.
// Desktop: a dialog. Phones: a bottom sheet only as tall as its content, so
// answers and buttons sit where the thumb is. Saves the same settings as before.
const _OB2_Q = [
  {
    key: 'start',
    q: 'When do you usually start?',
    sub: '5pm counts your day from here.',
    other: true,
    opts: [
      [480, '8:00 AM'],
      [540, '9:00 AM'],
      [600, '10:00 AM'],
      [630, '10:30 AM']
    ]
  },
  {
    key: 'hours',
    q: 'How long is your workday?',
    sub: 'Your daily target.',
    other: true,
    opts: [
      [480, '8 hours'],
      [510, '8h 30m'],
      [540, '9 hours'],
      [600, '10 hours']
    ]
  },
  {
    key: 'days',
    q: 'Which days do you work?',
    sub: 'Your week resets every Monday.',
    opts: [
      [5, 'Monday to Friday'],
      [6, 'Monday to Saturday']
    ]
  },
  { key: 'name', q: 'What should we call you?', sub: 'Optional.', name: true }
];
let _ob2 = null;
const _ob2Time = m => {
  const d = new Date();
  d.setHours(Math.floor(m / 60) % 24, m % 60, 0, 0);
  return short(d);
};
const _ob2Label = (k, v) =>
  k === 'start'
    ? _ob2Time(v)
    : k === 'hours'
      ? durWorked(v * 60).replace(' 00m', '')
      : k === 'days'
        ? v === 5
          ? 'Mon – Fri'
          : 'Mon – Sat'
        : v;
function _ob2Svg(d) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
}
const _OB2_CHECK = '<path d="M20 6 9 17l-5-5"/>';
function openOnboarding() {
  const c = cfg();
  _ob2 = { at: -1, start: null, hours: null, days: null, name: (c.name || '').trim() || null, finished: false };
  el('obOverlay').style.display = 'flex';
  // The onboarding markup comes after this script in index.html, so its
  // buttons are wired here, when it opens, not at load.
  el('ob2Pri').onclick = _ob2PriClick;
  el('ob2Sec').onclick = _ob2SecClick;
  _ob2Draw(1);
}
function _ob2Go(at, dir) {
  _ob2.at = at;
  _ob2Draw(dir);
}
function _ob2Draw(dir = 1) {
  const S = _ob2,
    m = el('ob2Main'),
    pri = el('ob2Pri'),
    sec = el('ob2Sec'),
    n = _OB2_Q.length,
    q = _OB2_Q[S.at];
  const head =
    S.at < 0
      ? ''
      : `<div class="ob2-top"><button type="button" class="ob2-back" data-back aria-label="Back">${_ob2Svg('<path d="m15 18-6-6 6-6"/>')}</button>` +
        (q
          ? `<div class="ob2-dots" aria-label="Question ${S.at + 1} of ${n}">${_OB2_Q.map((_, i) => `<i class="${i === S.at ? 'on' : ''}"></i>`).join('')}</div>`
          : '') +
        '<span class="ob2-sp"></span></div>';
  let body;
  if (S.at < 0) {
    body = `<div class="ob2-hero"><img src="/apple-touch-icon.png" alt=""><h2>Welcome to 5pm</h2><p>5pm tracks your work hours and shows when your day is done. Set up your workday to get started.</p></div>`;
  } else if (!q) {
    body = `<div class="ob2-hero"><span class="ob2-ok">${_ob2Svg(_OB2_CHECK)}</span><h2 data-done></h2><p>Tap Start when you begin work. You can change any of this in Settings.</p></div>`;
  } else if (q.name) {
    body = `<div class="ob2-q"><h2>${q.q}</h2><p>${q.sub}</p></div><input class="ob2-name" maxlength="40" autocomplete="given-name" placeholder="Your first name" aria-label="Your first name">`;
  } else {
    body =
      `<div class="ob2-q"><h2>${q.q}</h2><p>${q.sub}</p></div><div class="ob2-opts" role="radiogroup" aria-label="${q.q}">` +
      q.opts
        .map(
          ([v, l]) =>
            `<button type="button" class="ob2-opt${S[q.key] === v ? ' on' : ''}" role="radio" aria-checked="${S[q.key] === v}" data-v="${v}"><span>${l}</span>${_ob2Svg(_OB2_CHECK)}</button>`
        )
        .join('') +
      (q.other
        ? `<button type="button" class="ob2-opt other${S[q.key] !== null && !q.opts.some(([v]) => v === S[q.key]) ? ' on' : ''}" data-other><span>Other…</span>${_ob2Svg(_OB2_CHECK)}</button><div data-otherbox></div>`
        : '') +
      '</div>';
  }
  m.innerHTML = head + `<div class="ob2-pane" style="--dir:${dir}">${body}</div>`;
  m.querySelector('[data-back]')?.addEventListener('click', () => _ob2Go(S.at - 1, -1));
  const done = m.querySelector('[data-done]');
  if (done) done.textContent = `You're all set${S.name ? ', ' + S.name.split(/\s+/)[0] : ''}.`;
  if (q?.name) {
    const inp = m.querySelector('input');
    inp.value = S.name || '';
    inp.oninput = () => {
      S.name = inp.value.trim() || null;
    };
    inp.onkeydown = e => {
      if (e.key === 'Enter') _ob2PriClick();
    };
    setTimeout(() => inp.focus({ preventScroll: true }), 300);
  } else if (q) {
    m.querySelectorAll('[data-v]').forEach(c => (c.onclick = () => _ob2Pick(q.key, +c.dataset.v, c)));
    m.querySelector('[data-other]')?.addEventListener('click', () => _ob2Other(q));
  }
  // One button at most: Set up my day · (none while tapping answers) · Continue + Skip · Start using 5pm.
  pri.hidden = !!q && !q.name;
  sec.hidden = !q?.name;
  pri.textContent = S.at < 0 ? 'Set up my day' : q ? 'Continue' : 'Start using 5pm';
  sec.textContent = 'Skip';
}
function _ob2Pick(key, v, chip) {
  const S = _ob2;
  S[key] = v;
  el('ob2Main')
    .querySelectorAll('.ob2-opt')
    .forEach(x => {
      const on = x === chip;
      x.classList.toggle('on', on);
      x.setAttribute('aria-checked', on);
    });
  setTimeout(() => _ob2Go(S.at + 1, 1), chip ? 280 : 0);
}
// "Other…": the one-minute wheel for a start time; a ± stepper for the day's length.
function _ob2Other(q) {
  const m = el('ob2Main'),
    box = m.querySelector('[data-otherbox]'),
    S = _ob2;
  m.querySelectorAll('.ob2-opt').forEach(x => x.classList.toggle('on', x.hasAttribute('data-other')));
  if (q.key === 'start') {
    box.innerHTML =
      '<div class="am-wheel"></div><button type="button" class="btn btn-primary ob2-b" data-ok>Use this time</button>';
    let v = S.start ?? 540;
    _miniWheel(box.querySelector('.am-wheel'), v, mm => {
      v = mm;
    });
    box.querySelector('[data-ok]').onclick = () => _ob2Pick('start', v, null);
  } else if (q.key === 'hours') {
    let v = S.hours ?? 540;
    box.innerHTML =
      '<div class="ob2-step"><button type="button" data-d="-15" aria-label="15 minutes less">−</button><b></b><button type="button" data-d="15" aria-label="15 minutes more">+</button></div><button type="button" class="btn btn-primary ob2-b" data-ok>Use this</button>';
    const out = box.querySelector('b');
    const paint = () => (out.textContent = _ob2Label('hours', v));
    paint();
    box.querySelectorAll('[data-d]').forEach(
      b =>
        (b.onclick = () => {
          v = Math.min(14 * 60, Math.max(60, v + +b.dataset.d));
          paint();
        })
    );
    box.querySelector('[data-ok]').onclick = () => _ob2Pick('hours', v, null);
  }
}
function _ob2Save() {
  const S = _ob2,
    c = cfg();
  const start = S.start ?? 540,
    hours = S.hours ?? 540,
    days = S.days ?? 5;
  const shiftStart = _ob2Time(start),
    shiftEnd = _ob2Time(start + hours);
  saveCfg({
    ...c,
    name: S.name || c.name || '',
    shiftStart,
    shiftEnd,
    shiftType: deriveShiftType(shiftStart),
    dailyH: hours / 60,
    weeklyH: (hours * days) / 60,
    workDays: days,
    weeklyOn: c.weeklyOn ?? false
  });
}
function _ob2PriClick() {
  const S = _ob2;
  if (!S) return;
  if (S.at < _OB2_Q.length) {
    _ob2Go(S.at + 1, 1);
    return;
  } // intro, or Continue on the name
  _ob2Save();
  S.finished = true;
  obFinish(); // outro: Start using 5pm
}
function _ob2SecClick() {
  const S = _ob2;
  if (!S) return;
  S.name = null;
  _ob2Go(S.at + 1, 1);
} // Skip the name

// ── INIT ───────────────────────────────────────────
(function init() {
  _migrateLegacyDismissed(); // one-time migration from legacy wh_dismissed key

  // ── Sticky navbar: toggle .stuck when sentinel scrolls out of view ──
  (function () {
    const sentinel = el('navSentinel');
    const navbar = sentinel?.nextElementSibling;
    if (sentinel && navbar && 'IntersectionObserver' in window) {
      new IntersectionObserver(([entry]) => navbar.classList.toggle('stuck', !entry.isIntersecting), {
        threshold: 0
      }).observe(sentinel);
    }
  })();

  _tpInitWheels();
  _tpSegInit();
  // The day-selector used to cancel every wheel event here so its crosshair
  // stayed the only way to move it. That also cancelled page scrolling
  // whenever the pointer sat over the row, and narrowing it to sideways
  // gestures still caught trackpad swipes with any drift. Letting the row
  // scroll sideways on a wheel is ordinary behaviour and costs nothing.
  setInterval(tickHeader, 1000);
  tickHeader();

  const tk = todayKey();
  // sessionStorage survives a reload of this tab but is empty on a fresh open
  // (new tab/window, or the browser session ending) — a reliable signal for
  // "reload" vs "open" with no arbitrary time window. Opening the site always
  // lands on Today; reloading keeps whichever day (past, present, or future)
  // was being viewed.
  selectedDayKey = tk;
  daySelectorWeekOffset = 0;
  _paintTodayHead();

  // Notification permission warning
  if ('Notification' in window && Notification.permission === 'denied') {
    el('notifPermBar').classList.add('show');
  }

  // ── Feature: Future Day Plans Auto-Activate ──────────────────────────────
  // If today has a futurePlan (Holiday / Leave / Half Day) set ahead of time
  // but no confirmed override yet, promote it to override so the planned-day
  // UI shows immediately without prompting the user to start tracking.
  const tl = _promotePlan();

  if (tl?.loginTime && !tl?.autostopped && !tl?.checkoutDisplay) {
    // Active session: has a start time, no exit time, not auto-stopped — resume timer
    if (!_resumeFromLog(tl)) renderEmptyState();
  } else if (tl?.loginTime && !tl?.autostopped && tl?.checkoutDisplay) {
    // Session has an exit time. Distinguish true checkout from a mid-day pause:
    // checkout() saves checkoutTime; endSession() saves sessionDate instead.
    // If neither is present (cross-device pull), default to 'start' — safer.
    el('shiftInputRow').classList.remove('active-state', 'hidden');
    el('autostopBanner').classList.remove('show');
    const _isPaused = !tl.checkoutTime && tl.sessionDate === tk;
    if (_isPaused) {
      setCalcBtnState('ended'); // paused mid-day — Resume makes sense
      const _pausedDur = dur(Math.round((tl.hoursWorked || 0) * 3600));
      el('shiftActiveLabel').textContent = `Paused · ${_pausedDur}`;
    } else {
      setCalcBtnState('start'); // true checkout or cross-device end — Quick Start
      el('shiftActiveLabel').textContent = '—';
    }
    renderEmptyState();
  } else if (tl?.autostopped) {
    // Restore auto-stopped state
    autoStopped = true;
    const pts = tl.loginTime.split(':').map(Number);
    const d = new Date();
    d.setHours(pts[0] || 0, pts[1] || 0, pts[2] || 0, 0);
    loginDate = d;
    setCalcBtnState('ended');
    _showAutostopBar(tl.checkoutDisplay);
    renderEmptyState(); // show card in read mode
  } else {
    setCalcBtnState('start');
    renderEmptyState();
  }

  // If selected day is not today, render appropriately; on weekends route
  // through selectDay so the strip card gets the active class.
  if (isWeekend() || tl?.override) selectDay(tk);
  else restoreSession();
  // The weekend/off-day card above was chosen before the session was
  // restored; a running session needs the tracking view and its End button.
  if (loginDate && (isWeekend() || tl?.override)) selectDay(tk);
  // Start checkpoint timer if session is active (survives reload)
  if (loginDate) _startCheckpoint();
  // Recovery prompts. Auto-stop recovery runs even when loginDate is set
  // (an auto-stopped session restores loginDate for display). Forgot-to-logout
  // only applies when there's no active/ended session today.
  setTimeout(() => _queueModal(checkAutoStopRecovery), 800);

  // Always pull from Supabase on launch — cross-device accuracy requires
  // fresh data regardless of when the last pull happened.
  _syncGlance(_refreshFromCloud(true, true));

  // Pull settings + wire up realtime — always, regardless of pull cooldown.
  const _settingsPull = SbSync.pullSettings().then(remoteCfg => {
    // This device has a settings change the cloud never got (the app closed
    // before it went up): send it, don't overwrite it with the older copy.
    if (_cfgUnsent() && Store.getCfg()) {
      _dirtyCfg = true;
      _flushSync({ silent: true });
    } else if (remoteCfg && typeof remoteCfg === 'object') {
      _applyingRemote = true;
      try {
        Store.setCfg(remoteCfg);
        populateSettings();
        renderNotifs(); // apply synced dismissed state on load
        refreshProfileCard(); // re-render card with pulled name/position
        if (loginDate) render();
        else renderEmptyState();
      } finally {
        _applyingRemote = false;
      }
    }
    initRealtimeSync();
    return remoteCfg;
  });

  // Store rating, try 2: the app opened again after a first try that didn't end
  // in a rating. A short wait so it never lands on top of the app loading.
  setTimeout(() => _rateAsk('open'), 6000);

  // Hydrate the profile card and sign-in methods — auth data first, then cfg overlay when pullSettings resolves
  hydrateProfileCard();
  hydrateSignInMethods();
  // Register this device. The list paints when the modal is opened.
  Devices.register();

  // Restore last active tab (persisted in sessionStorage across reloads)
  const savedTab = (function () {
    try {
      return sessionStorage.getItem('wh_active_tab');
    } catch {
      return null;
    }
  })();
  if (savedTab && VIEW_ORDER.includes(savedTab) && savedTab !== 'home') {
    switchTab(savedTab);
  }

  // Show onboarding on first launch. On a device that has never opened 5pm
  // (a new browser, a private window) there's no local copy yet, so wait for
  // the account's settings to arrive first: an account that already has
  // settings is not new and never sees onboarding again.
  if (!localStorage.getItem(OB_DONE_KEY) && !Store.getCfg()) {
    _settingsPull.then(remoteCfg => {
      if (remoteCfg && typeof remoteCfg === 'object') {
        try {
          localStorage.setItem(OB_DONE_KEY, '1');
        } catch {}
        return;
      }
      if (!localStorage.getItem(OB_DONE_KEY) && !Store.getCfg()) setTimeout(openOnboarding, 300);
    });
  }

  // Show week plan modal if needed (only after onboarding is complete)
  // (Queued: if the Auto-Stopped modal is up, the plan opens after it closes.)
  if (localStorage.getItem(OB_DONE_KEY) && shouldShowWeekPlan()) setTimeout(() => _queueModal(openWeekPlanModal), 1200);

  // ── Background scroll lock: the one place it happens ──
  // Phones and tablets: while any modal, bottom sheet or panel is open, the
  // page behind can't scroll. Desktop is never locked, so its scrollbar
  // never disappears and the page width never shifts.
  // The body is pinned with position:fixed at its current offset (the only
  // lock iOS Safari always honours) and put back exactly there on close.
  // One observer watches every class/style change, so any modal that opens
  // the usual way (an .open class or display) is covered without its own code.
  const MODAL_OPEN =
    '.overlay.open, .wp-picker-overlay.open, .email-modal-overlay.open, ' +
    '.ios-install-sheet.open, .notif-panel.open, .ob-overlay';
  const TOUCH = matchMedia('(hover: none) and (pointer: coarse)');
  const _shown = n => {
    const s = getComputedStyle(n);
    return s.display !== 'none' && s.visibility !== 'hidden' && n.getBoundingClientRect().height > 0;
  };
  let _lockedY = null;
  const _syncScrollLock = () => {
    const lock = TOUCH.matches && [...document.querySelectorAll(MODAL_OPEN)].some(_shown);
    const html = document.documentElement,
      body = document.body;
    if (lock && _lockedY === null) {
      _lockedY = window.scrollY;
      body.style.top = `-${_lockedY}px`;
      html.classList.add('scroll-locked');
    } else if (!lock && _lockedY !== null) {
      html.classList.remove('scroll-locked');
      body.style.top = '';
      window.scrollTo(0, _lockedY);
      _lockedY = null;
    }
  };
  // The observer batches a burst of changes into one call and runs before the
  // next paint, so the lock is in place before the sheet shows. It only
  // re-checks when a modal itself changes, and never mid-drag: a sheet being
  // dragged rewrites its style every frame, and measuring the page each time
  // made dragging stutter.
  const MODAL_ROOTS =
    '.overlay, .wp-picker-overlay, .email-modal-overlay, ' + '.ios-install-sheet, .notif-panel, .ob-overlay';
  new MutationObserver(records => {
    if (records.some(r => r.target.matches?.(MODAL_ROOTS) && !r.target.classList.contains('sheet-dragging')))
      _syncScrollLock();
  }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
  TOUCH.addEventListener?.('change', _syncScrollLock);
  _syncScrollLock();
})();

// Modal section — info tooltip portal (appended to body to escape overflow clipping)
var _modalTip = (function () {
  var el = document.createElement('div');
  el.className = 'info-tooltip';
  el.innerHTML = '<div class="info-tooltip-title">Info</div><div class="info-tooltip-desc"></div>';
  document.body.appendChild(el);
  return el;
})();
function _positionAndShowTip(btn) {
  var title = btn.getAttribute('data-tip-title') || '';
  var desc = btn.getAttribute('data-tip-desc') || '';
  var titleEl = _modalTip.querySelector('.info-tooltip-title');
  titleEl.textContent = title;
  titleEl.style.display = title ? '' : 'none';
  var descEl = _modalTip.querySelector('.info-tooltip-desc');
  descEl.textContent = desc;
  descEl.style.color = title ? '' : 'var(--foreground)';
  _modalTip.style.width = ''; // reset to measure natural width
  _modalTip.classList.add('visible');
  var r = btn.getBoundingClientRect();
  var vw = window.innerWidth;
  var vh = window.innerHeight;
  var gap = 8;
  var tipW = Math.min(220, vw - gap * 2);
  var left = r.left + r.width / 2 - tipW / 2;
  left = Math.max(gap, Math.min(vw - tipW - gap, left));
  _modalTip.style.left = left + 'px';
  _modalTip.style.width = tipW + 'px';
  var tipH = _modalTip.offsetHeight;
  var spaceBelow = vh - r.bottom;
  if (spaceBelow >= tipH + gap) {
    _modalTip.style.top = r.bottom + gap + 'px';
  } else {
    _modalTip.style.top = Math.max(gap, r.top - tipH - gap) + 'px';
  }
}
function _hideModalTip() {
  _modalTip.classList.remove('visible');
}
function _showModalTip(btn) {
  if (window.matchMedia('(hover: hover)').matches) _positionAndShowTip(btn);
}
function _toggleModalTip(btn) {
  if (_modalTip.classList.contains('visible')) {
    _hideModalTip();
  } else {
    _positionAndShowTip(btn);
  }
}
document.addEventListener('click', function (e) {
  if (!e.target.closest('.info-icon-btn')) _hideModalTip();
});
// Tooltips are position:fixed, so a scroll would leave one floating over
// content it no longer describes. Capture catches modal and panel scrollers too.
document.addEventListener(
  'scroll',
  function () {
    document.querySelectorAll('.info-tooltip.visible').forEach(function (t) {
      t.classList.remove('visible');
    });
  },
  { capture: true, passive: true }
);

// Onboarding intro — keep the logo a perfect square equal to the title + description block height.
// The logo is square (width follows height via aspect-ratio), so its height feeds back into the
// text's available width. To avoid settling at a too-large equilibrium, shrink to 0 first so the text
// measures at its FULL width (fewest lines), then grow to match, settling in a few bounded passes.
function _sizeObIntroLogo() {
  var text = document.querySelector('.ob-intro-text');
  var logos = document.querySelectorAll('.ob-intro-logo');
  if (!text || !logos.length) return;
  logos.forEach(function (l) {
    l.style.height = '0px';
  });
  var passes = 0;
  (function settle() {
    var h = Math.round(text.getBoundingClientRect().height);
    var cur = Math.round(parseFloat(logos[0].style.height) || 0);
    if (h && h !== cur) {
      logos.forEach(function (l) {
        l.style.height = h + 'px';
      });
      if (passes++ < 4) requestAnimationFrame(settle);
    }
  })();
}
// Re-sync when the viewport (and therefore the text wrap) changes.
window.addEventListener('resize', function () {
  if (el('obOverlay') && el('obOverlay').style.display !== 'none') _sizeObIntroLogo();
});

// ══ NEW SHELL (opt-in) ══════════════════════════════════════════════════
// Home, Notifications and Settings live in the floating header. Overview and
// Dashboard become one scrolling page. Settings gains tabs, built by moving
// nodes that are already on the page, so ids and handlers survive.
//
// On by default. ?shell=old falls back to the previous layout and is
// remembered, because signing in bounces through login.html and would drop
// the query; ?shell=new returns. The desktop app has no address bar, so a
// default-on shell is the only way it ever sees this.
(function newShell() {
  const param = new URLSearchParams(location.search).get('shell');
  if (param === 'old') localStorage.setItem('wh_shell_off', '1');
  if (param === 'new') localStorage.removeItem('wh_shell_off');
  if (localStorage.getItem('wh_shell_off') === '1') return;

  document.body.classList.add('shell-new');
  // The viewport scrollbar belongs to <html>, so the class goes there too.
  document.documentElement.classList.add('shell-new');

  const svg = d =>
    '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
    d +
    '</svg>';
  const I = {
    home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6h.09A1.65 1.65 0 0 0 10.6 3V3a2 2 0 0 1 4 0v.09A1.65 1.65 0 0 0 15 4.6a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9v.09a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    back: '<path d="M15 18l-6-6 6-6"/>',
    sliders:
      '<line x1="21" y1="4" x2="14" y2="4"/><line x1="10" y1="4" x2="3" y2="4"/><line x1="21" y1="12" x2="12" y2="12"/><line x1="8" y1="12" x2="3" y2="12"/><line x1="21" y1="20" x2="16" y2="20"/><line x1="12" y1="20" x2="3" y2="20"/><line x1="14" y1="2" x2="14" y2="6"/><line x1="8" y1="10" x2="8" y2="14"/><line x1="16" y1="18" x2="16" y2="22"/>',
    bell: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    info: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>'
  };

  // ── One scrolling page ────────────────────────────
  // Dashboard's content moves under Overview's, so there is nothing left to
  // navigate between.
  const home = el('viewHome'),
    analytics = el('viewAnalytics');
  if (home && analytics) {
    const target = home.querySelector('.page') || home;
    const source = analytics.querySelector('.page') || analytics;
    while (source.firstChild) {
      const node = source.firstChild;
      // Overview's stack sets gap:0, so each moved card brings its own.
      if (node.nodeType === 1) node.classList.add('merged-block');
      target.appendChild(node);
    }
    analytics.remove();
    renderPenalties(); // from local data now; the launch pull renders it again
    // Its tabs too: on phones the bottom bar still offered an empty Dashboard.
    el('mobTabAnalytics')?.remove();
    el('tabAnalytics')?.remove();
    // init() runs first and may have restored a saved 'analytics' tab.
    if (activeView === 'analytics') switchTab('analytics');
  }

  // ── Floating controls ─────────────────────────────
  // The navbar is gone; notifications and settings sit top right and both
  // toggle. The real notification button is moved rather than rebuilt so it
  // keeps its badge and handler.
  const cluster = document.createElement('div');
  cluster.className = 'hdr-cluster';
  // Lives in the day-context header, so it scrolls with the page.
  (document.querySelector('.sel-day-ctx') || document.body).appendChild(cluster);

  const realNotif = el('notifBtn');
  if (realNotif) cluster.appendChild(realNotif);

  const bSet = document.createElement('button');
  bSet.className = 'hdr-icon';
  bSet.id = 'hdrSettings';
  bSet.title = 'Settings';
  bSet.setAttribute('aria-label', 'Settings');
  bSet.innerHTML = svg(I.gear);
  cluster.appendChild(bSet);

  // Phones: the same toggle, right of Notifications in the top bar.
  const mSet = document.createElement('button');
  mSet.className = 'btn-icon hdr-icon';
  mSet.id = 'mobSettingsBtn';
  mSet.title = 'Settings';
  mSet.setAttribute('aria-label', 'Settings');
  mSet.innerHTML = svg(I.gear);
  el('mobNotifBtn')?.after(mSet);

  const syncHeader = () =>
    [bSet, mSet, el('railProfile')].forEach(b => b?.classList.toggle('active', activeView === 'settings'));
  // Toggling: pressing Settings again returns to the page you came from.
  bSet.onclick = mSet.onclick = () => {
    switchTab(activeView === 'settings' ? 'home' : 'settings');
    syncHeader();
  };
  syncHeader();

  // ── Desktop rail ──────────────────────────────────
  // Desktop (a mouse and a wide window, web or Windows app): an icon-only
  // panel on the left. Logo at the top; the theme switch and Settings at
  // the bottom. Notifications stays on the page (top right). Narrower
  // windows and touch keep the floating buttons as they were.
  const RAIL_MQ = matchMedia('(min-width: 1024px) and (hover: hover) and (pointer: fine)');
  const rail = document.createElement('aside');
  rail.className = 'app-rail';
  rail.id = 'appRail';
  rail.setAttribute('aria-label', 'App');
  const railTop = document.createElement('div');
  railTop.className = 'app-rail-top';
  const railBottom = document.createElement('div');
  railBottom.className = 'app-rail-bottom';
  rail.append(railTop, railBottom);
  document.body.appendChild(rail);
  const brand = document.querySelector('.page-brand');

  const SUN =
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>';
  const MOON = '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"/>';
  const USER = '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>';
  const railBtn = (id, label) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'rail-btn';
    b.id = id;
    b.title = label;
    b.setAttribute('aria-label', label);
    return b;
  };

  // Settings (gear): opens Settings; pressing again goes back.
  const railProfile = railBtn('railProfile', 'Settings');
  railProfile.innerHTML = svg(I.gear);
  railProfile.onclick = () => {
    switchTab(activeView === 'settings' ? 'home' : 'settings');
    syncHeader();
  };

  // Theme: one press flips light and dark, with the same circular reveal,
  // starting from this button.
  const railTheme = railBtn('railTheme', 'Switch Theme');
  const paintTheme = () => {
    railTheme.innerHTML = svg(dark ? SUN : MOON);
    railTheme.title = dark ? 'Switch to Light' : 'Switch to Dark';
    railTheme.setAttribute('aria-label', railTheme.title);
  };
  railTheme.onclick = () => setAppTheme(dark ? 'light' : 'dark', railTheme);
  new MutationObserver(paintTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

  const placeForMode = () => {
    const on = RAIL_MQ.matches;
    document.body.classList.toggle('rail-on', on);
    const permBar = el('notifPermBar'),
      notifList = el('notifList');
    if (on) {
      if (brand) railTop.appendChild(brand);
      // Rail bottom, top to bottom: Theme, Notifications, Settings.
      railTheme.classList.add('rail-btn');
      railTheme.classList.remove('hdr-icon');
      if (realNotif) {
        realNotif.classList.add('rail-btn');
        railBottom.append(railTheme, realNotif, railProfile);
      } else railBottom.append(railTheme, railProfile);
      // "Notifications are off" lives at the top of the notifications drawer.
      if (permBar && notifList && permBar.parentElement !== notifList.parentElement) {
        if (!permBar._home) permBar._home = { parent: permBar.parentElement, next: permBar.nextSibling };
        notifList.before(permBar);
      }
    } else {
      if (brand) document.body.appendChild(brand);
      if (realNotif) {
        realNotif.classList.remove('rail-btn');
        cluster.prepend(realNotif);
      }
      railTheme.classList.add('rail-btn');
      railTheme.classList.remove('hdr-icon');
      railBottom.prepend(railTheme);
      if (permBar && permBar._home) permBar._home.parent.insertBefore(permBar, permBar._home.next);
    }
    paintTheme();
  };
  RAIL_MQ.addEventListener('change', placeForMode);
  placeForMode();

  // The notification panel hangs below its button instead of centre screen.
  // With the desktop rail it's a centred modal instead (CSS), so no placing.
  const panel = el('notifPanel');
  function placePanel() {
    if (panel && document.body.classList.contains('rail-on')) {
      ['left', 'top', 'right', 'width', 'transform'].forEach(p => panel.style.removeProperty(p));
      return;
    }
    if (!panel || !realNotif || innerWidth <= 640) return;
    const b = realNotif.getBoundingClientRect();
    panel.style.left = 'auto';
    panel.style.transform = 'none';
    panel.style.top = b.bottom + 8 + 'px';
    panel.style.right = Math.max(8, innerWidth - b.right) + 'px';
    panel.style.width = '380px';
  }
  if (realNotif) realNotif.addEventListener('click', () => requestAnimationFrame(placePanel));
  addEventListener('resize', () => {
    if (panel && panel.classList.contains('open')) placePanel();
  });

  // ── Scrollbar that fades when idle ────────────────
  let idle;
  addEventListener(
    'scroll',
    () => {
      document.documentElement.classList.add('scrolling');
      clearTimeout(idle);
      idle = setTimeout(() => document.documentElement.classList.remove('scrolling'), 900);
    },
    { passive: true }
  );

  // ── Settings ──────────────────────────────────────
  const wrap = document.querySelector('#viewSettings .settings-panel');
  if (!wrap) return;

  // Back button, to the left of the Settings title.
  const header = wrap.querySelector('.settings-header');
  const title = header && header.querySelector('.settings-title');
  if (title) {
    const back = document.createElement('button');
    back.className = 'back-btn';
    back.title = 'Back';
    back.setAttribute('aria-label', 'Back');
    back.innerHTML = svg(I.back);
    back.onclick = () => {
      switchTab('home');
      syncHeader();
    };
    title.parentElement.insertBefore(back, title);
  }

  const sectionByName = name =>
    [...wrap.querySelectorAll('.settings-section')].find(s => {
      const h = s.querySelector('.settings-section-header');
      return h && h.textContent.trim() === name;
    });
  const rowOf = node => {
    let n = node;
    while (n && n.parentElement && !n.parentElement.classList.contains('settings-group')) n = n.parentElement;
    return n;
  };
  const rowByLabel = (section, text) => {
    const labels = section ? [...section.querySelectorAll('.form-label')] : [];
    const label = labels.find(l => l.textContent.trim() === text);
    return label ? rowOf(label) : null;
  };

  const TABS = [
    ['General', I.gear],
    ['Advanced', I.sliders],
    ['Notifications', I.bell],
    ['Security', I.shield],
    ['About', I.info]
  ];
  const bar = document.createElement('div');
  bar.className = 'set-tabs';
  bar.setAttribute('role', 'tablist');
  bar.setAttribute('aria-label', 'Settings sections');
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Arrows show only on the side that has more tabs to scroll to.
  const arrow = (side, label, d, dir) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'set-tabs-arrow ' + side;
    b.tabIndex = -1;
    b.hidden = true;
    b.setAttribute('aria-label', label);
    b.innerHTML = svg(d);
    b.onclick = () => bar.scrollBy({ left: dir * bar.clientWidth * 0.75, behavior: reduced() ? 'auto' : 'smooth' });
    return b;
  };
  const arrL = arrow('l', 'Scroll tabs left', I.back, -1);
  const arrR = arrow('r', 'Scroll tabs right', '<path d="m9 18 6-6-6-6"/>', 1);
  const tabShell = document.createElement('div');
  tabShell.className = 'set-tabs-shell';
  tabShell.append(arrL, bar, arrR);
  function edges() {
    const max = bar.scrollWidth - bar.clientWidth;
    const l = bar.scrollLeft > 1,
      r = bar.scrollLeft < max - 1;
    tabShell.dataset.left = l;
    tabShell.dataset.right = r;
    arrL.hidden = !l;
    arrR.hidden = !r;
  }
  bar.addEventListener('scroll', edges, { passive: true });
  // The open tab sits in the middle of the row, so the previous and next
  // tabs are both in reach. How many fit is up to the screen. The first and
  // last tabs stop at the row's ends rather than leaving a gap.
  function pin(t) {
    const max = bar.scrollWidth - bar.clientWidth;
    const x = t.offsetLeft + t.offsetWidth / 2 - bar.clientWidth / 2;
    bar.scrollTo({ left: Math.max(0, Math.min(max, x)), behavior: reduced() ? 'auto' : 'smooth' });
  }
  const panels = {};
  const tabBtns = [];
  let current = 0;

  const ind = document.createElement('div');
  ind.className = 'set-tab-ind';

  function moveIndicator() {
    const t = tabBtns[current];
    if (!t || !t.offsetWidth) return; // hidden panel has no geometry yet
    ind.style.left = t.offsetLeft + 'px';
    ind.style.width = t.offsetWidth + 'px';
    edges();
  }

  function show(index) {
    if (index === current) return;
    const name = TABS[index][0];
    const dir = index > current ? 'slide-right' : 'slide-left';
    current = index;
    tabBtns.forEach((b, i) => {
      b.classList.toggle('active', i === index);
      b.setAttribute('aria-selected', i === index);
      b.tabIndex = i === index ? 0 : -1;
    });
    Object.keys(panels).forEach(n => {
      const p = panels[n];
      p.classList.remove('slide-right', 'slide-left');
      const on = n === name;
      p.classList.toggle('active', on);
      if (on) {
        void p.offsetWidth;
        p.classList.add(dir);
      } // restart the animation
    });
    moveIndicator();
    pin(tabBtns[index]);
  }

  TABS.forEach(([name, glyph], i) => {
    const t = document.createElement('button');
    t.type = 'button';
    t.className = 'set-tab' + (i === 0 ? ' active' : '');
    t.id = 'setTab' + name;
    t.setAttribute('role', 'tab');
    t.setAttribute('aria-controls', 'setPanel' + name);
    t.setAttribute('aria-selected', i === 0);
    t.tabIndex = i === 0 ? 0 : -1;
    t.innerHTML = svg(glyph).replace('width="17" height="17"', 'width="15" height="15" aria-hidden="true"') + name;
    t.onclick = () => show(i);
    bar.appendChild(t);
    tabBtns.push(t);
    const p = document.createElement('div');
    p.className = 'set-panel' + (i === 0 ? ' active' : '');
    p.dataset.panel = name;
    p.id = 'setPanel' + name;
    p.setAttribute('role', 'tabpanel');
    p.setAttribute('aria-labelledby', t.id);
    panels[name] = p;
  });
  // Arrow keys, Home and End move between tabs, and moving selects.
  bar.addEventListener('keydown', e => {
    const k = { ArrowRight: current + 1, ArrowLeft: current - 1, Home: 0, End: TABS.length - 1 }[e.key];
    if (k === undefined) return;
    e.preventDefault();
    const next = (k + TABS.length) % TABS.length;
    show(next);
    tabBtns[next].focus();
  });
  bar.appendChild(ind);
  header.after(tabShell);

  // Phones: swipe sideways on Settings to move between tabs. Fields keep
  // their own gestures (text selection, sliders).
  let swX = 0,
    swY = 0,
    swOn = false;
  // On the document, so the page background counts too, not just the cards.
  document.addEventListener(
    'touchstart',
    e => {
      swOn =
        activeView === 'settings' &&
        e.touches.length === 1 &&
        matchMedia('(max-width: 640px)').matches &&
        !e.target.closest(
          'input, textarea, select, [contenteditable], nav, .overlay, .notif-panel, .wp-picker-overlay, .set-tabs-shell'
        );
      if (swOn) {
        swX = e.touches[0].clientX;
        swY = e.touches[0].clientY;
      }
    },
    { passive: true }
  );
  document.addEventListener(
    'touchend',
    e => {
      if (!swOn) return;
      swOn = false;
      const t = e.changedTouches[0],
        dx = t.clientX - swX,
        dy = t.clientY - swY;
      if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return; // mostly vertical: a scroll
      const next = current + (dx < 0 ? 1 : -1);
      if (next >= 0 && next < TABS.length) show(next);
    },
    { passive: true }
  );
  Object.keys(panels).forEach(n => wrap.appendChild(panels[n]));
  // Settings starts hidden, so the indicator is placed once the row has a
  // size, and again whenever that size changes.
  new ResizeObserver(moveIndicator).observe(bar);

  const prefs = sectionByName('Preferences');
  const account = sectionByName('Account');
  const about = sectionByName('About Developer');

  // Update card (desktop only, hidden on web) first, then Profile. Both are
  // .settings-card-merged, so picking "the first one" left Profile to fall
  // through to About.
  const updateCard = el('updateCard');
  if (updateCard) panels.General.appendChild(updateCard);
  const profile = el('profileCard')?.closest('.settings-card-merged');
  if (profile) panels.General.appendChild(profile);
  const basic = sectionByName('Basic');
  if (basic) panels.General.appendChild(basic);

  const moved = document.createElement('div');
  moved.className = 'settings-section';
  const movedGroup = document.createElement('div');
  movedGroup.className = 'settings-group';
  moved.appendChild(movedGroup);
  ['Appearance', '24-Hour Time', 'Time Zone'].forEach(name => {
    const row = rowByLabel(prefs, name);
    if (row) movedGroup.appendChild(row);
  });
  // No manual sync: changes already sync on their own. The button stays in
  // the DOM, hidden, because the sync status code still updates its icons.
  const syncBtn = el('syncBtn');
  if (syncBtn) syncBtn.style.display = 'none';
  const logoutRow = rowByLabel(account, 'Log Out');
  if (logoutRow) movedGroup.appendChild(logoutRow);
  // Profile stays its own card; the targets and the app rows become one.
  const basicGroup = basic && basic.querySelector('.settings-group');
  if (basicGroup && movedGroup.children.length) {
    // App Theme leads the card; the other app rows follow the targets.
    const themeRow = rowByLabel(moved, 'Appearance');
    if (themeRow) basicGroup.prepend(themeRow);
    while (movedGroup.firstChild) basicGroup.appendChild(movedGroup.firstChild);
    basic.querySelector('.settings-section-header')?.remove();
  } else if (movedGroup.children.length) {
    panels.General.appendChild(moved);
  }

  // Payroll (#41): Salary Cycle and Penalty Reminders sit right under Shift
  // Hours in General's card, with no "Payroll" title (user, 2026-11-15).
  const payroll = sectionByName('Payroll'),
    shift = el('inpShiftStart')?.closest('.form-field');
  if (payroll && shift) {
    shift.after(el('scRow'), payroll.querySelector('.pay-switch'));
    payroll.remove();
  } else if (payroll) panels.General.appendChild(payroll);

  if (prefs) {
    const h = prefs.querySelector('.settings-section-header');
    if (h) h.textContent = 'Advanced';
    panels.Advanced.appendChild(prefs);
  }
  const notifs = sectionByName('Notifications');
  if (notifs) panels.Notifications.appendChild(notifs);
  const signin = sectionByName('Sign-In Methods');
  if (signin) panels.Security.appendChild(signin);
  if (account) panels.Security.appendChild(account);
  if (about) panels.About.appendChild(about);
  // Version / Report a Bug / Windows: straight under the tab (not inside the
  // old merged wrapper), so the tile styles give it 2px gaps like Account.
  const aboutTiles = el('aboutTiles');
  if (aboutTiles) panels.About.appendChild(aboutTiles);

  // Dividers and collapsing belonged to the single long scroll.
  wrap.querySelectorAll('.settings-section-divider').forEach(d => d.remove());
  wrap
    .querySelectorAll('.settings-section.collapsed, .settings-card.collapsed')
    .forEach(s => s.classList.remove('collapsed'));

  // Anything still sitting directly under the panel would render between the
  // tabs and the tab content: wrappers left hollow once their sections moved
  // out, and loose cards like the developer one.
  [...wrap.children].forEach(node => {
    if (node === header || node === tabShell || node.classList.contains('set-panel')) return;
    if (!node.querySelector('*') && !node.textContent.trim()) {
      node.remove();
      return;
    }
    panels.About.appendChild(node);
  });

  // ── Developer Mode, shaped like the other tabs ────
  // Its header becomes the first tile, the Modals list becomes its own
  // titled group, and each info button's tip becomes the row's description.
  const dev = el('notifTestCard');
  const devGroup = dev && dev.querySelector('.settings-card-body > .settings-group');
  if (devGroup) {
    dev.classList.add('dev-tiles');
    devGroup.removeAttribute('style');
    const devHead = dev.querySelector('.settings-card-head');
    if (devHead) {
      devHead.querySelector('.section-label')?.classList.replace('section-label', 'form-label');
      devGroup.prepend(devHead);
    }
    dev.querySelectorAll('.info-icon-btn').forEach(btn => {
      const titleRow = btn.closest('div[style*="gap:5px"]');
      const name = titleRow && titleRow.firstElementChild;
      if (!name) return;
      name.className = 'form-label';
      name.removeAttribute('style');
      const sub = document.createElement('div');
      sub.className = 'form-sub';
      sub.textContent = btn.dataset.tipDesc || '';
      btn.parentElement.replaceWith(sub);
      titleRow.removeAttribute('style');
    });
    const modals = [...devGroup.children].find(
      c => c.firstElementChild && c.firstElementChild.textContent.trim() === 'Modals'
    );
    if (modals) {
      const title = modals.firstElementChild,
        rows = modals.lastElementChild;
      title.className = 'settings-section-header';
      title.removeAttribute('style');
      rows.className = 'settings-group';
      rows.removeAttribute('style');
      devGroup.after(title, rows);
      modals.remove();
    }

    // ── Developer Mode sections ──
    // The switch stays on its own; everything else sits in collapsible
    // groups: Testing, Alert Previews, Modals, Product Tour and Tips. Open
    // or closed is remembered on this device.
    const body = dev.querySelector('.settings-card-body');
    let openState = {};
    try {
      openState = JSON.parse(localStorage.getItem('wh_dev_sections') || '{}');
    } catch {}
    const CHEV =
      '<svg class="dev-sec-chev" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
    const section = (key, title, defaultOpen) => {
      const wrap = document.createElement('div');
      wrap.className = 'dev-sec';
      wrap.id = 'dev' + key + 'Section';
      const open = openState[key] ?? defaultOpen;
      if (!open) wrap.classList.add('closed');
      wrap.innerHTML =
        '<button type="button" class="dev-sec-head"><span class="dev-sec-title"></span>' +
        '<span class="dev-sec-count"></span>' +
        CHEV +
        '</button>' +
        '<div class="dev-sec-body"><div class="dev-sec-inner"><div class="settings-group"></div></div></div>';
      const head = wrap.querySelector('.dev-sec-head');
      head.querySelector('.dev-sec-title').textContent = title;
      head.setAttribute('aria-expanded', String(open));
      head.addEventListener('click', () => {
        const closed = wrap.classList.toggle('closed');
        head.setAttribute('aria-expanded', String(!closed));
        openState[key] = !closed;
        try {
          localStorage.setItem('wh_dev_sections', JSON.stringify(openState));
        } catch {}
      });
      body.appendChild(wrap);
      return wrap.querySelector('.settings-group');
    };
    const child = test => [...devGroup.children].find(test);
    const has = sel => n => n.matches(sel) || !!n.querySelector(sel);
    const labelled = text => n => [...n.querySelectorAll('.form-label')].some(l => l.textContent.trim() === text);
    const move = (list, nodes) => nodes.filter(Boolean).forEach(n => list.appendChild(n));

    const testing = section('Testing', 'Testing', true);
    move(testing, [
      child(has('#devDatePickerBtn')),
      child(has('#devSamplePenalties')),
      child(has('#devSampleData')),
      el('devReplayRow'),
      child(has('[data-on-click="h9dee7dcd2e"]')),
      el('syncDiagWrap')
    ]);
    const alerts = section('Alerts', 'Alert Previews', true);
    move(alerts, [child(labelled('Preview Alerts'))]);
    const modalsTitle = body.querySelector(':scope > .settings-section-header');
    const modalRows = modalsTitle?.nextElementSibling;
    const modalsList = section('Modals', 'Modals', false);
    const tourList = section('Tour', 'Product Tour and Tips', true);
    move(section('Build', 'Build', true), [el('devBuildRow')]);
    if (modalRows) {
      move(tourList, [el('devTourRow'), el('devResetTipsRow')]);
      move(modalsList, [...modalRows.children]);
      modalRows.remove();
      modalsTitle.remove();
    }
    // The Modals header says how many it hides while closed.
    const mc = el('devModalsSection');
    if (mc) mc.querySelector('.dev-sec-count').textContent = String(modalsList.children.length);
  }

  // ── Tiles ─────────────────────────────────────────
  Object.values(panels).forEach(p =>
    p.querySelectorAll('.settings-group').forEach(g => {
      g.classList.add('tile-list');
      g.closest('.settings-section')?.classList.add('tile-host');
    })
  );

  // ── Search ────────────────────────────────────────
  // Built from the rows themselves, so renamed or desktop-only settings are
  // found without a separate list. Old names stay searchable as keywords.
  const KEYWORDS = {
    'Appearance': 'theme dark light mode',
    'Work Hours': 'daily weekly target hours',
    'Shift Hours': 'shift start end',
    '24-Hour Time': 'clock format',
    'Time Zone': 'timezone',
    'Log Out': 'sign out logout',
    'Work Saturdays': 'saturday weekend include',
    'Breaks': 'pause break time',
    'Smart Timings': 'recommend timings',
    'Quick Start': 'shortcut keyboard',
    'Short Days': 'leave early',
    'Long Days': 'stay late',
    'Notifications': 'alerts push allow',
    'Target Reached': 'daily target alert',
    'Wrap-Up Reminder': 'kickstart',
    'Overtime Alert': 'overtime',
    'Saved Logins': 'devices manage sessions',
    'Backup & Restore': 'import export manage data',
    'Delete Account': 'remove',
    'Open at Login': 'autostart startup windows',
    'When 5pm Opens': 'start app start session startup'
  };
  const TAB_INDEX = Object.fromEntries(TABS.map(([n], i) => [n, i]));
  const entries = [];
  Object.entries(panels).forEach(([tab, p]) =>
    p.querySelectorAll('.form-label').forEach(l => {
      if (l.closest('#notifTestCard')) return; // developer tools stay hidden
      const label = _srchText(l);
      if (!label) return;
      const row =
        l.closest('.tile-sub > div, .tile-list > div, #notifSubGroup > div > div, .settings-card-merged') || l;
      const subEl = l.parentElement.querySelector('.form-sub');
      const sub = subEl && !subEl.closest('[role="tooltip"], .tip, .sc-tip') ? _srchText(subEl) : '';
      entries.push({
        label,
        sub,
        tab,
        row,
        l: label.toLowerCase(),
        s: sub.toLowerCase(),
        k: (KEYWORDS[label] || '').toLowerCase()
      });
    })
  );

  const box = document.createElement('div');
  box.className = 'set-search';
  box.innerHTML =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>' +
    '<input type="search" placeholder="Search settings" aria-label="Search settings" autocomplete="off">' +
    '<div class="set-results" role="listbox"></div>';
  tabShell.before(box);
  const q = box.querySelector('input'),
    list = box.querySelector('.set-results');
  let hits = [],
    cur = 0;

  function paint() {
    list.innerHTML = hits.length ? '' : '<div class="set-empty">No settings match.</div>';
    hits.forEach((h, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'set-result' + (i === cur ? ' on' : '');
      b.innerHTML = '<div class="set-result-title"></div><div class="set-result-meta"></div>';
      b.firstChild.textContent = h.label;
      b.lastChild.textContent = h.tab + (h.sub ? ' · ' + h.sub : '');
      b.onmousedown = e => {
        e.preventDefault();
        go(h);
      };
      list.appendChild(b);
    });
    list.classList.add('open');
  }
  function close() {
    list.classList.remove('open');
  }
  function go(h) {
    q.value = '';
    close();
    q.blur();
    show(TAB_INDEX[h.tab]);
    // A row inside a collapsed group (alerts off, Smart Timings off) has no
    // height; point at the switch that opens it instead.
    let target = h.row;
    if (!target.offsetHeight) target = target.closest('.tile-list > div') || target;
    if (!target.offsetHeight && target.closest('#recommendTimingsBlock'))
      target = rowByLabel(prefs, 'Smart Timings') || target;
    setTimeout(() => {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.remove('set-hit');
      void target.offsetWidth;
      target.classList.add('set-hit');
    }, 260); // after the tab's slide-in
  }
  q.addEventListener('input', () => {
    const words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) {
      close();
      return;
    }
    hits = _srchRank(entries, words).slice(0, 8);
    cur = 0;
    paint();
  });
  q.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      q.value = '';
      close();
      q.blur();
      return;
    }
    if (!list.classList.contains('open') || !hits.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      cur = (cur + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length;
      paint();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      go(hits[cur]);
    }
  });
  q.addEventListener('blur', () => setTimeout(close, 120));
})();

// Settings search reads only what the row shows: tooltips, info buttons and
// hidden helper text are left out, so their words never make a match.
function _srchText(node) {
  const c = node.cloneNode(true);
  c.querySelectorAll('[role="tooltip"], .tip, .sc-tip, button, [hidden], [aria-hidden="true"]').forEach(n =>
    n.remove()
  );
  return c.textContent.replace(/\s+/g, ' ').trim();
}
// Every word must start a word somewhere (no matches in the middle of a word).
// Title matches rank first, then the description, then extra keywords.
function _srchRank(entries, words) {
  const starts = (txt, w) => (' ' + txt).includes(' ' + w) || txt.split(/[^a-z0-9]+/).some(t => t.startsWith(w));
  const score = e => {
    let sc = 0;
    for (const w of words) {
      if (starts(e.l, w)) sc += e.l.startsWith(w) ? 4 : 3;
      else if (starts(e.s, w)) sc += 2;
      else if (starts(e.k, w)) sc += 1;
      else return 0;
    }
    return sc;
  };
  return entries
    .map(e => [e, score(e)])
    .filter(x => x[1])
    .sort((a, b) => b[1] - a[1])
    .map(x => x[0]);
}

// The desktop app's Add Passkey opens the web app here, on Settings › Passkeys.
if (location.hash === '#passkeys') {
  history.replaceState(null, '', location.pathname + location.search);
  const s = el('hdrSettings');
  if (s) s.click();
  else switchTab('settings');
  openPasskeysPage();
}

// Tooltips (#7): every title="" (and data-tip) shows one theme-matched tooltip
// instead of the browser's grey box. Mouse/trackpad only; it just fades in and out.
(function _appTipInit() {
  if (!window.matchMedia || !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  const tip = document.createElement('div');
  tip.className = 'app-tip';
  tip.id = 'appTip';
  tip.setAttribute('role', 'tooltip');
  document.body.appendChild(tip);
  let cur = null,
    timer = 0,
    warm = false,
    cool = 0;
  const GAP = 8,
    EDGE = 8;
  // Move a title into data-tip so the browser's own box never shows.
  const take = n => {
    const t = n.getAttribute('title');
    if (t != null) {
      n.removeAttribute('title');
      if (t) {
        n.dataset.tip = t;
        if (!n.hasAttribute('aria-label') && !n.textContent.trim()) n.setAttribute('aria-label', t);
      }
    }
    return n.dataset.tip || '';
  };
  const target = e => {
    const n =
      e.target instanceof Element ? e.target.closest('[title]:not(svg *):not(html):not(head *), [data-tip]') : null;
    return n && n !== document.documentElement ? n : null;
  };
  function place(n) {
    const r = n.getBoundingClientRect(),
      w = tip.offsetWidth,
      h = tip.offsetHeight;
    let side = r.left < 90 && r.width < 80 ? 'right' : 'top';
    if (side === 'top' && r.top - h - GAP < EDGE) side = 'bottom';
    let x, y;
    if (side === 'right') {
      x = r.right + GAP;
      y = r.top + r.height / 2 - h / 2;
    } else {
      x = r.left + r.width / 2 - w / 2;
      y = side === 'top' ? r.top - h - GAP : r.bottom + GAP;
    }
    x = Math.max(EDGE, Math.min(x, innerWidth - w - EDGE));
    y = Math.max(EDGE, Math.min(y, innerHeight - h - EDGE));
    tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }
  function open(n) {
    const text = take(n);
    if (!text) return;
    cur = n;
    clearTimeout(cool);
    tip.textContent = text;
    tip.classList.toggle('instant', warm);
    place(n);
    n.setAttribute('aria-describedby', 'appTip');
    tip.classList.add('show');
    warm = true;
  }
  function close() {
    clearTimeout(timer);
    if (!cur) return;
    cur.removeAttribute('aria-describedby');
    cur = null;
    tip.classList.remove('instant', 'show');
    cool = setTimeout(() => {
      warm = false;
    }, 300);
  }
  document.addEventListener('pointerover', e => {
    if (e.pointerType && e.pointerType !== 'mouse') return;
    const n = target(e);
    if (!n) return;
    take(n);
    if (n === cur) return;
    clearTimeout(timer);
    if (warm) open(n);
    else timer = setTimeout(() => open(n), 250);
  });
  document.addEventListener('pointerout', e => {
    const n = target(e);
    if (!n) return;
    if (e.relatedTarget instanceof Node && n.contains(e.relatedTarget)) return;
    if (n === cur) close();
    else clearTimeout(timer);
  });
  document.addEventListener('focusin', e => {
    const n =
      e.target instanceof Element && e.target.matches(':focus-visible')
        ? e.target.closest('[title], [data-tip]')
        : null;
    if (n) open(n);
  });
  document.addEventListener('focusout', () => close());
  // A click can change the label (Switch to Dark → Switch to Light, Copy → Copied).
  document.addEventListener(
    'click',
    () => {
      const n = cur;
      if (!n) return;
      setTimeout(() => {
        if (cur === n) {
          const t = take(n);
          if (t) {
            tip.textContent = t;
            place(n);
          } else close();
        }
      }, 0);
    },
    true
  );
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') close();
  });
  addEventListener('scroll', close, true);
  addEventListener('blur', close);
})();
