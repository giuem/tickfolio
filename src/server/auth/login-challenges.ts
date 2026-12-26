import { Challenges } from "./passkeys";

/** 登录的两个接口共用。和添加 passkey 分开，两边的随机数不能混用。 */
export const loginChallenges = new Challenges();
