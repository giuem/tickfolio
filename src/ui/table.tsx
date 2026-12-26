import type { JSX } from "@solidjs/web";
import { type Accessor, For, Show } from "solid-js";

export interface TableGroup<Row> {
  key: string;
  rows: readonly Row[];
}

/** 单元格拿到的是 accessor，数据刷新时只更新变化的内容，按钮不会失去焦点。 */
export interface Column<Row, Group = TableGroup<Row>> {
  header: string;
  cell: (row: Accessor<Row>) => JSX.Element;
  /** 这一列在分组行里显示的内容。 */
  group?: (group: Accessor<Group>) => JSX.Element;
  /** 数字列，靠右且不换行。 */
  numeric?: boolean;
  /** 可以按这一列排序时，它的名称。 */
  sort?: string;
  /** 手机宽度下隐藏。medium 表示再宽一些、放不下所有列时也隐藏。 */
  hideNarrow?: boolean | "medium";
}

export interface Sorting {
  by: string;
  /** 默认从大到小。 */
  ascending: boolean;
}

const alignment = (column: Pick<Column<never>, "numeric" | "hideNarrow">) => [
  "not-first:pl-4",
  column.numeric ? "text-right whitespace-nowrap" : "text-left",
  column.hideNarrow && (column.hideNarrow === "medium" ? "max-md:hidden" : "max-sm:hidden"),
];

const groupCellClass = "border-b border-line-strong pt-5.5 pb-2.25 align-top font-semibold";

export function Table<Row, Group extends TableGroup<Row> = TableGroup<Row>>(
  props: {
    /** 给屏幕阅读器用的名称。 */
    label: string;
    columns: readonly Column<Row, Group>[];
    rowKey: (row: Row) => string;
    sorting?: Sorting;
    /** 点了某一列的表头。再点一次换方向。 */
    onSort?: (sorting: Sorting) => void;
  } & ({ rows: readonly Row[]; groups?: never } | { groups: readonly Group[]; rows?: never }),
) {
  const renderRows = (rows: Accessor<readonly Row[]>) => (
    <For each={rows()} keyed={(row) => props.rowKey(row)}>
      {(row) => (
        <tr>
          <For each={props.columns}>
            {(column) => (
              <td class={["border-b border-line py-2.25 align-top", alignment(column)]}>
                {column.cell(row)}
              </td>
            )}
          </For>
        </tr>
      )}
    </For>
  );

  const directionOfColumn = ({ sort }: Column<Row, Group>) => {
    if (!sort || props.sorting?.by !== sort) return undefined;
    return props.sorting.ascending ? "ascending" : "descending";
  };

  return (
    <table class="w-full border-collapse" aria-label={props.label}>
      <thead>
        <tr>
          <For each={props.columns}>
            {(column) => (
              <th
                scope="col"
                aria-sort={directionOfColumn(column)}
                class={[
                  "border-b border-line-strong py-1.5 text-caption font-medium text-muted",
                  alignment(column),
                ]}
              >
                <Show when={column.sort} fallback={column.header}>
                  {(by) => (
                    <button
                      type="button"
                      class={[
                        "hover:text-text",
                        directionOfColumn(column) && "font-semibold text-text",
                      ]}
                      onClick={() =>
                        props.onSort?.({
                          by: by(),
                          ascending: directionOfColumn(column) === "descending",
                        })
                      }
                    >
                      {column.header}
                      <span aria-hidden="true">
                        {
                          { ascending: " ↑", descending: " ↓", none: "" }[
                            directionOfColumn(column) ?? "none"
                          ]
                        }
                      </span>
                    </button>
                  )}
                </Show>
              </th>
            )}
          </For>
        </tr>
      </thead>
      <Show when={props.groups} fallback={<tbody>{renderRows(() => props.rows ?? [])}</tbody>}>
        <For each={props.groups} keyed={(group) => group.key}>
          {(group) => (
            <tbody>
              <tr>
                <For each={props.columns}>
                  {(column, index) => (
                    <Show
                      when={index() === 0}
                      fallback={
                        <td class={[groupCellClass, alignment(column)]}>{column.group?.(group)}</td>
                      }
                    >
                      <th scope="rowgroup" class={[groupCellClass, alignment(column)]}>
                        {column.group?.(group)}
                      </th>
                    </Show>
                  )}
                </For>
              </tr>
              {renderRows(() => group().rows)}
            </tbody>
          )}
        </For>
      </Show>
    </table>
  );
}
