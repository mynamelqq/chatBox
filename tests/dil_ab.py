"""One request to the local profile only. python -B tests/dil_ab.py --live A 1 1102"""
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
profiles=db.execute("select id,model,provider_format,base_url from api_profiles where lower(name)='local'").fetchall()
if len(profiles)!=1 or s.provider_origin(profiles[0][3])[1] not in s.LOOPBACK_HOSTS:
    raise RuntimeError("Missing or ambiguous local profile")
asyncio.run(s.activate_profile(profiles[0][0],cloud=True))
if st["base_url"]!=profiles[0][3] or st["provider_format"]!="openai" or st["local_enabled"]:
    raise RuntimeError("Profile mismatch")
import argparse
parser=argparse.ArgumentParser()
parser.add_argument("--live", action="store_true",required=True)
parser.add_argument("arm",choices=["A","B"])
parser.add_argument("round",type=int,choices=[1,2,3])
parser.add_argument("mid",type=int)
parser.add_argument("--replay",action="store_true",help="Use the current contract and the saved reply's reasoning level")
opts=parser.parse_args()
key=opts.arm
level="medium"
if opts.replay:
    if key != "B":
        parser.error("--replay requires the current protocol (B)")
    row=db.execute("select model,thinking_level from messages where id=? and role='assistant'",(opts.mid,)).fetchone()
    if not row or row[0]!=st["model"] or not row[1]:
        parser.error("Expected a saved assistant reply matching the local profile")
    level=row[1]
st["thinking_level"]=level
base=s.CHAT_CONTRACTS["compact"]
assert base.count(s.DIL_SVG_GUIDE)==1
folder=Path("docs/svg-round")
prompt=base.replace(s.DIL_SVG_GUIDE,(folder/"dil-original.txt").read_text("utf8").rstrip()) if key=="A" else base
s.CHAT_CONTRACTS["compact"]=prompt
stats=contextvars.ContextVar("metrics")
stream=httpx.AsyncClient.stream
def traced(client,*args,**kwargs):
    payload=kwargs.get("json",{})
    if "messages" in payload:
        data=stats.get()
        if data["attempts"]: raise RuntimeError("One upstream request per invocation")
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
emit(protocol=key,profile="local",prompt=hashlib.sha256(prompt.encode()).hexdigest()[:12],chars=len(prompt),
     model=st["model"],thinking_level=level,loopback=s.provider_origin(st["base_url"])[1] in s.LOOPBACK_HOSTS)
async def run(mid,n):
    sid,qid,q=db.execute("select a.session_id,a.reply_to,u.content from messages a join messages u on u.id=a.reply_to where a.id=?",(mid,)).fetchone()
    if not opts.replay:
        original_rows=json.loads((folder/"p0-A1.json").read_text("utf8"))["answers"]
        assert q==next(r["question"] for r in original_rows if r["mid"]==mid)
    data=dict(mid=mid,round=n,question=q,attempts=0)
    stats.set(data)
    start=time.monotonic()
    try:
        response=await s.chat(s.ChatRequest(session_id=sid,retry_of_message_id=mid,visual_mode='compact'))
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
if __name__=="__main__":
    asyncio.run(run(opts.mid,opts.round))

