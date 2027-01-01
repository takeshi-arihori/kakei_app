import type { ReactNode } from 'react';
import { Time } from '../../../shared/ui/primitives/time';
import type {
  ActiveParticipant,
  ExpenseContent,
  ExpenseGroup,
  ExpenseRevision,
  GroupExpenseDetail,
} from '../graphql/group-expenses-response';
import { participantLabel } from '../participant-label';
import {
  ArchivedNote,
  ExpenseContentItems,
  ExpenseDescription,
  ExpenseMarks,
  RejoinNote,
} from './expense-content';

const kindNames: Readonly<Record<ExpenseRevision['kind'], string>> = {
  REGISTERED: '登録',
  CORRECTED: '訂正',
  CANCELLED: '取消',
};

/** 参加者ごとの割合。並び順の違いを変化とみなさない。負担額は、金額・割合・支払った人から決まるので比べない。 */
const sharesOf = ({ allocations }: ExpenseContent) =>
  allocations
    .map(({ participant, percentage }) =>
      JSON.stringify([participant.participantId, percentage]),
    )
    .sort()
    .join();
const changedItems = (before: ExpenseContent, after: ExpenseContent) =>
  [
    before.amount !== after.amount && '金額',
    before.occurredOn !== after.occurredOn && '発生日',
    before.description !== after.description && '内容',
    before.payer.participantId !== after.payer.participantId && '支払った人',
    sharesOf(before) !== sharesOf(after) && '割合',
  ].filter((name) => name !== false);

function Item(props: Readonly<{ name: string; children: ReactNode }>) {
  return (
    <div>
      <dt>{props.name}</dt>
      <dd>{props.children}</dd>
    </div>
  );
}

function RevisionItem(
  props: Readonly<{
    revision: ExpenseRevision;
    previous: ExpenseRevision | undefined;
    active: readonly ActiveParticipant[];
  }>,
) {
  const { revision, previous, active } = props;
  return (
    <li className="group-item">
      <h3>{`${revision.version}. ${kindNames[revision.kind]}`}</h3>
      <dl>
        <Item name="日時">
          <Time value={revision.at} />
        </Item>
        {/* 登録者は公開しない約束なので、登録には操作した人の欄ごと出さず、分からない理由も説明しない。 */}
        {revision.actor !== null && (
          <>
            <Item name="操作した人">
              {participantLabel(revision.actor, active)}
            </Item>
            <Item name="理由">
              {revision.reason === null ? 'なし' : <bdi>{revision.reason}</bdi>}
            </Item>
          </>
        )}
        {revision.kind === 'CORRECTED' && previous !== undefined && (
          <Item name="変わった項目">
            {changedItems(previous, revision).join('、')}
          </Item>
        )}
      </dl>
      <details>
        <summary>この版の内容</summary>
        <dl>
          <Item name="内容">
            <ExpenseDescription value={revision.description} />
          </Item>
          <ExpenseContentItems content={revision} active={active} />
        </dl>
      </details>
    </li>
  );
}

/**
 * 支出1件の現在の内容と、版の昇順の履歴を表示する（ADR `manual-expense-correction-and-cancellation` §4・§8）。
 * @param props 検査済みの詳細、参加者を見分けるためのGroupの情報、支出への操作。
 * @returns 現在の内容と状態、必要な説明、各版の要点と、開いて確かめる全内容。
 */
export function GroupExpenseDetailView(
  props: Readonly<{
    /** 現在の内容と履歴。 */ detail: GroupExpenseDetail;
    /** 状態と現在の参加者。 */ group: ExpenseGroup;
    /** いまの内容の後に置く操作。 */ actions: ReactNode;
  }>,
) {
  const { expense, revisions } = props.detail;
  const active = props.group.activeParticipants;
  return (
    <>
      <section className="group-list" aria-labelledby="expense-heading">
        <h2 id="expense-heading">
          <ExpenseDescription value={expense.description} />
        </h2>
        <ExpenseMarks expense={expense} />
        <ArchivedNote lifecycle={props.group.lifecycle} />
        <RejoinNote
          participants={revisions.flatMap(({ actor, allocations }) => [
            ...(actor === null ? [] : [actor]),
            ...allocations.map(({ participant }) => participant),
          ])}
          active={active}
        />
        <dl className="group-item">
          <ExpenseContentItems
            content={expense}
            registeredAt={expense.registeredAt}
            active={active}
          />
        </dl>
        {props.actions}
      </section>
      <section
        className="group-list expense-history"
        aria-labelledby="history-heading"
      >
        <h2 id="history-heading">変更の履歴</h2>
        <ol>
          {revisions.map((revision, index) => (
            <RevisionItem
              key={revision.version}
              revision={revision}
              previous={revisions[index - 1]}
              active={active}
            />
          ))}
        </ol>
      </section>
    </>
  );
}
