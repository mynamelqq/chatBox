// Run with node tests/test_app_budget.cjs.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

(async () => {
  const root = path.resolve(__dirname, "..");
  const source = fs.readFileSync(path.join(root, "web/html/parse.js"), "utf8");
  const { parse, MarkupError } = await import(
    "data:text/javascript;base64," + Buffer.from(source).toString("base64")
  );
  const { app } = JSON.parse(fs.readFileSync(path.join(root, "web/render/catalog.json"), "utf8"));
  const report = "<html><body>" + "<section><p>Content</p></section>".repeat(1500) +
    "</body></html>";
  assert.throws(() => parse(report, { ...app.limits, nodes: 2000 }), MarkupError);
  const tree = parse(report, app.limits);
  assert.equal(tree[0].children[0].children.length, 1500);
  assert.throws(
    () => parse("<div>" + "<p>x</p>".repeat(app.limits.nodes) + "</div>", app.limits),
    /页面解析预算超出上限/
  );
  assert.throws(() => parse("<div><p></div>", app.limits), /结束标签/);
  assert.throws(() => parse("x".repeat(app.limits.bytes + 1), app.limits));
  console.log("App parsing budget regression passed");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
