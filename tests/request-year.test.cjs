// Run from the repository root with Playwright available:
// node --test tests/request-year.test.cjs
// Set CHROMIUM_PATH to use a system Chromium instead of Playwright's download.
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { resolve } = require('node:path');
const { before, after, test } = require('node:test');
const { chromium } = require('playwright');

const root = resolve(__dirname, '..');
const entry = 'https://semesterplanering.test/request.html';
const token = 'test-token-plus+amp&';
const legacyUrl = entry + '?' + new URLSearchParams({ token });
const dateInDecember = '2026-12-03T08:00:00+01:00';
const periods = { 2026: { start_week: 53, end_week: 53 }, 2027: { start_week: 1, end_week: 1 } };
const fixtureFiles = new Map([
  ['/request.html', 'text/html'],
  ['/css/style.css', 'text/css'],
  ['/js/calendar.js', 'text/javascript'],
  ['/js/request.js', 'text/javascript'],
]);

let browser;
before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
});
after(async () => { await browser?.close(); });

async function scenario(t, now = dateInDecember, { savedPeriods = periods, pending = {}, slowSubmit } = {}) {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 }, timezoneId: 'Europe/Stockholm' });
  t.after(() => page.close());
  await page.clock.setFixedTime(new Date(now));
  const calls = [];
  const requests = structuredClone(pending);
  await page.exposeFunction('testRpc', async (name, args) => {
    calls.push({ name, args });
    assert.equal(args.p_token, token);
    const year = args.p_year;
    let data = [];
    if (name === 'get_employee_by_token') data = [{ name: 'Testperson' }];
    else if (name === 'get_vacation_period_by_token' && savedPeriods[year]) data = [savedPeriods[year]];
    else if (name === 'get_employee_requests') data = requests[year] || [];
    else if (name === 'submit_vacation_request') {
      if (slowSubmit) await slowSubmit;
      (requests[year] ||= []).push({ week_number: args.p_week, day_number: args.p_day, status: 'pending' });
    } else if (name === 'cancel_vacation_request') {
      requests[year] = (requests[year] || []).filter(r => r.week_number !== args.p_week || r.day_number !== args.p_day);
    } else if (!['get_employee_schedule', 'get_leave_types_by_token', 'get_vacation_period_by_token'].includes(name)) {
      throw new Error('Unexpected RPC: ' + name);
    }
    return { data, error: null };
  });
  // Serve the real entry page and scripts; no request is sent to Supabase or GitHub.
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'cdn.jsdelivr.net') return route.fulfill({ contentType: 'text/javascript', body: '' });
    if (url.origin !== new URL(entry).origin) return route.abort();
    if (url.pathname === '/js/supabase-config.js') {
      return route.fulfill({ contentType: 'text/javascript', body: 'const db = { rpc: window.testRpc };' });
    }
    const contentType = fixtureFiles.get(url.pathname);
    if (!contentType) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType, body: await readFile(resolve(root, '.' + url.pathname)) });
  });
  return { page, calls };
}

async function displayedYear(page, year) {
  await page.getByRole('heading', { name: 'Semesterperiod ' + year, exact: true }).waitFor();
}
async function switchYear(page, year) {
  await page.getByLabel('Planeringsår').selectOption(String(year));
  await page.getByRole('button', { name: 'Visa år' }).click();
}

