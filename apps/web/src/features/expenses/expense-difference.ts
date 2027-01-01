import type { ExpenseContent } from './graphql/group-expenses-response';
import type { ExpenseContent as ExpenseInputContent } from './schemas/expense-input';

/** 訂正で変えられる項目。 */
export type ExpenseItemKey =
  'amount' | 'occurredOn' | 'description' | 'payer' | 'allocations';

/** 変更の履歴と訂正の画面で同じにする、項目の呼び名。 */
export const expenseItemNames: Readonly<Record<ExpenseItemKey, string>> = {
  amount: '金額',
  occurredOn: '発生日',
  description: '内容',
  payer: '支払った人',
  allocations: '割合',
};

/**
 * @param content APIが返した支出の内容。
 * @returns 同じ内容を送る入力。負担額は、金額・割合・支払った人から決まるので持たない。
 */
export const toExpenseInput = (
  content: ExpenseContent,
): ExpenseInputContent => ({
  amount: content.amount,
  occurredOn: content.occurredOn,
  description: content.description,
  payerParticipantId: content.payer.participantId,
  allocations: content.allocations.map(({ participant, percentage }) => ({
    participantId: participant.participantId,
    percentage,
  })),
});

/** 参加者ごとの割合。並び順の違いを変化とみなさない。 */
const sharesOf = ({ allocations }: ExpenseInputContent) =>
  allocations
    .map(({ participantId, percentage }) =>
      JSON.stringify([participantId, percentage]),
    )
    .sort()
    .join();

/**
 * @param before 変える前の内容。
 * @param after 変えた後の内容。
 * @returns 違う項目。画面に出す順に並べる。
 */
export const changedItems = (
  before: ExpenseInputContent,
  after: ExpenseInputContent,
): ExpenseItemKey[] => {
  const changed: Readonly<Record<ExpenseItemKey, boolean>> = {
    amount: before.amount !== after.amount,
    occurredOn: before.occurredOn !== after.occurredOn,
    description: before.description !== after.description,
    payer: before.payerParticipantId !== after.payerParticipantId,
    allocations: sharesOf(before) !== sharesOf(after),
  };
  const keys: readonly ExpenseItemKey[] = [
    'amount',
    'occurredOn',
    'description',
    'payer',
    'allocations',
  ];
  return keys.filter((key) => changed[key]);
};
