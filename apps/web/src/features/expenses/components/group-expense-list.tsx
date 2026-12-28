import Link from 'next/link';
import { Time } from '../../../shared/ui/primitives/time';
import { expenseListPath } from '../expense-list-path';
import type {
  ExpenseGroup,
  ExpenseParticipant,
  GroupExpenseItem,
  GroupExpenseList,
} from '../graphql/group-expenses-response';

type ActiveParticipants = ExpenseGroup['activeParticipants'];

const yen = new Intl.NumberFormat('ja-JP');
const formatYen = (amount: number) => `${yen.format(amount)}円`;

const findActive = (
  { participantId }: ExpenseParticipant,
  active: ActiveParticipants,
) => active.find((candidate) => candidate.participantId === participantId);

/** 番号は登録時の値、添え書きは現在の参加者から作る。再参加した人の前の番号は、本人と結び付けない（ADR `manual-expense-public-contract` §2）。 */
const participantLabel = (
  participant: ExpenseParticipant,
  active: ActiveParticipants,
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

function ExpenseItem(
  props: Readonly<{ expense: GroupExpenseItem; active: ActiveParticipants }>,
) {
  const { expense, active } = props;
  return (
    <li className="group-item">
      <h3>
        {/* 書字方向を変える文字が入っていても、周りの表示へ影響させない。 */}
        {expense.description === null ? (
          '内容なし'
        ) : (
          <bdi>{expense.description}</bdi>
        )}
      </h3>
      <dl>
        <div>
          <dt>金額</dt>
          <dd>{formatYen(expense.amount)}</dd>
        </div>
        <div>
          <dt>発生日</dt>
          <dd>
            <time dateTime={expense.occurredOn}>
              {expense.occurredOn.replaceAll('-', '/')}
            </time>
          </dd>
        </div>
        <div>
          <dt>支払った人</dt>
          <dd>{participantLabel(expense.payer, active)}</dd>
        </div>
        <div>
          <dt>登録した日時</dt>
          <dd>
            <Time value={expense.registeredAt} />
          </dd>
        </div>
        <div className="expense-burdens">
          <dt>負担の内訳</dt>
          <dd>
            <ul>
              {expense.allocations.map(
                ({ participant, percentage, burden }) => (
                  <li key={participant.participantId}>
                    <span>{participantLabel(participant, active)}</span>{' '}
                    <span>{percentage}%</span> <span>{formatYen(burden)}</span>
                  </li>
                ),
              )}
            </ul>
          </dd>
        </div>
      </dl>
    </li>
  );
}

/**
 * Groupの支出の1ページを、APIが返した順（登録の新しい順）のまま表示する（同ADR §2・§4）。
 * @param props 検査済みの一覧と、参加者を見分けるためのGroupの情報。
 * @returns 一覧または空状態、必要な説明、前後のページへのLink。
 */
export function GroupExpenseListView(
  props: Readonly<{
    /** 表示中のGroup。Linkにだけ使う。 */ groupId: string;
    /** このページの位置。先頭ではundefined。 */ after: string | undefined;
    /** 1ページの支出。 */ list: GroupExpenseList;
    /** 状態と現在の参加者。 */ group: ExpenseGroup;
  }>,
) {
  const { groupId, after, group } = props;
  const { items, hasMore } = props.list;
  const active = group.activeParticipants;
  const someoneLeft = items.some(({ allocations }) =>
    allocations.some(
      ({ participant }) => findActive(participant, active) === undefined,
    ),
  );
  return (
    <section className="group-list" aria-labelledby="expenses-heading">
      <h2 id="expenses-heading">登録の新しい順</h2>
      {group.lifecycle === 'ARCHIVED' && (
        <p>アーカイブ済みのグループの支出です。</p>
      )}
      {someoneLeft && (
        <p>
          退出して再参加した人には、新しい番号が付きます。以前の支出は、前の番号のまま「退出済み」と表示します。
        </p>
      )}
      {items.length === 0 ? (
        <p>
          {after === undefined
            ? 'まだ支出はありません。'
            : 'これより前の支出はありません。'}
        </p>
      ) : (
        <ol>
          {items.map((expense) => (
            <ExpenseItem
              key={expense.expenseId}
              expense={expense}
              active={active}
            />
          ))}
        </ol>
      )}
      {(after !== undefined || hasMore) && (
        <nav className="page-links" aria-label="支出のページ">
          {after !== undefined && (
            <Link className="home-link" href={expenseListPath(groupId)}>
              先頭へ戻る
            </Link>
          )}
          {hasMore && (
            <Link
              className="home-link"
              href={expenseListPath(groupId, items[items.length - 1].expenseId)}
            >
              次の20件
            </Link>
          )}
        </nav>
      )}
    </section>
  );
}
