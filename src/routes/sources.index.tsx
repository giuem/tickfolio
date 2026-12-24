import { Link, createFileRoute, useNavigate, useRouter } from "@tanstack/solid-router";
import { For, Show, createMemo, createSignal } from "solid-js";
import { z } from "zod";
import {
  type Source,
  loadSources,
  reconnectSource,
  syncAllSources,
  syncSource,
} from "~/server/accounts/functions";
import { Button } from "~/ui/button";
import { DisplayScope } from "~/ui/display";
import { formatDate, formatMoment } from "~/ui/format";
import { Money } from "~/ui/money";
import { Notice } from "~/ui/notice";
import { Pagination } from "~/ui/pagination";
import { type Column, Table } from "~/ui/table";
import { TagLabel } from "~/ui/tag-label";
import { isBackfilling } from "./-sources/backfill-section";
import { ConnectDialog } from "./-sources/connect-dialog";
import { intervalLabel } from "./-sources/labels";
import { PlatformFilter } from "./-sources/platform-filter";
import { PlatformIds } from "./-sources/platform-ids";
import { ReconnectDialog, SettingsDialog } from "./-sources/source-dialogs";
import { refreshWhile } from "./-sources/submit";
import { SourceTags } from "./-tags/source-tags";
import { TagDialog } from "./-tags/tag-dialog";
import { TagFilter } from "./-tags/tag-filter";
import { tagSchema } from "./-tags/tag-schema";

/** 平台授权完成后带着结果跳回这里。 */
const oauthErrors = {
  denied: "你没有同意授权，数据源没有连接。",
  expired: "这次授权已经过期，请重新连接。",
  duplicate: "这个账户已经添加过了，没有重复保存。",
  credentials: "平台没有接受这次授权，请重新连接，并勾选账户的读取权限。",
  rate_limited: "平台请求过于频繁，请过几分钟再连接。",
  temporary: "平台暂时没有响应，请稍后重新连接。",
};

export const Route = createFileRoute("/sources/")({
  validateSearch: z.object({
    /** 打开添加数据源的弹窗。其他页面可以直接链接过来。 */
    adding: z.boolean().optional().catch(undefined),
    connected: z.number().optional().catch(undefined),
    platform: z.string().optional().catch(undefined),
    tag: tagSchema.catch(undefined),
    error: z
      .enum(Object.keys(oauthErrors) as (keyof typeof oauthErrors)[])
      .optional()
      .catch(undefined),
  }),
  loader: () => loadSources(),
  component: SourcesPage,
});

const PAGE_SIZE = 5;

type Opened = { dialog: "settings" | "reconnect"; id: number };

