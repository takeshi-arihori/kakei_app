import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { expect, test } from './support/browser-fixture';
import {
  axeViolations,
  fitsWidth,
  heading,
  interceptOnce,
  invite,
  items as ownerItems,
  openOverview,
  ownGroup,
  publicError,
  reference,
  send,
  signInRecipient,
  uuidV4,
  versionOf,
} from './support/group-overview-page';

type Accept = Readonly<{
  input: Record<string, unknown>;
  csrf: string | undefined;
}>;
/** 画面が送った受諾と一覧の取り直しを記録する。準備用の`send`はOperation名を付けないので混ざらない。 */
const record = (page: Page) => {
  const accepts: Accept[] = [];
  const loads: unknown[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname !== '/graphql') return;
    const body = request.postDataJSON() as {
      operationName?: string;
      variables: { input: Record<string, unknown> };
    };
    if (body.operationName === 'AcceptInvitation')
      accepts.push({
        input: body.variables.input,
        csrf: request.headers()['x-csrf-token'],
      });
    if (body.operationName === 'MyPendingInvitations') loads.push(body);
  });
  return { accepts, loads };
};
const region = (page: Page) =>
  page.getByRole('region', { name: '届いている招待' });
const items = (page: Page) => region(page).getByRole('listitem');
const item = (page: Page, invitationId: string) =>
  items(page).filter({ hasText: reference(invitationId) });
const opener = (page: Page, invitationId: string) =>
  item(page, invitationId).getByRole('button', { name: '参加する' });
const notice = (page: Page) => region(page).locator('> [aria-live]');
const dialog = (page: Page) => page.getByRole('dialog');
const dialogButton = (
  page: Page,
  name: '参加する' | 'もう一度試す' | 'やめる',
) => dialog(page).getByRole('button', { name, exact: true });
const groupsLink = (page: Page) =>
  region(page).getByRole('link', { name: '自分のグループを見る' });
const openInvitations = async (page: Page) => {
  await page.goto('/invitations');
  await expect(heading(page)).toHaveText('招待');
};
const accept = async (page: Page, invitationId: string) => {
  await opener(page, invitationId).click();
  await dialogButton(page, '参加する').click();
};
/** 同じOwnerの2つ目のGroupを作る。 */
const anotherGroup = async (owner: Page) =>
  (
    await send<{ createGroup: { groupId: string } }>(
      owner,
      'mutation ($input: CreateGroupInput!) { createGroup(input: $input) { groupId } }',
      { input: { operationId: randomUUID() } },
    )
  ).createGroup.groupId;

