"""Opt-in paid DIL probes. Use python -B tests/dil_live.py --live [case ...].

Read the active settings only. Session writes go to SQLite in memory.
Emit newline-delimited JSON to stdout for the browser replay harness.
"""
import argparse
import asyncio
import json
import logging
from pathlib import Path
import sqlite3
import sys
import time
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
CASES = {
    "wave": "做一个可拖动滑块的正弦波演示，调振幅和频率时曲线和数值同步变化。简单说明如何读图。",
    "flow": "画一张订单从提交到发货的流程图，标清库存不足、支付失败和超时取消三条分支，配简短说明。",
    "chart": "甲乙两个团队四季度的交付数分别是12、18、16、24和10、15、21、20。做可切换折线和柱状的图表，概括趋势。",
    "geometry": "用带角度和长度标注的图解演示直角三角形的勾股定理，两条直角边可调，附公式。",
    "tabs": "给我一份两天的周末露营准备清单，按天切换，能勾选、显示完成进度和重置。",
    "science": "用剖面图解释保温杯的真空层、反射层和杯盖分别如何降低热量散失，标明热量传播方向。",
    "code": "给 Python 初学者介绍列表切片，给出一个可交互的索引示意和一个可复制的代码示例。",
    "plain": "把“会议因故延期，具体时间另行通知”改写得更礼貌。只要一句话。",
}


def isolated_server():
    sys.path.insert(0, str(ROOT))
    logging.disable(logging.CRITICAL)
    connect = sqlite3.connect
    source = connect((ROOT / "data/chat.db").as_uri() + "?mode=ro", uri=True)
    try:
        settings = dict(source.execute("SELECT key, value FROM settings"))
        row = source.execute("SELECT api_key, model, base_url, provider_format FROM api_profiles WHERE id=?",
                             (settings["active_profile_id"],)).fetchone()
        if not row:
            raise RuntimeError("No active profile")
    finally:
        source.close()
    uri = "file:dil-live?mode=memory&cache=shared"
    keeper = connect(uri, uri=True)
    with patch.object(sqlite3, "connect", lambda path: connect(uri, uri=True)):
        import server
        from legacy_db import install
        install(server, lambda: connect(uri, uri=True))
    server.DB_PATH = ":memory:"
    # Keep the connection redirect local to this process and the server module.
    class MemoryDB:
        Row = sqlite3.Row
        @staticmethod
        def connect(path):
            return connect(uri, uri=True)
    server.sqlite3 = MemoryDB
    for key in server.runtime_settings.keys() & settings.keys():
        server.runtime_settings[key] = settings[key] == "True" if key == "local_enabled" else settings[key]
    for key, value in zip(("api_key", "model", "base_url", "provider_format"), row):
        server.runtime_settings[key] = value or server.runtime_settings[key]
    return server, keeper


async def run(names):
    server, keeper = isolated_server()
    limit = asyncio.Semaphore(2)

    async def probe(name):
        async with limit:
            sid = (await server.create_session())["id"]
            report = dict(case=name, prompt=CASES[name], model=server.runtime_settings["model"],
                          mode=server.runtime_settings["visual_mode"], chunks=[], done=False)
            start = time.monotonic()
            try:
                response = await server.chat(server.ChatRequest(session_id=sid, content=CASES[name]))
                async for frame in response.body_iterator:
                    if isinstance(frame, bytes):
                        frame = frame.decode()
                    for line in frame.splitlines():
                        if not line.startswith("data: "):
                            continue
                        payload = json.loads(line[6:])
                        if "text" in payload:
                            report["chunks"].append([round((time.monotonic()-start)*1000), payload["text"]])
                        if "event: done" in frame:
                            report["done"] = True
                            report["truncated"] = "warning" in payload
                        if "event: error" in frame:
                            report["error"] = payload.get("detail", "upstream error")[:160]
            except Exception as exc:
                report["error"] = type(exc).__name__
            report["ms"] = round((time.monotonic()-start)*1000)
            print(json.dumps(report, ensure_ascii=False), flush=True)
    try:
        await asyncio.gather(*(probe(n) for n in names))
    finally:
        keeper.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--live", action="store_true", required=True)
    parser.add_argument("cases", nargs="*")
    args = parser.parse_args()
    if set(args.cases) - CASES.keys():
        parser.error("Unknown case")
    sys.stdout.reconfigure(encoding="utf-8")
    asyncio.run(run(args.cases or list(CASES)))
