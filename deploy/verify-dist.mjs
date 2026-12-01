// 构建产物校验:部署前必须跑(npm run verify:dist),任一项 FAIL 就不许上线。
//
//   node deploy/verify-dist.mjs [目录] [--static]
//     目录      默认 dist
//     --static  纯静态构建(SHIYUN_STATIC_BUILD=1 构建的产物)专用:跳过接口检查,og 检查降为 WARN。
//               默认严格;生产站 shiyun.cohenjikan.com 的产物绝不能用 --static 校验。
//
// 检查项(2026-12-01 事故的防复发措施,见 docs/devlog/INCIDENT-2026-12-01-build-env.md):
//   1. index.html 引用的主入口 assets/index-*.js 里能搜到 /api/claim 和 /api/feedback
//      (构建期变量 VITE_CLAIM_ENDPOINT / VITE_FEEDBACK_ENDPOINT 确实被内联);
//   2. og:image、twitter:image 是 https:// 开头的绝对地址(VITE_SITE_ORIGIN 生效),且图片文件在产物里;
//   3. index.html 里所有 src/href 引用的本地文件(以 / 开头、非 //)都存在;
//   4. data/ 下没有 linesf 目录,也没有任何名字含 _v1_backup 的东西(这些绝不能上传)。
// 每项打印 PASS / FAIL(/ WARN / SKIP),任一 FAIL 退出码 1;用法错误退出码 2。
//
// 零依赖;verifyDist() 是纯读取函数,供 verify-dist.test.mjs 用临时夹具测试。
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REQUIRED_API_STRINGS = Object.freeze(["/api/claim", "/api/feedback"]);
const OG_TAGS = Object.freeze([
  ["property", "og:image"],
  ["name", "twitter:image"],
]);

/** 读取某个 meta 标签的 content(两种属性顺序都认)。找不到返回 null。 */
export function getMetaContent(html, attr, key) {
  const k = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tag = new RegExp(`<meta\\b[^>]*\\b${attr}\\s*=\\s*["']${k}["'][^>]*>`, "i").exec(html);
  if (!tag) return null;
  const c = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(tag[0]);
  return c ? c[1] : null;
}

/** index.html 中所有 src= / href= 的值(按出现顺序,去重)。 */
export function collectRefs(html) {
  const out = [];
  const re = /\b(?:src|href)\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(html))) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

