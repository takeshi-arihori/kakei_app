import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { expect, login, prepare, test } from './support/browser-fixture';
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

const operation = 'RegisterExpense';
const pathOf = (groupId: string) => `/groups/${groupId}/expenses`;
const amount = (page: Page) => page.getByLabel('金額（円）', { exact: true });
const payer = (page: Page) => page.getByLabel('支払った人', { exact: true });
const shares = (page: Page) =>
  page.getByRole('group', { name: '負担する割合' }).getByRole('combobox');
const alert = (page: Page) => page.locator('.expense-form').getByRole('alert');
const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true });
const link = (page: Page, name: string) =>
  page.getByRole('link', { name, exact: true });
const rows = (page: Page) =>
  page
    .getByRole('region', { name: '登録の新しい順', exact: true })
    .locator('ol > li');
const done = (page: Page) =>
  page.getByRole('heading', { name: '支出を登録しました', exact: true });

type Entry = Readonly<{ input: Record<string, unknown>; csrf?: string }>;
/** 画面が送った登録だけを記録する。準備用の`send`はOperation名を付けないので混ざらない。 */
const record = (page: Page) => {
  const entries: Entry[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname !== '/graphql') return;
    const body = request.postDataJSON() as {
      operationName?: string;
      variables: { input: Record<string, unknown> };
    };
    if (body.operationName === operation)
      entries.push({
        input: body.variables.input,
        csrf: request.headers()['x-csrf-token'],
      });
  });
  return entries;
};
const openForm = async (page: Page, groupId: string) => {
  await page.goto(`${pathOf(groupId)}/new`);
  await expect(heading(page)).toHaveText('支出の登録');
  await expect(amount(page)).toBeEnabled();
};
/** APIでは成立したのに、Browserへは結果不明として届くことを再現する。 */
const loseResponse = (page: Page) =>
  interceptOnce(page, operation, async (route) => {
    const response = await route.fetch();
    expect(await response.json()).not.toHaveProperty('errors');
    await route.fulfill(publicError('SERVICE_UNAVAILABLE'));
  });
/** 離れる操作のたびに確認を取り消し、出たdialogの種類を記録する。dialogが開いている間は操作の完了を待てないので、すぐに閉じる。 */
const stayOnLeave = (page: Page) => {
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.type());
    void dialog.dismiss();
  });
  return dialogs;
};
const expectSingle = async (page: Page, groupId: string) => {
  await page.goto(pathOf(groupId));
  await expect(rows(page)).toHaveCount(1);
};
/** 同じBrowserの別のTabで、Sessionを終えて別の利用者または同じ利用者としてログインする。 */
const signInAgain = async (page: Page, control: string, user?: 'recipient') => {
  await page.context().clearCookies();
  const tab = await page.context().newPage();
  await prepare(tab, control, 'valid', user);
  await login(tab);
  await tab.close();
};

test('一覧から登録し、完了と一覧の先頭で確かめ、続けて登録できる。入力値と識別子を残さない', async ({
  page,
  control,
  browser,
}) => {
  const seen: string[] = [];
  page.on('console', (message) => seen.push(message.text()));
  page.on('request', (request) => seen.push(request.url()));
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.type());
    void dialog.accept();
  });
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  await join(page, recipient, groupId);
  await page.goto(pathOf(groupId));
  await link(page, '支出を登録する').click();
  await expect(page).toHaveURL(`${pathOf(groupId)}/new`);
  const entries = record(page);
  await expect(payer(page).locator('option:checked')).toHaveText(
    '参加者1（あなた・オーナー）',
  );
  await expect(shares(page).nth(0)).toHaveValue('50');
  await expect(shares(page).nth(1)).toHaveValue('50');

  await amount(page).fill('987654');
  await page.getByLabel('内容（任意）', { exact: true }).fill('　合成の夕食 ');
  await payer(page).selectOption({ label: '参加者2' });
  await shares(page).nth(0).selectOption('30');
  await shares(page).nth(1).selectOption('70');
  await button(page, '登録する').click();
  await expect(done(page)).toBeFocused();
  expect(entries).toHaveLength(1);
  expect(entries[0].input).toMatchObject({
    groupId,
    operationId: expect.stringMatching(uuidV4),
    amount: 987654,
    description: '合成の夕食',
  });
  expect(entries[0].csrf).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const left = await page.evaluate(() =>
    JSON.stringify([
      location.href,
      { ...localStorage },
      { ...sessionStorage },
      history.state,
      document.cookie,
    ]),
  );
  for (const secret of [
    '987654',
    '合成の夕食',
    encodeURIComponent('合成の夕食'),
    String(entries[0].input.operationId),
    String(entries[0].csrf),
  ])
    expect([left, ...seen].filter((text) => text.includes(secret))).toEqual([]);

  await button(page, '続けて登録する').click();
  await expect(amount(page)).toBeFocused();
  await expect(amount(page)).toHaveValue('');
  await amount(page).fill('１２');
  await button(page, '登録する').click();
  await expect(done(page)).toBeFocused();
  expect(entries[1].input).toMatchObject({ amount: 12, description: null });
  expect(entries[1].input.operationId).not.toBe(entries[0].input.operationId);

  await link(page, '支出の一覧を見る').click();
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).nth(0)).toContainText('12円');
  await expect(rows(page).nth(1)).toContainText('合成の夕食');
  await expect(rows(page).nth(1)).toContainText('987,654円');
  await expect(rows(page).nth(1)).toContainText('支払った人参加者2');
  await expect(rows(page).nth(1).getByRole('listitem')).toContainText([
    '参加者1（あなた・オーナー） 30%',
    '参加者2 70%',
  ]);
  // 結果が分かっている間の移動では警告しない。
  expect(dialogs).toEqual([]);
});

