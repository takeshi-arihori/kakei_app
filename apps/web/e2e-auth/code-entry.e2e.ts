import type { Page } from '@playwright/test';
import { expect, test } from './support/browser-fixture';
import {
  axeViolations,
  fitsWidth,
  heading,
  interceptOnce,
  invite,
  issueCode,
  item,
  items,
  notice,
  openOverview,
  ownGroup,
  publicError,
  reference,
  send,
  signInRecipient,
  uuidV4,
  versionOf,
} from './support/group-overview-page';

const operation = 'CreateInvitationFromRecipientCode';
type Entry = Readonly<{
  input: Record<string, unknown>;
  csrf: string | undefined;
}>;
/** 画面が送ったコード入力と取り直しを記録する。準備用の`send`はOperation名を付けないので混ざらない。 */
const record = (page: Page) => {
  const entries: Entry[] = [];
  const loads: unknown[] = [];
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
    if (body.operationName === 'GroupOverview') loads.push(body.variables);
  });
  return { entries, loads };
};
const opener = (page: Page) =>
  page.getByRole('button', { name: '招待コードを入力', exact: true });
const dialog = (page: Page) => page.getByRole('dialog');
const input = (page: Page) =>
  dialog(page).getByRole('textbox', { name: '招待コード', exact: true });
const button = (
  page: Page,
  name: '招待する' | 'もう一度試す' | 'やめる' | '閉じる' | 'もう一度確認する',
) => dialog(page).getByRole('button', { name, exact: true });
const alert = (page: Page) => dialog(page).getByRole('alert');
/** dialogを開き、取り直しが済んで送れるようになるまで待つ。 */
const openEntry = async (page: Page) => {
  await opener(page).click();
  await expect(input(page)).toBeFocused();
  await expect(button(page, '招待する')).toBeEnabled();
};
const enter = async (page: Page, code: string) => {
  await input(page).fill(code);
  await button(page, '招待する').click();
};
const pendingOf = async (recipient: Page) =>
  (
    await send<{ myPendingInvitations: { items: { invitationId: string }[] } }>(
      recipient,
      '{ myPendingInvitations { items { invitationId } } }',
    )
  ).myPendingInvitations.items.map((pending) => pending.invitationId);

test('Ownerはコードを入力して招待し、宛先と同じ照合番号を確かめられ、コードをどこにも残さない', async ({
  page,
  control,
  browser,
}) => {
  const consoleText: string[] = [];
  page.on('console', (message) => consoleText.push(message.text()));
  const urls: string[] = [];
  page.on('request', (request) => urls.push(request.url()));
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  await openOverview(page, groupId);
  const { entries, loads } = record(page);
  // 表示した後に版が進んでも、開いたときの取り直しで最新の版を使う。
  const earlier = await invite(page, recipient, groupId);
  const version = await versionOf(page, groupId);
  const code = await issueCode(recipient);

  await openEntry(page);
  expect(loads).toEqual([{ groupId }]);
  expect(entries).toHaveLength(0);
  await enter(page, `  ${code} `);
  await expect(
    dialog(page).getByRole('heading', { name: '招待しました' }),
  ).toBeFocused();
  await expect(items(page)).toHaveCount(2);
  const invitationId = (await pendingOf(recipient)).find(
    (id) => id !== earlier,
  );
  if (invitationId === undefined) throw new Error('宛先へ招待が届いていない');
  await expect(dialog(page)).toContainText(reference(invitationId));
  await page.screenshot({ path: test.info().outputPath('entry-done.png') });

  expect(entries).toHaveLength(1);
  expect(entries[0].input).toEqual({
    code,
    groupId,
    expectedVersion: version,
    operationId: expect.stringMatching(uuidV4),
  });
  expect(entries[0].csrf).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(loads).toHaveLength(2);

  await button(page, '閉じる').click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(opener(page)).toBeFocused();
  await expect(item(page, invitationId)).toBeVisible();

  const left = await page.evaluate(async () =>
    JSON.stringify({
      url: location.href,
      html: document.documentElement.outerHTML,
      local: { ...localStorage },
      session: { ...sessionStorage },
      cookie: document.cookie,
      history: history.state as unknown,
      databases: await indexedDB.databases(),
      caches: await caches.keys(),
    }),
  );
  for (const secret of [
    code,
    String(entries[0].input.operationId),
    String(entries[0].csrf),
  ]) {
    expect(left).not.toContain(secret);
    expect(urls.filter((url) => url.includes(secret))).toEqual([]);
    expect(consoleText.filter((text) => text.includes(secret))).toEqual([]);
  }
  // 確定した後にPollingしない。
  await page.waitForTimeout(1500);
  expect(loads).toHaveLength(2);

  // 招待する前の概要は、別の画面から「戻る」で戻っても再び出ない。
  await page.getByRole('link', { name: '自分のグループへ戻る' }).click();
  await expect(heading(page)).toHaveText('自分のグループ');
  await page.goBack();
  await expect(heading(page)).toHaveText('グループの概要');
  await expect(items(page)).toHaveCount(2);
});

