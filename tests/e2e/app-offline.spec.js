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

// ── Layout faults found while drawing every screen (2026-12-30) ──
// A session that began `minsAgo` minutes ago, in place before the app opens.
async function openRunning(page, minsAgo, size) {
  const errors = await openApp(page, size);
  await page.evaluate(m => {
    const login = new Date(Date.now() - (m === 'target' ? effSecs() * 1000 + 3000 : m * 60000));
    const session = { loginISO: login.toISOString(), accSecs: 0, sessionDate: todayKey(), autoStopped: false };
    localStorage.setItem('wh_session', JSON.stringify({ ...session, sessionTag: 'realtime' }));
    localStorage.setItem('wh_run_here', todayKey());
  }, minsAgo);
  await page.reload();
  await expect.poll(() => state(page)).toMatch(/running|done/);
  return errors;
}
const PHONES = [
  { width: 390, height: 844 },
  { width: 320, height: 568 }
];

test('Sign-In Methods: every menu item can be reached, and a long account never runs under its badge', async ({
  page
}) => {
  const errors = await openApp(page);
  await page.evaluate(() => {
    switchTab('settings');
    document.getElementById('setTabSecurity').click();
    _simRun++; // drop the list still waiting for the network
    const menu = [
      { label: 'First', icon: 'file', onClick() {} },
      { label: 'Second', icon: 'power', danger: true, onClick() {} }
    ];
    const row = (name, status, badge) => _simBuildRow({ icon: '', name, status, badge, menu });
    const rows = [row('Google', 'someone.with.a.long.address@example.invalid', 'Connected')];
    rows.push(row('Passkeys', '2 passkeys'), row('Authenticator', 'Added Nov 2', 'On'));
    document.getElementById('simList').replaceChildren(...rows);
  });
  for (const size of [{ width: 1280, height: 900 }, ...PHONES]) {
    await page.setViewportSize(size);
    for (const name of ['Google', 'Authenticator']) {
      await page.getByRole('button', { name: `${name} options` }).click();
      const hits = await page.locator('.sim-more.open .sim-mi').evaluateAll(items =>
        items.map(i => {
          const r = i.getBoundingClientRect();
          return i.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        })
      );
      expect(hits, `${name} at ${size.width}`).toEqual([true, true]);
      await page.keyboard.press('Escape');
    }
    const gap = await page.evaluate(() => {
      const row = document.querySelector('#simList .sim-row');
      const box = q => row.querySelector(q).getBoundingClientRect();
      return box('.sim-badge').left - box('.sim-status').right;
    });
    expect(gap, `email and badge at ${size.width}`).toBeGreaterThanOrEqual(0);
  }
  expect(errors).toEqual([]);
});

test('Password dialogs ask for 8 characters and keep their text clear of the controls', async ({ page }) => {
  const errors = await openApp(page, PHONES[0]);
  const gap = (above, below) =>
    page.evaluate(
      ([a, b]) =>
        document.querySelector(b).getBoundingClientRect().top -
        document.querySelector(a).getBoundingClientRect().bottom,
      [above, below]
    );
  await page.evaluate(() => openCreatePwdModal());
  await expect(page.locator('#createPwdInput')).toHaveAttribute('placeholder', /min\. 8 /);
  await expect.poll(() => gap('#createPwdViewForm .dialog-desc', '#createPwdInput')).toBeGreaterThan(8);
  await page.keyboard.press('Escape');
  await expect(page.locator('#createPwdOverlay')).not.toHaveClass(/open/);
  await page.evaluate(() => openUpwdModal());
  await expect.poll(() => gap('#upwdViewSend .dialog-desc', '#upwdSendLinkBtn')).toBeGreaterThan(8);
  await page.setViewportSize(PHONES[1]);
  const [lines, over] = await page.locator('#upwdSendLinkBtn').evaluate(b => {
    const text = document.createRange();
    text.selectNodeContents(b);
    const row = b.parentElement;
    return [text.getClientRects().length, row.scrollWidth - row.clientWidth];
  });
  expect(lines, 'Send Reset Link on one line').toBe(1);
  expect(over).toBeLessThanOrEqual(0);
  expect(errors).toEqual([]);
});