/** 本地引用:以 / 开头、不以 // 开头。返回去掉 ?query / #hash 的路径。 */
export function localPath(ref) {
  if (!ref.startsWith("/") || ref.startsWith("//")) return null;
  return ref.replace(/[?#].*$/, "");
}

/** 主入口:<script type="module" … src="/assets/index-*.js">。 */
export function findEntryScript(html) {
  const re = /<script\b[^>]*>/gi;
  let m;
  while ((m = re.exec(html))) {
    const tag = m[0];
    if (!/\btype\s*=\s*["']module["']/i.test(tag)) continue;
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (src && /^\/assets\/index-[^/"']+\.js$/.test(src[1].replace(/[?#].*$/, ""))) return src[1].replace(/[?#].*$/, "");
  }
  return null;
}

function isFile(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** 在 data/ 下找禁止上传的东西;不进入已经命中的目录(linesf 可能有好几 GB)。 */
export function findForbiddenData(dataDir) {
  const hits = [];
  if (!existsSync(dataDir)) return hits;
  const walk = (dir, rel) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      const bad = (ent.isDirectory() && ent.name === "linesf") || ent.name.includes("_v1_backup");
      if (bad) {
        hits.push(`data/${r}${ent.isDirectory() ? "/" : ""}`);
        continue;
      }
      if (ent.isDirectory()) walk(join(dir, ent.name), r);
    }
  };
  walk(dataDir, "");
  return hits;
}

/**
 * 校验一个构建产物目录。
 * @param {string} dir
 * @param {{ static?: boolean }} [opts]
 * @returns {{ status: "PASS" | "FAIL" | "WARN" | "SKIP", name: string, detail: string }[]}
 */
export function verifyDist(dir, opts = {}) {
  const isStatic = !!opts.static;
  const results = [];
  const add = (status, name, detail = "") => results.push({ status, name, detail });

  const indexPath = join(dir, "index.html");
  if (!isFile(indexPath)) {
    add("FAIL", "index.html 存在", `找不到 ${indexPath}(先 npm run build?)`);
    return results;
  }
  add("PASS", "index.html 存在", indexPath);
  const html = readFileSync(indexPath, "utf8");

  // 1. 主入口里的接口地址
  const entry = findEntryScript(html);
  if (!entry) {
    add("FAIL", "主入口 assets/index-*.js", "index.html 里没有 <script type=\"module\" src=\"/assets/index-*.js\">");
  } else if (!isFile(join(dir, entry))) {
    add("FAIL", "主入口 assets/index-*.js", `${entry} 被引用但文件不存在`);
  } else {
    add("PASS", "主入口 assets/index-*.js", entry);
    const js = readFileSync(join(dir, entry), "utf8");
    for (const s of REQUIRED_API_STRINGS) {
      const name = `主入口含 ${s}`;
      if (isStatic) add("SKIP", name, "--static:纯静态构建,跳过接口检查");
      else if (js.includes(s)) add("PASS", name, entry);
      else add("FAIL", name, `${entry} 里没有 "${s}" —— 构建时缺 VITE_CLAIM_ENDPOINT / VITE_FEEDBACK_ENDPOINT?`);
    }
  }

  // 2. og:image / twitter:image 绝对地址
  for (const [attr, key] of OG_TAGS) {
    const name = `${key} 为 https:// 绝对地址`;
    const v = getMetaContent(html, attr, key);
    let problem = null;
    if (v === null) problem = `index.html 里没有 <meta ${attr}="${key}">`;
    else if (!/^https:\/\/[^/\s]+\//.test(v)) problem = `当前值 "${v}" —— 构建时缺 VITE_SITE_ORIGIN?`;
    else {
      const p = new URL(v).pathname;
      if (!isFile(join(dir, decodeURIComponent(p)))) problem = `${v} 指向的 ${p} 在产物里不存在`;
    }
    if (!problem) add("PASS", name, v);
    else add(isStatic ? "WARN" : "FAIL", name, problem);
  }

  // 3. 本地引用文件都存在
  const refs = collectRefs(html).map(localPath).filter(Boolean);
  const missing = refs.filter((p) => !isFile(join(dir, decodeURIComponent(p))));
  if (refs.length === 0) add("FAIL", "index.html 本地引用文件都存在", "一个本地引用都没找到,index.html 不对劲");
  else if (missing.length) add("FAIL", "index.html 本地引用文件都存在", `缺:${missing.join(", ")}`);
  else add("PASS", "index.html 本地引用文件都存在", `${refs.length} 个:${refs.join(", ")}`);

  // 4. 禁止上传的数据目录
  const dataDir = join(dir, "data");
  const forbidden = findForbiddenData(dataDir);
  if (forbidden.length) {
    add(
      "FAIL",
      "data/ 下无 linesf、无 *_v1_backup",
      `发现:${forbidden.join(", ")} —— 部署前先从本地产物里删掉(见 docs/DEPLOY.md「部署前校验」)`,
    );
  } else {
    add("PASS", "data/ 下无 linesf、无 *_v1_backup", existsSync(dataDir) ? "" : "(产物里没有 data/ 目录)");
  }

  return results;
}

export function formatResults(results) {
  return results.map((r) => `${r.status.padEnd(4)}  ${r.name}${r.detail ? `  —  ${r.detail}` : ""}`).join("\n");
}

function main(argv) {
  const args = argv.slice(2);
  const unknown = args.filter((a) => a.startsWith("-") && a !== "--static");
  const dirs = args.filter((a) => !a.startsWith("-"));
  if (unknown.length || dirs.length > 1) {
    console.error(`用法:node deploy/verify-dist.mjs [目录(默认 dist)] [--static]\n无法识别:${[...unknown, ...dirs.slice(1)].join(" ")}`);
    return 2;
  }
  const dir = resolve(dirs[0] || "dist");
  const isStatic = args.includes("--static");
  console.log(`校验构建产物:${dir}${isStatic ? "  (--static:纯静态模式,跳过接口检查)" : ""}`);
  const results = verifyDist(dir, { static: isStatic });
  console.log(formatResults(results));
  const fails = results.filter((r) => r.status === "FAIL").length;
  const warns = results.filter((r) => r.status === "WARN").length;
  if (fails) {
    console.error(`\n✖ ${fails} 项 FAIL —— 这个产物不能部署。`);
    return 1;
  }
  console.log(`\n✔ 全部通过${warns ? `(${warns} 项 WARN)` : ""}。`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv);
}