test('2人の利用者が、コードの発行から招待・照合番号の確認・受諾・参加後の表示までを画面だけでつなげる', async ({
  page: owner,
  control,
  browser,
}) => {
  const groupId = await ownGroup(owner, control);
  const recipient = await signInRecipient(browser, control);
  const logs: string[] = [];
  recipient.on('console', (message) => logs.push(message.text()));
  const { accepts, loads } = record(recipient);

  // 宛先: コードを発行する。まだ招待は届いていない。
  await openInvitations(recipient);
  await expect(region(recipient)).toContainText('届いている招待はありません。');
  await recipient
    .getByRole('button', { name: 'コードを発行', exact: true })
    .click();
  const code = await recipient
    .getByRole('region', { name: '招待コード' })
    .locator('code')
    .innerText();

  // Owner: Group概要から、伝えられたコードを入力して招待する。
  await openOverview(owner, groupId);
  await owner.getByRole('button', { name: '招待コードを入力' }).click();
  await dialog(owner).getByRole('textbox', { name: '招待コード' }).fill(code);
  await dialog(owner).getByRole('button', { name: '招待する' }).click();
  const told = dialog(owner).locator('.invitation-reference');
  await expect(told).toHaveText(/^[0-9A-F]{4}-[0-9A-F]{4}$/);
  const ownerReference = await told.innerText();
  await dialog(owner).getByRole('button', { name: '閉じる' }).click();
  await expect(ownerItems(owner)).toHaveCount(1);
  await expect(ownerItems(owner)).toContainText(ownerReference);

  // 宛先: 一覧を更新し、Ownerから伝えられた照合番号と同じ招待を確かめて参加する。
  await region(recipient).getByRole('button', { name: '一覧を更新' }).click();
  await expect(notice(recipient)).toHaveText('一覧を更新しました。');
  await expect(items(recipient)).toHaveCount(1);
  await expect(items(recipient)).toContainText(ownerReference);
  await expect(items(recipient)).toContainText('参加人数1人');
  await items(recipient).getByRole('button', { name: '参加する' }).click();
  await expect(dialog(recipient)).toContainText(ownerReference);
  expect(accepts).toHaveLength(0);
  await dialogButton(recipient, '参加する').dblclick();
  await expect(notice(recipient)).toHaveText('グループに参加しました。');
  await expect(region(recipient)).toContainText('届いている招待はありません。');
  await expect(
    recipient.getByRole('heading', { name: '届いている招待', exact: true }),
  ).toBeFocused();
  expect(accepts).toHaveLength(1);
  expect(accepts[0].input).toEqual({
    groupId,
    invitationId: expect.stringMatching(uuidV4),
    expectedVersion: 2,
    operationId: expect.stringMatching(uuidV4),
  });
  await expect.poll(() => loads.length).toBe(2);

  // 操作IDとCSRF Tokenを、URL・履歴・保存先・consoleへ残さない。
  const kept = await recipient.evaluate(() =>
    JSON.stringify([
      location.href,
      history.state,
      { ...localStorage },
      { ...sessionStorage },
      document.cookie,
      document.documentElement.outerHTML,
    ]),
  );
  for (const secret of [
    String(accepts[0].input.operationId),
    String(accepts[0].csrf),
  ]) {
    expect(secret.length).toBeGreaterThan(20);
    expect(kept + logs.join('\n')).not.toContain(secret);
  }

  // 宛先: 自分のグループに参加者として出て、概要を開ける。
  await groupsLink(recipient).click();
  await expect(heading(recipient)).toHaveText('自分のグループ');
  const joined = recipient.locator('main').getByRole('listitem');
  await expect(joined).toHaveCount(1);
  await expect(joined).toContainText('参加者');
  await expect(joined).toContainText('2人');
  await joined.getByRole('link').click();
  await expect(recipient).toHaveURL(`/groups/${groupId}`);
  await expect(heading(recipient)).toHaveText('グループの概要');

  // Owner: 返事待ちの招待から消え、参加人数が増える。
  await openOverview(owner, groupId);
  await expect(owner.getByText('返事待ちの招待はありません。')).toBeVisible();
  await expect(owner.locator('main')).toContainText('2人');
  await recipient.context().close();
});

test('参加した招待は、別の画面から「戻る」で戻っても再び出ない', async ({
  page: owner,
  control,
  browser,
}) => {
  const groupId = await ownGroup(owner, control);
  const recipient = await signInRecipient(browser, control);
  const target = await invite(owner, recipient, groupId);
  await openInvitations(recipient);
  await accept(recipient, target);
  await expect(notice(recipient)).toHaveText('グループに参加しました。');
  await groupsLink(recipient).click();
  await expect(heading(recipient)).toHaveText('自分のグループ');
  await recipient.goBack();
  await expect(heading(recipient)).toHaveText('招待');
  await expect(region(recipient)).toContainText('届いている招待はありません。');
  await expect(items(recipient)).toHaveCount(0);

  // bfcacheから戻ったときも取り直す（復元そのものは、Eventを合成して代える）。
  const { loads } = record(recipient);
  await recipient.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent('pageshow', { persisted: true }),
    ),
  );
  await expect.poll(() => loads.length).toBe(1);
  await recipient.context().close();
});

