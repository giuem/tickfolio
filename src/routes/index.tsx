import { createFileRoute } from "@tanstack/solid-router";
import { EmptyPage } from "~/ui/empty-page";

export const Route = createFileRoute("/")({
  component: () => (
    <EmptyPage title="总览" message="连接数据源后，这里会显示总资产、收益和走势。" />
  ),
});
