"""Blocking business transactions. Run whole methods in the FastAPI worker pool."""
from dataclasses import dataclass
from sqlalchemy import select, func
from . import repository as repo
from .rename import Conversation, mark_changed, rename_session
from .schema_v1 import messages, api_profiles


class Conflict(Exception):
    pass


@dataclass
class Generation:
    session_id: str
    question_id: int
    history: list
    previous: dict | None


class ChatService:
    def __init__(self, factory, cipher):
        self.factory = factory
        self.cipher = cipher

    def load_settings(self, defaults):
        with self.factory.begin() as db:
            stored = repo.preference_values(db)
            active = stored.get("active_profile_id")
            if not active:
                raise RuntimeError("主库未完成业务迁移，禁止隐式初始化")
            changes = {key: value for key, value in stored.items()
                       if key in defaults and key != "api_key"}
            changes["local_enabled"] = stored.get("local_enabled") == "True"
            changes.update(self._profile_values(repo.profile(db, active)))
            return changes

    def _profile_values(self, row):
        return dict(active_profile_id=row["id"], model=row["model"],
                    base_url=row["base_url"], provider_format=row["provider_format"],
                    api_key=self.cipher.decrypt(row["api_key"]).decode("utf-8"))

    def preferences(self, changes, active=None, key=None):
        with self.factory.begin() as db:
            if active:
                repo.profile(db, active)
                db.execute(api_profiles.update().where(api_profiles.c.id == active).values(
                    api_key=self.cipher.encrypt(key.encode("utf-8")),
                    **{k: changes[k] for k in ("model", "base_url", "provider_format")}))
            repo.save_preferences(db, changes)

    def profiles(self):
        with self.factory.begin() as db:
            stmt = select(api_profiles).order_by((api_profiles.c.id != "default"), api_profiles.c.id)
            return [dict(row) for row in db.execute(stmt).mappings()]

    def create_profile(self, **values):
        values["api_key"] = self.cipher.encrypt(values["api_key"].encode("utf-8"))
        with self.factory.begin() as db:
            db.execute(api_profiles.insert().values(**values))

    def switch_profile(self, pid, cloud=False, delete=False):
        with self.factory.begin() as db:
            row = repo.profile(db, pid)
            if delete:
                if pid == "default":
                    raise ValueError("默认分组不能删除。")
                db.execute(api_profiles.delete().where(api_profiles.c.id == pid))
                if repo.preference_values(db).get("active_profile_id") != pid:
                    return {}
                row = repo.profile(db, "default")
            changes = self._profile_values(row)
            if cloud:
                changes["local_enabled"] = False
            repo.save_preferences(db, {k: v for k, v in changes.items() if k != "api_key"})
            return changes

    def list_sessions(self, offset, limit):
        with self.factory.begin() as db:
            return repo.page(db, offset, limit)

    def create(self, sid, title):
        stamp = repo.now()
        with self.factory.begin() as db:
            row = Conversation(id=sid, title=title, created_at=stamp,
                               updated_at=stamp, draft_content="", revision=0)
            db.add(row)
            db.flush()
            mark_changed(db, row)

    def history(self, sid):
        with self.factory.begin() as db:
            repo.conversation(db, sid)
            return repo.history(db, sid)

    def rename(self, sid, title):
        with self.factory.begin() as db:
            row = repo.conversation(db, sid, lock=True)
            rename_session(db, sid, title, row.revision)

    def draft(self, sid):
        with self.factory.begin() as db:
            row = repo.conversation(db, sid)
            return row.draft_content, row.draft_has_images

    def save_draft(self, sid, content, images, default_title):
        with self.factory.begin() as db:
            row = repo.conversation(db, sid, lock=True)
            latest = db.scalar(select(func.max(messages.c.created_at))
                               .where(messages.c.session_id == sid))
            title = row.title if latest or row.title_edited else default_title
            if (content, images, title) == (row.draft_content, row.draft_has_images, row.title):
                return
            changed = title != row.title
            previous_time = row.updated_at
            row.draft_content, row.draft_has_images, row.title = content, images, title
            row.updated_at = repo.now() if content else latest or row.created_at
            if changed or row.updated_at != previous_time:
                mark_changed(db, row)

    def delete(self, sid):
        with self.factory.begin() as db:
            row = repo.conversation(db, sid, lock=True)
            mark_changed(db, row, "DELETE")
            db.delete(row)

    def prepare(self, sid, retry, content, submitted, has_images, title):
        with self.factory.begin() as db:
            row = repo.conversation(db, sid, lock=True)
            if retry is None:
                stamp = repo.now()
                result = db.execute(messages.insert().values(session_id=sid, role="user",
                    content=content, created_at=stamp, has_images=has_images))
                question = result.lastrowid
                if row.draft_content == submitted:
                    row.draft_content, row.draft_has_images = "", False
                if row.title == "新对话" and not row.title_edited:
                    row.title = title
                row.updated_at = stamp
                mark_changed(db, row)
            history = repo.history(db, sid)
            previous = None
            if retry is not None:
                target = next((m for m in history if m["id"] == retry), None)
                if target is None:
                    raise LookupError("要重试的消息不存在。")
                question = target["id"] if target["role"] == "user" else target["reply_to"]
                if not question:
                    raise ValueError("找不到对应的用户提问。")
                previous = next((m for m in history if m["reply_to"] == question), None)
            index = next((i for i, m in enumerate(history) if m["id"] == question), None)
            if index is None:
                raise ValueError("找不到对应的用户提问。")
            return Generation(sid, question, history[:index + 1], previous)

    def save_answer(self, generation, content, model, provider, thinking):
        sid, qid = generation.session_id, generation.question_id
        with self.factory.begin() as db:
            row = repo.conversation(db, sid, lock=True)
            history = repo.history(db, sid)
            question = next((m for m in history if m["id"] == qid), None)
            previous = next((m for m in history if m["reply_to"] == qid), None)
            if question != generation.history[-1] or previous != generation.previous:
                raise Conflict("该轮对话已发生变化")
            stamp = repo.now()
            data = dict(content=content, created_at=stamp, model=model, provider_format=provider,
                        thinking_level=thinking, reply_to=qid)
            if previous:
                db.execute(messages.update().where(messages.c.id == previous["id"]).values(**data))
            else:
                db.execute(messages.insert().values(session_id=sid, role="assistant", **data))
            row.updated_at = stamp
            mark_changed(db, row)
