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
    "rehash": "Redis 7.2 的字典扩容时，旧表还没搬完又来了读写请求怎么办？能画个迁移到一半的底层结构图，拿几个具体的键演示一下查找和新增吗？",
    "stack": "两个 Java 线程都在调用同一个对象的方法，这个对象会在每个线程里各存一份吗？画张 JVM 内存结构图，带我看看线程、栈帧、局部变量、堆对象和类信息之间的关系。",
    "zset": "Redis 7.2 用跳表存排行榜时，字典和跳表究竟怎么配合？画张底层结构图，用几个有同分的玩家演示一下怎么查某人的分数、怎么找某个分数段。",
    "roots": "Java 里两个对象互相引用，垃圾回收器还能回收它们吗？想看一张从 GC Roots 出发的对象引用图，对比断开最后一条外部强引用之前和之后。",
    "quicklist": "我在读 Redis 7.2 的 List 源码。能把一个已经用上 quicklist 的长列表拆开画给我看吗？想看节点之间怎么串起来、内部的 listpack 怎么装元素，以及从头部弹出一个元素会发生什么。",
    "g1": "JDK 17 的 G1 为什么说新生代和老年代不必连续？请画一张堆内存布局图，对比一次正常的 Young GC 前后，看看存活对象去了哪里，哪些区域可以重新使用。",
    "wave": "做一个可拖动滑块的正弦波演示，调振幅和频率时曲线和数值同步变化。简单说明如何读图。",
    "flow": "画一张订单从提交到发货的流程图，标清库存不足、支付失败和超时取消三条分支，配简短说明。",
    "chart": "甲乙两个团队四季度的交付数分别是12、18、16、24和10、15、21、20。做可切换折线和柱状的图表，概括趋势。",
    "geometry": "用带角度和长度标注的图解演示直角三角形的勾股定理，两条直角边可调，附公式。",
    "tabs": "给我一份两天的周末露营准备清单，按天切换，能勾选、显示完成进度和重置。",
    "science": "用剖面图解释保温杯的真空层、反射层和杯盖分别如何降低热量散失，标明热量传播方向。",
    "code": "给 Python 初学者介绍列表切片，给出一个可交互的索引示意和一个可复制的代码示例。",
    "plain": "把“会议因故延期，具体时间另行通知”改写得更礼貌。只要一句话。",
    "library": "帮我画一张图书馆借书和还书的流程图。书被借走了可以预约，有人还书后先通知预约的人，过期没来取就轮到下一位。我想看清循环是怎么走的。",
    "rail": "帮我画张地铁换乘示意图。红线从西站经人民广场、博物馆到东站，蓝线从北站经人民广场、体育馆到南站，绿线从博物馆经体育馆到大学城。每个站名都标出来，顺便说说从西站去大学城怎么换乘。",
    "optics": "物体放在凸透镜一倍和两倍焦距之间，为什么得到倒立放大的实像？帮我画一张光路图，标出两侧的焦点、二倍焦距、物体和像，让我能跟着两条光线看懂。",
    "water": "画一幅山地到海边的水循环剖面图，想看懂海水蒸发、云被吹向山区、降雨、地表径流和地下水回到海里的过程，顺便标一下植物蒸腾。",
    "software": "画个时序图讲讲网购时手机、订单服务、库存服务和支付平台怎么配合。想看清先锁库存再支付，以及支付超时后怎样释放库存、通知手机。",
    "gears": "帮我画一个三个外齿轮依次啮合的传动示意图，小齿轮12齿，中间24齿，末端36齿。第一个顺时针转，每个轮子往哪边转？把转向和相对转速标在图上。",
    "project": "我正在筹备展览。选题后同时做场地预订和展品征集，两项都完成才能布展。宣传只依赖选题，开幕要等宣传和布展都完成。画张任务依赖图，我想看哪些事可以并行。",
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
        if key == "api_key" and isinstance(value, bytes):
            value = server.decrypt_profile_key(server.profile_cipher, value)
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
