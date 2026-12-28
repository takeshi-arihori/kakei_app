// Group概要画面のE2E（招待取消・コード入力）と受諾のE2Eが共有する、準備の操作と画面の部品。
import type { Browser, Page, Route } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, login, prepare } from './browser-fixture';

export const uuidV4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const axePath = createRequire(resolve(process.cwd(), 'package.json')).resolve(
  'axe-core/axe.min.js',
);
export const reference = (invitationId: string) =>
  `${invitationId.slice(0, 4)}-${invitationId.slice(4, 8)}`.toUpperCase();

/** 画面を通さない準備の操作（招待の作成、版の確認など）を、画面と同じ同一Origin`/graphql`へ直接送って準備する。 */
export const send = async <T>(
  page: Page,
  query: string,
  variables: unknown = {},
): Promise<T> => {
  const body = await page.evaluate(
    async ([text, values]) => {
      const session = (await (
        await fetch('/auth/session', {
          headers: { 'X-Kakei-Request': '1' },
          cache: 'no-store',
        })
      ).json()) as { csrfToken: string };
      const response = await fetch('/graphql', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Kakei-Request': '1',
          'X-CSRF-Token': session.csrfToken,
        },
        body: JSON.stringify({ query: text, variables: values }),
      });
      return (await response.json()) as { data: unknown; errors?: unknown };
    },
    [query, variables] as const,
  );
  expect(body.errors).toBeUndefined();
  return body.data as T;
};

export const publicError = (code: string) => ({
  status: 200,
  json: {
    errors: [
      {
        message: '現在処理できません。',
        extensions: { code, requestId: '00000000-0000-4000-8000-000000000001' },
      },
    ],
    data: null,
  },
});
/** 画面が次に送る、指定したOperationの1回だけの応答を差し替える。 */
export const interceptOnce = async (
  page: Page,
  operationName: string,
  handle: (route: Route) => Promise<void>,
) => {
  let handled = false;
  await page.route('**/graphql', async (route) => {
    const body = route.request().postDataJSON() as { operationName?: string };
    if (handled || body.operationName !== operationName) {
      await route.fallback();
      return;
    }
    handled = true;
    await handle(route);
  });
};

export const items = (page: Page) =>
  page.getByRole('region', { name: '返事待ちの招待' }).getByRole('listitem');
export const item = (page: Page, invitationId: string) =>
  items(page).filter({ hasText: reference(invitationId) });
export const notice = (page: Page) =>
  page.locator('.group-overview > [aria-live]');
export const heading = (page: Page) => page.getByRole('heading', { level: 1 });

export const signInRecipient = async (browser: Browser, control: string) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await prepare(page, control, 'valid', 'recipient');
  await login(page);
  return page;
};
export const versionOf = async (page: Page, groupId: string) =>
  (
    await send<{ group: { version: number } }>(
      page,
      'query ($groupId: ID!) { group(groupId: $groupId) { version } }',
      { groupId },
    )
  ).group.version;
/** 宛先として招待コードを発行する。 */
export const issueCode = async (recipient: Page) =>
  (
    await send<{ issueRecipientCode: { code: string } }>(
      recipient,
      'mutation { issueRecipientCode { code } }',
    )
  ).issueRecipientCode.code;
export const invite = async (owner: Page, recipient: Page, groupId: string) => {
  const code = await issueCode(recipient);
  const { createInvitationFromRecipientCode } = await send<{
    createInvitationFromRecipientCode: { invitationId: string };
  }>(
    owner,
    'mutation ($input: CreateInvitationFromRecipientCodeInput!) { createInvitationFromRecipientCode(input: $input) { invitationId } }',
    {
      input: {
        code,
        groupId,
        expectedVersion: await versionOf(owner, groupId),
        operationId: randomUUID(),
      },
    },
  );
  return createInvitationFromRecipientCode.invitationId;
};
/** 宛先を招待し、受諾まで済ませる。 */
export const join = async (owner: Page, recipient: Page, groupId: string) => {
  const invitationId = await invite(owner, recipient, groupId);
  await send(
    recipient,
    'mutation ($input: AcceptInvitationInput!) { acceptInvitation(input: $input) { groupId } }',
    {
      input: {
        groupId,
        invitationId,
        expectedVersion: await versionOf(owner, groupId),
        operationId: randomUUID(),
      },
    },
  );
};
/** Ownerがログインし、Groupを1つ作った状態にする。 */
export const ownGroup = async (page: Page, control: string) => {
  await prepare(page, control);
  await login(page);
  return (
    await send<{ createGroup: { groupId: string } }>(
      page,
      'mutation ($input: CreateGroupInput!) { createGroup(input: $input) { groupId } }',
      { input: { operationId: randomUUID() } },
    )
  ).createGroup.groupId;
};
export const openOverview = async (page: Page, groupId: string) => {
  await page.goto(`/groups/${groupId}`);
  await expect(heading(page)).toHaveText('グループの概要');
};
export const axeViolations = async (page: Page) => {
  await page.addScriptTag({ path: axePath });
  return page.evaluate(async () => {
    const axe = (
      window as unknown as {
        axe: {
          run: (
            context: Document,
            options: unknown,
          ) => Promise<{ violations: { id: string }[] }>;
        };
      }
    ).axe;
    const result = await axe.run(document, {
      runOnly: {
        type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
      },
    });
    return result.violations.map((violation) => violation.id);
  });
};
export const fitsWidth = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth <=
        document.documentElement.clientWidth &&
      [...document.querySelectorAll('dialog')].every(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
  );