test('誤った入力は送らずに項目へ示し、直せば送れる', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  const code = await issueCode(recipient);
  await openOverview(page, groupId);
  const { entries } = record(page);
  await openEntry(page);
  await button(page, '招待する').click();
  await expect(alert(page)).toHaveText('入力内容を確かめてください。');
  await expect(input(page)).toHaveAccessibleDescription(
    '招待コードを入力してください。',
  );
  await expect(input(page)).toBeFocused();
  await input(page).fill(code.slice(1));
  await expect(input(page)).toHaveAccessibleDescription(
    /^招待コードの形式が正しくありません。/,
  );
  await page.screenshot({ path: test.info().outputPath('entry-invalid.png') });
  await input(page).fill(code);
  await expect(alert(page)).toHaveCount(0);
  expect(entries).toHaveLength(0);
  await button(page, '招待する').click();
  await expect(dialog(page)).toContainText('招待しました');
  expect(entries).toHaveLength(1);
});

test('応答が結果不明なら入力を固定し、同じ入力と操作IDで再試行して1件だけ招待する', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  const code = await issueCode(recipient);
  await openOverview(page, groupId);
  const { entries, loads } = record(page);
  // APIではcommit済みだが、Browserへは結果不明として届くことを再現する。
  await interceptOnce(page, operation, async (route) => {
    const response = await route.fetch();
    expect(await response.json()).not.toHaveProperty('errors');
    await route.fulfill(publicError('SERVICE_UNAVAILABLE'));
  });
  await openEntry(page);
  await enter(page, code);
  await expect(alert(page)).toContainText('招待できたか確認できませんでした。');
  await expect(button(page, 'もう一度試す')).toBeFocused();
  await expect(input(page)).not.toBeEditable();
  await expect.poll(() => loads.length).toBe(2);
  await page.screenshot({ path: test.info().outputPath('entry-retry.png') });
  await button(page, 'もう一度試す').click();
  await expect(dialog(page)).toContainText('招待しました');
  expect(entries).toHaveLength(2);
  // 取り直した概要の版は進んでいるが、最初の版のまま送る。
  expect(entries[1].input).toEqual(entries[0].input);
  const [invitationId, ...others] = await pendingOf(recipient);
  expect(others).toEqual([]);
  await expect(dialog(page)).toContainText(reference(invitationId));
  await expect(items(page)).toHaveCount(1);
});

test('結果不明の後にやめると、入力を残して可能性を伝え、次は新しい版と操作IDで送る', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  const code = await issueCode(recipient);
  await openOverview(page, groupId);
  const { entries, loads } = record(page);
  await interceptOnce(page, operation, (route) => route.abort());
  await openEntry(page);
  await enter(page, code);
  await expect(alert(page)).toBeVisible();
  await button(page, 'やめる').click();
  await expect(alert(page)).toContainText(
    '招待がすでに作成されている可能性があります。',
  );
  await expect(input(page)).toBeEditable();
  await expect(input(page)).toHaveValue(code);
  await expect.poll(() => loads.length).toBe(3);

  // もう一度やめると閉じ、一覧で確かめるよう案内を残す。入力は消える。
  await button(page, 'やめる').click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(notice(page)).toContainText(
    '招待がすでに作成されている可能性があります。',
  );
  await expect(
    page.getByRole('heading', { name: '返事待ちの招待', exact: true }),
  ).toBeFocused();
  await expect(items(page)).toHaveCount(0);

  await openEntry(page);
  await expect(input(page)).toHaveValue('');
  await expect(notice(page)).toHaveText('');
  await enter(page, code);
  await expect(dialog(page)).toContainText('招待しました');
  expect(entries).toHaveLength(2);
  expect(entries[1].input.operationId).not.toBe(entries[0].input.operationId);
  await expect(items(page)).toHaveCount(1);
});