test('token-only link in December can show and submit a 2027 request', async t => {
  let finishSubmit;
  const slowSubmit = new Promise(resolve => { finishSubmit = resolve; });
  t.after(finishSubmit);
  const { page, calls } = await scenario(t, dateInDecember, {
    savedPeriods: { 2027: periods[2027] }, slowSubmit,
  });
  await page.goto(legacyUrl);
  await displayedYear(page, 2026);
  assert.match(await page.locator('#req-grid').innerText(), /Ingen semesterperiod.*2026/);
  const mark = calls.length;
  await switchYear(page, 2027);
  await displayedYear(page, 2027);
  assert.equal(new URL(page.url()).searchParams.get('token'), token);
  assert.equal(new URL(page.url()).searchParams.get('year'), '2027');
  assert.match(await page.locator('.req-week-head').innerText(), /Vecka 1/);
  assert.match(await page.locator('.req-week-dates').innerText(), /4.*10 jan/);
  assert.deepEqual(calls.slice(mark).filter(c => 'p_year' in c.args).map(c => c.args.p_year), [2027, 2027, 2027]);

  await page.locator('.req-day').first().click();
  assert.equal(calls.filter(c => c.name === 'submit_vacation_request').length, 0);
  await page.getByRole('button', { name: 'Skicka ansökan' }).click();
  assert.equal(await page.getByLabel('Planeringsår').isDisabled(), true);
  finishSubmit();
  await page.locator('.req-day.pending').waitFor();
  assert.deepEqual(calls.find(c => c.name === 'submit_vacation_request').args,
    { p_token: token, p_year: 2027, p_week: 1, p_day: 1, p_category: 0 });
  assert.equal(await page.getByLabel('Planeringsår').isEnabled(), true);
});

for (const day of ['01', '02', '03']) {
  test('January ' + day + ' still defaults to ISO week 53 of 2026', async t => {
    const { page, calls } = await scenario(t, '2027-01-' + day + 'T08:00:00+01:00');
    await page.goto(legacyUrl);
    await displayedYear(page, 2026);
    assert.match(await page.locator('.req-week-head').innerText(), /Vecka 53/);
    const today = page.locator('.req-day.is-today .req-day-num');
    assert.equal(await today.innerText(), String(Number(day)));
    assert.deepEqual(calls.filter(c => 'p_year' in c.args).map(c => c.args.p_year), [2026, 2026, 2026]);
  });
}

test('January 4 defaults to 2027; 2026 is still selectable and cancellations use that year', async t => {
  const { page, calls } = await scenario(t, '2027-01-04T08:00:00+01:00', {
    pending: { 2026: [{ week_number: 53, day_number: 5, status: 'pending' }] },
  });
  await page.goto(legacyUrl);
  await displayedYear(page, 2027);
  await switchYear(page, 2026);
  await displayedYear(page, 2026);
  const pending = page.locator('.req-day.pending');
  await pending.click();
  await page.getByRole('button', { name: 'Bekräfta', exact: true }).click();
  await pending.waitFor({ state: 'detached' });
  assert.deepEqual(calls.find(c => c.name === 'cancel_vacation_request').args,
    { p_token: token, p_year: 2026, p_week: 53, p_day: 5 });
});

test('changing year warns before dropping unsent selections and carries no dates over', async t => {
  const { page, calls } = await scenario(t);
  await page.goto(legacyUrl);
  await displayedYear(page, 2026);
  await page.locator('.req-day').first().click();
  await switchYear(page, 2027);
  const dialog = page.getByRole('dialog');
  assert.match(await dialog.innerText(), /markerade dagar har inte skickats/);
  await dialog.getByRole('button', { name: 'Avbryt', exact: true }).last().click();
  assert.equal(await page.getByLabel('Planeringsår').inputValue(), '2026');
  assert.equal(await page.locator('.req-day.selected').count(), 1);
  await switchYear(page, 2027);
  await dialog.getByRole('button', { name: 'Bekräfta', exact: true }).click();
  await displayedYear(page, 2027);
  assert.equal(await page.locator('.req-day.selected').count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Skicka ansökan' }).isDisabled(), true);
  assert.equal(calls.some(c => c.name === 'submit_vacation_request'), false);
});

test('invalid years fall back safely and the picker fits a narrow mobile viewport', async t => {
  const { page, calls } = await scenario(t);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(legacyUrl + '&year=9999');
  await displayedYear(page, 2026);
  const picker = page.getByLabel('Planeringsår');
  assert.equal(await picker.inputValue(), '2026');
  assert.deepEqual(await picker.locator('option').evaluateAll(options => options.map(o => o.value)),
    ['2025', '2026', '2027', '2028']);
  for (const control of [picker, page.getByRole('button', { name: 'Visa år' })]) {
    const box = await control.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 320 && box.height >= 44);
  }
  assert.equal(calls.some(c => c.args.p_year === 9999), false);
});
