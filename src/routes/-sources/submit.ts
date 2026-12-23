import { useRouter } from "@tanstack/solid-router";
import { createEffect, createSignal } from "solid-js";

/** 等待超过这么久，就告诉用户还在进行。 */
const SLOW_AFTER = 8_000;

/** 提交一次操作：完成前不能重复提交，失败时给出可以显示的错误。 */
export function createSubmit() {
  const [pending, setPending] = createSignal(false);
  const [slow, setSlow] = createSignal(false);
  const [error, setError] = createSignal<string>();
  /** 成功时返回 true。 */
  async function submit(action: () => Promise<{ error?: string } | void>) {
    if (pending()) return false;
    setPending(true);
    setError(undefined);
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER);
    try {
      const failure = (await action())?.error;
      setError(failure);
      return failure === undefined;
    } catch {
      setError("没有保存成功，请检查网络后重试。");
      return false;
    } finally {
      clearTimeout(timer);
      setSlow(false);
      setPending(false);
    }
  }
  return { pending, slow, error, submit };
}

/** 条件成立期间定时重新加载页面数据。 */
export function refreshWhile(active: () => boolean, interval: number) {
  const router = useRouter();
  createEffect(active, (isActive) => {
    if (!isActive) return;
    const timer = setInterval(() => void router.invalidate(), interval);
    return () => clearInterval(timer);
  });
}