test('結果不明の間のEscapeは、送信中に何度押した後でも、編集へ戻すだけで入力を失わない', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  const code = await issueCode(recipient);
  await openOverview(page, groupId);
  const { entries, loads } = record(page);
  await openEntry(page);
  await input(page).fill(code);
  // Browserは、続けて押されたEscapeの一部で、止められない`cancel`と`close`を1回の操作で両方出す。
  // どの回でそうなるかは押した回数で変わるので、回数を変えて確かめる。
  for (const presses of [0, 1, 2, 3]) {
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    await interceptOnce(page, operation, async (route) => {
      await held;
      await route.abort();
    });
    await expect(button(page, '招待する')).toBeEnabled();
    await button(page, '招待する').click();
    await expect.poll(() => entries.length).toBe(presses + 1);
    for (let n = 0; n < presses; n++) {
      await page.keyboard.press('Escape');
      await expect(dialog(page)).toBeVisible();
    }
    release();
    await expect(button(page, 'もう一度試す')).toBeFocused();
    await page.keyboard.press('Escape');
    // Cancelの後の取り直しまで終わっても、dialogと入力が残っている。
    await expect.poll(() => loads.length).toBe(1 + (presses + 1) * 2);
    await expect(alert(page)).toContainText(
      '招待がすでに作成されている可能性があります。',
    );
    await expect(input(page)).toBeEditable();
    await expect(input(page)).toBeFocused();
    await expect(input(page)).toHaveValue(code);
  }
});

test('結果不明の案内の後に取り消せば取消の結果を示し、次のコード入力で案内を消す', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  const target = await invite(page, recipient, groupId);
  const code = await issueCode(recipient);
  await openOverview(page, groupId);
  await interceptOnce(page, operation, (route) => route.abort());
  await openEntry(page);
  await enter(page, code);
  await button(page, 'やめる').click();
  await button(page, 'やめる').click();
  await expect(notice(page)).toContainText(
    '招待がすでに作成されている可能性があります。',
  );
  await item(page, target)
    .getByRole('button', { name: /招待を取り消す/ })
    .click();
  await expect(notice(page)).toHaveText('');
  await dialog(page)
    .getByRole('button', { name: '招待を取り消す', exact: true })
    .click();
  await expect(notice(page)).toHaveText('招待を取り消しました。');
  await openEntry(page);
  await expect(notice(page)).toHaveText('');
});

test('画面を離れると（pagehide・別画面への移動）入力を消し、後から届いた結果も戻しても再表示しない', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  const code = await issueCode(recipient);
  await page.goto('/groups');
  await page.locator(`a[href="/groups/${groupId}"]`).click();
  await expect(heading(page)).toHaveText('グループの概要');
  const transit = (type: 'pagehide' | 'pageshow') =>
    page.evaluate(
      (name) =>
        window.dispatchEvent(
          new PageTransitionEvent(name, { persisted: true }),
        ),
      type,
    );
  await openEntry(page);
  await input(page).fill(code);
  await transit('pagehide');
  await expect(dialog(page)).toHaveCount(0);
  await expect(notice(page)).toHaveText('');
  expect(await page.content()).not.toContain(code);

  // 入力したままBrowserの「戻る」「進む」で移動しても、入力は再び出ない。
  await openEntry(page);
  await input(page).fill(code);
  await page.goBack();
  await expect(heading(page)).toHaveText('自分のグループ');
  await page.goForward();
  await expect(heading(page)).toHaveText('グループの概要');
  await expect(dialog(page)).toHaveCount(0);
  expect(await page.content()).not.toContain(code);

  // 送信中に離れたら、届いた成功を表示せず、戻ったときに一覧を取り直す。
  const { entries } = record(page);
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  await interceptOnce(page, operation, async (route) => {
    await held;
    await route.continue();
  });
  await openEntry(page);
  await enter(page, code);
  await expect.poll(() => entries.length).toBe(1);
  await transit('pagehide');
  await expect(dialog(page)).toHaveCount(0);
  const late = page.waitForResponse(
    (response) =>
      (
        response.request().postDataJSON() as {
          operationName?: string;
        } | null
      )?.operationName === operation,
  );
  release();
  expect(await (await late).json()).not.toHaveProperty('errors');
  await expect(notice(page)).toContainText(
    '招待がすでに作成されている可能性があります。',
  );
  await expect(items(page)).toHaveCount(0);
  await transit('pageshow');
  await expect(items(page)).toHaveCount(1);
  await expect(dialog(page)).toHaveCount(0);
  expect(await page.content()).not.toContain(code);
});

