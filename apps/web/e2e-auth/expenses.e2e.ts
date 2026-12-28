import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { expect, test } from './support/browser-fixture';
import {
  axeViolations,
  fitsWidth,
  heading,
  join,
  openOverview,
  ownGroup,
  send,
  signInRecipient,
} from './support/group-overview-page';

const rows = (page: Page) =>
  page
    .getByRole('region', { name: '登録の新しい順', exact: true })
    .locator('ol > li');
const link = (page: Page, name: string) =>
  page.getByRole('link', { name, exact: true });
const activeParticipants = async (page: Page, groupId: string) =>
  (
    await send<{
      group: { activeParticipants: { participantId: string }[] };
    }>(
      page,
      'query ($groupId: ID!) { group(groupId: $groupId) { activeParticipants { participantId } } }',
      { groupId },
    )
  ).group.activeParticipants.map(({ participantId }) => participantId);
/** 一覧の準備だけなので、登録画面を通さず、同じ同一Origin`/graphql`へ直接送って登録する。 */
const register = async (
  page: Page,
  groupId: string,
  input: Readonly<{
    amount: number;
    description: string | null;
    payer: string;
    percentages: Readonly<Record<string, number>>;
  }>,
) =>
  (
    await send<{ registerExpense: { expenseId: string } }>(
      page,
      'mutation ($input: RegisterExpenseInput!) { registerExpense(input: $input) { expenseId } }',
      {
        input: {
          groupId,
          operationId: randomUUID(),
          occurredOn: '2026-01-31',
          amount: input.amount,
          description: input.description,
          payerParticipantId: input.payer,
          allocations: Object.entries(input.percentages).map(
            ([participantId, percentage]) => ({ participantId, percentage }),
          ),
        },
      },
    )
  ).registerExpense.expenseId;
const registerNumbered = async (
  page: Page,
  groupId: string,
  count: number,
): Promise<string[]> => {
  const [me] = await activeParticipants(page, groupId);
  const ids: string[] = [];
  for (let n = 1; n <= count; n++)
    ids.push(
      await register(page, groupId, {
        amount: n,
        description: `合成の支出${n}`,
        payer: me,
        percentages: { [me]: 100 },
      }),
    );
  return ids;
};

test('未ログインの支出一覧は戻り先URLなしでログイン画面へ移る', async ({
  page,
}) => {
  await page.goto(`/groups/${randomUUID()}/expenses?after=${randomUUID()}`);
  await expect(page).toHaveURL('/login');
  expect(new URL(page.url()).search).toBe('');
});

test('概要から一覧へ移り、同じ支出を2人の参加者がそれぞれの立場で確かめられる', async ({
  page,
  control,
  browser,
}) => {
  const requested: string[] = [];
  page.on('request', (request) => requested.push(request.url()));
  const groupId = await ownGroup(page, control);
  await openOverview(page, groupId);
  await link(page, '支出の一覧を見る').click();
  await expect(page).toHaveURL(`/groups/${groupId}/expenses`);
  await expect(heading(page)).toHaveText('グループの支出');
  await expect(page.getByText('まだ支出はありません。')).toBeVisible();

  const recipient = await signInRecipient(browser, control);
  await join(page, recipient, groupId);
  const [owner, member] = await activeParticipants(page, groupId);
  // 右から左へ書かせる文字を含めても、金額などの表示を崩さない。
  await register(page, groupId, {
    amount: 1001,
    description: '合成の\u202e買い物',
    payer: member,
    percentages: { [owner]: 50, [member]: 50 },
  });
  await register(recipient, groupId, {
    amount: 2000,
    description: null,
    payer: owner,
    percentages: { [owner]: 0, [member]: 100 },
  });

  requested.length = 0;
  await page.reload();
  await expect(rows(page)).toHaveCount(2);
  const [latest, first] = [rows(page).nth(0), rows(page).nth(1)];
  await expect(latest.getByRole('heading')).toHaveText('内容なし');
  await expect(latest).toContainText('支払った人参加者1（あなた・オーナー）');
  await expect(latest.getByRole('listitem')).toHaveText([
    '参加者1（あなた・オーナー） 0% 0円',
    '参加者2 100% 2,000円',
  ]);
  await expect(first.getByRole('heading')).toHaveText('合成の\u202e買い物');
  await expect(first).toContainText('1,001円');
  await expect(first).toContainText('2026/01/31');
  await expect(first).toContainText('支払った人参加者2');
  // 端数の1円はAPIが決めた支払者の負担になる。
  await expect(first.getByRole('listitem')).toHaveText([
    '参加者1（あなた・オーナー） 50% 500円',
    '参加者2 50% 501円',
  ]);
  // 一覧はServer間で読むので、BrowserはAPIへもGraphQLの転送へも送らない。
  expect(
    requested.filter(
      (url) =>
        new URL(url).origin !== 'http://localhost:3000' ||
        new URL(url).pathname === '/graphql',
    ),
  ).toEqual([]);

  await recipient.goto(`/groups/${groupId}/expenses`);
  await expect(rows(recipient)).toHaveCount(2);
  await expect(rows(recipient).nth(1).getByRole('listitem')).toHaveText([
    '参加者1（オーナー） 50% 500円',
    '参加者2（あなた） 50% 501円',
  ]);

  await link(page, 'グループの概要へ戻る').click();
  await expect(heading(page)).toHaveText('グループの概要');
});

