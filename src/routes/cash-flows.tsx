import { createFileRoute } from "@tanstack/solid-router";
import { EmptyPage } from "~/ui/empty-page";

export const Route = createFileRoute("/cash-flows")({
  component: () => <EmptyPage title="出入金" message="还没有出入金记录。" />,
});