test('Escape closes every dialog, and only the one on top', async ({ page }) => {
  const errors = await openApp(page);
  const openIds = () =>
    page.evaluate(() => _ESC_LAYERS.map(([id]) => id).filter(id => document.getElementById(id).matches('.open')));
  // Opened the way the app opens them (Remove Passkey needs a real passkey, so by its class).
  const dialogs = {
    createPwdOverlay: () => openCreatePwdModal(),
    upwdOverlay: () => openUpwdModal(),
    autoStopRecoveryOverlay: () => openAutoStopRecovery(),
    dayEditOverlay: () => openDayEditModal(todayKey()),
    weekReportOverlay: () => openWeekReport(0),
    weekPlanOverlay: () => openWeekPlanModal(),
    salaryOverlay: () => openSalaryCycle(),
    supportOverlay: () => openSupportModal(),
    bugOverlay: () => openBugReport(),
    whatsNewOverlay: () => openWhatsNew(),
    deleteProfileOverlay: () => openDeleteModal(),
    pkRemoveOverlay: () => document.getElementById('pkRemoveOverlay').classList.add('open'),
    logoutOverlay: () => openLogoutModal(),
    outsideShiftOverlay: () => showOutsideShiftModal(new Date()),
    continueWorkingOverlay: () => openContinueWorkingModal(new Date(), 3 * 3600),
    checkoutOverlay: () => showCheckoutModal('09:00 AM', new Date(), 9 * 3600),
    iosInstallSheet: () => openIosInstall()
  };
  for (const [id, open] of Object.entries(dialogs)) {
    await page.evaluate(open);
    await expect.poll(openIds, id).toEqual([id]);
    await page.keyboard.press('Escape');
    await expect.poll(openIds, `${id} after Escape`).toEqual([]);
  }
  // Nothing was started, ended or saved by closing them.
  expect(await state(page)).toBe('start');
  expect(await page.evaluate(() => dayLog(todayKey()))).toBeFalsy();

  // The time picker over Update Entry: one press closes the picker, the entry keeps its edits.
  await page.evaluate(() => {
    openDayEditModal(todayKey());
    document.getElementById('deStart').value = '09:10 AM';
    openTpModal('deStart', new MouseEvent('click'), 'Started');
  });
  expect(await openIds()).toEqual(['tpModal', 'dayEditOverlay']);
  await page.keyboard.press('Escape');
  expect(await openIds()).toEqual(['dayEditOverlay']);
  await expect(page.locator('#deStart')).toHaveValue('09:10 AM');
  await page.keyboard.press('Escape');
  expect(await openIds()).toEqual([]);

  // Contribute's list of UPI apps: the list first, then the dialog.
  await page.evaluate(() => {
    openSupportModal();
    document.getElementById('ctApps').removeAttribute('hidden');
  });
  await page.keyboard.press('Escape');
  expect(await openIds()).toEqual(['supportOverlay']);
  await page.keyboard.press('Escape');
  expect(await openIds()).toEqual([]);

  // Done for the Day while the timer runs: Escape is "Keep working".
  await page.locator('#calcBtn').click();
  await expect.poll(() => state(page)).toMatch(/running|done/);
  await page.evaluate(() => _openDayDone(9 * 3600));
  await page.keyboard.press('Escape');
  expect(await openIds()).toEqual([]);
  expect(await state(page)).toMatch(/running|done/);
  expect(errors).toEqual([]);
});

test('Contribute: the logo and "scan to pay" leave when the QR code could not load', async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => openSupportModal());
  await page.getByRole('button', { name: 'Donate' }).click();
  await expect(page.locator('.ct-qr-err')).toBeVisible();
  await expect(page.locator('.ct-qr-logo')).toBeHidden();
  await expect(page.locator('.ct-pay-line')).toBeHidden();
});

test('A tip never fades the start button it points at', async ({ page }) => {
  await openApp(page);
  for (const dark of [false, true]) {
    const [rest, tipped] = await page.evaluate(d => {
      document.documentElement.classList.toggle('dark', d);
      const b = document.getElementById('calcBtn');
      b.style.transition = 'none';
      const look = () => getComputedStyle(b).backgroundColor + ' ' + getComputedStyle(b).color;
      const before = look();
      b.classList.add('tip-target');
      const after = look();
      b.classList.remove('tip-target');
      return [before, after];
    }, dark);
    expect(tipped, dark ? 'dark' : 'light').toBe(rest);
  }
});

