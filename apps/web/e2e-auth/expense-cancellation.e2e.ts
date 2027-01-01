import type { Page } from '@playwright/test';
import { expect, signInAgain, test } from './support/browser-fixture';
import {
  activeParticipants,
  cancel,
  correct,
  history,
  link,
  register,
  rows,
} from './support/expense-page';
import {
  axeViolations,
  fitsWidth,
  heading,
  interceptOnce,
  join,
  ownGroup,
  publicError,
  signInRecipient,
  uuidV4,
} from './support/group-overview-page';

const operation = 'CancelExpense';
const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true });
const dialog = (page: Page) =>
  page.getByRole('dialog', { name: '支出を取り消しますか？', exact: true });
const confirm = (page: Page) =>
  dialog(page).getByRole('button', { name: '支出を取り消す', exact: true });
const reason = (page: Page) => page.getByLabel('理由（任意）', { exact: true });
const notice = (page: Page) =>
  page.locator('.expense-cancellation > [aria-live]');
const current = (page: Page) =>
  page.getByRole('region', { name: '合成の買い物', exact: true });

/** 画面が送った取消だけを記録する。準備用の`send`はOperation名を付けないので混ざらない。 */
const record = (page: Page) => {
  const inputs: Record<string, unknown>[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname !== '/graphql') return;
    const body = request.postDataJSON() as {
      operationName?: string;
      variables: { input: Record<string, unknown> };
    };
    if (body.operationName === operation) inputs.push(body.variables.input);
  });
  return inputs;
};
const registerOne = async (page: Page, groupId: string) => {
  const ids = await activeParticipants(page, groupId);
  return register(page, groupId, {
    amount: 2000,
    description: '合成の買い物',
    payer: ids[0],
    percentages: Object.fromEntries(
      ids.map((id, index) => [id, index === 0 ? 100 : 0]),
    ),
  });
};
const openDetail = async (page: Page, groupId: string, expenseId: string) => {
  await page.goto(`/groups/${groupId}/expenses/${expenseId}`);
  await expect(heading(page)).toHaveText('支出の詳細');
};
const openDialog = async (page: Page) => {
  await button(page, '支出を取り消す').click();
  await expect(button(page, 'やめる')).toBeFocused();
};
/** APIでは成立したのに、Browserへは結果不明として届くことを再現する。 */
const loseResponse = (page: Page) =>
  interceptOnce(page, operation, async (route) => {
    const response = await route.fetch();
    expect(await response.json()).not.toHaveProperty('errors');
    await route.fulfill(publicError('SERVICE_UNAVAILABLE'));
  });
/**
 * 退出の公開操作がまだないので、Serverが「退出した人を含む」と判定した画面を再現する。
 * ServerがBrowserへ渡す値（Next.jsの`__next_f`）の1項目だけを変える。判定そのものはUnit Testで確かめる。
 */
const pretendLeftParticipant = (page: Page) =>
  page.addInitScript(() => {
    const flight: unknown[] = [];
    let push: (...entries: unknown[]) => unknown = Array.prototype.push;
    // Next.jsは後から`push`を置き換えるので、どちらの`push`にも変えた値を渡す。
    Object.defineProperty(flight, 'push', {
      get:
        () =>
        ([kind, text]: [number, unknown]) =>
          push.call(flight, [
            kind,
            typeof text === 'string'
              ? text.replace(
                  '"includesLeftParticipant":false',
                  '"includesLeftParticipant":true',
                )
              : text,
          ]),
      set: (next: typeof push) => {
        push = next;
      },
    });
    Object.assign(window, { __next_f: flight });
  });
const expectCancelled = async (page: Page) => {
  await expect(current(page)).toContainText('取消済み');
  await expect(history(page).last().getByRole('heading')).toHaveText('2. 取消');
  await expect(button(page, '支出を取り消す')).toHaveCount(0);
};

