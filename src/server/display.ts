import { getRequestHeader } from "@tanstack/solid-start/server";
import { parseDisplay } from "~/ui/display-cookie";

/** 当前请求的显示设置。返回金额的 server function 都要把它一起返回，见 DisplayScope。 */
export const currentDisplay = () => parseDisplay(getRequestHeader("cookie"));
