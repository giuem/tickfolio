const STORAGE_KEY = "tickfolio-theme";

/** 在首次绘制前执行，避免深色模式下闪白。 */
export const themeScript = `(()=>{let t;try{t=localStorage.getItem("${STORAGE_KEY}")}catch{}
document.documentElement.dataset.theme=t==="light"||t==="dark"?t:matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"})()`;

export function toggleTheme() {
  const root = document.documentElement;
  const next = root.dataset.theme === "dark" ? "light" : "dark";
  root.dataset.theme = next;
  localStorage.setItem(STORAGE_KEY, next);
}