test('画面の準備が終わるまで入力も送信もできず、終われば登録できる', async ({
  page,
  control,
}) => {
  const groupId = await ownGroup(page, control);
  const entries = record(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/_next/static/**', async (route) => {
    if (route.request().resourceType() === 'script') await held;
    await route.continue();
  });
  // Scriptが届くまでloadは終わらないので、応答が始まった時点で先へ進む。
  await page.goto(`${pathOf(groupId)}/new`, { waitUntil: 'commit' });
  const submit = button(page, '登録する');
  await expect(submit).toBeVisible();
  for (const control of [amount(page), payer(page), shares(page), submit])
    await expect(control).toBeDisabled();
  const moves: string[] = [];
  page.on('request', (request) => {
    if (request.isNavigationRequest()) moves.push(request.url());
  });
  // 無効なボタンへの実際の押下で、Formの既定の送信による移動が起きないことを確かめる。
  await submit.click({ force: true });
  release();
  await amount(page).fill('1234');
  await submit.click();
  await expect(done(page)).toBeFocused();
  expect(moves).toEqual([]);
  expect(entries).toHaveLength(1);
  expect(entries[0].input).toMatchObject({ amount: 1234 });
});

test('送信中は二重に送らず、離脱を警告する', async ({ page, control }) => {
  const groupId = await ownGroup(page, control);
  await openForm(page, groupId);
  const entries = record(page);
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  await interceptOnce(page, operation, async (route) => {
    await held;
    await route.continue();
  });
  await amount(page).fill('100');
  await button(page, '登録する').dblclick();
  await expect.poll(() => entries.length).toBe(1);
  await expect(button(page, '登録する')).toBeDisabled();
  await expect(amount(page)).toBeDisabled();
  await page.keyboard.press('Enter');
  const dialogs = stayOnLeave(page);
  await link(page, '支出の一覧へ戻る').click({ noWaitAfter: true });
  await expect.poll(() => dialogs).toEqual(['beforeunload']);
  release();
  await expect(done(page)).toBeFocused();
  expect(entries).toHaveLength(1);
  await expectSingle(page, groupId);
});

test('Serverで成立した後に結果が届かなくても、同じ操作の再試行で1件のままになる。その間はどの離れ方でも警告する', async ({
  page,
  control,
}) => {
  const groupId = await ownGroup(page, control);
  // 一覧から開き、「戻る」で離れられるようにする。
  await page.goto(pathOf(groupId));
  await link(page, '支出を登録する').click();
  const entries = record(page);
  await loseResponse(page);
  await amount(page).fill('100');
  await button(page, '登録する').click();
  await expect(alert(page)).toContainText(
    'すでに登録されている可能性があります。',
  );
  const retry = button(page, 'もう一度試す');
  await expect(retry).toBeFocused();
  await expect(alert(page)).toBeInViewport();
  await expect(amount(page)).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('expense-retry.png') });

  const dialogs = stayOnLeave(page);
  const warned: string[] = [];
  for (const leave of [
    () => link(page, '共有割り勘 ホーム').click({ noWaitAfter: true }),
    () => link(page, '支出の一覧へ戻る').click({ noWaitAfter: true }),
    () => page.evaluate(() => setTimeout(() => location.reload())),
    () => page.evaluate(() => setTimeout(() => history.back())),
    () => page.close({ runBeforeUnload: true }),
  ]) {
    warned.push('beforeunload');
    await leave();
    await expect.poll(() => dialogs).toEqual(warned);
    await expect(retry).toBeVisible();
  }
  const opened = page.waitForEvent('popup');
  await link(page, '支出の一覧を新しいタブで開く').click();
  await expect(rows(await opened)).toHaveCount(1);

  await retry.click();
  await expect(done(page)).toBeFocused();
  expect(entries).toHaveLength(2);
  expect(entries[1].input).toEqual(entries[0].input);
  await expectSingle(page, groupId);
});

test('結果不明の間にログインが切れても画面に留まり、同じアカウントで入り直せば1件のままになる', async ({
  page,
  control,
}) => {
  const groupId = await ownGroup(page, control);
  await openForm(page, groupId);
  await loseResponse(page);
  await amount(page).fill('100');
  await button(page, '登録する').click();
  const retry = button(page, 'もう一度試す');
  await expect(retry).toBeFocused();
  await page.context().clearCookies();
  await retry.click();
  await expect(alert(page)).toContainText('ログインの有効期限が切れています。');
  await expect(link(page, 'ログイン画面を新しいタブで開く')).toBeVisible();
  await expect(retry).toBeFocused();
  await signInAgain(page, control);
  await retry.click();
  await expect(done(page)).toBeFocused();
  await expectSingle(page, groupId);
});

test('結果不明の間に別の利用者へ替わったら送らず、元の利用者に戻れば1件のままになる', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  await join(page, recipient, groupId);
  await openForm(page, groupId);
  const entries = record(page);
  await loseResponse(page);
  await amount(page).fill('100');
  await button(page, '登録する').click();
  const retry = button(page, 'もう一度試す');
  await expect(retry).toBeFocused();
  await signInAgain(page, control, 'recipient');
  await retry.click();
  await expect(alert(page)).toContainText('ログイン中の利用者が変わりました。');
  expect(entries).toHaveLength(1);
  await signInAgain(page, control);
  await retry.click();
  await expect(done(page)).toBeFocused();
  expect(entries).toHaveLength(2);
  await expectSingle(page, groupId);
});

test('送る前に別の利用者へ替わったら登録せず、未ログインならログイン画面へ移る', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  await join(page, recipient, groupId);
  await openForm(page, groupId);
  const entries = record(page);
  await signInAgain(page, control, 'recipient');
  await amount(page).fill('100');
  await button(page, '登録する').click();
  await expect(heading(page)).toHaveText('ログイン中の利用者が変わりました');
  await expect(page.getByRole('main')).toBeFocused();
  await link(page, '画面を読み直す').click();
  await expect(payer(page).locator('option:checked')).toHaveText(
    '参加者2（あなた）',
  );
  await page.context().clearCookies();
  await amount(page).fill('100');
  await button(page, '登録する').click();
  await expect(page).toHaveURL('/login');
  expect(entries).toHaveLength(0);
});

test('入力中に参加者が増えたら登録せず、割合だけを入れ直して登録できる', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  await openForm(page, groupId);
  const entries = record(page);
  await expect(shares(page)).toHaveCount(1);
  await join(page, recipient, groupId);
  await amount(page).fill('100');
  await button(page, '登録する').click();
  await expect(alert(page)).toContainText('参加者が変わったため');
  await expect(alert(page)).toBeFocused();
  await expect(shares(page)).toHaveCount(2);
  await expect(shares(page).nth(1)).toHaveValue('50');
  await expect(amount(page)).toHaveValue('100');
  await button(page, '登録する').click();
  await expect(done(page)).toBeFocused();
  expect(entries[1].input.operationId).not.toBe(entries[0].input.operationId);
  await expectSingle(page, groupId);
});

test('見られないGroupの登録画面は一覧と同じ案内になり、未ログインならログイン画面へ移る', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const outsider = await signInRecipient(browser, control);
  for (const id of [groupId, randomUUID(), 'synthetic']) {
    await outsider.goto(`${pathOf(id)}/new`);
    await expect(heading(outsider)).toHaveText('このグループを表示できません');
  }
  await outsider.context().clearCookies();
  await outsider.goto(`${pathOf(groupId)}/new`);
  await expect(outsider).toHaveURL('/login');
});

test('Keyboardだけで誤りを直して登録でき、axe違反がなく、320px幅と200%拡大ではみ出さない', async ({
  page,
  control,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const groupId = await ownGroup(page, control);
  await openForm(page, groupId);
  const entries = record(page);
  await amount(page).focus();
  await page.keyboard.type('1,000');
  await page.keyboard.press('Enter');
  await expect(alert(page)).toContainText('入力内容に誤りがあります。');
  await expect(amount(page)).toBeFocused();
  await expect(amount(page)).toHaveAccessibleDescription(
    /^1〜2,147,483,647の整数で入力してください。/,
  );
  expect(entries).toHaveLength(0);
  expect(await axeViolations(page)).toEqual([]);
  expect(await fitsWidth(page)).toBe(true);
  await page.screenshot({
    path: test.info().outputPath('expense-invalid-320.png'),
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
  for (const control of [
    amount(page),
    payer(page),
    shares(page).first(),
    button(page, '登録する'),
    link(page, '支出の一覧へ戻る'),
  ])
    expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44);

  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('1000');
  await expect(alert(page)).toHaveCount(0);
  const submit = button(page, '登録する');
  for (
    let n = 0;
    n < 12 && !(await submit.evaluate((e) => e === document.activeElement));
    n++
  )
    await page.keyboard.press('Tab');
  await expect(submit).toBeFocused();
  await expect(submit).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Enter');
  await expect(done(page)).toBeFocused();
  expect(await axeViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: test.info().outputPath('expense-done.png') });
});