test('20件ずつ重複も欠けもなく読め、戻る・再読込で同じ位置に戻る', async ({
  page,
  control,
}) => {
  const groupId = await ownGroup(page, control);
  const path = `/groups/${groupId}/expenses`;
  const ids = await registerNumbered(page, groupId, 21);
  const names = Array.from({ length: 21 }, (_, n) => `合成の支出${21 - n}`);
  await page.goto(path);
  await expect(rows(page).getByRole('heading')).toHaveText(names.slice(0, 20));
  await expect(link(page, '先頭へ戻る')).toHaveCount(0);

  await link(page, '次の20件').click();
  await expect(page).toHaveURL(`${path}?after=${ids[1]}`);
  await expect(rows(page).getByRole('heading')).toHaveText(names.slice(20));
  await expect(heading(page)).toBeInViewport();
  await expect(link(page, '次の20件')).toHaveCount(0);
  await page.reload();
  await expect(rows(page).getByRole('heading')).toHaveText(names.slice(20));

  await page.goBack();
  await expect(rows(page).getByRole('heading')).toHaveText(names.slice(0, 20));
  await page.goForward();
  await expect(rows(page)).toHaveCount(1);
  await link(page, '先頭へ戻る').click();
  await expect(page).toHaveURL(path);
  await expect(rows(page)).toHaveCount(20);
});

test('位置の誤りは先頭へ案内し、見られないGroupの有無や支出の有無を示さない', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const path = `/groups/${groupId}/expenses`;
  const [expenseId] = await registerNumbered(page, groupId, 1);
  await page.goto(`${path}?after=${expenseId}`);
  await expect(page.getByText('これより前の支出はありません。')).toBeVisible();

  for (const position of [randomUUID(), 'synthetic', '']) {
    await page.goto(`${path}?after=${position}`);
    await expect(heading(page)).toHaveText('続きを表示できません');
  }
  await link(page, '先頭へ戻る').click();
  await expect(rows(page)).toHaveCount(1);

  const outsider = await signInRecipient(browser, control);
  for (const target of [
    path,
    `${path}?after=${expenseId}`,
    `${path}?after=${randomUUID()}`,
    `/groups/${randomUUID()}/expenses`,
    `/groups/synthetic/expenses?after=${expenseId}`,
  ]) {
    await outsider.goto(target);
    await expect(heading(outsider)).toHaveText('このグループを表示できません');
    await expect(outsider.getByText('合成の支出')).toHaveCount(0);
  }
  // 位置の形式はGroupより先に検査される。実在・不在・見られるGroupで同じ案内なので、Groupの有無は分からない。
  for (const target of [path, `/groups/${randomUUID()}/expenses`])
    for (const position of ['synthetic', '']) {
      await outsider.goto(`${target}?after=${position}`);
      await expect(heading(outsider)).toHaveText('続きを表示できません');
    }
});

test('Keyboardだけでページを移れ、axe違反がなく、320px幅と200%拡大ではみ出さない', async ({
  page,
  control,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const groupId = await ownGroup(page, control);
  const [me] = await activeParticipants(page, groupId);
  await registerNumbered(page, groupId, 20);
  await register(page, groupId, {
    amount: 2_147_483_647,
    description: 'x'.repeat(50),
    payer: me,
    percentages: { [me]: 100 },
  });
  await page.goto(`/groups/${groupId}/expenses`);
  await expect(rows(page)).toHaveCount(20);
  await expect(rows(page).first()).toContainText('2,147,483,647円');
  expect(await axeViolations(page)).toEqual([]);
  expect(await fitsWidth(page)).toBe(true);
  await page.screenshot({
    path: test.info().outputPath('expenses-320.png'),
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
    path: test.info().outputPath('expenses-desktop.png'),
  });

  const next = link(page, '次の20件');
  for (
    let n = 0;
    n < 12 && !(await next.evaluate((e) => e === document.activeElement));
    n++
  )
    await page.keyboard.press('Tab');
  await expect(next).toBeFocused();
  await expect(next).toHaveCSS('outline-style', 'solid');
  expect((await next.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await page.keyboard.press('Enter');
  await expect(rows(page)).toHaveCount(1);
  expect(await axeViolations(page)).toEqual([]);
  expect(
    (await link(page, '先頭へ戻る').boundingBox())?.height,
  ).toBeGreaterThanOrEqual(44);
});

test('「戻る」で復元された古い一覧は読み直す', async ({ page, control }) => {
  const groupId = await ownGroup(page, control);
  await page.goto(`/groups/${groupId}/expenses`);
  await expect(page.getByText('まだ支出はありません。')).toBeVisible();
  await registerNumbered(page, groupId, 1);
  await page.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent('pageshow', { persisted: true }),
    ),
  );
  await expect(rows(page)).toHaveCount(1);
});
