import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { expect, signInAgain, test } from './support/browser-fixture';
import {
  activeParticipants,
  cancel,
  correct,
  history,
  link,
  loseResponse,
  recordInputs,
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
  signInRecipient,
  uuidV4,
} from './support/group-overview-page';

const operation = 'CorrectExpense';
const field = (page: Page, name: string) =>
  page.getByLabel(name, { exact: true });
const amount = (page: Page) => field(page, '金額（円）');
const reason = (page: Page) => field(page, '理由（任意）');
const payer = (page: Page) => field(page, '支払った人');
const shares = (page: Page) =>
  page.getByRole('group', { name: '負担する割合' }).getByRole('combobox');
const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true });
const alert = (page: Page) => page.locator('.expense-form').getByRole('alert');
const previous = (page: Page) =>
  page.getByRole('region', { name: '入力していた内容', exact: true });
const done = (page: Page) =>
  page.getByRole('heading', { name: '支出を訂正しました', exact: true });
const correctPath = (groupId: string, expenseId: string) =>
  `/groups/${groupId}/expenses/${expenseId}/correct`;
const openForm = async (page: Page, groupId: string, expenseId: string) => {
  await page.goto(correctPath(groupId, expenseId));
  await expect(heading(page)).toHaveText('支出の訂正');
  await expect(amount(page)).toBeEnabled();
};
const registerOne = async (page: Page, groupId: string) => {
  const ids = await activeParticipants(page, groupId);
  return register(page, groupId, {
    amount: 2000,
    description: '合成の買い物',
    payer: ids[0],
    percentages: Object.fromEntries(ids.map((id) => [id, 100 / ids.length])),
  });
};
const expectHistory = async (
  page: Page,
  groupId: string,
  expenseId: string,
  kinds: string[],
) => {
  await page.goto(`/groups/${groupId}/expenses/${expenseId}`);
  await expect(history(page).getByRole('heading')).toHaveText(kinds);
};

test('オーナーでない登録者が登録・訂正・取消を画面だけで行い、一覧・詳細・履歴に反映される', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  await join(page, recipient, groupId);
  await recipient.goto(`/groups/${groupId}/expenses`);
  await link(recipient, '支出を登録する').click();
  await amount(recipient).fill('1000');
  await field(recipient, '内容（任意）').fill('合成の買い物');
  await button(recipient, '登録する').click();
  await expect(
    recipient.getByRole('heading', { name: '支出を登録しました' }),
  ).toBeFocused();
  // 2ページ目から来た場合も、訂正の後に同じページへ戻れる。
  const after = await registerOne(page, groupId);
  const list = `/groups/${groupId}/expenses?after=${after}`;
  await recipient.goto(list);
  await link(recipient, '合成の買い物').click();
  await link(recipient, '支出を訂正する').click();
  await expect(heading(recipient)).toHaveText('支出の訂正');
  await expect(amount(recipient)).toHaveValue('1000');
  await expect(shares(recipient).nth(0)).toHaveValue('50');

  const inputs = recordInputs(recipient, operation);
  const urls: string[] = [];
  recipient.on('request', (request) => urls.push(request.url()));
  await amount(recipient).fill('９８７６０１');
  await payer(recipient).selectOption({ label: '参加者1（オーナー）' });
  await shares(recipient).nth(0).selectOption('40');
  await shares(recipient).nth(1).selectOption('60');
  await reason(recipient).fill('　合成の金額違い ');
  await button(recipient, '訂正する').click();
  await expect(done(recipient)).toBeFocused();
  const ids = await activeParticipants(page, groupId);
  expect(inputs).toEqual([
    {
      groupId,
      expenseId: expect.stringMatching(uuidV4),
      operationId: expect.stringMatching(uuidV4),
      expectedVersion: 1,
      amount: 987601,
      occurredOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      description: '合成の買い物',
      payerParticipantId: ids[0],
      allocations: [
        { participantId: ids[0], percentage: 40 },
        { participantId: ids[1], percentage: 60 },
      ],
      reason: '合成の金額違い',
    },
  ]);
  for (const secret of ['金額違い', '987601', String(inputs[0].operationId)])
    expect(
      urls.filter((url) => decodeURIComponent(url).includes(secret)),
    ).toEqual([]);

  // 完了からも、詳細からも、来た一覧のページへ戻れる。
  await expect(link(recipient, '支出の一覧へ戻る')).toHaveAttribute(
    'href',
    list,
  );
  await link(recipient, '支出の詳細を見る').click();
  await expect(history(recipient).getByRole('heading')).toHaveText([
    '1. 登録',
    '2. 訂正',
  ]);
  await expect(history(recipient).last()).toContainText(
    '操作した人参加者2（あなた）',
  );
  await expect(history(recipient).last()).toContainText('理由合成の金額違い');
  await expect(
    recipient.getByRole('region', { name: '合成の買い物', exact: true }),
  ).toContainText('987,601円');

  await button(recipient, '支出を取り消す').click();
  await recipient
    .getByRole('dialog')
    .getByRole('button', { name: '支出を取り消す', exact: true })
    .click();
  await expect(history(recipient).last().getByRole('heading')).toHaveText(
    '3. 取消',
  );
  await expect(link(recipient, '支出を訂正する')).toHaveCount(0);
  await link(recipient, '支出の一覧へ戻る').click();
  await expect(recipient).toHaveURL(list);
  await expect(rows(recipient)).toContainText('取消済み');
  await expect(rows(recipient)).toContainText('987,601円');
});

