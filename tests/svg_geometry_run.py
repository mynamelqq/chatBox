"""One experiment arm. Emit JSONL only. Run from repository root with python -B."""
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
assert st['model']=='gpt-6.2-sol' and st['provider_format']=='openai' and not st['local_enabled']
st['thinking_level']='medium'
key=sys.argv[1]
assert key in list("ABCDEF")
base=s.CHAT_CONTRACTS['compact']
assert base.count(s.SVG_COMPACT_DRAWING)==1
segment=s.SVG_COMPACT_DRAWING
if key!='F':
    # Replay the historical prompt including its former diagram example.
    name="round19" if key=="E" else f"geometry-{key}1"
    segment=json.loads(Path(f'docs/svg-round/{name}.json').read_text(encoding='utf8'))['segment']
    guide=s.DIAGRAM_GUIDE.replace(' with distinct role tones.',
        ' (<strip>+<brace>, <row>+<text>, <grid>+<text/>, dashed <group>) with distinct role tones.').replace(
        '<svg viewBox="0 0 W H">…</svg>', '<diagram title="…">…</diagram>')
    base=base.replace(s.DIAGRAM_GUIDE,guide).replace(s.SVG_STYLE,s.SVG_STYLE+
        'Use relation="same" for correspondence and a common bottom port for arrowless hierarchy forks.')
prompt=base.replace(s.SVG_COMPACT_DRAWING,segment)
s.CHAT_CONTRACTS['compact']=prompt
def emit(**d):
    print(json.dumps(d,ensure_ascii=False),flush=True)
emit(protocol=key,prompt=hashlib.sha256(prompt.encode()).hexdigest()[:12],segment=segment)
async def run(mid,n):
    sid,qid,q=db.execute("select a.session_id,a.reply_to,u.content from messages a join messages u on u.id=a.reply_to where a.id=?",(mid,)).fetchone()
    try:
        response=await s.chat(s.ChatRequest(session_id=sid,retry_of_message_id=mid,visual_mode='compact',two_stage_svg=False))
        async for chunk in response.body_iterator:
            if chunk.startswith('event: error'):
                emit(mid=mid,round=n,error='upstream')
                return
        row=db.execute("select content from messages where reply_to=? and id>? order by id desc limit 1",(qid,mid)).fetchone()
        emit(mid=mid,round=n,question=q,answer=row[0] if row else None)
    except Exception as e:
        emit(mid=mid,round=n,error=type(e).__name__)
async def main():
    for n in range(1,4):
        ids=[1102,1106,1107,1108]
        shift=(('ABCD'.index(key) if key in 'ABCD' else 0)+n-1)%4
        await asyncio.gather(*(run(i,n) for i in ids[shift:]+ids[:shift]))
if __name__=='__main__':
    asyncio.run(main())
