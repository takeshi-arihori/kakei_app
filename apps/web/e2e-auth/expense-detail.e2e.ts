import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { expect, test } from './support/browser-fixture';
import {
  activeParticipants,
  link,
  register,
  registerNumbered,
  rows,
} from './support/expense-page';
import {
  axeViolations,
  fitsWidth,
  heading,
  join,
  ownGroup,
  send,
  signInRecipient,
} from './support/group-overview-page';

const history = (page: Page) =>
  page
    .getByRole('region', { name: '変更の履歴', exact: true })
    .locator('ol > li');
/** 訂正の画面（#436）と取消の操作（#435）がまだないので、同じ同一Origin`/graphql`へ直接送って準備する。 */
const correct = (
  page: Page,
  input: Readonly<{
    groupId: string;
    expenseId: string;
    expectedVersion: number;
    amount: number;
    description: string;
    payerParticipantId: string;
    percentages: Readonly<Record<string, number>>;
    reason: string;
  }>,
) => {
  const { percentages, ...rest } = input;
  return send(
    page,
    'mutation ($input: CorrectExpenseInput!) { correctExpense(input: $input) { expenseId } }',
    {
      input: {
        ...rest,
        operationId: randomUUID(),
        occurredOn: '2026-01-31',
        allocations: Object.entries(percentages).map(
          ([participantId, percentage]) => ({ participantId, percentage }),
        ),
      },
    },
  );
};
const cancel = (
  page: Page,
  groupId: string,
  expenseId: string,
  expectedVersion: number,
) =>
  send(
    page,
    'mutation ($input: CancelExpenseInput!) { cancelExpense(input: $input) { expenseId } }',
    {
      input: { groupId, expenseId, expectedVersion, operationId: randomUUID() },
    },
  );

test('一覧の2ページ目から、訂正して取り消した支出の内容と履歴を確かめ、同じページへ戻れる', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  await join(page, recipient, groupId);
  const [owner, member] = await activeParticipants(page, groupId);
  const expenseId = await register(recipient, groupId, {
    amount: 1001,
    description: '合成の買い物',
    payer: owner,
    percentages: { [owner]: 50, [member]: 50 },
  });
  // 登録者とオーナーが1回ずつ変える。2人とも、同じ履歴をそれぞれの立場で見る。
  await correct(recipient, {
    groupId,
    expenseId,
    expectedVersion: 1,
    amount: 2000,
    description: '合成の買い物',
    payerParticipantId: owner,
    percentages: { [owner]: 60, [member]: 40 },
    reason: '合成の\u202e理由',
  });
  await cancel(page, groupId, expenseId, 2);
  const newer: string[] = [];
  for (let n = 0; n < 20; n++)
    newer.push(
      await register(page, groupId, {
        amount: 1,
        description: null,
        payer: owner,
        percentages: { [owner]: 100, [member]: 0 },
      }),
    );

  const requested: string[] = [];
  page.on('request', (request) => requested.push(request.url()));
  const secondPage = `/groups/${groupId}/expenses?after=${newer[0]}`;
  await page.goto(secondPage);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText('取消済み');
  await expect(rows(page)).toContainText('訂正あり');
  await expect(rows(page)).toContainText('2,000円');
  await link(page, '合成の買い物').click();
  await expect(page).toHaveURL(
    `/groups/${groupId}/expenses/${expenseId}?after=${newer[0]}`,
  );
  await expect(heading(page)).toHaveText('支出の詳細');
  const current = page.getByRole('region', {
    name: '合成の買い物',
    exact: true,
  });
  await expect(current).toContainText('取消済み');
  await expect(current).toContainText('訂正あり');
  await expect(current.getByRole('listitem')).toHaveText([
    '参加者1（あなた・オーナー） 60% 1,200円',
    '参加者2 40% 800円',
  ]);

  await expect(history(page).getByRole('heading')).toHaveText([
    '1. 登録',
    '2. 訂正',
    '3. 取消',
  ]);
  await expect(history(page).nth(0)).not.toContainText('操作した人');
  await expect(history(page).nth(1)).toContainText('操作した人参加者2');
  await expect(history(page).nth(1)).toContainText('合成の\u202e理由');
  await expect(history(page).nth(1)).toContainText('変わった項目金額、割合');
  await expect(history(page).nth(2)).toContainText(
    '操作した人参加者1（あなた・オーナー）',
  );
  await expect(history(page).nth(2)).toContainText('理由なし');
  const original = history(page).nth(0).locator('details');
  await expect(original.getByText('1,001円')).toBeHidden();
  await original.getByText('この版の内容', { exact: true }).click();
  await expect(original.getByText('1,001円')).toBeVisible();
  // 登録した本人にも、登録者がだれかは示さない。
  await recipient.goto(`/groups/${groupId}/expenses/${expenseId}`);
  await expect(history(recipient).nth(0)).not.toContainText('操作した人');
  await expect(history(recipient).nth(1)).toContainText(
    '操作した人参加者2（あなた）',
  );

  await page.reload();
  await link(page, '支出の一覧へ戻る').click();
  await expect(page).toHaveURL(secondPage);
  await expect(rows(page)).toHaveCount(1);
  // 詳細もServer間で読むので、BrowserはAPIへもGraphQLの転送へも送らない。
  expect(
    requested.filter(
      (url) =>
        new URL(url).origin !== 'http://localhost:3000' ||
        new URL(url).pathname === '/graphql',
    ),
  ).toEqual([]);
});

