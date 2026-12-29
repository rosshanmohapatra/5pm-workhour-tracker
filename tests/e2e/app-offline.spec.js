// The signed-in app, opened from this device's own copy with Supabase blocked
// (the same path 5pm takes when the network is down). Nothing leaves the browser:
// every request to Supabase or Sentry is refused, and the login is a fake one that
// only this test's browser holds. Covers what the unit tests can't: real clicks,
// real layout, real timers.
/* eslint-disable no-undef -- page.evaluate() callbacks run inside the app page, where these are its own globals */
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const VERSION = JSON.parse(readFileSync('package.json', 'utf8')).version;

const UID = '00000000-0000-4000-8000-00000000e2e0';
const SB_KEY = 'sb-ivgathdwiptuymrqzruq-auth-token';
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const JWT = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: UID, aal: 'aal1', amr: [{ method: 'password' }], exp: 4102444800 })}.sig`;

async function openApp(page, { width = 1280, height = 900 } = {}) {
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.setViewportSize({ width, height });
  // A fixed Wednesday, 2:00 PM: inside the shift, not a weekend, not a Monday (week plan).
  // The clock still runs, so timers and the countdown behave as usual.
  await page.clock.install({ time: new Date(2026, 10, 25, 14, 0, 0) });
  await page.route(/supabase\.co|sentry\.io|fonts\.(googleapis|gstatic)\.com|jsdelivr|cdnjs/, r => r.abort());
  await page.addInitScript(
    ([k, s, uid, ver]) => {
      if (sessionStorage.getItem('e2e_seeded')) return; // keep what the app saved on reloads
      sessionStorage.setItem('e2e_seeded', '1');
      localStorage.clear();
      localStorage.setItem(k, s);
      localStorage.setItem('wh_owner_uid', uid);
      localStorage.setItem('wh_localwipe_v1', '1'); // every real browser has had its one-time cleanup
      // The Monday "plan your week" sheet: already seen this week.
      const mon = new Date();
      mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7));
      const p2 = n => String(n).padStart(2, '0');
      localStorage.setItem('wh_wp_dismissed', `${mon.getFullYear()}-${p2(mon.getMonth() + 1)}-${p2(mon.getDate())}`);
      localStorage.setItem('wh_ob_done', '1');
      localStorage.setItem('wh_whats_new_seen', ver);
      localStorage.setItem('wh_cfg', JSON.stringify({ tourDone: true, name: 'Test' }));
    },
    [
      SB_KEY,
      JSON.stringify({
        access_token: JWT,
        refresh_token: 'x',
        expires_at: 4102444800,
        user: { id: UID, email: 'e2e@example.invalid', factors: [] }
      }),
      UID,
      VERSION
    ]
  );
  await page.goto('/index.html');
  await expect(page.locator('#calcBtn')).toBeVisible({ timeout: 15_000 });
  return errors;
}
const state = page => page.locator('#calcBtn').getAttribute('data-state');

test('the app opens offline from its own copy, with no script errors', async ({ page }) => {
  const errors = await openApp(page);
  await expect(page.locator('#calcBtn')).toHaveText(/Quick Start/);
  await page.waitForTimeout(3000); // queued modals, tips, timers
  expect(errors).toEqual([]);
});

test('Quick Start starts the day; Update Login Time corrects it without restarting', async ({ page }) => {
  const errors = await openApp(page);
  await page.locator('#calcBtn').click();
  await expect.poll(() => state(page)).toMatch(/running|done/);
  // A start one hour earlier, typed into Update Login Time (hh:mm, AM/PM worked out).
  const at = await page.evaluate(() => {
    const d = new Date(Date.now() - 3600e3);
    return {
      digits: `${String(d.getHours() % 12 || 12).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`,
      ap: d.getHours() >= 12 ? 'PM' : 'AM',
      label: short(d)
    };
  });
  const field = page.locator('#tpFreeInput');
  await field.click();
  await field.pressSequentially(at.digits);
  await page.locator(`#tpAp [data-ap="${at.ap}"]`).click();
  await field.press('Enter');
  await expect(page.locator('#shiftActiveLabel')).toHaveText(`Started at ${at.label}`);
  await expect(page.locator('#toastList')).toContainText('Start Time Updated');
  expect(await state(page)).toMatch(/running|done/); // still the same running session
  const worked = await page.evaluate(() => Math.round((Date.now() - loginDate) / 60000) + _sessionAccSecs / 60);
  expect(worked).toBeGreaterThanOrEqual(59);
  // Enter on an empty field changes nothing.
  await field.press('Enter');
  await expect(page.locator('#shiftActiveLabel')).toHaveText(`Started at ${at.label}`);
  expect(errors).toEqual([]);
});

