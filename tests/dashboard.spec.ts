import { test, expect } from '@playwright/test'
test.use({ channel: process.env.PW_CHANNEL || undefined, viewport: { width: 1440, height: 1000 } })
test('fleet operator walkthrough', async ({ page, request }) => {
  test.setTimeout(75000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('http://127.0.0.1:3000')
  await expect(page.locator('.cards h2').first()).toHaveText('200', { timeout: 30000 })
  await expect(page.locator('.pin').first()).toBeVisible()
  await expect(page.getByText('Live', { exact: true })).toBeVisible()
  await page.screenshot({ path: 'test-results/overview.png', fullPage: true })
  await page.getByRole('button', { name: 'Run scenario' }).click()
  await page.locator('.menu').getByText('Speeding').click()
  await expect(page.locator('.incident').filter({ hasText: 'Speeding' }).first()).toBeVisible({
    timeout: 12000,
  })
  await page.getByText('Idle vehicles near Sharjah?').click()
  await expect(page.locator('.refs button').first()).toBeVisible({ timeout: 20000 })
  await page.locator('.refs button').first().click()
  await expect(page.locator('.drawer')).toContainText('DXB-')
  await expect(page.locator('.drawer')).toContainText('fuel')
  await page.getByRole('button', { name: 'Performance', exact: true }).click()
  await expect(page.getByText('Pending cache writes')).toBeVisible()
  const base = 'http://127.0.0.1:4000/api/v1/'
  const now = Date.now()
  const history =
    base +
    'vehicles/DXB-0001/history?from=' +
    new Date(now - 3600000).toISOString() +
    '&to=' +
    new Date(now).toISOString() +
    '&limit=1'
  const r = await request.get(history)
  expect(r.ok(), await r.text()).toBe(true)
  const data = await r.json()
  expect(data.next).toBeTruthy()
  const next = await (await request.get(history + '&cursor=' + data.next)).json()
  expect(data.rows[0].event_id).not.toBe(next.rows[0].event_id)
  expect((await request.get(history + '&cursor=nonsense')).status()).toBe(400)
  expect((await request.get(base + 'vehicles/nearby?lat=25.346&lng=55.389')).ok()).toBe(true)
  const openapi = await (await request.get('http://127.0.0.1:4000/openapi.json')).json()
  expect(openapi.paths['/api/v1/vehicles/{id}/history']).toBeDefined()
  await page.getByRole('button', { name: 'Overview' }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByLabel('Find vehicle').fill('DXB-0042')
  await page.locator('.results button').first().click()
  await expect(page.locator('.drawer')).toContainText('DXB-0042')
  await page.getByLabel('Close details').click()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  expect(errors).toEqual([])
})
