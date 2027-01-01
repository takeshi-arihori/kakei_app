import { Time } from '../../../shared/ui/primitives/time';
import type {
  ActiveParticipant,
  ExpenseContent,
  ExpenseGroup,
  ExpenseParticipant,
  GroupExpenseItem,
} from '../graphql/group-expenses-response';
import { findActive, participantLabel } from '../participant-label';
import type { OptionalTextError } from '../schemas/expense-input';

// 支出の画面で同じにする、値と誤りの見せ方。

const yen = new Intl.NumberFormat('ja-JP');
/**
 * @param amount 円の整数。
 * @returns 桁区切りと単位を付けた金額。
 */
export const formatYen = (amount: number): string => `${yen.format(amount)}円`;

/** 「内容」と「理由」の欄の誤りの案内。 */
export const optionalTextErrors: Readonly<Record<OptionalTextError, string>> = {
  'too-long': '50文字以内で入力してください。',
  forbidden:
    '改行や制御文字など、使えない文字が含まれています。入力し直してください。',
};

/**
 * 支出の発生日。
 * @param props `YYYY-MM-DD`の暦日。
 * @returns 年月日を`/`で区切った日付。
 */
export function OccurredOn(
  props: Readonly<{ /** 検査済みの発生日。 */ value: string }>,
) {
  return <time dateTime={props.value}>{props.value.replaceAll('-', '/')}</time>;
}

/**
 * 支出の「内容」。
 * @param props 検査済みの内容。
 * @returns 文字としての内容、または内容がないこと。
 */
export function ExpenseDescription(
  props: Readonly<{ /** 内容なしならnull。 */ value: string | null }>,
) {
  // 書字方向を変える文字が入っていても、周りの表示へ影響させない。
  return props.value === null ? '内容なし' : <bdi>{props.value}</bdi>;
}

/**
 * 取消済み・訂正ありの印。色だけに頼らず、文字で示す。
 * @param props 状態を持つ支出。
 * @returns 当てはまる印。どちらでもなければ何も出さない。
 */
export function ExpenseMarks(
  props: Readonly<{
    /** 状態と訂正の有無だけを使う。 */
    expense: Pick<GroupExpenseItem, 'status' | 'isCorrected'>;
  }>,
) {
  const { status, isCorrected } = props.expense;
  if (status !== 'CANCELLED' && !isCorrected) return null;
  return (
    <p className="expense-marks">
      {status === 'CANCELLED' && <span>取消済み</span>}{' '}
      {isCorrected && <span>訂正あり</span>}
    </p>
  );
}

/**
 * 金額・発生日・支払った人・負担の内訳を、APIの値のまま示す。
 * @param props 支出の内容と、参加者を見分けるための現在の参加者。
 * @returns `<dl>`に入れる項目。
 */
export function ExpenseContentItems(
  props: Readonly<{
    /** 現在の支出、または履歴の1版。 */ content: ExpenseContent;
    /** 登録した日時。履歴の版では、版の日時と紛れるので渡さない。 */
    registeredAt?: string;
    /** 現在のActive参加者。 */ active: readonly ActiveParticipant[];
  }>,
) {
  const { content, registeredAt, active } = props;
  return (
    <>
      <div>
        <dt>金額</dt>
        <dd>{formatYen(content.amount)}</dd>
      </div>
      <div>
        <dt>発生日</dt>
        <dd>
          <OccurredOn value={content.occurredOn} />
        </dd>
      </div>
      <div>
        <dt>支払った人</dt>
        <dd>{participantLabel(content.payer, active)}</dd>
      </div>
      {registeredAt !== undefined && (
        <div>
          <dt>登録した日時</dt>
          <dd>
            <Time value={registeredAt} />
          </dd>
        </div>
      )}
      <div className="expense-burdens">
        <dt>負担の内訳</dt>
        <dd>
          <ul>
            {content.allocations.map(({ participant, percentage, burden }) => (
              <li key={participant.participantId}>
                <span>{participantLabel(participant, active)}</span>{' '}
                <span>{percentage}%</span> <span>{formatYen(burden)}</span>
              </li>
            ))}
          </ul>
        </dd>
      </div>
    </>
  );
}

/**
 * 「退出済み」が出る画面でだけ、再参加で番号が変わることを1文で説明する（ADR `manual-expense-public-contract` §2）。
 * @param props 画面に番号を出す参加者と、現在の参加者。
 * @returns 説明。全員がいま参加していれば何も出さない。
 */
export function RejoinNote(
  props: Readonly<{
    /** 画面に番号を出す全員。重複してよい。 */
    participants: readonly ExpenseParticipant[];
    /** 現在のActive参加者。 */ active: readonly ActiveParticipant[];
  }>,
) {
  return props.participants.every(
    (participant) => findActive(participant, props.active) !== undefined,
  ) ? null : (
    <p>
      退出して再参加した人には、新しい番号が付きます。以前の支出は、前の番号のまま「退出済み」と表示します。
    </p>
  );
}

/**
 * アーカイブ済みのGroupであることの説明。
 * @param props Groupの状態。
 * @returns 説明。アーカイブ済みでなければ何も出さない。
 */
export function ArchivedNote(
  props: Readonly<{
    /** 検査済みのGroupの状態。 */ lifecycle: ExpenseGroup['lifecycle'];
  }>,
) {
  return props.lifecycle === 'ARCHIVED' ? (
    <p>アーカイブ済みのグループの支出です。</p>
  ) : null;
}
