import { Link } from "@tanstack/solid-router";
import { buttonVariants } from "./button";

/** 还没有数据的页面都用它引导用户。 */
export function AddSourceLink() {
  return (
    <Link to="/sources" class={["inline-block", buttonVariants.primary]}>
      添加数据源
    </Link>
  );
}