test('訂正できない人・取消済みの支出にはLinkもFormも出さず、見られない支出と未ログインは詳細と同じ扱いにする', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const expenseId = await registerOne(page, groupId);
  const path = correctPath(groupId, expenseId);
  const recipient = await signInRecipient(browser, control);
  for (const id of [expenseId, randomUUID(), 'synthetic']) {
    await recipient.goto(correctPath(groupId, id));
    await expect(heading(recipient)).toHaveText('この支出を表示できません');
  }
  await join(page, recipient, groupId);
  await recipient.goto(`/groups/${groupId}/expenses/${expenseId}`);
  await expect(history(recipient)).toHaveCount(1);
  await expect(link(recipient, '支出を訂正する')).toHaveCount(0);

  await cancel(page, groupId, expenseId, 1);
  for (const viewer of [recipient, page]) {
    await viewer.goto(path);
    await expect(heading(viewer)).toHaveText('この支出は訂正できません');
    await expect(viewer.locator('form')).toHaveCount(0);
  }
  await link(page, '支出の詳細を見る').click();
  await expect(heading(page)).toHaveText('支出の詳細');
  await recipient.context().clearCookies();
  await recipient.goto(path);
  await expect(recipient).toHaveURL('/login');
});

test('準備が終わるまで操作できず、送信中は二重に送らない。「戻る」でも古い内容を見せない', async ({
  page,
  control,
}) => {
  const groupId = await ownGroup(page, control);
  const expenseId = await registerOne(page, groupId);
  const inputs = recordInputs(page, operation);
  const scripts = Promise.withResolvers<void>();
  await page.route('**/_next/static/**', async (route) => {
    if (route.request().resourceType() === 'script') await scripts.promise;
    await route.continue();
  });
  await page.goto(correctPath(groupId, expenseId), { waitUntil: 'commit' });
  const submit = button(page, '訂正する');
  await expect(submit).toBeVisible();
  for (const control of [amount(page), payer(page), reason(page), submit])
    await expect(control).toBeDisabled();
  scripts.resolve();
  await amount(page).fill('3000');

  const answer = Promise.withResolvers<void>();
  await interceptOnce(page, operation, async (route) => {
    await answer.promise;
    await route.continue();
  });
  await submit.dblclick();
  await expect.poll(() => inputs.length).toBe(1);
  await expect(submit).toBeDisabled();
  await expect(amount(page)).toBeDisabled();
  await page.keyboard.press('Enter');
  answer.resolve();
  await expect(done(page)).toBeFocused();
  expect(inputs).toHaveLength(1);
  expect(inputs[0]).toMatchObject({ amount: 3000, reason: null });
  await link(page, '支出の詳細を見る').click();
  await expect(history(page)).toHaveCount(2);
  await page.goBack();
  await expect(amount(page)).toHaveValue('3000');
});

