import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  verifyDist,
  getMetaContent,
  collectRefs,
  localPath,
  findEntryScript,
  findForbiddenData,
} from "./verify-dist.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "verify-dist.mjs");
const ORIGIN = "https://shiyun.cohenjikan.com";

// 与真实 vite 产物同形的 index.html(两种 og 属性顺序都在,模块入口 + modulepreload + css + 公告脚本)。
function indexHtml(origin = ORIGIN) {
  return `<!doctype html><html><head>
<link rel="icon" type="image/png" href="/favicon.png" />
<meta property="og:image" content="${origin}/og.jpg" />
<meta content="${origin}/og.jpg" name="twitter:image" />
<script type="module" crossorigin src="/assets/index-AbC123.js"></script>
<link rel="modulepreload" crossorigin href="/assets/three-XyZ.js">
<link rel="stylesheet" crossorigin href="/assets/index-Css1.css">
<link rel="canonical" href="https://shiyun.cohenjikan.com/">
<link rel="dns-prefetch" href="//cdn.example.com">
</head><body><div id="root"></div>
<script src="/announce-202611.js?v=1" defer></script>
</body></html>`;
}

const GOOD_JS = `const a=("/api/claim").trim();const b=("/api/feedback").trim();`;

function put(root, rel, body = "x") {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, body);
}

// 造一个「全部通过」的假 dist;各用例在此基础上破坏一处。
function makeGoodDist(root) {
  put(root, "index.html", indexHtml());
  put(root, "assets/index-AbC123.js", GOOD_JS);
  put(root, "assets/three-XyZ.js");
  put(root, "assets/index-Css1.css");
  put(root, "favicon.png");
  put(root, "og.jpg");
  put(root, "announce-202611.js");
  put(root, "data/charset.json", "{}");
  put(root, "data/poems/00.json", "[]");
  put(root, "data/lines/00.json", "[]");
}

const byName = (results, name) => results.find((r) => r.name === name);
const failed = (results) => results.filter((r) => r.status === "FAIL").map((r) => r.name);