test('競合ではコードを残して最新の版で送り直せ、使用済みのコードでは理由を区別せずに案内する', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  await openOverview(page, groupId);
  const { entries } = record(page);
  await openEntry(page);
  // dialogを開いた後に別の画面で招待が増え、Groupの版が進む。
  await invite(page, recipient, groupId);
  const code = await issueCode(recipient);
  await enter(page, code);
  await expect(alert(page)).toContainText('コードはまだ使われていません。');
  await expect(input(page)).toHaveValue(code);
  await expect(items(page)).toHaveCount(1);
  await button(page, '招待する').click();
  await expect(dialog(page)).toContainText('招待しました');
  expect(entries[1].input).toEqual({
    ...entries[0].input,
    expectedVersion: Number(entries[0].input.expectedVersion) + 1,
    operationId: expect.stringMatching(uuidV4),
  });
  expect(entries[1].input.operationId).not.toBe(entries[0].input.operationId);
  await button(page, '閉じる').click();

  await openEntry(page);
  await enter(page, code);
  await expect(alert(page)).toContainText(
    '招待できませんでした。コードの期限が切れている、すでに使われた、または',
  );
  await expect(alert(page)).not.toContainText(code);
  await expect(items(page)).toHaveCount(2);
});

test('回数の上限と受付の拒否では、招待していないことと次の操作を示す', async ({
  page,
  control,
  browser,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  const code = await issueCode(recipient);
  await openOverview(page, groupId);
  const { entries, loads } = record(page);
  await openEntry(page);
  for (const [error, message] of [
    ['RATE_LIMITED', '60秒ほど待ってから'],
    ['REQUEST_REJECTED', '招待を受け付けられませんでした。'],
    ['INVALID_INPUT', '入力内容を確かめてください。'],
  ] as const) {
    await interceptOnce(page, operation, (route) =>
      route.fulfill(publicError(error)),
    );
    await enter(page, code);
    await expect(alert(page)).toContainText(message);
    await expect(input(page)).toBeFocused();
  }
  // 実行されていないので取り直さず、操作IDは毎回新しくする。
  expect(loads).toHaveLength(1);
  expect(new Set(entries.map((entry) => entry.input.operationId)).size).toBe(3);
  await enter(page, code);
  await expect(dialog(page)).toContainText('招待しました');
});

test('開いたときの取り直しに失敗したら送らず、dialogの中で取り直せる', async ({
  page,
  control,
}) => {
  const groupId = await ownGroup(page, control);
  await openOverview(page, groupId);
  await interceptOnce(page, 'GroupOverview', (route) => route.abort());
  await opener(page).click();
  await expect(alert(page)).toContainText('最新の状態を確認できませんでした。');
  await expect(button(page, '招待する')).toBeDisabled();
  await page.screenshot({
    path: test.info().outputPath('entry-refresh-failed.png'),
  });
  await button(page, 'もう一度確認する').click();
  await expect(input(page)).toBeFocused();
  await expect(button(page, '招待する')).toBeEnabled();
  await expect(alert(page)).toHaveCount(0);
});

test('取り直しで招待できなくなっていれば、入力を消して閉じ、入口も消す', async ({
  page,
  control,
}) => {
  const groupId = await ownGroup(page, control);
  await openOverview(page, groupId);
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  await interceptOnce(page, 'GroupOverview', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { data: { group: object } };
    await held;
    await route.fulfill({
      json: {
        data: {
          group: {
            ...body.data.group,
            lifecycle: 'CLOSING',
            pendingInvitations: null,
          },
        },
      },
    });
  });
  await opener(page).click();
  await expect(dialog(page).getByRole('status')).toHaveText(
    'グループの最新の状態を確認しています。',
  );
  await expect(button(page, '招待する')).toBeDisabled();
  // 取り直しの間も入力できる。
  await input(page).fill('synthetic-input');
  await page.screenshot({
    path: test.info().outputPath('entry-refreshing.png'),
  });
  release();
  await expect(notice(page)).toContainText(
    'このグループでは、いま招待できません。',
  );
  await expect(dialog(page)).toHaveCount(0);
  await expect(opener(page)).toHaveCount(0);
  await expect(page.locator('#main')).toBeFocused();
});