test('見られない支出は理由を区別せず、復元された古い詳細と一覧は読み直す', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const [expenseId] = await registerNumbered(page, groupId, 1);
  const path = `/groups/${groupId}/expenses`;
  const anonymous = await (await browser.newContext()).newPage();
  await anonymous.goto(`${path}/${expenseId}?after=${expenseId}`);
  await expect(anonymous).toHaveURL('/login');

  const outsider = await signInRecipient(browser, control);
  const cases: [Page, string][] = [
    [page, `${path}/${randomUUID()}`],
    [page, `${path}/synthetic`],
    [page, `/groups/${randomUUID()}/expenses/${expenseId}`],
    [outsider, `${path}/${expenseId}`],
    [outsider, `${path}/${randomUUID()}`],
  ];
  for (const [viewer, target] of cases) {
    await viewer.goto(target);
    await expect(heading(viewer)).toHaveText('この支出を表示できません');
    await expect(viewer.getByRole('main')).toHaveText(
      'この支出を表示できません支出の一覧から、選び直してください。支出の一覧へ戻る',
    );
  }

  await page.goto(path);
  await expect(rows(page)).not.toContainText('取消済み');
  await link(page, '合成の支出1').click();
  await expect(history(page)).toHaveCount(1);
  await cancel(page, groupId, expenseId, 1);
  await page.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent('pageshow', { persisted: true }),
    ),
  );
  await expect(history(page)).toHaveCount(2);
  // 支出が変わった後にBrowserの「戻る」で一覧へ戻っても、古い状態を見せない。
  await page.goBack();
  await expect(page).toHaveURL(path);
  await expect(rows(page)).toContainText('取消済み');
});

test('Keyboardだけで詳細へ移って版の内容を開け、axe違反がなく、320px幅と200%拡大ではみ出さない', async ({
  page,
  control,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const groupId = await ownGroup(page, control);
  const [me] = await activeParticipants(page, groupId);
  const expenseId = await register(page, groupId, {
    amount: 1,
    description: null,
    payer: me,
    percentages: { [me]: 100 },
  });
  await correct(page, {
    groupId,
    expenseId,
    expectedVersion: 1,
    amount: 2_147_483_647,
    description: 'x'.repeat(50),
    payerParticipantId: me,
    percentages: { [me]: 100 },
    reason: 'y'.repeat(50),
  });
  await cancel(page, groupId, expenseId, 2);
  /** 同じ要素へTabで移り、Focusの見え方と操作対象の大きさを確かめる。 */
  const tabTo = async (target: ReturnType<typeof link>) => {
    for (
      let n = 0;
      n < 8 && !(await target.evaluate((e) => e === document.activeElement));
      n++
    )
      await page.keyboard.press('Tab');
    await expect(target).toBeFocused();
    await expect(target).toHaveCSS('outline-style', 'solid');
    expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  };

  await page.goto(`/groups/${groupId}/expenses`);
  await expect(rows(page)).toContainText('取消済み');
  expect(await axeViolations(page)).toEqual([]);
  expect(await fitsWidth(page)).toBe(true);
  await page.screenshot({
    path: test.info().outputPath('expenses-marks-320.png'),
    fullPage: true,
  });
  await tabTo(link(page, 'x'.repeat(50)));
  await page.keyboard.press('Enter');
  await expect(heading(page)).toHaveText('支出の詳細');
  await tabTo(link(page, '支出の一覧へ戻る'));

  const corrected = history(page).nth(1);
  const summary = corrected.locator('summary');
  await tabTo(summary);
  await page.keyboard.press('Enter');
  await expect(corrected.locator('details')).toContainText('2,147,483,647円');
  await expect(corrected.locator('details dl')).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  expect(await fitsWidth(page)).toBe(true);
  await page.screenshot({
    path: test.info().outputPath('expense-detail-320.png'),
    fullPage: true,
  });

  await page.evaluate(() => {
    document.body.style.zoom = '2';
  });
  await page.setViewportSize({ width: 640, height: 900 });
  expect(await fitsWidth(page)).toBe(true);
  await page.evaluate(() => {
    document.body.style.zoom = '1';
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  expect(await fitsWidth(page)).toBe(true);
  await page.screenshot({
    path: test.info().outputPath('expense-detail-desktop.png'),
    fullPage: true,
  });
});
