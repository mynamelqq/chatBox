import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { splitMarkdown } from "../web/render/protocol.js";
import { parseDil } from "../web/dil/parser.js";
import { parseExpressionAt } from "../web/vendor/acorn.js";

const md = createRequire(import.meta.url)("../web/vendor/markdown-it.min.js")();
const labels = new Set("title subtitle label text caption alt placeholder description name unit xTitle yTitle aria-label".split(" "));

function project(source) {
  const content = [], code = [];
  function tokens(list) {
    let line = "";
    for (const t of list) {
      if (t.children) tokens(t.children);
      else if (t.type === "text") line += t.content;
      else if (["softbreak","hardbreak"].includes(t.type)) line += "\n";
      else if (["code_inline", "code_block", "fence"].includes(t.type)) {
        code.push(t.content);
        line += "\n";
      }
    }
    if (line) content.push(line);
  }
  function literal(node, key) {
    if (node?.type === "Literal" && typeof node.value === "string" &&
        (labels.has(key) || key === "labels" || key === "options")) content.push(node.value);
    if (node?.type === "ArrayExpression") node.elements.forEach(e => literal(e, key));
    if (node?.type === "ObjectExpression") {
      for (const p of node.properties) {
        if (!p.computed && p.kind === "init") literal(p.value, p.key.name ?? p.key.value);
      }
    }
  }
  function staticValue(value, name) {
    try { literal(parseExpressionAt(value, 0, {ecmaVersion: 2022}), name); }
    catch { /* Unfinished expression. Never evaluate it. */ }
  }
  function walk(nodes) {
    for (const n of nodes ?? []) {
      if (n.type === "text") tokens(md.parse(n.value, {}));
      if (n.type === "inlineCode") code.push(n.value);
      for (const a of n.attrs ?? []) {
        if (a.kind === "string" && (labels.has(a.name) ||
            (n.tag === "metric" && ["value","delta"].includes(a.name)))) content.push(a.value);
        if (a.kind === "expr" && (labels.has(a.name) || ["labels","series","options"].includes(a.name)))
          staticValue(a.value, a.name);
      }
      walk(n.children);
      for (const b of n.branches ?? []) walk(b.children);
      walk(n.elseChildren);
    }
  }
  for (const b of splitMarkdown(source, false)) {
    if (b.kind === "prose") tokens(md.parse(b.source, {}));
    else if (b.kind === "code") code.push(b.source);
    else if (b.kind === "dil") walk(parseDil(b.source).children);
    else if (["chart","three","image"].includes(b.kind)) staticValue(b.source, "");
    else if (["html","svg","app"].includes(b.kind)) {
      content.push(b.source.replace(/<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
        .replace(/<!--[\s\S]*?-->|<[^>]*>/g, " "));
    }
  }
  return {content: content.join("\n"), code: code.join("\n")};
}
process.stdout.write(JSON.stringify(JSON.parse(readFileSync(0, "utf8")).map(project)));
