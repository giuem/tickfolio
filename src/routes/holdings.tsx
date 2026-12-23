import { createFileRoute } from "@tanstack/solid-router";
import { EmptyPage } from "~/ui/empty-page";

export const Route = createFileRoute("/holdings")({
  component: () => <EmptyPage title="持仓" message="还没有持仓。" />,
});
