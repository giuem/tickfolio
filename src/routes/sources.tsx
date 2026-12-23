import { createFileRoute } from "@tanstack/solid-router";
import { EmptyPage } from "~/ui/empty-page";

export const Route = createFileRoute("/sources")({
  component: () => <EmptyPage title="数据源" message="还没有连接数据源。" />,
});
