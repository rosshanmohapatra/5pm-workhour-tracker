// Two devices, one account: the real app in two browsers, sharing a small fake cloud
// that answers the way Supabase does. Nothing leaves the browser: every other request
// is refused, and the login is a fake one that only these tests hold.
// Covers the bugs fixed in 1.2.37: a session that came back after End, and a Half Day
// that went back to the full target.
/* eslint-disable no-undef -- page.evaluate() callbacks run inside the app page, where these are its own globals */
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const VERSION = JSON.parse(readFileSync('package.json', 'utf8')).version;
const UID = '00000000-0000-4000-8000-00000000e2e0';
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const JWT = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: UID, aal: 'aal1', amr: [{ method: 'password' }], exp: 4102444800 })}.sig`;
const LOGIN = JSON.stringify({
  access_token: JWT,
  refresh_token: 'x',
  expires_at: 4102444800,
  user: { id: UID, email: 'e2e@example.invalid', factors: [] }
});
const WED_2PM = new Date(2026, 10, 25, 14, 0, 0);
const TODAY = '2026-11-25';

// The two tables 5pm syncs, with the filters it uses and a server-made updated_at.
function fakeCloud(start = WED_2PM) {
  const began = Date.now();
  const cloud = {
    days: new Map(),
    kv: new Map(),
    skip: 0,
    online: true,
    now: () => +start + (Date.now() - began) + cloud.skip
  };
  const passes = (row, q) =>
    [...q].every(([k, v]) => {
      if (['select', 'on_conflict', 'columns', 'limit', 'order'].includes(k)) return true;
      if (v === 'is.null') return row[k] == null;
      if (v === 'not.is.null') return row[k] != null;
      if (v.startsWith('eq.')) return String(row[k]) === v.slice(3);
      if (v.startsWith('gte.')) return Date.parse(row[k]) >= Date.parse(v.slice(4));
      throw new Error(`fake cloud: unknown filter ${k}=${v}`);
    });
  cloud.handle = async route => {
    const req = route.request(),
      url = new URL(req.url());
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': '*',
      'content-type': 'application/json'
    };
    if (!cloud.online) return route.abort();
    if (req.method() === 'OPTIONS')
      return route.fulfill({
        status: 200,
        headers: {
          ...headers,
          'access-control-allow-headers': req.headers()['access-control-request-headers'] || '*',
          'access-control-allow-methods': 'GET,POST,PATCH,DELETE'
        }
      });
    const isDays = url.pathname.endsWith('/work_logs'),
      table = isDays ? cloud.days : cloud.kv,
      stamp = () => new Date(cloud.now()).toISOString();
    let out = [];
    if (req.method() === 'POST') {
      for (const r of [req.postDataJSON()].flat()) {
        const id = isDays ? r.log_date : r.key;
        table.set(id, { ...table.get(id), ...r, updated_at: stamp() });
        out.push(table.get(id));
      }
    } else {
      out = [...table.values()].filter(r => passes(r, url.searchParams));
      if (req.method() === 'PATCH') out.forEach(r => Object.assign(r, req.postDataJSON(), { updated_at: stamp() }));
    }
    const one = (req.headers().accept || '').includes('pgrst.object');
    if (one && !out.length)
      return route.fulfill({ status: 406, headers, body: '{"code":"PGRST116","details":"0 rows"}' });
    return route.fulfill({ status: 200, headers, body: JSON.stringify(one ? out[0] : out) });
  };
  return cloud;
}

async function device(browser, cloud, { days = {}, cfg = {} } = {}) {
  const page = await (
    await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' })
  ).newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push(String(e)));
  await page.clock.install({ time: cloud.now() });
  await page.route(/supabase\.co|sentry\.io|fonts\.(googleapis|gstatic)\.com|jsdelivr|cdnjs/, r => r.abort());
  await page.route(/supabase\.co\/rest\/v1\/(work_logs|user_kv)/, cloud.handle);
  await page.addInitScript(
    ([login, uid, ver, c, d]) => {
      if (sessionStorage.getItem('e2e_seeded')) return; // keep what the app saved on reloads
      sessionStorage.setItem('e2e_seeded', '1');
      localStorage.clear();
      const set = (k, v) => localStorage.setItem(k, v);
      set('sb-ivgathdwiptuymrqzruq-auth-token', login);
      set('wh_owner_uid', uid);
      set('wh_localwipe_v1', '1');
      set('wh_ob_done', '1');
      set('wh_whats_new_seen', ver);
      set('wh_cfg', JSON.stringify({ tourDone: true, name: 'Test', ...c }));
      for (const [k, v] of Object.entries(d)) set('wh_day_' + k, JSON.stringify(v));
      const mon = new Date();
      mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7));
      const p = n => String(n).padStart(2, '0');
      set('wh_wp_dismissed', `${mon.getFullYear()}-${p(mon.getMonth() + 1)}-${p(mon.getDate())}`);
    },
    [LOGIN, UID, VERSION, cfg, days]
  );
  await page.goto('/index.html');
  await settled(page);
  return page;
}
// Loaded, and the launch pull is done.
async function settled(page) {
  await expect(page.locator('#calcBtn')).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => _liveHoldUntil)).toBe(0);
}
const running = page => page.evaluate(() => !!loginDate && !autoStopped);
const today = page => page.evaluate(() => dayLog(todayKey()));
const targetH = page => page.evaluate(() => +(effSecs() / 3600).toFixed(2));
const sync = page => page.evaluate(() => _refreshFromCloud(true));
const push = page => page.evaluate(() => _flushSync());
const reload = async page => {
  await page.reload();
  await settled(page);
};
async function startAgo(page, cloud, hours) {
  await page.evaluate(h => _startSession(new Date(Date.now() - h * 3600e3)), hours);
  await expect.poll(() => cloud.days.get(TODAY)?.status).toBe('active');
}
// End for today, as the button does; the summary sheet stays open.
const endDay = page => page.evaluate(() => confirmEndSession());
const later = (cloud, ms, ...pages) => {
  cloud.skip += ms;
  return Promise.all(pages.map(p => p.clock.fastForward(ms)));
};

test('End on one device ends it everywhere, and it never comes back', async ({ browser }) => {
  const cloud = fakeCloud();
  const pc = await device(browser, cloud);
  await startAgo(pc, cloud, 5);
  const phone = await device(browser, cloud);
  expect(await running(phone)).toBe(true);
  await endDay(phone);
  await expect.poll(() => cloud.days.get(TODAY).logout_time).not.toBeNull();
  const end = cloud.days.get(TODAY).logout_time;
  // The PC hasn't heard yet and saves its running copy: it must not undo the End.
  await pc.evaluate(() => {
    _liveLogSavedAt = 0;
    render();
  });
  await push(pc);
  expect(cloud.days.get(TODAY).logout_time).toBe(end);
  await expect.poll(() => running(pc)).toBe(false);
  for (const p of [pc, phone]) {
    await later(cloud, 60e3, p);
    await sync(p);
    await reload(p);
    expect(await running(p)).toBe(false);
    expect((await today(p)).checkoutTime).toBeTruthy();
    expect(p.errors).toEqual([]);
  }
  expect(cloud.days.get(TODAY).logout_time).toBe(end);
});

test('Ended while this device slept: it wakes up ended, with that end time', async ({ browser }) => {
  const cloud = fakeCloud();
  const pc = await device(browser, cloud);
  await startAgo(pc, cloud, 5);
  const phone = await device(browser, cloud);
  await endDay(phone);
  await expect.poll(() => cloud.days.get(TODAY).logout_time).not.toBeNull();
  const end = cloud.days.get(TODAY).logout_time;
  // 8 hours on (14 h since the start): the PC used to auto-stop the day before asking the cloud.
  await later(cloud, 8 * 3600e3, pc);
  await expect.poll(() => running(pc)).toBe(false);
  expect(await pc.evaluate(() => autoStopped)).toBe(false);
  expect((await today(pc)).hoursWorked).toBeCloseTo(5, 1);
  await push(pc);
  expect(cloud.days.get(TODAY).logout_time).toBe(end);
});

test('Ended from the phone at the last check-in: the PC stays ended when it restarts', async ({ browser }) => {
  const cloud = fakeCloud();
  const pc = await device(browser, cloud);
  await startAgo(pc, cloud, 5);
  const phone = await device(browser, cloud);
  // The PC's last save is a few minutes after its last check-in, then it shuts down.
  await later(cloud, 5 * 60e3, pc, phone);
  await pc.evaluate(() => {
    _liveLogSavedAt = 0;
    render();
  });
  await push(pc);
  await pc.goto('/404.html');
  await later(cloud, 20 * 60e3, phone);
  await phone.evaluate(() => checkout(new Date(Date.now() - 24 * 60e3)));
  await expect.poll(() => cloud.days.get(TODAY).logout_time).not.toBeNull();
  const end = cloud.days.get(TODAY).logout_time;
  await pc.clock.fastForward(20 * 60e3);
  await pc.goto('/index.html');
  await settled(pc);
  await push(pc);
  expect(await running(pc)).toBe(false);
  expect(cloud.days.get(TODAY).logout_time).toBe(end);
});

test('Close 5pm with the summary still open: the day stays ended', async ({ browser }) => {
  const cloud = fakeCloud();
  const pc = await device(browser, cloud);
  await startAgo(pc, cloud, 5);
  await endDay(pc);
  await expect(pc.locator('#checkoutOverlay')).toHaveClass(/open/);
  await reload(pc);
  expect(await running(pc)).toBe(false);
  expect(await pc.locator('#calcBtn').getAttribute('data-state')).toBe('start');
});

test('An older 5pm still saving "running" cannot restart a day ended here', async ({ browser }) => {
  const cloud = fakeCloud();
  const pc = await device(browser, cloud);
  await startAgo(pc, cloud, 5);
  await endDay(pc);
  await expect.poll(() => cloud.days.get(TODAY).logout_time).not.toBeNull();
  await later(cloud, 60e3, pc);
  Object.assign(cloud.days.get(TODAY), {
    logout_time: null,
    status: 'completed',
    hours_worked: 5.02,
    updated_at: new Date(cloud.now()).toISOString()
  });
  await sync(pc);
  expect(await running(pc)).toBe(false);
  await expect.poll(() => cloud.days.get(TODAY).logout_time).not.toBeNull(); // the End is sent again
});

test('Continue reopens an ended day on both devices, with the hours kept', async ({ browser }) => {
  const cloud = fakeCloud();
  const pc = await device(browser, cloud);
  await startAgo(pc, cloud, 5);
  const phone = await device(browser, cloud);
  await endDay(pc);
  await expect.poll(() => cloud.days.get(TODAY).logout_time).not.toBeNull();
  await sync(phone);
  expect(await running(phone)).toBe(false);
  await later(cloud, 3600e3, pc, phone);
  await phone.evaluate(() => _startOrContinue(new Date()));
  await phone.locator('#continueWorkingProceedBtn').click();
  await expect.poll(() => cloud.days.get(TODAY).status).toBe('active');
  await sync(pc);
  expect(await running(pc)).toBe(true);
  for (const p of [pc, phone]) {
    const worked = await p.evaluate(() => (_sessionAccSecs + (Date.now() - loginDate) / 1000) / 3600);
    expect(worked).toBeCloseTo(5, 1); // the hour in between isn't counted
  }
});

test('A pause is a pause on the other device too', async ({ browser }) => {
  const cloud = fakeCloud();
  const pc = await device(browser, cloud);
  await startAgo(pc, cloud, 3);
  const phone = await device(browser, cloud);
  await pc.evaluate(() => endSession()); // Pause
  await expect.poll(() => cloud.days.get(TODAY).status).toBe('paused');
  await sync(phone);
  await sync(pc);
  for (const p of [pc, phone]) {
    expect(await running(p)).toBe(false);
    expect(await p.evaluate(() => _sessionOpen())).toBe(true); // paused, not over
    expect((await today(p)).checkoutTime).toBeUndefined();
  }
});

test('Half Day stays a half day after a sync, a reload and on the other device', async ({ browser }) => {
  const cloud = fakeCloud();
  const pc = await device(browser, cloud);
  await startAgo(pc, cloud, 2);
  const phone = await device(browser, cloud);
  await pc.evaluate(() => {
    window.__alerts = 0;
    const f = scheduleNotifications;
    scheduleNotifications = (...a) => (window.__alerts++, f(...a));
    _tdApply('halfday');
  });
  expect(await pc.evaluate(() => window.__alerts)).toBeGreaterThan(0); // alerts follow the new target
  await expect.poll(() => cloud.days.get(TODAY).override_type).toBe('halfday');
  // Someone else's save of the same day comes back from the cloud.
  cloud.skip += 5000;
  cloud.days.get(TODAY).updated_at = new Date(cloud.now()).toISOString();
  await sync(pc);
  await sync(phone);
  await reload(pc);
  for (const p of [pc, phone]) {
    expect(await targetH(p)).toBe(4.5);
    expect(await running(p)).toBe(true);
    await expect(p.locator('#rcDayTypeLabel')).toHaveText('Half Day');
  }
  await pc.evaluate(() => _tdApply('fullday'));
  await expect.poll(() => cloud.days.get(TODAY).override_type).toBeNull();
  await sync(phone);
  await expect(phone.locator('#rcDayTypeLabel')).toHaveText('Full Day');
});

test('A half day planned ahead halves the target; choosing Full Day sticks', async ({ browser }) => {
  const plan = { futurePlan: 'halfday', hoursWorked: 4.5, lastUpdated: new Date(2026, 10, 23, 9).toISOString() };
  const pc = await device(browser, fakeCloud(), { days: { [TODAY]: plan } });
  expect(await targetH(pc)).toBe(4.5);
  expect(await pc.evaluate(() => _todayEndedSecs())).toBe(0); // hours nobody worked
  await pc.evaluate(() => _tdApply('fullday'));
  await reload(pc);
  expect(await pc.evaluate(() => _tdCurrentPlan())).toBe('fullday');
});

test('Update Entry on a half day keeps the start time typed in, and adds no hours', async ({ browser }) => {
  const cloud = fakeCloud();
  const pc = await device(browser, cloud);
  await startAgo(pc, cloud, 2);
  await pc.evaluate(() => {
    _tdApply('halfday');
    openDayEditModal(todayKey());
    el('deStart').value = '11:00 AM';
    el('deEnd').value = '';
    saveDayEditModal();
  });
  expect((await today(pc)).loginDisplay).toBe('11:00 AM');
  expect((await today(pc)).override).toBe('halfday');
  expect(await running(pc)).toBe(true);
  expect(await pc.evaluate(() => (Date.now() - loginDate) / 3600e3)).toBeCloseTo(3, 1);
});

test('An end time saved in Update Entry ends the running session', async ({ browser }) => {
  const cloud = fakeCloud();
  const pc = await device(browser, cloud);
  await startAgo(pc, cloud, 5);
  await pc.evaluate(() => {
    openDayEditModal(todayKey());
    el('deStart').value = '09:00 AM';
    el('deEnd').value = '01:00 PM';
    saveDayEditModal();
  });
  await reload(pc);
  expect(await running(pc)).toBe(false);
  expect((await today(pc)).checkoutDisplay).toBe('01:00 PM');
  expect((await today(pc)).hoursWorked).toBe(4);
});

test('Left open past midnight: the new day starts clean, with its plan', async ({ browser }) => {
  const cloud = fakeCloud();
  const plan = { futurePlan: 'halfday', lastUpdated: new Date(2026, 10, 25, 9).toISOString() };
  const pc = await device(browser, cloud, { days: { '2026-11-26': plan } });
  await startAgo(pc, cloud, 3);
  await pc.evaluate(() => endSession()); // paused, then left overnight
  await later(cloud, 18 * 3600e3, pc);
  await expect.poll(() => pc.evaluate(() => todayKey())).toBe('2026-11-26');
  await expect.poll(() => pc.evaluate(() => _tdCurrentPlan())).toBe('halfday');
  expect(await pc.evaluate(() => _sessionAccSecs)).toBe(0); // not yesterday's hours
  expect(await targetH(pc)).toBe(4.5);
});

test('Plan Your Week: names both months, and a planned half day adds no hours', async ({ browser }) => {
  const pc = await device(browser, fakeCloud(new Date(2026, 11, 28, 9, 0, 0))); // Monday
  const res = await pc.evaluate(() => {
    openWeekPlanModal();
    const thu = '2026-12-31';
    wpSetOverride(thu, 'halfday');
    const planned = dayLog(thu),
      weekH = adjustedWeeklyTarget(week(0)) / 3600;
    wpSetOverride(thu, 'fullday');
    return { title: el('wpWeekRange').textContent, planned, weekH, after: _dayTypeOf(thu) };
  });
  expect(res.title).toBe('December 28 – January 1 · Confirm your schedule');
  expect(res.planned.futurePlan).toBe('halfday');
  expect(res.planned.hoursWorked).toBeUndefined();
  expect(res.weekH).toBe(40.5); // 45h less half a day
  expect(res.after).toBeNull();
});