test('Tour while running: no "start your day" step, and Your Activity stays on today', async ({ page }) => {
  const errors = await openRunning(page, 120);
  await page.evaluate(() => {
    switchTab('settings');
    document.getElementById('setTabAbout').click();
    document.getElementById('tourBtn').click();
  });
  const pop = page.locator('.driver-popover');
  await expect(pop).toContainText('Know When to Leave');
  // The page moves by 18px while the first highlight is still on its way: the cut-out catches up.
  await page.evaluate(() => window.scrollBy(0, 18));
  const cutOutOff = (target = '.driver-active-element') =>
    page.evaluate(target => {
      const path = document.querySelector('.driver-overlay path');
      if (!path) return Infinity; // the highlight isn't drawn yet
      const hole = path.getAttribute('d').split('M')[2];
      const top = document.querySelector(target).getBoundingClientRect().top;
      return Math.abs(parseFloat(hole.split(/[ ,]/)[1]) - (top - 6)); // 6 = the tour's padding
    }, target);
  await expect.poll(() => cutOutOff()).toBeLessThan(1);
  // Synced hours redraw the list before the tour gets to it.
  await page.evaluate(() => renderHistory());
  for (let i = 0; i < 6 && !(await pop.innerText()).includes('Track Your Week'); i++) {
    await expect(pop).not.toContainText('when you begin work');
    await page.locator('.driver-popover-next-btn').click();
    await page.waitForTimeout(900); // the tour scrolls, then moves
  }
  await expect(pop).toContainText('Track Your Week');
  // How far today's row is from the top of the list, where the tour puts it.
  const rowOff = () =>
    page.evaluate(() => {
      const list = document.getElementById('wkRows').getBoundingClientRect();
      return Math.abs(document.querySelector('#wkRows .wk-row.today').getBoundingClientRect().top - list.top);
    });
  await expect.poll(rowOff).toBeLessThanOrEqual(1);
  const today = '#wkRows .wk-row.today';
  await expect.poll(() => cutOutOff(today)).toBeLessThan(1);
  // Redrawn again while it's highlighted, then the page moves: the cut-out stays on today.
  await page.evaluate(() => {
    renderHistory();
    window.scrollBy(0, 12);
  });
  await expect.poll(() => cutOutOff(today)).toBeLessThan(1);
  // Highlighting today once squeezed its whole week to nothing, and the cut-out sat on other days.
  const heights = await page.locator('#wkRows .wf-week').evaluateAll(w => w.map(x => x.offsetHeight));
  expect(Math.min(...heights)).toBeGreaterThan(300);
  expect(errors).toEqual([]);
});

test('Phones: the start time field shows its label and a typed time in full', async ({ page }) => {
  await openRunning(page, 120, PHONES[0]);
  const field = page.locator('#tpFreeInput');
  // The app's Inter isn't loaded in these tests. Verdana (DejaVu Sans on Linux) is wider,
  // so what fits here fits in the app, and every computer measures the same.
  await page.evaluate(() => document.documentElement.style.setProperty('--font', "Verdana, 'DejaVu Sans', sans-serif"));
  const spare = () =>
    field.evaluate(i => {
      const c = getComputedStyle(i);
      const pen = document.createElement('canvas').getContext('2d');
      // A real phone types at 16px (touch only, so not in this browser).
      pen.font = `${c.fontWeight} ${i.value ? '16px' : getComputedStyle(i, '::placeholder').fontSize} ${c.fontFamily}`;
      const room = i.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight);
      return room - pen.measureText(i.value || i.placeholder).width;
    });
  for (const size of [
    ...PHONES,
    { width: 360, height: 740 },
    { width: 412, height: 915 },
    { width: 430, height: 932 }
  ]) {
    await page.setViewportSize(size);
    await field.fill('');
    await expect(field).toHaveAttribute('placeholder', size.width < 420 ? 'Update Time' : 'Update Login Time');
    expect.soft(await spare(), `${size.width}px, label`).toBeGreaterThanOrEqual(0);
    await field.fill('1045');
    expect.soft(await spare(), `${size.width}px, typed time`).toBeGreaterThanOrEqual(0);
    const over = await page.evaluate(() => {
      const row = document.querySelector('.shift-combo');
      return row.scrollWidth - row.clientWidth;
    });
    expect(over, `${size.width}px, whole field`).toBeLessThanOrEqual(0);
    // Pause and its arrow are one button: same top, same height.
    const [pause, arrow] = await Promise.all(['#calcBtn', '#calcBtnChevron'].map(q => page.locator(q).boundingBox()));
    expect([arrow.y, arrow.height], `${size.width}px, Pause and its arrow`).toEqual([pause.y, pause.height]);
  }
});