test('オーナーでない登録者が理由を添えて取り消し、詳細と来た一覧に反映される。関係のない参加者には操作を出さない', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  await join(page, recipient, groupId);
  // オーナーが登録した支出は、もう1人の参加者には取り消せない。
  const ofOwner = await registerOne(page, groupId);
  await openDetail(recipient, groupId, ofOwner);
  await expect(history(recipient)).toHaveCount(1);
  await expect(recipient.getByRole('main').getByRole('button')).toHaveCount(0);

  const expenseId = await registerOne(recipient, groupId);
  const after = await registerOne(page, groupId);
  const list = `/groups/${groupId}/expenses?after=${after}`;
  await recipient.goto(list);
  await expect(rows(recipient)).toHaveCount(2);
  await link(recipient, '合成の買い物').first().click();
  const inputs = record(recipient);
  const urls: string[] = [];
  recipient.on('request', (request) => urls.push(request.url()));
  await openDialog(recipient);
  await expect(dialog(recipient)).toContainText('2,000円');
  await expect(dialog(recipient)).not.toContainText('退出した人');
  await dialog(recipient).getByText('理由を書く（任意）').click();
  await reason(recipient).fill('　合成の二重登録 ');
  // 取り消せない操作なので、理由の欄のEnterでは送らない。
  await reason(recipient).press('Enter');
  await confirm(recipient).click();
  await expect(notice(recipient)).toHaveText('支出を取り消しました。');
  await expect(notice(recipient)).toBeFocused();
  await expect(notice(recipient)).toBeInViewport();
  await expectCancelled(recipient);
  await expect(history(recipient).last()).toContainText(
    '操作した人参加者2（あなた）',
  );
  await expect(history(recipient).last()).toContainText('理由合成の二重登録');
  expect(inputs).toEqual([
    {
      groupId,
      expenseId,
      operationId: expect.stringMatching(uuidV4),
      expectedVersion: 1,
      reason: '合成の二重登録',
    },
  ]);
  for (const secret of ['二重登録', String(inputs[0].operationId)])
    expect(
      urls.filter((url) => decodeURIComponent(url).includes(secret)),
    ).toEqual([]);

  await link(recipient, '支出の一覧へ戻る').click();
  await expect(recipient).toHaveURL(list);
  await expect(rows(recipient).first()).toContainText('取消済み');
});

test('オーナーが理由なしで取り消せる。送信中は二重に送らず、閉じられず、「戻る」でも古い一覧を見せない', async ({
  page,
  control,
}) => {
  const groupId = await ownGroup(page, control);
  const expenseId = await registerOne(page, groupId);
  await page.goto(`/groups/${groupId}/expenses`);
  await link(page, '合成の買い物').click();
  const inputs = record(page);
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  await interceptOnce(page, operation, async (route) => {
    await held;
    await route.continue();
  });
  await openDialog(page);
  await confirm(page).dblclick();
  await expect.poll(() => inputs.length).toBe(1);
  await expect(dialog(page)).toContainText('支出を取り消しています。');
  await expect(confirm(page)).toBeDisabled();
  await expect(button(page, 'やめる')).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeVisible();
  release();
  await expect(notice(page)).toBeFocused();
  await expectCancelled(page);
  await expect(history(page).last()).toContainText('理由なし');
  expect(inputs).toHaveLength(1);
  expect(inputs[0]).toMatchObject({ expenseId, reason: null });
  await page.goBack();
  await expect(rows(page)).toContainText('取消済み');
});

test('先に取り消されていたら、取り消さずに最新の履歴を見せる', async ({
  page,
  control,
}) => {
  const groupId = await ownGroup(page, control);
  const expenseId = await registerOne(page, groupId);
  await openDetail(page, groupId, expenseId);
  await openDialog(page);
  await cancel(page, groupId, expenseId, 1);
  await confirm(page).click();
  await expect(notice(page)).toContainText(
    '先に変更されていたため、取り消しませんでした。',
  );
  await expect(notice(page)).toBeFocused();
  await expectCancelled(page);
  await expect(history(page)).toHaveCount(2);
});

test('先に訂正されていたら取り消さずに最新を見せ、新しい版を見た上で取り消し直せる', async ({
  page,
  control,
}) => {
  const groupId = await ownGroup(page, control);
  const expenseId = await registerOne(page, groupId);
  const [me] = await activeParticipants(page, groupId);
  await openDetail(page, groupId, expenseId);
  const inputs = record(page);
  await openDialog(page);
  await correct(page, {
    groupId,
    expenseId,
    expectedVersion: 1,
    amount: 3000,
    description: '合成の買い物',
    payerParticipantId: me,
    percentages: { [me]: 100 },
    reason: '合成の訂正',
  });
  await confirm(page).click();
  await expect(notice(page)).toContainText(
    '先に変更されていたため、取り消しませんでした。',
  );
  await expect(history(page)).toHaveCount(2);
  await expect(current(page)).toContainText('3,000円');
  await openDialog(page);
  await expect(dialog(page)).toContainText('3,000円');
  await confirm(page).click();
  await expect(notice(page)).toHaveText('支出を取り消しました。');
  await expect(history(page)).toHaveCount(3);
  await expect(history(page).last().getByRole('heading')).toHaveText('3. 取消');
  expect(inputs.map(({ expectedVersion }) => expectedVersion)).toEqual([1, 2]);
  expect(inputs[1].operationId).not.toBe(inputs[0].operationId);
});

test('成立した後に結果が届かなくても、同じ操作の再試行で確定し、履歴は1つだけ増える', async ({
  page,
  control,
}) => {
  const groupId = await ownGroup(page, control);
  const expenseId = await registerOne(page, groupId);
  await openDetail(page, groupId, expenseId);
  const inputs = record(page);
  await loseResponse(page);
  await openDialog(page);
  await dialog(page).getByText('理由を書く（任意）').click();
  await reason(page).fill('合成の理由');
  await confirm(page).click();
  const retry = button(page, 'もう一度試す');
  await expect(retry).toBeFocused();
  await expect(dialog(page).getByRole('alert')).toContainText(
    '取り消せたか確認できませんでした。',
  );
  await expect(reason(page)).not.toBeEditable();
  await retry.click();
  await expect(notice(page)).toHaveText('支出を取り消しました。');
  await expectCancelled(page);
  await expect(history(page)).toHaveCount(2);
  expect(inputs).toHaveLength(2);
  expect(inputs[1]).toEqual(inputs[0]);
});