let root;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "shiyun-verify-dist-"));
  makeGoodDist(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("verify-dist — 解析小工具", () => {
  it("getMetaContent 两种属性顺序都认,找不到返回 null", () => {
    const h = indexHtml();
    expect(getMetaContent(h, "property", "og:image")).toBe(`${ORIGIN}/og.jpg`);
    expect(getMetaContent(h, "name", "twitter:image")).toBe(`${ORIGIN}/og.jpg`);
    expect(getMetaContent(h, "property", "og:title")).toBeNull();
  });

  it("findEntryScript 只认 type=module 的 /assets/index-*.js", () => {
    expect(findEntryScript(indexHtml())).toBe("/assets/index-AbC123.js");
    expect(findEntryScript(`<script src="/assets/index-A.js"></script>`)).toBeNull();
    expect(findEntryScript(`<script type="module" src="/src/main.tsx"></script>`)).toBeNull();
  });

  it("localPath 只要 / 开头且非 // 的,并去掉 query/hash", () => {
    expect(localPath("/announce-202611.js?v=1")).toBe("/announce-202611.js");
    expect(localPath("/og.jpg#x")).toBe("/og.jpg");
    expect(localPath("//cdn.example.com")).toBeNull();
    expect(localPath("https://shiyun.cohenjikan.com/")).toBeNull();
    expect(localPath("assets/x.js")).toBeNull();
  });

  it("collectRefs 收集 src/href 并去重", () => {
    const refs = collectRefs(indexHtml());
    expect(refs).toContain("/favicon.png");
    expect(refs).toContain("/assets/index-AbC123.js");
    expect(refs).toContain("/announce-202611.js?v=1");
    expect(refs.filter((r) => r === "/favicon.png").length).toBe(1);
  });
});

describe("verify-dist — verifyDist", () => {
  it("完整、正确的产物 → 全部 PASS", () => {
    const r = verifyDist(root);
    expect(failed(r)).toEqual([]);
    expect(r.every((x) => x.status === "PASS")).toBe(true);
  });

  it("没有 index.html → FAIL 并提前结束", () => {
    rmSync(join(root, "index.html"));
    const r = verifyDist(root);
    expect(r).toHaveLength(1);
    expect(r[0].status).toBe("FAIL");
  });

  it("主入口缺 /api/claim(事故场景:缺 VITE_CLAIM_ENDPOINT)→ FAIL", () => {
    put(root, "assets/index-AbC123.js", `const b="/api/feedback";`);
    const r = verifyDist(root);
    expect(failed(r)).toEqual(["主入口含 /api/claim"]);
    expect(byName(r, "主入口含 /api/claim").detail).toContain("VITE_CLAIM_ENDPOINT");
  });

  it("主入口缺 /api/feedback → FAIL", () => {
    put(root, "assets/index-AbC123.js", `const a="/api/claim";`);
    expect(failed(verifyDist(root))).toEqual(["主入口含 /api/feedback"]);
  });

  it("接口字符串只在别的 chunk 里不算数(必须在主入口)", () => {
    put(root, "assets/index-AbC123.js", `x`);
    put(root, "assets/three-XyZ.js", GOOD_JS);
    expect(failed(verifyDist(root))).toEqual(["主入口含 /api/claim", "主入口含 /api/feedback"]);
  });

  it("index.html 没有模块主入口 → FAIL", () => {
    put(root, "index.html", indexHtml().replace('type="module" ', ""));
    expect(failed(verifyDist(root))).toContain("主入口 assets/index-*.js");
  });

  it("og:image / twitter:image 是相对路径(事故场景:缺 VITE_SITE_ORIGIN)→ 两项 FAIL", () => {
    put(root, "index.html", indexHtml(""));
    const r = verifyDist(root);
    expect(failed(r)).toEqual(["og:image 为 https:// 绝对地址", "twitter:image 为 https:// 绝对地址"]);
    expect(byName(r, "og:image 为 https:// 绝对地址").detail).toContain("VITE_SITE_ORIGIN");
  });

  it("http:// 或残留 __OG_ORIGIN__ 也不行", () => {
    put(root, "index.html", indexHtml("http://shiyun.cohenjikan.com"));
    expect(failed(verifyDist(root))).toHaveLength(2);
    put(root, "index.html", indexHtml("__OG_ORIGIN__"));
    expect(failed(verifyDist(root))).toHaveLength(2);
  });

  it("og 图片文件不在产物里 → FAIL", () => {
    rmSync(join(root, "og.jpg"));
    expect(failed(verifyDist(root))).toEqual(["og:image 为 https:// 绝对地址", "twitter:image 为 https:// 绝对地址"]);
  });

  it("index.html 引用的本地文件缺失(例如漏了 CSS)→ FAIL 并列出缺的文件", () => {
    rmSync(join(root, "assets/index-Css1.css"));
    rmSync(join(root, "announce-202611.js"));
    const r = verifyDist(root);
    expect(failed(r)).toEqual(["index.html 本地引用文件都存在"]);
    const d = byName(r, "index.html 本地引用文件都存在").detail;
    expect(d).toContain("/assets/index-Css1.css");
    expect(d).toContain("/announce-202611.js");
  });

  it("data/linesf 存在 → FAIL", () => {
    put(root, "data/linesf/00.json", "[]");
    const r = verifyDist(root);
    expect(failed(r)).toEqual(["data/ 下无 linesf、无 *_v1_backup"]);
    expect(byName(r, "data/ 下无 linesf、无 *_v1_backup").detail).toContain("data/linesf/");
  });

  it("任何 *_v1_backup(目录或文件、任意层级)→ FAIL", () => {
    put(root, "data/poems_v1_backup/00.json", "[]");
    put(root, "data/search/x_v1_backup.json", "[]");
    const d = byName(verifyDist(root), "data/ 下无 linesf、无 *_v1_backup");
    expect(d.status).toBe("FAIL");
    expect(d.detail).toContain("data/poems_v1_backup/");
    expect(d.detail).toContain("data/search/x_v1_backup.json");
  });

  it("findForbiddenData 不进入已命中的目录,只报一次", () => {
    put(root, "data/linesf/a/b_v1_backup.json", "[]");
    expect(findForbiddenData(join(root, "data"))).toEqual(["data/linesf/"]);
  });

  it("没有 data/ 目录 → 该项 PASS", () => {
    rmSync(join(root, "data"), { recursive: true });
    expect(failed(verifyDist(root))).toEqual([]);
  });

  it("--static:接口检查 SKIP、og 降为 WARN,其他检查照旧严格", () => {
    put(root, "index.html", indexHtml(""));
    put(root, "assets/index-AbC123.js", `x`);
    let r = verifyDist(root, { static: true });
    expect(failed(r)).toEqual([]);
    expect(byName(r, "主入口含 /api/claim").status).toBe("SKIP");
    expect(byName(r, "og:image 为 https:// 绝对地址").status).toBe("WARN");
    put(root, "data/linesf/00.json", "[]");
    r = verifyDist(root, { static: true });
    expect(failed(r)).toEqual(["data/ 下无 linesf、无 *_v1_backup"]);
  });
});

describe("verify-dist — 命令行", () => {
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });

  it("通过 → 退出码 0,打印 PASS", () => {
    const p = run(root);
    expect(p.status).toBe(0);
    expect(p.stdout).toContain("PASS");
    expect(p.stdout).not.toContain("FAIL");
  });

  it("任一 FAIL → 退出码 1", () => {
    put(root, "assets/index-AbC123.js", `x`);
    const p = run(root);
    expect(p.status).toBe(1);
    expect(p.stdout).toContain("FAIL  主入口含 /api/claim");
  });

  it("--static 放过接口检查 → 退出码 0", () => {
    put(root, "assets/index-AbC123.js", `x`);
    const p = run(root, "--static");
    expect(p.status).toBe(0);
    expect(p.stdout).toContain("SKIP");
  });

  it("未知参数 → 退出码 2", () => {
    expect(run(root, "--lenient").status).toBe(2);
  });
});