test('"Time to head out" keeps its own line when 5pm opens in that minute', async ({ page }) => {
  await openRunning(page, 'target', PHONES[0]);
  await expect(page.locator('.cd-done')).toBeVisible();
  const overlap = await page.evaluate(
    () =>
      document.querySelector('.cd-done').getBoundingClientRect().bottom -
      document.querySelector('.rc-numbers').getBoundingClientRect().top
  );
  expect(overlap).toBeLessThanOrEqual(0);
});

test('Update Entry: buttons, tabs and the home bar each keep their space', async ({ page }) => {
  await openApp(page);
  for (const size of [{ width: 1280, height: 900 }, ...PHONES]) {
    await page.setViewportSize(size);
    await page.evaluate(() => {
      const d = new Date();
      d.setDate(d.getDate() - 1);
      openDayEditModal(dateKey(d));
    });
    const gap = await page.evaluate(() => {
      const foot = document.querySelector('#deMainPage .de-foot');
      const btn = [...foot.querySelectorAll('button')].find(b => b.offsetWidth);
      return btn.getBoundingClientRect().top - foot.getBoundingClientRect().top;
    });
    expect(gap, `${size.width}px`).toBeGreaterThan(8);
    const tabs = await page.evaluate(
      () =>
        document.getElementById('deTabs').getBoundingClientRect().top -
        document.getElementById('dayEditDesc').getBoundingClientRect().bottom
    );
    expect(tabs, `${size.width}px, subtitle to tabs`).toBeGreaterThan(8);
    await page.keyboard.press('Escape');
  }
  // No browser here has a home bar, so ask which rule sets the footer's bottom padding.
  const wins = await page.evaluate(() => {
    const foot = document.querySelector('#deMainPage .de-foot');
    const rules = [...document.styleSheets].flatMap(s => {
      try {
        return [...s.cssRules].flatMap(r => {
          if (!r.media) return r;
          return matchMedia(r.media.mediaText).matches ? [...r.cssRules] : [];
        });
      } catch {
        return [];
      }
    });
    const hit = rules.find(
      r => r.selectorText && foot.matches(r.selectorText) && r.style.paddingBottom.includes('safe-area-inset-bottom')
    );
    return hit?.style.getPropertyPriority('padding-bottom');
  });
  expect(wins).toBe('important');
});

test('Add to Home Screen shows the logo for the theme in use', async ({ page }) => {
  await openApp(page, PHONES[0]);
  for (const theme of ['dark', 'light']) {
    await page.evaluate(t => {
      document.documentElement.classList.toggle('dark', t === 'dark');
      openIosInstall();
    }, theme);
    await expect(page.locator('#installPromptLogo')).toHaveAttribute('src', new RegExp(`brand-${theme}\\.svg`));
  }
});

test('Onboarding: a very long first name wraps instead of being cut off', async ({ page }) => {
  await openApp(page);
  for (const size of [{ width: 1280, height: 900 }, ...PHONES]) {
    await page.setViewportSize(size);
    const over = await page.evaluate(() => {
      openOnboarding();
      _ob2.name = 'Wolfeschlegelsteinhausenbergerdorffwelt';
      _ob2Go(4, 1);
      const h = document.querySelector('.ob2-hero h2');
      return h.scrollWidth - h.clientWidth;
    });
    expect(over, `${size.width}px`).toBeLessThanOrEqual(0);
  }
});

test('Sign-in on a small phone: the six code boxes fit the form, and the ring fits each box', async ({ page }) => {
  await page.setViewportSize(PHONES[1]);
  await page.route(/supabase\.co|sentry\.io/, r => r.abort());
  await page.goto('/login.html');
  await expect(page.locator('.step').first()).toBeVisible();
  // The two-step screen without signing in: the page's own step links use data-go.
  await page.evaluate(() => {
    const b = document.createElement('button');
    b.dataset.go = 'twostep';
    document.querySelector('.step').append(b);
    b.click();
  });
  const otp = page.locator('.otp').last();
  await expect(otp.locator('.cell')).toHaveCount(6);
  const off = () =>
    otp.evaluate(o => {
      [...o.querySelectorAll('.cell input')].pop().focus(); // the page focuses the first box as it settles
      const last = [...o.querySelectorAll('.cell')].pop().getBoundingClientRect();
      const ring = o.querySelector('.ring').getBoundingClientRect();
      const form = o.parentElement.getBoundingClientRect();
      return Math.max(last.right - form.right, Math.abs(ring.left - last.left), Math.abs(ring.width - last.width));
    });
  await expect.poll(off).toBeLessThan(1);
});
