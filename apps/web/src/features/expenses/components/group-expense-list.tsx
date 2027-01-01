import Link from 'next/link';
import { expenseDetailPath, expenseListPath } from '../expense-list-path';
import type {
  ExpenseGroup,
  GroupExpenseItem,
  GroupExpenseList,
} from '../graphql/group-expenses-response';
import {
  ArchivedNote,
  ExpenseContentItems,
  ExpenseDescription,
  ExpenseMarks,
  RejoinNote,
} from './expense-content';

function ExpenseItem(
  props: Readonly<{
    expense: GroupExpenseItem;
    active: ExpenseGroup['activeParticipants'];
    href: string;
  }>,
) {
  const { expense, active, href } = props;
  return (
    <li className="group-item">
      <h3>
        <a href={href}>
          <ExpenseDescription value={expense.description} />
        </a>
      </h3>
      <ExpenseMarks expense={expense} />
      <dl>
        <ExpenseContentItems
          content={expense}
          registeredAt={expense.registeredAt}
          active={active}
        />
      </dl>
    </li>
  );
}

/**
 * Groupの支出の1ページを、APIが返した順（登録の新しい順）のまま表示する（ADR `manual-expense-public-contract` §2・§4）。
 * 取り消した支出も元の位置に残し、各行の見出しを詳細へのLinkにする（ADR `manual-expense-correction-and-cancellation` §3・§8）。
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
  return (
    <section className="group-list" aria-labelledby="expenses-heading">
      <h2 id="expenses-heading">登録の新しい順</h2>
      <ArchivedNote lifecycle={group.lifecycle} />
      <RejoinNote
        participants={items.flatMap(({ allocations }) =>
          allocations.map(({ participant }) => participant),
        )}
        active={active}
      />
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
              href={expenseDetailPath(groupId, expense.expenseId, after)}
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