test('送信中はEscapeで閉じず1回だけ送り、Session失効では送らずログイン画面へ移る', async ({
  page,
  control,
  browser,
  context,
}) => {
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  const code = await issueCode(recipient);
  await openOverview(page, groupId);
  const { entries } = record(page);
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  await interceptOnce(page, operation, async (route) => {
    await held;
    await route.continue();
  });
  await openEntry(page);
  await enter(page, code);
  await expect.poll(() => entries.length).toBe(1);
  await expect(dialog(page).getByRole('status')).toHaveText('招待しています。');
  for (let n = 0; n < 4; n++) await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeVisible();
  await expect(button(page, 'やめる')).toBeDisabled();
  release();
  await expect(dialog(page)).toContainText('招待しました');
  expect(entries).toHaveLength(1);
  await button(page, '閉じる').click();

  const next = await issueCode(recipient);
  await openEntry(page);
  await input(page).fill(next);
  const other = await context.newPage();
  await other.goto('/login');
  await other.getByRole('button', { name: 'ログアウト', exact: true }).click();
  await expect(other.getByRole('status')).toHaveText('ログアウトしました。');
  await other.close();
  await button(page, '招待する').click();
  await expect(page).toHaveURL('/login');
  expect(new URL(page.url()).search).toBe('');
  expect(entries).toHaveLength(1);
  // 「戻る」でも入力が再び出ない。
  await page.goBack();
  await expect(heading(page)).toBeVisible();
  expect(await page.content()).not.toContain(next);
});

test('Keyboardだけで招待でき、Focusを閉じ込めて戻し、axe違反がなく、320px幅と200%拡大ではみ出さない', async ({
  page,
  control,
  browser,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const groupId = await ownGroup(page, control);
  const recipient = await signInRecipient(browser, control);
  const code = await issueCode(recipient);
  await openOverview(page, groupId);
  for (
    let n = 0;
    n < 12 &&
    !(await opener(page).evaluate((e) => e === document.activeElement));
    n++
  )
    await page.keyboard.press('Tab');
  await expect(opener(page)).toBeFocused();
  await expect(opener(page)).toHaveCSS('outline-style', 'solid');
  expect((await opener(page).boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await page.keyboard.press('Enter');
  await expect(input(page)).toBeFocused();
  await expect(input(page)).toHaveCSS('outline-style', 'solid');
  await expect(button(page, '招待する')).toBeEnabled();
  for (const target of [
    input(page),
    button(page, '招待する'),
    button(page, 'やめる'),
  ])
    expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  expect(await axeViolations(page)).toEqual([]);
  expect(await fitsWidth(page)).toBe(true);
  for (let n = 0; n < 6; n++) {
    await page.keyboard.press('Tab');
    expect(
      await page.evaluate(
        () =>
          document.activeElement === document.body ||
          document.activeElement?.closest('dialog') !== null,
      ),
    ).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(opener(page)).toBeFocused();

  // Errorの表示でも、はみ出しとaxe違反がない。
  await page.keyboard.press('Enter');
  await expect(button(page, '招待する')).toBeEnabled();
  await page.keyboard.type(code.slice(1));
  await page.keyboard.press('Enter');
  await expect(alert(page)).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  expect(await fitsWidth(page)).toBe(true);
  await page.screenshot({ path: test.info().outputPath('entry-320.png') });
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await fitsWidth(page)).toBe(true);
  await page.screenshot({ path: test.info().outputPath('entry-375.png') });
  await page.evaluate(() => {
    document.body.style.zoom = '2';
  });
  await page.setViewportSize({ width: 640, height: 900 });
  expect(await fitsWidth(page)).toBe(true);
  await page.evaluate(() => {
    document.body.style.zoom = '1';
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: test.info().outputPath('entry-desktop.png') });

  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText(code);
  await page.keyboard.press('Enter');
  await expect(
    dialog(page).getByRole('heading', { name: '招待しました' }),
  ).toBeFocused();
  await expect(items(page)).toHaveCount(1);
  await page.setViewportSize({ width: 320, height: 900 });
  expect(await axeViolations(page)).toEqual([]);
  expect(await fitsWidth(page)).toBe(true);
  await page.screenshot({ path: test.info().outputPath('entry-done-320.png') });
  await page.keyboard.press('Tab');
  await expect(button(page, '閉じる')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(opener(page)).toBeFocused();
  await page.screenshot({
    path: test.info().outputPath('overview-320.png'),
    fullPage: true,
  });
});
