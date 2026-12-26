import { expect, test, type Page } from '@playwright/test';

/** Opens a bundled sample and waits until its circuit is running. */
async function openSample(page: Page, id: string): Promise<void> {
  await page.goto(`/#sample=${id}`);
  await expect(page.locator('#work')).toBeVisible();
  await expect(page.locator('.summary-line')).toContainText('Found');
}

async function inspect(page: Page, partName: string): Promise<void> {
  await page.locator('.part-row', { hasText: partName }).first().click();
  await expect(page.locator('#inspector')).toBeVisible();
}

/** Draws a polyline on the drawing pad with the mouse, in fractions of the pad's width. */
async function stroke(page: Page, pts: [number, number][]): Promise<void> {
  const box = (await page.locator('#pad-canvas').boundingBox())!;
  const at = ([x, y]: [number, number]): [number, number] => [box.x + x * box.width, box.y + y * box.width];
  await page.mouse.move(...at(pts[0]!));
  await page.mouse.down();
  for (let k = 1; k < pts.length; k++) {
    const [ax, ay] = pts[k - 1]!;
    const [bx, by] = pts[k]!;
    for (let t = 1; t <= 12; t++) await page.mouse.move(...at([ax + ((bx - ax) * t) / 12, ay + ((by - ay) * t) / 12]));
  }
  await page.mouse.up();
}

test('loads cleanly, with nothing fetched from elsewhere', async ({ page }) => {
  const errors: string[] = [];
  const outside: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('request', (r) => {
    if (!r.url().startsWith('http://localhost:4173') && !r.url().startsWith('blob:') && !r.url().startsWith('data:'))
      outside.push(r.url());
  });
  await page.goto('/');
  await expect(page).toHaveTitle(/Graphite/);
  await expect(page.locator('.sample')).toHaveCount(6);
  for (const id of ['led', 'parallel', 'short', 'timer', 'series', 'polarity']) await openSample(page, id);
  expect(errors).toEqual([]);
  expect(outside).toEqual([]);
});

test('the LED sample lights its LED, and a smaller resistor burns it out', async ({ page }) => {
  await openSample(page, 'led');
  for (const name of ['an LED', 'a resistor', 'a battery'])
    await expect(page.locator('.summary-line')).toContainText(name);
  await expect(page.locator('#warnings .warning')).toHaveCount(0);
  await inspect(page, 'LED');
  await expect(page.locator('#inspector .readings')).toContainText('mA');
  await inspect(page, 'Resistor');
  await page.locator('#r-input').fill('10');
  await page.locator('#r-input').press('Enter');
  await expect(page.locator('#warnings')).toContainText('The LED will burn out');
  await expect(page.locator('#warnings')).toContainText('Add a 120 Ω resistor in series with it.');
  await page.locator('#r-input').fill('1k');
  await page.locator('#r-input').press('Enter');
  await expect(page.locator('#warnings .warning')).toHaveCount(0);
  await page.locator('#r-input').fill('lots');
  await page.locator('#r-input').press('Enter');
  await expect(page.locator('#r-input')).toHaveAttribute('aria-invalid', 'true');
});

test('the short-circuit sample is flagged', async ({ page }) => {
  await openSample(page, 'short');
  await expect(page.locator('#warnings')).toContainText('Short circuit');
});

test('the timer sample: closing the switch starts the clock', async ({ page }) => {
  await openSample(page, 'timer');
  await expect(page.locator('#clock')).toBeVisible();
  await inspect(page, 'Switch');
  const closeOrOpen = page.locator('#inspector button', { hasText: /the switch/ });
  const before = await closeOrOpen.textContent();
  await closeOrOpen.click();
  await expect(page.locator('#inspector button', { hasText: /the switch/ })).not.toHaveText(before!);
  const t0 = await page.locator('#clock').textContent();
  await page.waitForTimeout(800);
  await expect(page.locator('#clock')).not.toHaveText(t0!);
});

test('a part can be turned round, changed into another kind, or removed', async ({ page }) => {
  await openSample(page, 'polarity');
  await inspect(page, 'LED');
  await page.locator('#inspector button', { hasText: 'Turn round' }).click();
  await page.locator('#inspector .chip', { hasText: 'Lamp' }).click();
  await expect(page.locator('#inspector h3')).toHaveText('Lamp');
  await page.locator('#inspector button', { hasText: 'Not a part' }).click();
  await expect(page.locator('#inspector')).toBeHidden();
  await expect(page.locator('.part-row', { hasText: 'Lamp' })).toHaveCount(0);
});

test('a photo can be uploaded from a file', async ({ page }) => {
  await page.goto('/');
  await page.locator('#photo-input').setInputFiles('public/samples/series.jpg');
  await expect(page.locator('#work')).toBeVisible();
  await expect(page.locator('.summary-line')).toContainText('Found');
  await page.locator('#home').click();
  await expect(page.locator('#start')).toBeVisible();
});

test('a circuit drawn on the screen pad is read and runs', async ({ page }) => {
  await page.goto('/');
  await page.locator('#open-pad').click();
  await expect(page.locator('#pad-run')).toBeDisabled();
  const [x0, x1, y0, y1, xm] = [0.25, 0.75, 0.08, 0.36, 0.5];
  const r = 0.035;
  const g = 0.012;
  // Wires, leaving gaps for a lamp on top and a cell at the bottom.
  await stroke(page, [
    [xm + r, y0],
    [x1, y0],
    [x1, y1],
    [xm + g, y1],
  ]);
  await stroke(page, [
    [xm - g, y1],
    [x0, y1],
    [x0, y0],
    [xm - r, y0],
  ]);
  // The lamp: a circle with a cross in it.
  await stroke(
    page,
    Array.from({ length: 33 }, (_, k): [number, number] => [
      xm + r * Math.cos((2 * Math.PI * k) / 32),
      y0 + r * Math.sin((2 * Math.PI * k) / 32),
    ]),
  );
  const d = 0.7 * r;
  await stroke(page, [
    [xm - d, y0 - d],
    [xm + d, y0 + d],
  ]);
  await stroke(page, [
    [xm - d, y0 + d],
    [xm + d, y0 - d],
  ]);
  // The cell: a long plate and a short one.
  await stroke(page, [
    [xm + g, y1 - 0.05],
    [xm + g, y1 + 0.05],
  ]);
  await stroke(page, [
    [xm - g, y1 - 0.025],
    [xm - g, y1 + 0.025],
  ]);
  await expect(page.locator('#pad-run')).toBeEnabled();
  await page.locator('#pad-run').click();
  await expect(page.locator('#work')).toBeVisible();
  await expect(page.locator('.summary-line')).toContainText(/Found (a battery and a lamp|a lamp and a battery)/);
  await inspect(page, 'Lamp');
  await expect(page.locator('#inspector .readings')).toContainText('mA');
});

test('works at phone size', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openSample(page, 'parallel');
  const view = (await page.locator('#view').boundingBox())!;
  expect(view.width).toBeLessThanOrEqual(390);
  expect(view.height).toBeGreaterThan(200);
  await inspect(page, 'Lamp');
});

test('runs inside a sandboxed frame where storage is blocked', async ({ page }) => {
  await page.goto('/');
  await page.setContent(
    '<iframe id="f" sandbox="allow-scripts" src="http://localhost:4173/#sample=led" style="width:1200px;height:760px"></iframe>',
  );
  const frame = page.frameLocator('#f');
  await expect(frame.locator('.summary-line')).toContainText('Found');
  await frame.locator('.part-row', { hasText: 'Resistor' }).click();
  await expect(frame.locator('#inspector')).toBeVisible();
});