test('受諾の送信中に離れて戻っても、参加した招待を一覧に残さない', async ({
  page: owner,
  control,
  browser,
}) => {
  const groupId = await ownGroup(owner, control);
  const recipient = await signInRecipient(browser, control);
  const target = await invite(owner, recipient, groupId);
  await recipient.goto('/');
  await recipient
    .getByRole('link', { name: '招待コードの発行・届いた招待の確認' })
    .click();
  await expect(items(recipient)).toHaveCount(1);
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  // APIでは参加が済み、応答だけがまだ届いていない間に画面を離れる。
  await interceptOnce(recipient, 'AcceptInvitation', async (route) => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  await accept(recipient, target);
  await expect
    .poll(async () => {
      const { group } = await send<{
        group: { activeParticipantCount: number };
      }>(
        owner,
        'query ($groupId: ID!) { group(groupId: $groupId) { activeParticipantCount } }',
        { groupId },
      );
      return group.activeParticipantCount;
    })
    .toBe(2);
  await recipient.goBack();
  await expect(recipient).toHaveURL('/');
  await recipient.goForward();
  await expect(heading(recipient)).toHaveText('招待');
  await expect(region(recipient)).toContainText('届いている招待はありません。');
  release();
  await recipient.context().close();
});

test('受諾の応答が結果不明なら同じ入力と操作IDで再試行し、次の受諾は新しい操作IDで送る', async ({
  page: owner,
  control,
  browser,
}) => {
  const first = await ownGroup(owner, control);
  const second = await anotherGroup(owner);
  const recipient = await signInRecipient(browser, control);
  const next = await invite(owner, recipient, second);
  const target = await invite(owner, recipient, first);
  await openInvitations(recipient);
  const { accepts, loads } = record(recipient);
  // APIではcommit済みだが、Browserへは結果不明として届くことを再現する。
  await interceptOnce(recipient, 'AcceptInvitation', async (route) => {
    const response = await route.fetch();
    expect(await response.json()).not.toHaveProperty('errors');
    await route.fulfill(publicError('SERVICE_UNAVAILABLE'));
  });

  await accept(recipient, target);
  await expect(dialog(recipient).getByRole('alert')).toContainText(
    '参加できたか確認できませんでした。',
  );
  // 自動では送り直さない。取り直した一覧から招待が消えても、同じ対象で再試行できる。
  await expect(items(recipient)).toHaveCount(1);
  expect(loads).toHaveLength(1);
  expect(accepts).toHaveLength(1);
  await expect(dialogButton(recipient, 'もう一度試す')).toBeFocused();
  await recipient.screenshot({
    path: test.info().outputPath('accept-retry.png'),
  });
  await dialogButton(recipient, 'もう一度試す').click();
  await expect(notice(recipient)).toHaveText('グループに参加しました。');
  expect(accepts).toHaveLength(2);
  expect(accepts[1].input).toEqual(accepts[0].input);

  await accept(recipient, next);
  await expect(region(recipient)).toContainText('届いている招待はありません。');
  expect(accepts).toHaveLength(3);
  expect(accepts[2].input.operationId).not.toBe(accepts[0].input.operationId);
  // 再試行で二重に参加していない。
  await openOverview(owner, first);
  await expect(owner.locator('main')).toContainText('2人');
  await recipient.context().close();
});

test('結果不明の後にやめると、参加した可能性を伝えて一覧を取り直し、操作IDを使い回さない', async ({
  page: owner,
  control,
  browser,
}) => {
  const groupId = await ownGroup(owner, control);
  const recipient = await signInRecipient(browser, control);
  const target = await invite(owner, recipient, groupId);
  await openInvitations(recipient);
  const { accepts, loads } = record(recipient);
  await interceptOnce(recipient, 'AcceptInvitation', (route) => route.abort());

  await accept(recipient, target);
  await expect(dialog(recipient).getByRole('alert')).toBeVisible();
  await dialogButton(recipient, 'やめる').click();
  await expect(notice(recipient)).toContainText(
    'すでに参加している可能性があります。',
  );
  await expect(groupsLink(recipient)).toBeVisible();
  await expect.poll(() => loads.length).toBe(2);
  // 届いていなかったので招待は残っている。もう一度参加できる。
  await expect(opener(recipient, target)).toBeEnabled();
  await accept(recipient, target);
  await expect(notice(recipient)).toHaveText('グループに参加しました。');
  expect(accepts).toHaveLength(2);
  expect(accepts[1].input.operationId).not.toBe(accepts[0].input.operationId);
  // 操作ごとに1回だけ取り直し、その後もPollingしない。
  await recipient.waitForTimeout(1500);
  expect(loads).toHaveLength(3);
  await recipient.context().close();
});

test('競合では最新の一覧で確かめ直してもらい、取り消された招待では参加できないことを示す', async ({
  page: owner,
  control,
  browser,
}) => {
  const groupId = await ownGroup(owner, control);
  const recipient = await signInRecipient(browser, control);
  const first = await invite(owner, recipient, groupId);
  await openInvitations(recipient);
  const { accepts } = record(recipient);
  // 表示した後に別の招待が増え、Groupの版が進む。
  const added = await invite(owner, recipient, groupId);

  await accept(recipient, first);
  await expect(notice(recipient)).toContainText(
    'グループの状態が変わったため、参加しませんでした。',
  );
  await expect(items(recipient)).toHaveCount(2);
  await expect(opener(recipient, first)).toBeEnabled();

  // 確認を開いている間に、Ownerがすべて取り消す（自分宛てが1件でも残れば、版の不一致でCONFLICTになる）。
  await opener(recipient, first).click();
  for (const invitationId of [added, first])
    await send(
      owner,
      'mutation ($input: CancelInvitationInput!) { cancelInvitation(input: $input) { invitationId } }',
      {
        input: {
          groupId,
          invitationId,
          expectedVersion: await versionOf(owner, groupId),
          operationId: randomUUID(),
        },
      },
    );
  await dialogButton(recipient, '参加する').click();
  await expect(notice(recipient)).toContainText(
    'この招待では参加できませんでした。',
  );
  await expect(region(recipient)).toContainText('届いている招待はありません。');
  await expect(items(recipient)).toHaveCount(0);
  expect(accepts).toHaveLength(2);
  expect(accepts[1].input.operationId).not.toBe(accepts[0].input.operationId);
  expect(accepts[1].input.expectedVersion).toBe(
    Number(accepts[0].input.expectedVersion) + 1,
  );
  await recipient.context().close();
});

test('受諾の回数が上限に達したら自動で送り直さず、待った後に同じ操作IDで送れる', async ({
  page: owner,
  control,
  browser,
}) => {
  const groupId = await ownGroup(owner, control);
  const recipient = await signInRecipient(browser, control);
  const target = await invite(owner, recipient, groupId);
  await openInvitations(recipient);
  const { accepts, loads } = record(recipient);
  await interceptOnce(recipient, 'AcceptInvitation', (route) =>
    route.fulfill(publicError('RATE_LIMITED')),
  );
  await accept(recipient, target);
  await expect(dialog(recipient).getByRole('alert')).toContainText(
    'まだ参加していません。操作の回数が上限に達しました。60秒ほど待ってから',
  );
  await recipient.waitForTimeout(1500);
  expect(accepts).toHaveLength(1);
  expect(loads).toHaveLength(0);
  await dialogButton(recipient, 'もう一度試す').click();
  await expect(notice(recipient)).toHaveText('グループに参加しました。');
  expect(accepts[1].input).toEqual(accepts[0].input);
  await recipient.context().close();
});

test('受諾時にSessionが失効していれば、受諾を送らずログイン画面へ移る', async ({
  page: owner,
  control,
  browser,
}) => {
  const groupId = await ownGroup(owner, control);
  const recipient = await signInRecipient(browser, control);
  const target = await invite(owner, recipient, groupId);
  await openInvitations(recipient);
  const { accepts } = record(recipient);
  const other = await recipient.context().newPage();
  await other.goto('/login');
  await other.getByRole('button', { name: 'ログアウト', exact: true }).click();
  await expect(other.getByRole('status')).toHaveText('ログアウトしました。');
  await other.close();

  await accept(recipient, target);
  await expect(recipient).toHaveURL('/login');
  expect(new URL(recipient.url()).search).toBe('');
  expect(accepts).toHaveLength(0);
  await recipient.context().close();
});

test('Keyboardだけで参加でき、Focusを閉じ込めて戻し、axe違反がなく、320px幅と200%拡大ではみ出さない', async ({
  page: owner,
  control,
  browser,
}) => {
  const groupId = await ownGroup(owner, control);
  const page = await signInRecipient(browser, control);
  await page.setViewportSize({ width: 320, height: 900 });
  const target = await invite(owner, page, groupId);
  await openInvitations(page);
  const button = opener(page, target);
  for (
    let n = 0;
    n < 16 && !(await button.evaluate((e) => e === document.activeElement));
    n++
  )
    await page.keyboard.press('Tab');
  await expect(button).toBeFocused();
  await expect(button).toHaveCSS('outline-style', 'solid');
  for (const control of [
    button,
    region(page).getByRole('button', { name: '一覧を更新' }),
  ])
    expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  expect(await axeViolations(page)).toEqual([]);
  expect(await fitsWidth(page)).toBe(true);
  await page.screenshot({
    path: test.info().outputPath('invitations-320.png'),
    fullPage: true,
  });

  // 最初は参加しない側にFocusを置く。Escapeで閉じれば、押したボタンへ戻る。
  await page.keyboard.press('Enter');
  await expect(dialogButton(page, 'やめる')).toBeFocused();
  expect(await axeViolations(page)).toEqual([]);
  expect(await fitsWidth(page)).toBe(true);
  for (const name of ['参加する', 'やめる'] as const)
    expect(
      (await dialogButton(page, name).boundingBox())?.height,
    ).toBeGreaterThanOrEqual(44);
  // 見比べる照合番号は、狭い幅でも1行で示す。
  expect(
    await dialog(page)
      .locator('.invitation-reference')
      .evaluate((element) => element.getClientRects().length),
  ).toBe(1);
  await page.screenshot({
    path: test.info().outputPath('accept-dialog-320.png'),
  });
  for (let n = 0; n < 6; n++) {
    await page.keyboard.press('Tab');
    // Browserの操作部（body）へは出るが、背面の画面の操作対象へは移らない。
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
  await expect(button).toBeFocused();

  await page.evaluate(() => {
    document.body.style.zoom = '2';
  });
  await page.setViewportSize({ width: 640, height: 900 });
  expect(await fitsWidth(page)).toBe(true);
  await page.keyboard.press('Enter');
  await expect(dialog(page)).toBeVisible();
  expect(await fitsWidth(page)).toBe(true);
  await page.evaluate(() => {
    document.body.style.zoom = '1';
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({
    path: test.info().outputPath('accept-dialog-desktop.png'),
  });

  await page.keyboard.press('Shift+Tab');
  await expect(dialogButton(page, '参加する')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(notice(page)).toHaveText('グループに参加しました。');
  await expect(
    page.getByRole('heading', { name: '届いている招待', exact: true }),
  ).toBeFocused();
  expect(await axeViolations(page)).toEqual([]);
  await page.screenshot({
    path: test.info().outputPath('invitations-desktop.png'),
    fullPage: true,
  });
  await page.context().close();
});
