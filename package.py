"""Create a clean, shareable ZIP of the FastAPI app."""

from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parent
OUTPUT = ROOT / "dist" / "chatPrism-release.zip"
FILES = (
    "README.md",
    "docs/architecture.md",
    "docs/svg-rendering.md",
    "docs/gc-references.svg",
    "web/chatprism.svg",
    "web/favicon.svg",
    "docs/chat/composition.svg",
    "docs/chat/render-flow-mobile.svg",
    "docs/chat/render-flow.svg",
    "docs/chat/dil-photos-grid.png",
    "docs/chat/dil-chart-bar.png",
    "docs/chat/dil-chart-donut.png",
    "docs/chat/dil-chart-radar.png",
    "docs/chat/dil-chart-sankey.png",
    "docs/chat/dil-crank.gif",
    "docs/chat/dil-handshake.gif",
    "docs/chat/dil-redis.png",
    "docs/chat/dil-delivery.png",
    "docs/chat/dil-release-steps.png",
    "docs/chat/dil-reading.png",
    "docs/chat/dil-notifications.png",
    "docs/chat/dil-status-cards.png",
    "docs/chat/dil-album-steps.png",
    "docs/chat/dil-outing.png",
    "docs/chat/dil-solar.png",
    "docs/chat/dil-distance.png",
    "docs/chat/dil-leaves.png",
    "docs/chat/dil-visits.png",
    "docs/chat/dil-chat.png",
    "docs/chat/dil-coffee.png",
    "docs/chat/dil-tree.png",
    "docs/chat/dil-crank.png",
    "docs/chat/reply-source.svg",
    "docs/chat/reply-preview.svg",
    "docs/chat/explore-questions.svg",
    "docs/chat/explore-rendering.png",
    "docs/chat/explore-colors.png",
    "docs/chat/explore-dil.png",
    "docs/chat/explore-components.png",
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
    "web/dil-showcase.html",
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
    "web/vendor/lucide-icons.json",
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
    "web/dil/connectors.js",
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
            archive.write(path, arcname=f"chatPrism/{name}")

    with ZipFile(OUTPUT) as archive:
        bad_member = archive.testzip()
        if bad_member:
            raise RuntimeError(f"Corrupt archive member: {bad_member}")
    print(f"Created {OUTPUT} ({OUTPUT.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
