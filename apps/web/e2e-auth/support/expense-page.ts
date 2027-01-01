// 支出の一覧・詳細・取消のE2Eが共有する、準備の操作と画面の部品。
import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { send } from './group-overview-page';

export const rows = (page: Page) =>
  page
    .getByRole('region', { name: '登録の新しい順', exact: true })
    .locator('ol > li');
export const link = (page: Page, name: string) =>
  page.getByRole('link', { name, exact: true });
export const history = (page: Page) =>
  page
    .getByRole('region', { name: '変更の履歴', exact: true })
    .locator('ol > li');
export const activeParticipants = async (page: Page, groupId: string) =>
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
export const register = async (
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
export const registerNumbered = async (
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
/** 訂正の画面（#436）がまだないので、同じ同一Origin`/graphql`へ直接送って準備する。 */
export const correct = (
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
/** 別の操作が先に確定した状態を作るため、確認dialogを通さずに直接送って取り消す。 */
export const cancel = (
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