test('先に訂正されていたら適用せず、最新と控えを見比べて訂正し直せる。退出した人の負担額が変わりうることも知らせる', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  await join(page, recipient, groupId);
  const expenseId = await registerOne(page, groupId);
  const [me, other] = await activeParticipants(page, groupId);
  await openForm(page, groupId, expenseId);
  const inputs = recordInputs(page, operation);
  await amount(page).fill('5000');
  await reason(page).fill('合成の理由');
  await correct(page, {
    groupId,
    expenseId,
    expectedVersion: 1,
    amount: 3000,
    description: '合成の先の訂正',
    payerParticipantId: me,
    percentages: { [me]: 50, [other]: 50 },
    reason: '合成の先の理由',
  });
  // 退出の公開操作がまだないので、読み直しの応答から1人を除いて、退出した後を再現する。
  await interceptOnce(page, 'ExpenseGroup', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as {
      data: { group: { activeParticipants: { participantId: string }[] } };
    };
    const { group } = body.data;
    group.activeParticipants = group.activeParticipants.filter(
      ({ participantId }) => participantId === me,
    );
    await route.fulfill({ response, json: body });
  });
  await button(page, '訂正する').click();
  await expect(alert(page)).toContainText('訂正しませんでした。');
  await expect(alert(page)).toBeFocused();
  await expect(amount(page)).toHaveValue('3000');
  await expect(field(page, '内容（任意）')).toHaveValue('合成の先の訂正');
  await expect(reason(page)).toHaveValue('合成の理由');
  await expect(previous(page)).toContainText('5,000円');
  await expect(previous(page)).toContainText('合成の買い物');
  await expect(previous(page)).not.toContainText('割合');

  const risk = page.locator('#expense-risk');
  await expect(risk).toBeEmpty();
  await amount(page).fill('5000');
  await expect(risk).toContainText('参加者2（退出済み）: いまの負担額 1,500円');
  await expect(button(page, '訂正する')).toHaveAccessibleDescription(
    /退出した人の負担額が変わることがあります。/,
  );
  await button(page, '訂正する').click();
  await expect(done(page)).toBeFocused();
  expect(inputs.map(({ expectedVersion }) => expectedVersion)).toEqual([1, 2]);
  expect(inputs[1].operationId).not.toBe(inputs[0].operationId);
  await expectHistory(page, groupId, expenseId, [
    '1. 登録',
    '2. 訂正',
    '3. 訂正',
  ]);
});

test('成立した後に結果が届かなくても、同じ操作の再試行で確定し、履歴は1つだけ増える', async ({
  page,
  control,
}) => {
  const groupId = await ownGroup(page, control);
  const expenseId = await registerOne(page, groupId);
  await openForm(page, groupId, expenseId);
  const inputs = recordInputs(page, operation);
  await loseResponse(page, operation);
  await amount(page).fill('3000');
  await button(page, '訂正する').click();
  const retry = button(page, 'もう一度試す');
  await expect(retry).toBeFocused();
  await expect(alert(page)).toContainText('訂正できたか確認できませんでした。');
  await expect(alert(page)).toBeInViewport();
  await expect(amount(page)).toBeDisabled();
  await expect(reason(page)).toBeDisabled();
  await retry.click();
  await expect(done(page)).toBeFocused();
  expect(inputs).toHaveLength(2);
  expect(inputs[1]).toEqual(inputs[0]);
  await expectHistory(page, groupId, expenseId, ['1. 登録', '2. 訂正']);
});

test('結果が分からないまま「やめて最新を確認する」を選ぶと、訂正されていたかを確かめて続けられる', async ({
  page,
  control,
}) => {
  const groupId = await ownGroup(page, control);
  const expenseId = await registerOne(page, groupId);
  await openForm(page, groupId, expenseId);
  const inputs = recordInputs(page, operation);
  // 1回目は届かず、読み直しも1度失敗する。2回目は成立したのに結果が届かない。
  await interceptOnce(page, operation, (route) => route.abort());
  await interceptOnce(page, 'GroupExpense', (route) => route.abort());
  await amount(page).fill('3000');
  await button(page, '訂正する').click();
  await button(page, 'やめて最新を確認する').click();
  const again = button(page, 'もう一度確認する');
  await expect(again).toBeFocused();
  await expect(button(page, '訂正する')).toBeDisabled();
  await again.click();
  await expect(alert(page)).toContainText(
    'すでに訂正されている可能性があります。',
  );
  await expect(alert(page)).toBeFocused();
  await expect(amount(page)).toHaveValue('2000');
  await expect(previous(page)).toContainText('3,000円');

  await loseResponse(page, operation);
  await amount(page).fill('3000');
  await button(page, '訂正する').click();
  await button(page, 'やめて最新を確認する').click();
  await expect(previous(page)).toContainText('最新の内容と同じです。');
  await expect(amount(page)).toHaveValue('3000');
  expect(inputs).toHaveLength(2);
  expect(inputs[1].operationId).not.toBe(inputs[0].operationId);
  await expectHistory(page, groupId, expenseId, ['1. 登録', '2. 訂正']);
});

