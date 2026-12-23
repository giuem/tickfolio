import { useRouter } from "@tanstack/solid-router";
import { Button } from "./button";
import { EmptyPage } from "./empty-page";

export function ErrorPage() {
  const router = useRouter();
  return (
    <EmptyPage
      title="页面没有加载出来"
      message="可能是网络或服务暂时有问题。"
      action={<Button onClick={() => router.invalidate()}>重试</Button>}
    />
  );
}
