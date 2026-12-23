const FREE_ATTEMPTS = 5;
const FIRST_WAIT = 30_000;
const LONGEST_WAIT = 15 * 60_000;

/**
 * 连续输错 5 次后，每次都要等待，时间逐次翻倍。
 * 不区分来源 IP：反向代理后面看到的 IP 都一样，而转发头可以伪造。已登录的会话不受影响。
 */
export class LoginLimiter {
  #failures = 0;
  #blockedUntil = 0;

  /** 返回还要等多少秒，0 表示可以尝试。先记一次失败，登录成功再清零，并发请求就绕不过去。 */
  begin(now = Date.now()) {
    if (now < this.#blockedUntil) return Math.ceil((this.#blockedUntil - now) / 1000);
    this.#failures += 1;
    if (this.#failures >= FREE_ATTEMPTS) {
      const wait = FIRST_WAIT * 2 ** (this.#failures - FREE_ATTEMPTS);
      this.#blockedUntil = now + Math.min(wait, LONGEST_WAIT);
    }
    return 0;
  }

  succeed() {
    this.#failures = 0;
    this.#blockedUntil = 0;
  }
}