test('入力の間に訂正できない利用者へ替わったら、訂正せずに案内へ替わる。未ログインならログイン画面へ移る', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  await join(page, recipient, groupId);
  const expenseId = await registerOne(page, groupId);
  await openForm(page, groupId, expenseId);
  const inputs = recordInputs(page, operation);
  await amount(page).fill('3000');
  await signInAgain(page, control, 'recipient');
  await button(page, '訂正する').click();
  await expect(heading(page)).toHaveText('この支出は訂正できません');
  await expect(page.getByRole('main')).toBeFocused();
  await expect(page.getByRole('main')).toContainText('訂正しませんでした。');
  expect(inputs).toHaveLength(1);

  await signInAgain(page, control);
  await openForm(page, groupId, expenseId);
  await amount(page).fill('3000');
  await page.context().clearCookies();
  await button(page, '訂正する').click();
  await expect(page).toHaveURL('/login');
  expect(inputs).toHaveLength(1);
  await signInAgain(page, control);
  await expectHistory(page, groupId, expenseId, ['1. 登録']);
});

test('Keyboardだけで変更なしと誤りを直して訂正でき、axe違反がなく、320px幅と200%拡大ではみ出さない', async ({
  page,
  control,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const groupId = await ownGroup(page, control);
  const expenseId = await registerOne(page, groupId);
  await page.goto(`/groups/${groupId}/expenses/${expenseId}`);
  const tabTo = async (target: ReturnType<typeof button>) => {
    for (
      let n = 0;
      n < 15 && !(await target.evaluate((e) => e === document.activeElement));
      n++
    )
      await page.keyboard.press('Tab');
    await expect(target).toBeFocused();
    await expect(target).toHaveCSS('outline-style', 'solid');
    expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  };
  await tabTo(link(page, '支出を訂正する'));
  await page.keyboard.press('Enter');
  await expect(amount(page)).toBeEnabled();
  const inputs = recordInputs(page, operation);
  await tabTo(reason(page));
  await page.keyboard.type('x'.repeat(50));
  // 理由だけの変更は、訂正として送らない。
  await page.keyboard.press('Enter');
  await expect(alert(page)).toContainText('どの項目も変わっていない');
  await expect(alert(page)).toBeFocused();
  await tabTo(reason(page));
  await page.keyboard.press('End');
  await page.keyboard.type('x');
  await page.keyboard.press('Enter');
  await expect(reason(page)).toBeFocused();
  await expect(reason(page)).toHaveAccessibleDescription(
    /50文字以内で入力してください。/,
  );
  expect(inputs).toHaveLength(0);
  expect(await axeViolations(page)).toEqual([]);
  expect(await fitsWidth(page)).toBe(true);
  await page.evaluate(() => {
    document.body.style.zoom = '2';
  });
  await page.setViewportSize({ width: 640, height: 900 });
  expect(await fitsWidth(page)).toBe(true);
  await page.evaluate(() => {
    document.body.style.zoom = '1';
  });
  await page.setViewportSize({ width: 320, height: 900 });
  await page.keyboard.press('Backspace');

  await amount(page).focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('3000');
  // 控えを出した画面も確かめる。
  await interceptOnce(page, operation, (route) => route.abort());
  await tabTo(button(page, '訂正する'));
  await page.keyboard.press('Enter');
  await expect(button(page, 'もう一度試す')).toBeFocused();
  await tabTo(button(page, 'やめて最新を確認する'));
  await page.keyboard.press('Enter');
  await expect(previous(page)).toContainText('3,000円');
  expect(await axeViolations(page)).toEqual([]);
  expect(await fitsWidth(page)).toBe(true);
  await amount(page).focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('3000');
  await page.keyboard.press('Enter');
  await expect(done(page)).toBeFocused();
  expect(await axeViolations(page)).toEqual([]);
  expect(await fitsWidth(page)).toBe(true);
  expect(inputs).toHaveLength(2);
});
