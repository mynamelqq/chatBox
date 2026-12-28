"""Create a clean, shareable ZIP of the FastAPI app."""

from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parent
OUTPUT = ROOT / "dist" / "chatBox-release.zip"
FILES = (
    "README.md",
    "docs/svg-rendering.md",
    "docs/gc-references.svg",
    "docs/chat/image.png",
    "docs/chat/single.png",
    "docs/chat/hero.png",
    "docs/chat/grid.png",
    "docs/chat/masonry.png",
    "docs/chat/mobile.png",
    "docs/chat/list.png",
    "docs/chat/carousel.gif",
    "docs/chat/tabs.gif",
    "docs/chat/mix.gif",
    "docs/chat/html.gif",
    "docs/chat/svg.png",
    "docs/chat/chart.gif",
    "docs/chat/line.gif",
    "docs/chat/bar.gif",
    "docs/chat/pie.gif",
    "docs/chat/radar.gif",
    "docs/chat/scatter.gif",
    "docs/chat/heatmap.gif",
    "docs/chat/treemap.gif",
    "docs/chat/gauge.gif",
    "docs/chat/candlestick.gif",
    "docs/chat/three.gif",
    "docs/chat/app.gif",
    "docs/visual-rendering.md",
    "docs/rendering-principles.md",
    "requirements.txt",
    ".env.example",
    "server.py",
    "image_search.py",
    "start.cmd",
    "start_hidden.py",
    "start_vllm.ps1",
    "web/index.html",
    "web/style.css",
    "web/app.js",
    "web/vendor/markdown-it.min.js",
    "web/vendor/markdown-it-LICENSE.txt",
    "web/vendor/katex.min.js",
    "web/vendor/katex.min.css",
    "web/vendor/katex-LICENSE.txt",
    "web/vendor/highlight.min.js",
    "web/vendor/highlight.min.css",
    "web/vendor/highlight-LICENSE.txt",
    "web/render/markdown.js",
    "web/render/stream.js",
    "web/render/chart.js",
    "web/render/image.js",
    "web/render/normalize.js",
    "web/render/three.js",
    "web/vendor/three.min.js",
    "web/vendor/three-LICENSE.txt",
    "web/vendor/vue-reactivity.js",
    "web/vendor/vue-LICENSE.txt",
    "web/vendor/acorn.js",
    "web/vendor/acorn-LICENSE.txt",
    "web/vendor/echarts.min.js",
    "web/vendor/echarts-LICENSE.txt",
    "web/vendor/echarts-NOTICE.txt",
    "web/vendor/icons.json",
    "web/vendor/lucide-static-LICENSE.txt",
    "web/vendor/tailwind.css",
    "web/vendor/tailwindcss-LICENSE.txt",
    "web/render/catalog.json",
    "web/render/catalog.js",
    "web/render/protocol.js",
    "web/render/registry.js",
    "web/render/loading.js",
    "web/dil/catalog.json",
    "web/dil/catalog.js",
    "web/dil/theme.css",
    "web/dil/expr.js",
    "web/dil/parser.js",
    "web/dil/graph.js",
    "web/dil/runtime.js",
    "web/dil/animation.js",
    "web/dil/renderer.js",
    "web/dil/resources.js",
    "web/dil/actions.js",
    "web/dil/telemetry.js",
    "web/dil/components.js",
    "web/dil/labels.js",
    "web/html/parse.js",
    "web/html/validate.js",
    "web/html/styles.js",
    "web/html/theme.css",
    "web/html/render.js",
    "web/html/controls.js",
    "web/html/sandbox.js",
    "web/app-frame/validate.js",
    "web/app-frame/dependencies.js",
    "web/app-frame/bridge.js",
    "web/app-frame/kit.js",
    "web/app-frame/frame.js",
    "web/svg/protocol.js",
    "web/svg/diagram.js",
    "web/svg/layout.js",
    "web/svg/parse.js",
    "web/svg/structure.js",
    "web/svg/views.js",
    "web/svg/clip.js",
    "web/svg/route.js",
    "web/svg/validate.js",
    "web/svg/theme.js",
    "web/svg/render.js",
)


def main() -> None:
    OUTPUT.parent.mkdir(exist_ok=True)
    with ZipFile(OUTPUT, "w", compression=ZIP_DEFLATED) as archive:
        for name in FILES:
            path = ROOT / name
            if not path.is_file():
                raise FileNotFoundError(path)
            archive.write(path, arcname=f"chatBox/{name}")

    with ZipFile(OUTPUT) as archive:
        bad_member = archive.testzip()
        if bad_member:
            raise RuntimeError(f"Corrupt archive member: {bad_member}")
    print(f"Created {OUTPUT} ({OUTPUT.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