test('Pause keeps the hours; starting again continues the same day', async ({ page }) => {
  const errors = await openApp(page);
  await page.locator('#calcBtn').click();
  await expect.poll(() => state(page)).toBe('running');
  await page.waitForTimeout(2500);
  await page.locator('#calcBtn').click(); // Pause
  await expect.poll(() => state(page)).toBe('start');
  const kept = await page.evaluate(() => dayLog(todayKey())?.hoursWorked || 0);
  expect(kept).toBeGreaterThan(0);
  await page.locator('#calcBtn').click(); // Quick Start on a day with hours asks to continue
  await expect(page.locator('#continueWorkingOverlay')).toHaveClass(/open/);
  await page.locator('#continueWorkingProceedBtn').click();
  await expect.poll(() => state(page)).toBe('running');
  expect(await page.evaluate(() => _sessionAccSecs)).toBeGreaterThan(0); // the paused hours carry on
  expect(errors).toEqual([]);
});

test('Windows app gone quiet: the card asks, then the target sheet asks instead (#73, #75)', async ({ page }) => {
  const errors = await openApp(page);
  await page.locator('#calcBtn').click();
  await expect.poll(() => state(page)).toMatch(/running|done/);
  // The session is someone else's: another device runs it and last checked in 20 min ago.
  await page.evaluate(() => {
    localStorage.removeItem('wh_run_here');
    _else = { name: 'Work PC', seen: Date.now() - 20 * 60e3, app: true };
    _elseKey = null;
    _paintElsewhere();
  });
  const box = page.locator('#reBox');
  await expect(box.locator('.re-card')).toBeVisible();
  await expect(box).toContainText('Work PC went quiet at');
  // Keep Running: the card stops asking; the amber status stays.
  await box.getByRole('button', { name: 'Keep Running' }).click();
  await expect(box.locator('.re-line.quiet')).toBeVisible();
  await expect(box.locator('.re-card')).toHaveCount(0);
  // Ask again, then let Daily Target Reached open: the sheet asks, the card only shows the status.
  await page.evaluate(() => {
    _elseKept = '';
    _elseKey = null;
    _paintElsewhere();
    _openDayDone(9 * 3600);
  });
  const sheet = page.locator('#dailyTargetReachedOverlay');
  await expect(sheet).toHaveClass(/open/);
  await expect(sheet.locator('#dtrQuiet')).toBeVisible();
  await expect(sheet.locator('#dtrDoneK')).toHaveText('Last check-in');
  await expect(box.locator('.re-card')).toHaveCount(0);
  await expect(box.locator('.re-line.quiet')).toBeVisible();
  const endBtn = sheet.locator('#dailyTargetEndBtn');
  await expect(endBtn).toHaveText(/^End at /);
  await endBtn.click();
  await expect.poll(() => page.evaluate(() => !!loginDate)).toBe(false);
  await expect(page.locator('#toastList')).toContainText('Session Ended');
  await expect(page.locator('#reSlot')).not.toHaveClass(/open/);
  expect(errors).toEqual([]);
});

test('A phone running the session is only a status, never "went quiet" (#76)', async ({ page }) => {
  const errors = await openApp(page);
  await page.locator('#calcBtn').click();
  await expect.poll(() => state(page)).toMatch(/running|done/);
  await page.evaluate(() => {
    localStorage.removeItem('wh_run_here');
    _else = { name: 'iPhone', seen: Date.now() - 40 * 60e3, app: false };
    _elseKey = null;
    _paintElsewhere();
  });
  const box = page.locator('#reBox');
  await expect(box.locator('.re-line.away')).toContainText('Started on iPhone · last seen');
  await expect(box.locator('.re-card')).toHaveCount(0);
  await page.evaluate(() => _openDayDone(9 * 3600));
  await expect(page.locator('#dtrQuiet')).toBeHidden();
  await expect(page.locator('#dailyTargetEndBtn')).toHaveText('End for today');
  expect(errors).toEqual([]);
});

