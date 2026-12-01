import { describe, it, expect } from "vitest";
import {
  REQUIRED_BUILD_ENV,
  findMissingBuildEnv,
  isStaticBuildFlag,
  checkBuildEnv,
} from "./build-env-guard.mjs";

// 与生产 .env.local 相同的非机密值(也是 CI 构建用的值)。
const FULL = {
  VITE_CLAIM_ENDPOINT: "/api/claim",
  VITE_FEEDBACK_ENDPOINT: "/api/feedback",
  VITE_SITE_ORIGIN: "https://shiyun.cohenjikan.com",
};

function thrown(fn) {
  try {
    fn();
  } catch (e) {
    return e;
  }
  throw new Error("expected to throw");
}

describe("build-env-guard — findMissingBuildEnv", () => {
  it("三个都在 → 无缺失", () => {
    expect(findMissingBuildEnv(FULL)).toEqual([]);
  });

  it("缺失、空串、纯空白都算缺失,按固定顺序返回", () => {
    expect(
      findMissingBuildEnv({ VITE_SITE_ORIGIN: "  \t", VITE_FEEDBACK_ENDPOINT: "" }),
    ).toEqual(["VITE_CLAIM_ENDPOINT", "VITE_FEEDBACK_ENDPOINT", "VITE_SITE_ORIGIN"]);
    expect(findMissingBuildEnv({})).toEqual([...REQUIRED_BUILD_ENV]);
    expect(findMissingBuildEnv(undefined)).toEqual([...REQUIRED_BUILD_ENV]);
  });
});

describe("build-env-guard — isStaticBuildFlag", () => {
  it("只认 1", () => {
    expect(isStaticBuildFlag("1")).toBe(true);
    expect(isStaticBuildFlag(" 1 ")).toBe(true);
    for (const v of [undefined, "", "0", "true", "yes", "11"]) expect(isStaticBuildFlag(v)).toBe(false);
  });
});

describe("build-env-guard — checkBuildEnv", () => {
  it("build + 三个都在 → 放行", () => {
    expect(checkBuildEnv({ command: "build", env: FULL })).toEqual({ status: "ok", missing: [] });
  });

  for (const key of REQUIRED_BUILD_ENV) {
    it(`build + 缺 ${key} → 抛错且信息含变量名`, () => {
      const env = { ...FULL };
      delete env[key];
      const e = thrown(() => checkBuildEnv({ command: "build", env }));
      expect(e.message).toContain(key);
      expect(e.missing).toEqual([key]);
      // 只列缺的那个,不误报其他两个
      for (const other of REQUIRED_BUILD_ENV.filter((k) => k !== key)) {
        expect(e.message).not.toContain(`- ${other}`);
      }
    });

    it(`build + ${key} 为空白 → 抛错`, () => {
      const e = thrown(() => checkBuildEnv({ command: "build", env: { ...FULL, [key]: "   " } }));
      expect(e.message).toContain(key);
    });
  }

  it("报错信息是中文,并指向 .env.local / .env.example / DEPLOY.md / worktree / 开关", () => {
    const e = thrown(() => checkBuildEnv({ command: "build", env: {} }));
    expect(e.message).toContain("诗云生产构建已拦截");
    expect(e.message).toContain(".env.local");
    expect(e.message).toContain(".env.example");
    expect(e.message).toContain("docs/DEPLOY.md");
    expect(e.message).toContain("worktree");
    expect(e.message).toContain("SHIYUN_STATIC_BUILD=1");
    for (const k of REQUIRED_BUILD_ENV) expect(e.message).toContain(k);
  });

  it("SHIYUN_STATIC_BUILD=1 → 放行并给出醒目警告", () => {
    const r = checkBuildEnv({ command: "build", env: {}, staticFlag: "1" });
    expect(r.status).toBe("static");
    expect(r.missing).toEqual([...REQUIRED_BUILD_ENV]);
    expect(r.warning).toContain("SHIYUN_STATIC_BUILD=1");
    expect(r.warning).toContain("VITE_CLAIM_ENDPOINT");
  });

  it("开关不是 1 时照样拦", () => {
    expect(() => checkBuildEnv({ command: "build", env: {}, staticFlag: "0" })).toThrow(/VITE_CLAIM_ENDPOINT/);
    expect(() => checkBuildEnv({ command: "build", env: {}, staticFlag: "true" })).toThrow();
  });

  it("变量齐全时开关无效果,正常放行、不警告", () => {
    expect(checkBuildEnv({ command: "build", env: FULL, staticFlag: "1" })).toEqual({ status: "ok", missing: [] });
  });

  it("非 build 命令(dev / preview / vitest 都是 serve)→ 不拦", () => {
    expect(checkBuildEnv({ command: "serve", env: {} })).toEqual({ status: "skip", missing: [] });
    expect(checkBuildEnv({ command: "serve", env: {}, staticFlag: "0" }).status).toBe("skip");
  });
});