function SourcesPage() {
  const data = Route.useLoaderData();
  const search = Route.useSearch();
  const router = useRouter();
  const navigate = useNavigate();
  const [opened, setOpened] = createSignal<Opened>();
  const [message, setMessage] = createSignal<string>();
  const [editingTag, setEditingTag] = createSignal<number | "new">();
  const nameOf = (id: number) => data().accounts.find((source) => source.id === id)?.name ?? "";

  refreshWhile(() => data().accounts.some((source) => source.busy), 2_000);
  refreshWhile(() => data().accounts.some(isBackfilling), 30_000);

  const failure = () => {
    const { error } = search();
    return error && oauthErrors[error];
  };
  const canSyncAll = () =>
    data().accounts.some((source) => !source.isManual && source.status === "active");
  const providerOf = (source: Source) =>
    data().providers.find((provider) => provider.id === source.providerId)!;
  /** 平台授权失效后只能重新授权。API key 可能只是改了权限，所以可以用原来的再试。 */
  const canSync = (source: Source) =>
    source.status === "active"
      ? !source.isManual
      : source.status === "reauth_required" && providerOf(source).auth === "fields";
  const selected = (dialog: Opened["dialog"]) => {
    const current = opened();
    return current?.dialog === dialog && data().accounts.find(({ id }) => id === current.id);
  };

  /** 有账户的平台。 */
  const platforms = () =>
    data().providers.filter(({ id }) => data().accounts.some((source) => source.providerId === id));
  // 平台或标签已经不在时不筛选。
  const platform = () => platforms().find(({ id }) => id === search().platform)?.id;
  const tag = () => data().tags.find(({ id }) => id === search().tag);
  const filtered = () =>
    data().accounts.filter(
      ({ id, providerId }) =>
        providerId === (platform() ?? providerId) && (tag()?.scope.includes(id) ?? true),
    );
  const filterKey = createMemo(() => JSON.stringify([platform(), tag()?.id]));
  /** 换了筛选条件就回到第一页，数据刷新时不变。 */
  const [page, setPage] = createSignal(() => (filterKey(), 1));
  const pageCount = () => Math.max(1, Math.ceil(filtered().length / PAGE_SIZE));
  const currentPage = () => Math.min(page(), pageCount());
  const visible = () =>
    filtered().slice((currentPage() - 1) * PAGE_SIZE, currentPage() * PAGE_SIZE);

  const sync = async (source: Source) => {
    const { error } = await syncSource({ data: { accountId: source.id } });
    setMessage(error && `${source.name}：${error}`);
    await router.invalidate();
  };
  const syncAll = async () => {
    await syncAllSources();
    setMessage(undefined);
    await router.invalidate();
  };
  const reconnect = async (source: Source) => {
    // 几个钱包共用的 key 在设置页一起换。
    if (providerOf(source).fields.some((field) => field.itemPattern)) {
      await navigate({ to: "/settings", search: { tag: search().tag } });
      return;
    }
    if (providerOf(source).auth !== "oauth") {
      setOpened({ dialog: "reconnect", id: source.id });
      return;
    }
    const result = await reconnectSource({ data: { accountId: source.id, input: {} } });
    if ("redirect" in result) window.location.assign(result.redirect);
    if ("error" in result) setMessage(result.error);
  };

  const columns: Column<Source>[] = [
    {
      header: "平台",
      cell: (row) => (
        <>
          {row().name}
          <Show when={caption(row()) || row().platformIds.length > 0}>
            <div class="flex flex-wrap items-center gap-x-2 text-caption text-muted">
              {caption(row())}
              <PlatformIds ids={row().platformIds} />
            </div>
          </Show>
          <SourceTags
            source={row()}
            tags={data().tags}
            onError={() => setMessage(`${row().name}的标签没有保存成功，请再试一次。`)}
          />
        </>
      ),
    },
    { header: "金额", numeric: true, cell: (row) => <Money value={row().value} /> },
    {
      header: "连接方式",
      hideNarrow: true,
      cell: (row) => <span class="text-muted">{row().connection}</span>,
    },
    {
      header: "更新频率",
      hideNarrow: true,
      cell: (row) => (
        <span class="text-muted">
          {row().isManual ? "价格自动更新" : intervalLabel(row().interval)}
        </span>
      ),
    },
    {
      header: "上次更新",
      cell: (row) => (
        <span class={problemOf(row()) ? "text-warn" : "text-muted"}>
          {updatedLabel(row(), data().now)}
        </span>
      ),
    },
    {
      header: "操作",
      numeric: true,
      cell: (row) => (
        <span class="inline-flex flex-wrap justify-end gap-x-3 gap-y-1">
          <Show when={row().isManual}>
            <Link
              to="/sources/$accountId"
              params={{ accountId: String(row().id) }}
              class="text-accent hover:underline"
            >
              查看
            </Link>
          </Show>
          <Show when={canSync(row())}>
            <Button variant="text" disabled={row().busy === "syncing"} onClick={() => sync(row())}>
              更新
            </Button>
          </Show>
          <Show when={row().status === "reauth_required"}>
            <Button variant="text" onClick={() => reconnect(row())}>
              重新连接
            </Button>
          </Show>
          <Button variant="text" onClick={() => setOpened({ dialog: "settings", id: row().id })}>
            设置
          </Button>
        </span>
      ),
    },
  ];

  return (
    <DisplayScope settings={data().settings}>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h1 class="text-title font-semibold">数据源</h1>
        <div class="flex gap-2">
          <Show when={canSyncAll()}>
            <Button onClick={syncAll}>全部更新</Button>
          </Show>
          <Button
            variant="primary"
            onClick={() =>
              navigate({
                to: "/sources",
                search: { ...search(), adding: true },
              })
            }
          >
            添加数据源
          </Button>
        </div>
      </div>

      <Show when={data().accounts.length === 0}>
        <p class="mt-1 text-muted">还没有数据源。添加后会自动更新持仓和收益。</p>
      </Show>

      <div class="mt-4 grid gap-2 empty:hidden">
        <Show when={failure()}>
          <Notice
            action={
              <Button
                onClick={() =>
                  navigate({
                    to: "/sources",
                    search: { ...search(), error: undefined },
                  })
                }
              >
                知道了
              </Button>
            }
          >
            {failure()}
          </Notice>
        </Show>
        <Show when={message()}>
          <Notice action={<Button onClick={() => setMessage(undefined)}>知道了</Button>}>
            {message()}
          </Notice>
        </Show>
        <For each={data().accounts.filter((source) => problemOf(source))} keyed={({ id }) => id}>
          {(source) => (
            <Notice
              action={
                <Show when={source().status === "reauth_required"}>
                  <span class="flex gap-2">
                    <Show when={canSync(source())}>
                      <Button disabled={source().busy === "syncing"} onClick={() => sync(source())}>
                        更新
                      </Button>
                    </Show>
                    <Button onClick={() => reconnect(source())}>重新连接</Button>
                  </span>
                </Show>
              }
            >
              <b>
                {source().name}
                {source().status === "reauth_required" ? "需要重新连接。" : "更新失败。"}
              </b>
              {source().lastError}
              <Show when={source().status === "reauth_required" && canSync(source())}>
                在平台上改好权限后，点“更新”就行，不用重新填写。
              </Show>
              <Show when={source().lastSuccessAt}>
                {(at) => (
                  <>
                    {" "}
                    总资产仍按上次的 <Money value={source().value} /> 计算（
                    {formatMoment(at(), data().now)}）。
                  </>
                )}
              </Show>
            </Notice>
          )}
        </For>
        <For
          each={data().accounts.filter((source) => source.warnings.length > 0)}
          keyed={({ id }) => id}
        >
          {(source) => (
            <Notice>
              <b>{source().name}</b>
              <For each={source().warnings}>{(warning) => <p>{warning}</p>}</For>
            </Notice>
          )}
        </For>
      </div>

      <Show when={data().accounts.length > 0}>
        <div class="mt-4">
          <PlatformFilter platforms={platforms()} selected={platform()} />
          <TagFilter filter={{ tag: tag()?.id, tags: data().tags }} />
          <Show
            when={filtered().length > 0}
            fallback={<p class="text-muted">没有符合条件的数据源。</p>}
          >
            <Table
              label="数据源"
              columns={columns}
              rows={visible()}
              rowKey={(row) => String(row.id)}
            />
          </Show>
          <Show when={pageCount() > 1}>
            <div class="mt-3 flex flex-wrap items-center justify-between gap-3">
              <span class="text-caption text-muted">共 {filtered().length} 个</span>
              <Pagination
                label="数据源分页"
                page={currentPage()}
                pageCount={pageCount()}
                onChange={setPage}
              />
            </div>
          </Show>
        </div>
        <section class="mt-8">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <h2 class="text-title font-semibold">标签</h2>
            <Button onClick={() => setEditingTag("new")}>新建标签</Button>
          </div>
          <p class="mt-1 text-muted">
            点上面账户名称下的标签就能修改。各页面可以按标签筛选，投入也可以按标签录入。名称里用 /
            分级，例如“加密货币/DeFi”，上级包含下级的账户。
          </p>
          <ul class="mt-2 empty:hidden">
            <For each={data().tags} keyed={(tag) => tag.id}>
              {(tag) => (
                <li class="flex items-baseline justify-between gap-4 border-b border-line py-2.25">
                  <span style={{ "padding-left": `${tag().depth * 1.25}rem` }}>
                    <TagLabel name={tag().label} icon={tag().icon} color={tag().color} />
                    <span class="ml-2 text-caption text-muted">
                      {tag().accountIds.map(nameOf).join("、") ||
                        (tag().scope.length === 0 && "还没有账户")}
                    </span>
                    <Show when={tag().description}>
                      <span class="block text-caption text-muted">{tag().description}</span>
                    </Show>
                  </span>
                  <Button variant="text" onClick={() => setEditingTag(tag().id)}>
                    修改
                  </Button>
                </li>
              )}
            </For>
          </ul>
        </section>
      </Show>

      <Show when={search().adding}>
        <ConnectDialog
          providers={data().providers}
          accounts={data().accounts}
          onClose={() =>
            navigate({
              to: "/sources",
              search: { ...search(), adding: undefined },
              replace: true,
            })
          }
        />
      </Show>
      <Show when={selected("settings")}>
        {(source) => (
          <SettingsDialog
            source={source()}
            provider={providerOf(source())}
            onClose={() => setOpened(undefined)}
          />
        )}
      </Show>
      <Show when={editingTag()} keyed>
        {(id) => (
          <TagDialog
            tag={data().tags.find((tag) => tag.id === id)}
            tags={data().tags}
            onClose={() => setEditingTag(undefined)}
          />
        )}
      </Show>
      <Show when={selected("reconnect")}>
        {(source) => (
          <ReconnectDialog
            source={source()}
            provider={providerOf(source())}
            onClose={() => setOpened(undefined)}
          />
        )}
      </Show>
    </DisplayScope>
  );
}

/** 停用是用户自己的选择，不用提醒。 */
const problemOf = ({ status, lastError }: Source) =>
  status === "reauth_required" || (status === "active" && lastError !== undefined);

function caption(source: Source) {
  const { name, providerName, platformIds, status, history } = source;
  // 钱包地址一看就知道是什么，不用再写平台。
  const hasAddress = platformIds.some(({ short, full }) => short !== full);
  const parts = [
    name !== providerName && !hasAddress && providerName,
    status === "disabled" && "已停用",
    isBackfilling(source) && history.since && `正在补历史，已到 ${formatDate(history.since)}`,
    !isBackfilling(source) && history.missing.length > 0 && `中间缺 ${history.missing.length} 天`,
  ];
  return parts.filter(Boolean).join(" · ");
}

function updatedLabel({ busy, lastSuccessAt }: Source, now: string) {
  if (busy === "syncing") return "正在更新…";
  if (busy === "settling") return "正在计算…";
  return lastSuccessAt ? formatMoment(lastSuccessAt, now) : "还没有数据";
}