test("What's New: Explore 5pm stays in view while the list scrolls", async ({ page }) => {
  const errors = await openApp(page, { width: 1280, height: 560 });
  await page.evaluate(() => openWhatsNew('1.2.33'));
  const btn = page.locator('#wnContinue');
  await expect(btn).toHaveText('Explore 5pm');
  await expect(btn).toBeInViewport();
  await page.locator('#whatsNewOverlay .wn-body').evaluate(b => (b.scrollTop = b.scrollHeight));
  await expect(btn).toBeInViewport();
  await btn.click();
  await expect(page.locator('#whatsNewOverlay')).not.toHaveClass(/open/);
  expect(errors).toEqual([]);
});

test('Phone width: Home fits with no sideways scroll, in light and dark', async ({ page }) => {
  const errors = await openApp(page, { width: 390, height: 844 });
  for (const dark of [false, true]) {
    await page.evaluate(d => document.documentElement.classList.toggle('dark', d), dark);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(over).toBeLessThanOrEqual(0);
  }
  expect(errors).toEqual([]);
});

for (const [label, width, height] of [
  ['desktop', 1280, 900],
  ['phone', 390, 844]
])
  test(`Every main screen and panel opens without a script error (${label})`, async ({ page }) => {
    const errors = await openApp(page, { width, height });
    const step = async (name, fn) => {
      await fn();
      await page.waitForTimeout(400);
      expect(errors, name).toEqual([]);
    };
    await step('settings', () => page.evaluate(() => switchTab('settings')));
    const tabs = page.locator('#viewSettings .set-tab');
    const n = await tabs.count();
    expect(n).toBeGreaterThan(2);
    for (let i = 0; i < n; i++) await step(`settings tab ${i}`, () => tabs.nth(i).click());
    await step('home', () => page.evaluate(() => switchTab('home')));
    await step('notifications', () => page.evaluate(() => toggleNotifPanel()));
    await step('notifications closed', () => page.evaluate(() => toggleNotifPanel()));
    await step('update entry (yesterday)', () =>
      page.evaluate(() => {
        const d = new Date();
        d.setDate(d.getDate() - 1);
        openDayEditModal(dateKey(d));
      })
    );
    await step('raise dispute tab', () => page.locator('[data-de-tab="dispute"]').click());
    await step('close update entry', () => page.keyboard.press('Escape'));
    await step('week report', () => page.evaluate(() => openWeekReport(0)));
    await step('close report', () => page.keyboard.press('Escape'));
    await step('report a bug', () => page.evaluate(() => openBugReport()));
    await step('close bug', () => page.keyboard.press('Escape'));
    await step('contribute', () => page.evaluate(() => openSupportModal()));
    await step('close contribute', () => page.keyboard.press('Escape'));
    await step('dark theme', () => page.evaluate(() => document.documentElement.classList.add('dark')));
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(over, 'no sideways scroll').toBeLessThanOrEqual(0);
  });

test('A session under 5 minutes is discarded on End, with Undo (#69)', async ({ page }) => {
  const errors = await openApp(page);
  await page.locator('#calcBtn').click();
  await expect.poll(() => state(page)).toBe('running');
  await page.evaluate(() => confirmEndSession());
  await expect(page.locator('#toastList')).toContainText('too short');
  expect(await page.evaluate(() => !!dayLog(todayKey())?.hoursWorked)).toBe(false);
  expect(errors).toEqual([]);
});

test('Update Entry: 3:20 PM to "12:20" saves 9h, not 21h (1.2.37)', async ({ page }) => {
  const errors = await openApp(page);
  const key = await page.evaluate(() => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    const k = dateKey(d);
    openDayEditModal(k);
    return k;
  });
  await page.locator('#deStart').fill('3:20 PM');
  await page.locator('#deEnd').fill('12:20');
  await page.locator('#deEnd').dispatchEvent('input');
  await expect(page.locator('#dayEditOverlay')).toContainText('9h 00m'); // the live line agrees with Save
  await page.evaluate(() => saveDayEditModal());
  const log = await page.evaluate(k => dayLog(k), key);
  expect(Math.round(log.hoursWorked * 100) / 100).toBe(9);
  expect(log.checkoutDisplay).toMatch(/12:20 AM/);
  expect(errors).toEqual([]);
});
