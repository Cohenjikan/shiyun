// 生产构建的环境变量拦截(由 vite.config.ts 在解析配置时调用)。
//
// 背景:2026-11 更新是在一个没有 .env.local 的 git worktree 里构建的,三个构建期变量全部缺失,
// 线上包里没有 /api/claim、/api/feedback,认领和反馈静默退化为「只存访客本机」约 21 天无人发现。
// 详见 docs/devlog/INCIDENT-2026-12-01-build-env.md。
//
// 规则:
//   - 只拦 `vite build`(command === "build");dev、preview、vitest 一律放行。
//   - 三个变量任一缺失或为空白 → 直接抛错,构建在解析配置阶段就失败(早于拷贝 public/)。
//   - 显式设置 SHIYUN_STATIC_BUILD=1 时允许纯静态构建,只打印醒目警告。
//     这个开关只认进程环境变量(命令行里临时设置),不认 .env 文件,避免被人长期留在 .env.local 里。
//
// 纯函数、零依赖,方便单元测试(build-env-guard.test.mjs)。

/** 生产构建必须带上的构建期变量(值是公开的,会被内联进前端包)。 */
export const REQUIRED_BUILD_ENV = Object.freeze([
  "VITE_CLAIM_ENDPOINT",
  "VITE_FEEDBACK_ENDPOINT",
  "VITE_SITE_ORIGIN",
]);

/** 纯静态构建开关的变量名。 */
export const STATIC_BUILD_FLAG = "SHIYUN_STATIC_BUILD";

/**
 * 返回缺失或为空白的必需变量名(保持 REQUIRED_BUILD_ENV 的顺序)。
 * @param {Record<string, string | undefined>} env
 * @returns {string[]}
 */
export function findMissingBuildEnv(env) {
  return REQUIRED_BUILD_ENV.filter((k) => typeof env?.[k] !== "string" || env[k].trim() === "");
}

/**
 * 开关是否打开:只认 "1"(去掉首尾空白后)。
 * @param {string | undefined} value
 */
export function isStaticBuildFlag(value) {
  return typeof value === "string" && value.trim() === "1";
}

function missingMessage(missing) {
  return [
    "",
    "✖ 诗云生产构建已拦截:缺少构建期环境变量(缺失或为空白):",
    ...missing.map((k) => `    - ${k}`),
    "",
    "  这些变量在构建时内联进前端包;缺了它们,线上的认领编号、服务器反馈、og:image 绝对地址会静默失效",
    "  (2026-11 事故,见 docs/devlog/INCIDENT-2026-12-01-build-env.md)。",
    "",
    "  处理办法:",
    "    1. 在仓库根目录的 .env.local 里设置它们(模板见 .env.example,已按生产值写好;",
    "       说明见 docs/DEPLOY.md §1.1 下的「构建期环境变量拦截」,以及 §5b、§7c)。",
    "    2. 如果你在 git worktree(例如 .claude/worktrees/…)里构建:worktree 不会带上 git 忽略的 .env.local,",
    "       先把主工作区的 .env.local 复制过来,再重新构建。",
    "    3. 确实要纯静态构建(不接任何后端)时,显式设置 SHIYUN_STATIC_BUILD=1 再构建,",
    "       例如:SHIYUN_STATIC_BUILD=1 npm run build",
    "",
  ].join("\n");
}

function staticWarning(missing) {
  const bar = "!".repeat(72);
  return [
    "",
    bar,
    "!! 警告:SHIYUN_STATIC_BUILD=1 —— 这是纯静态构建,以下变量缺失,对应功能只在访客本机生效:",
    ...missing.map((k) => `!!    - ${k}`),
    "!! 认领编号不会全站分配、反馈不会发到服务器、og:image 可能是相对路径。",
    "!! 这样的产物不要部署到 shiyun.cohenjikan.com 生产站。",
    bar,
    "",
  ].join("\n");
}

/**
 * 判定是否放行本次构建。失败时抛出 Error(message 为中文说明,含缺失变量名)。
 *
 * @param {{ command: string, env: Record<string, string | undefined>, staticFlag?: string }} opts
 *   command    — vite 传给配置函数的 command("build" | "serve")
 *   env        — loadEnv(mode, cwd, "") 的结果(进程环境变量优先于 .env 文件)
 *   staticFlag — process.env.SHIYUN_STATIC_BUILD
 * @returns {{ status: "skip" | "ok" | "static", missing: string[], warning?: string }}
 *   skip   — 不是生产构建,不检查
 *   ok     — 三个变量齐全
 *   static — 有缺失,但显式开启了纯静态构建;调用方应把 warning 打印出来
 */
export function checkBuildEnv({ command, env, staticFlag }) {
  if (command !== "build") return { status: "skip", missing: [] };
  const missing = findMissingBuildEnv(env);
  if (missing.length === 0) return { status: "ok", missing };
  if (isStaticBuildFlag(staticFlag)) return { status: "static", missing, warning: staticWarning(missing) };
  const err = new Error(missingMessage(missing));
  err.name = "ShiyunBuildEnvError";
  err.missing = missing;
  throw err;
}
