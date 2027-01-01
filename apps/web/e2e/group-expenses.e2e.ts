import { expect, test } from '@playwright/test';

test('Productionの/groups/[groupId]/expensesはAPIへ接続せず、取得できない案内を出す', async ({
  page,
}) => {
  const path = '/groups/11111111-1111-4111-8111-111111111111/expenses';
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    '支出を表示できません',
  );
  await expect(
    page.getByRole('link', { name: '再読み込み', exact: true }),
  ).toHaveAttribute('href', path);
});

test('Productionの支出の詳細はAPIへ接続せず、取得できない案内を出す', async ({
  page,
}) => {
  const path =
    '/groups/11111111-1111-4111-8111-111111111111/expenses/22222222-2222-4222-8222-222222222222';
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    '支出を表示できません',
  );
  await expect(
    page.getByRole('link', { name: '再読み込み', exact: true }),
  ).toHaveAttribute('href', path);
});

test('Productionの登録画面はAPIへ接続せず、Formを出さない', async ({
  page,
}) => {
  const path = '/groups/11111111-1111-4111-8111-111111111111/expenses/new';
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    '登録画面を表示できません',
  );
  await expect(
    page.getByRole('link', { name: '再読み込み', exact: true }),
  ).toHaveAttribute('href', path);
  await expect(page.locator('form')).toHaveCount(0);
});

test('Productionの訂正画面はAPIへ接続せず、Formを出さない', async ({
  page,
}) => {
  const path =
    '/groups/11111111-1111-4111-8111-111111111111/expenses/22222222-2222-4222-8222-222222222222/correct';
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    '訂正の画面を表示できません',
  );
  await expect(
    page.getByRole('link', { name: '再読み込み', exact: true }),
  ).toHaveAttribute('href', path);
  await expect(page.locator('form')).toHaveCount(0);
});
