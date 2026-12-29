"""Run one round with python -B tests/svg_p0.py A 1. Emits JSONL, uses an in-memory DB."""
import asyncio, hashlib, json, logging, sqlite3, sys
from pathlib import Path

logging.disable(logging.CRITICAL)
sys.path.insert(0,str(Path.cwd()))
connect=sqlite3.connect
uri='file:geometry?mode=memory&cache=shared'
db=connect(uri,uri=True)
src=connect('file:data/chat.db?mode=ro',uri=True)
src.backup(db)
src.close()
sqlite3.connect=lambda path,*a,**kw:connect(uri,uri=True) if Path(path).name=='chat.db' else connect(path,*a,**kw)
import server as s
from legacy_db import install
install(s, lambda: connect(uri, uri=True))
st=s.runtime_settings

import contextvars, time, httpx
assert st["model"]=="gpt-6.2-sol" and st["provider_format"]=="openai" and not st["local_enabled"]
key=sys.argv[1]
assert key in list("ABCD")
level="high" if key in "BD" else "medium"
st["thinking_level"]=level
base=s.CHAT_CONTRACTS["compact"]
svg="- svg-render: "+s.SVG_COMPACT_DRAWING+" "+s.SVG_DESIGN+" "+s.SVG_STYLE
assert svg in base
short="\n".join([s.RESPONSE_GUIDE,s.INTENT_GUIDE,s.KNOWLEDGE_DEVELOPMENT_GUIDE,
    s.REASONING_GUIDE,s.EVIDENCE_GUIDE,svg,s.VISUAL_COVERAGE_GUIDE,s.DIAGRAM_GUIDE,
    s.QUALITY_GATE,s.RESPONSE_CHECK])
prompt=short if key in "CD" else base
s.CHAT_CONTRACTS["compact"]=prompt
stats=contextvars.ContextVar("metrics")
stream=httpx.AsyncClient.stream
def traced(client,*args,**kwargs):
    payload=kwargs.get("json",{})
    if "messages" in payload:
        data=stats.get()
        data["attempts"]+=1
        payload["reasoning_effort"]=level
        payload["stream_options"]={"include_usage":True}
        data["effort"]=payload["reasoning_effort"]
        messages=payload["messages"]
        assert messages[0]["content"]==prompt
        data["history"]=hashlib.sha256(json.dumps(messages[1:],sort_keys=True).encode()).hexdigest()[:16]
        data["inputChars"]=sum(len(str(m["content"])) for m in messages)
    return stream(client,*args,**kwargs)
httpx.AsyncClient.stream=traced
def capture(msg,*args,**kw):
    if msg.startswith("chat_done "):
        stats.get().update(usage=args[8],limit=args[7])
s.logger.info=capture
def emit(**d):
    print(json.dumps(d,ensure_ascii=False),flush=True)
emit(protocol=key,prompt=hashlib.sha256(prompt.encode()).hexdigest()[:12],chars=len(prompt),
     model=st["model"],thinking_level=level,loopback=s.provider_origin(st["base_url"])[1] in s.LOOPBACK_HOSTS)
async def run(mid,n):
    sid,qid,q=db.execute("select a.session_id,a.reply_to,u.content from messages a join messages u on u.id=a.reply_to where a.id=?",(mid,)).fetchone()
    data=dict(mid=mid,round=n,question=q,attempts=0)
    stats.set(data)
    start=time.monotonic()
    try:
        response=await s.chat(s.ChatRequest(session_id=sid,retry_of_message_id=mid,visual_mode='compact',two_stage_svg=False))
        async for chunk in response.body_iterator:
            if chunk.startswith("event: error"):
                data["error"]="upstream"
                return
            if chunk.startswith("data: ") and '"text"' in chunk:
                data.setdefault("first",round(time.monotonic()-start,3))
        row=db.execute("select content from messages where reply_to=? and id>? order by id desc limit 1",(qid,mid)).fetchone()
        data["answer"]=row[0] if row else None
    except Exception as e:
        data["error"]=type(e).__name__
    finally:
        emit(**data,seconds=round(time.monotonic()-start,3))
async def main(n):
    ids=[1102,1106,1107,1108]
    shift=("ABCD".index(key)+n-1)%4
    await asyncio.gather(*(run(i,n) for i in ids[shift:]+ids[:shift]))
if __name__=="__main__" and len(sys.argv)>2:
    asyncio.run(main(int(sys.argv[2])))

