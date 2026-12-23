export async function checkHealth(ping: () => Promise<unknown>) {
  try {
    await ping();
    return { status: 200, body: { status: "ok" } };
  } catch (error) {
    console.error("健康检查失败", error);
    return { status: 503, body: { status: "database_unavailable" } };
  }
}
