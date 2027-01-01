import type {
  ActiveParticipant,
  ExpenseContent,
  ExpenseParticipant,
} from './graphql/group-expenses-response';

/**
 * @param participant 支出に記録された参加者、または現在の参加者。
 * @param active 現在のActive参加者。
 * @returns 同じ参加期間の現在の参加者。退出済みならundefined。
 */
export const findActive = (
  { participantId }: ExpenseParticipant,
  active: readonly ActiveParticipant[],
): ActiveParticipant | undefined =>
  active.find((candidate) => candidate.participantId === participantId);

/**
 * @param expense 負担の対象は、登録したときの参加者の全員（0%の人を含む）。
 * @param active 現在のActive参加者。
 * @returns 対象に退出した人がいればtrue。再参加した人も、前の参加期間の支出では退出した人として数える。
 */
export const includesLeftParticipant = (
  expense: ExpenseContent,
  active: readonly ActiveParticipant[],
): boolean =>
  expense.allocations.some(
    ({ participant }) => findActive(participant, active) === undefined,
  );

/**
 * 一覧と登録画面で同じ、参加者の見分け方（ADR `manual-expense-public-contract` §2）。
 * 番号は登録時の値、添え書きは現在の参加者から作る。再参加した人の前の番号は、本人と結び付けない。
 * @param participant 表示する参加者。
 * @param active 現在のActive参加者。
 * @returns 例:「参加者1（あなた・オーナー）」。
 */
export const participantLabel = (
  participant: ExpenseParticipant,
  active: readonly ActiveParticipant[],
): string => {
  const current = findActive(participant, active);
  const notes =
    current === undefined
      ? ['退出済み']
      : [
          ...(current.isMe ? ['あなた'] : []),
          ...(current.isOwner ? ['オーナー'] : []),
        ];
  return `参加者${participant.joinOrder}${
    notes.length === 0 ? '' : `（${notes.join('・')}）`
  }`;
};