test('結果が分からないまま「やめて最新を確認する」を選ぶと、取り消されていたかを詳細で確かめられる', async ({
  page,
  control,
}) => {
  const groupId = await ownGroup(page, control);
  const expenseId = await registerOne(page, groupId);
  await openDetail(page, groupId, expenseId);
  const inputs = record(page);
  // 1回目は届かず、2回目は成立したのに結果が届かない。
  await interceptOnce(page, operation, (route) => route.abort());
  await openDialog(page);
  await confirm(page).click();
  await button(page, 'やめて最新を確認する').click();
  await expect(notice(page)).toContainText(
    'すでに取り消されている可能性があります。',
  );
  await expect(notice(page)).toBeFocused();
  await expect(button(page, '支出を取り消す')).toBeEnabled();
  await expect(history(page)).toHaveCount(1);

  await loseResponse(page);
  await openDialog(page);
  await expect(notice(page)).toHaveText('');
  await confirm(page).click();
  await button(page, 'やめて最新を確認する').click();
  await expectCancelled(page);
  expect(inputs).toHaveLength(2);
  expect(inputs[1].operationId).not.toBe(inputs[0].operationId);
});

test('確認の間に見られない利用者へ替わったら、取り消さずに案内へ替わる。未ログインならログイン画面へ移る', async ({
  page,
  control,
}) => {
  const groupId = await ownGroup(page, control);
  const expenseId = await registerOne(page, groupId);
  await openDetail(page, groupId, expenseId);
  const inputs = record(page);
  await openDialog(page);
  await signInAgain(page, control, 'recipient');
  await confirm(page).click();
  await expect(heading(page)).toHaveText('この支出を表示できません');
  await expect(page.getByRole('main')).toBeFocused();
  expect(inputs).toHaveLength(1);

  await signInAgain(page, control);
  await openDetail(page, groupId, expenseId);
  await expect(history(page)).toHaveCount(1);
  await openDialog(page);
  await page.context().clearCookies();
  await confirm(page).click();
  await expect(page).toHaveURL('/login');
  expect(inputs).toHaveLength(1);
});

test('Keyboardだけで誤りを直して取り消せ、axe違反がなく、320px幅と200%拡大ではみ出さない', async ({
  page,
  control,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const groupId = await ownGroup(page, control);
  const expenseId = await registerOne(page, groupId);
  await pretendLeftParticipant(page);
  await openDetail(page, groupId, expenseId);
  const inputs = record(page);
  const opener = button(page, '支出を取り消す');
  const tabTo = async (target: ReturnType<typeof button>) => {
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
  await expect(opener).toBeEnabled();
  await tabTo(opener);
  await page.keyboard.press('Enter');
  await expect(button(page, 'やめる')).toBeFocused();
  await expect(dialog(page)).toHaveAccessibleDescription(
    /元には戻せません。.*退出した人が含まれています。.*同じ対象者で登録し直すことはできません。/,
  );
  // Escapeで閉じると、押したボタンへ戻る。
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(opener).toBeFocused();
  await page.keyboard.press('Enter');

  const summary = dialog(page).locator('summary');
  await tabTo(summary);
  await page.keyboard.press('Enter');
  await tabTo(reason(page));
  await page.keyboard.type('x'.repeat(51));
  // 欄を閉じてから送ろうとしても、誤りのある欄が開いてFocusが移る。
  await summary.click();
  await expect(reason(page)).toBeHidden();
  await expect(summary).toHaveText('理由（入力済み）');
  await tabTo(confirm(page));
  await page.keyboard.press('Enter');
  await expect(reason(page)).toBeFocused();
  await expect(reason(page)).toHaveAccessibleDescription(
    /50文字以内で入力してください。/,
  );
  expect(inputs).toHaveLength(0);
  expect(await axeViolations(page)).toEqual([]);
  expect(await fitsWidth(page)).toBe(true);
  await page.screenshot({
    path: test.info().outputPath('expense-cancel-320.png'),
  });
  await page.evaluate(() => {
    document.body.style.zoom = '2';
  });
  await page.setViewportSize({ width: 640, height: 900 });
  expect(await fitsWidth(page)).toBe(true);
  await page.evaluate(() => {
    document.body.style.zoom = '1';
  });

  await page.keyboard.press('End');
  await page.keyboard.press('Backspace');
  await tabTo(confirm(page));
  await page.keyboard.press('Enter');
  await expect(notice(page)).toBeFocused();
  await expectCancelled(page);
  expect(await axeViolations(page)).toEqual([]);
  expect(await fitsWidth(page)).toBe(true);
  expect(inputs).toHaveLength(1);
});
