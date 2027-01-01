"""Phone projection. Bound account, peer and native IDs never leave the desktop."""
from __future__ import annotations

import base64
import hashlib
import json
import re
import time
import subprocess
from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from difflib import SequenceMatcher
from typing import Any

CONTRACT = "wechat-todo/v3"
MAX_BUBBLES = 5
MAX_BUBBLE_CHARS = 180
MAX_TOTAL_CHARS = 600
STICKER_GAP_SECONDS = 300
PRIVATE = re.compile(
    r"(?:\d[\s-]*){7,}|身份证|证件号|银行卡|密码|登录码|动态码|验证码|核销码|授权码|"
    r"病历号|家庭住址|详细地址|手机号|联系方式|微信号|收件地址|api[ _-]?key|token|"
    r"[@＠]\w+|https?://|www\.|wxid_|(?:^|[\s])(?:sk-|Bearer\s)\S+", re.I)
CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]+")
MEDIA = {"1": "text", "3": "image", "34": "voice", "43": "video", "47": "sticker",
         "49": "file", "图片": "image", "语音": "voice", "视频": "video",
         "表情": "sticker", "动画表情": "sticker", "文件/链接/卡片": "file"}
VALID_DIRECTIONS = (
    "更简短", "更热情", "更冷淡克制", "更幽默", "更正式", "更亲昵",
    "追问推进", "答应下来", "委婉拒绝", "拖延一下", "换个话题", "带表情包感",
)
ACTIONS = {"send", "ignore", "defer", "resume", "regenerate", "profile", "pin", "continuous", "proactive"}
CLASSIFICATIONS = frozenset(("promote", "normal", "important", "auto"))
ROLES = ("primary", "secondary")
MUTATIONS = {"send", "ignore", "defer", "resume", "pin", "continuous", "proactive"}
MEDIA_LABELS = {"image": "[图片]", "voice": "[语音·未转写]", "video": "[视频·未解析]",
                "sticker": "[表情包]", "file": "[文件/链接/卡片]"}


def version_of(*parts: Any) -> str:
    raw = json.dumps(parts, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


def _text(value: Any, limit: int = 600) -> str:
    return " ".join(CONTROL.sub(" ", str(value or "")).split())[:limit]


def _private_text(value: Any, limit: int = 600) -> tuple[str, bool]:
    raw = str(value or "")
    if PRIVATE.search(raw):
        return "含私密信息，电脑端查看", True
    return _text(raw, limit), False


def _epoch(value: Any) -> int | None:
    return value if type(value) is int and value > 0 else None


def _preview(value: Any) -> str | None:
    if not isinstance(value, str) or len(value) > 120000:
        return None
    match = re.fullmatch(r"data:image/(jpeg|png|webp|gif);base64,([a-zA-Z0-9+/]+=*)", value)
    if not match:
        return None
    try:
        raw = base64.b64decode(match[2], validate=True)
    except ValueError:
        return None
    signature = {"jpeg": b"\xff\xd8\xff", "png": b"\x89PNG\r\n\x1a\n",
                 "gif": b"GIF8", "webp": b"RIFF"}[match[1]]
    if not raw.startswith(signature) or (match[1] == "webp" and raw[8:12] != b"WEBP"):
        return None
    return value


def _kind(message: Mapping[str, Any]) -> str:
    raw = str(message.get("kind") or message.get("type") or "text")
    return raw if raw in MEDIA_LABELS else MEDIA.get(raw, "text")


def is_pat(message: Mapping[str, Any]) -> bool:
    return str(message.get("type")) in ("10000", "系统消息", "拍一拍") and (
        "拍了拍" in str(message.get("content")) or message.get("type") == "拍一拍")


def card_text(raw):
    import xml.etree.ElementTree as tree
    if len(raw)>262144 or "<!" in raw.replace("<![CDATA[",""):
        return ""
    try:
        root=tree.fromstring(raw)
    except tree.ParseError:
        return ""
    app=root if root.tag=="appmsg" else root.find(".//appmsg")
    if app is None:
        return ""
    def part(field):
        value=(app.findtext(field) or "").strip()
        return "" if "<" in value or "://" in value else value[:160]
    category={"5":"链接","6":"文件","19":"聊天记录","33":"小程序","36":"小程序","51":"视频号","57":"引用"}.get(part("type"),"卡片")
    title=part("title")
    detail=part("refermsg/content") if category=="引用" else part("des")
    return " · ".join(x for x in ("["+category+"]",title,detail if detail!=title else "") if x)


def normalize_messages(messages: Sequence[Mapping[str, Any]] | None) -> list[dict[str, Any]]:
    """Project a verified unanswered turn in full. No arbitrary last-N window."""
    source = [m for m in (messages or []) if isinstance(m, Mapping) and not is_pat(m)]
    source.sort(key=lambda m: (_epoch(m.get("at", m.get("create_time"))) or 0,
                               int(m.get("sort_seq") or 0), int(m.get("local_id") or 0)))
    result: list[dict[str, Any]] = []
    previous = None
    for msg in source:
        at = _epoch(msg.get("at", msg.get("create_time")))
        if at is None:
            continue
        kind = _kind(msg)
        raw = str(msg.get("text") or msg.get("content") or "")
        if kind == "voice":
            raw = str(next((msg[k] for k in ("transcript", "transcription", "voice_text",
                           "translated_text") if msg.get(k)), raw))
        if kind=="file" and raw.lstrip().startswith("<"):
            raw=card_text(raw)
        if raw.lstrip().startswith("<") or raw.startswith(("[语音]", "[动画表情]")):
            raw = ""
        masked = bool(PRIVATE.search(raw))
        text = "含私密信息，电脑端查看" if masked else CONTROL.sub(" ", raw)
        if not text.strip():
            text = MEDIA_LABELS.get(kind, "[内容暂不可读]")
        data = {"atMs": at * 1000, "direction": "out" if msg.get("is_self") is True else "in",
                "kind": kind, "text": text, "gapBefore": bool(previous and at - previous >= 3600)}
        if masked:
            data["masked"] = True
        if kind in ("image", "video", "sticker") and not masked:
            preview = _preview(msg.get("preview"))
            if preview:
                data["preview"] = preview
        result.append(data)
        previous = at
    return result


def account_cards(accounts: Sequence[Mapping[str, Any]] | None) -> list[dict[str, Any]]:
    result = []
    for account in accounts or []:
        role = str(account.get("accountRole") or account.get("account_role") or "unknown")
        display, masked = _private_text(account.get("displayName"), 32)
        valid = bool(display and not masked and account.get("nameComplete", True))
        card = {"accountRole": role, "displayName": display if valid else None, "nameComplete": valid}
        avatar = _preview(account.get("avatar"))
        if valid and avatar:
            card["avatar"] = avatar
        result.append(card)
    return result


def is_promotion(messages):
    """Demote outbound pitches from a seller, never a customer's own request."""
    if not messages or any(m.get("kind")!="text" or m.get("masked") for m in messages):
        return False
    body=" ".join(m["text"] for m in messages)
    if re.search(r"救命|急救|出血|不舒服|疼痛|红肿|过敏|发烧|术后|投诉|退款|退费|取消预约|"
                 r"我(?:想|要|能|可以|已经|之前|刚)|帮我|给我|怎么(?:约|买|办)|多少钱|还有吗|还有名额|"
                 r"你们|请问|能不能|我的订单|改期|改时间|已付款|确认一下|有人吗",body):
        return False
    offer=re.search(r"活动(?:价|力度|福利|套餐)|低至|限时|特惠|年终盛典|双十[一二]|大促|"
                    r"折扣|优惠券|清仓|开业酬宾|福利不等人|免费体验|满\d+减\d+",body)
    invitation=re.search(r"私信|抢购|抢[券购]|领[券取]|联系我|找我|发福利|到店|到院|来看看|"
                         r"面诊了解|免费接[送车]|欢迎咨询|扫码|先到先得|名额有限|速来|下单立减",body)
    return bool(offer and invitation)


def _command_bubbles(value: Any) -> list[str]:
    if not isinstance(value, list) or not 1 <= len(value) <= MAX_BUBBLES:
        return []
    if not all(isinstance(x, str) and x.strip() and len(x) <= MAX_BUBBLE_CHARS
               and not CONTROL.search(x) for x in value):
        return []
    return value.copy() if sum(map(len, value)) <= MAX_TOTAL_CHARS else []


def _semantic(value: str) -> str:
    return re.sub(r"[\W_]+", "", value.casefold())


def _repeat_ratio(candidate: str, previous: str) -> float:
    a, b = _semantic(candidate), _semantic(previous)
    if not a or not b:
        return 0
    if a == b:
        return 1
    return SequenceMatcher(None, a, b, autojunk=False).ratio() if max(len(a),len(b)) < 1500 else 0


def _quality(options: Any, *, previous: Sequence[str] = (), bubble_count: int | None = None) -> tuple[list[dict[str, Any]], str | None]:
    if not isinstance(options, (list, tuple)) or len(options) != 3:
        return [], "three_options_required"
    result, bodies = [], []
    for key, option in zip("ABC", options):
        if not isinstance(option, Mapping):
            option = {"text":option}
        bubbles = option.get("bubbles", option.get("text"))
        if isinstance(bubbles, str):
            bubbles = [x.strip() for x in bubbles.splitlines() if x.strip()]
        clean = _command_bubbles(bubbles)
        if not clean:
            return [], "invalid_bubbles"
        if bubble_count is not None and len(clean) != bubble_count:
            return [], "bubble_count_mismatch"
        joined = " ".join(clean)
        if not _semantic(joined) or PRIVATE.search(joined) or re.search(
                r"还没想好怎么(说|回答)|不知道怎么(说|回答)|哈哈哈.*哈哈哈|作为.*AI|请提供更多信息",joined):
            return [], "unsafe_or_filler"
        if any(_repeat_ratio(joined, body) >= .82 for body in bodies):
            return [], "options_not_distinct"
        if any(_repeat_ratio(joined, body) >= .82 for body in previous):
            return [], "previous_message_repeat"
        if re.fullmatch(r"(?:那|所以|嗯|你)?(?:你呢|你说呢|你觉得呢|你怎么想|你觉得怎么办|什么意思|那怎么办)[?？。!！]*",joined):
            return [], "pure_question_loop"
        if re.search(r"[?？]\s*$", joined) and not re.search(r"[，。；！,\s]|我(先|来|会|想|建议)",joined.rstrip("?？")):
            return [], "pure_question_loop"
        bodies.append(joined)
        row = {"key":key, "bubbles":clean,"action":_text(option.get("action"),40)}
        if option.get("scene"):
            row["scene"] = _text(option["scene"],32)
        result.append(row)
    if len({_semantic(x["action"]) for x in result if x["action"]}) != 3:
        return [], "options_need_different_actions"
    if all(re.search(r"[?？]\s*$",x) for x in bodies):
        return [], "pure_question_loop"
    if not any(re.search(r"我|可以|收到|好[啊呀的]|同意|不行|先|建议|下[次一步]|明白|喜欢|支持|不太|算了|行呀|挺好",x) for x in bodies):
        return [], "no_progress"
    return result, None


def build_options(*, generator: Callable[..., Any] | None, account_role: str, target_key: str,
                  messages: Sequence[Mapping[str, Any]], profile: Mapping[str, Any] | None = None,
                  context: Sequence[Mapping[str, Any]] = (),
                  directions: Sequence[str] = (), instruction: str = "",
                  previous_text: str = "", previous_own: Sequence[str] = (),
                  bubble_count: int | None = None, chat_intent: str = "reply") -> tuple[list[dict[str, Any]], str | None]:
    if generator is None:
        return [], "generator_unavailable"
    args = dict(account_role=account_role, target_key=target_key,
                messages=list(messages), profile=dict(profile or {}),
                directions=[d for d in directions if d in VALID_DIRECTIONS], instruction=instruction)
    if chat_intent!="reply":
        args["chatIntent"]=chat_intent
    if bubble_count is not None:
        args["bubbleCount"] = bubble_count
    previous = [previous_text, *previous_own, *(m.get("text","") for m in messages)]
    if isinstance(generator, ReplyGenerator):
        args["context"]=list(context)
        return generator.generate(args, previous)
    try:
        raw = generator(**args)
    except (ValueError, RuntimeError, OSError, TimeoutError):
        return [], "generator_failed"
    return _quality(raw, previous=previous, bubble_count=bubble_count)


class ReplyGenerator:
    """Fallback happens after each provider's full output quality checks."""
    def __init__(self, *, dot=None, api=None, local=None, rules=None):
        self.dot, self.api, self.local, self.rules = dot, api, local, rules
        self.attempts = []
        self.selected = None

    def generate(self, args, previous):
        self.attempts = []
        self.selected = None
        for name,route in [("dot",self.dot),("api",self.api),("local",self.local),("rules",self.rules)]:
            if route is None:
                continue
            try:
                options, error = _quality(route(**args), previous=previous,
                                          bubble_count=args.get("bubbleCount"))
            except (OSError, RuntimeError, subprocess.SubprocessError, ValueError, KeyError, IndexError, TypeError):
                error = "failed"
            self.attempts.append((name,error))
            if not error:
                self.selected = name
                return options, None
        return [], "reply_routes_unavailable"

    def __call__(self, **kwargs):
        options,error = self.generate(kwargs,())
        if error:
            raise RuntimeError(error)
        return options


def classification_value(row: Mapping[str, Any] | None) -> str:
    raw = row or {}
    value = raw.get("classification") or raw.get("similarPolicy") or "auto"
    return value if value in CLASSIFICATIONS else "auto"


def effective_classification(row: Mapping[str, Any] | None, messages: Sequence[Mapping[str, Any]] = ()) -> str:
    """Resolve a current-turn classification from explicit policy or content only.

    Contact names, nicknames and titles are deliberately excluded from this
    decision. ``auto`` removes an explicit override and returns to the
    promotion detector.
    """
    value = classification_value(row)
    if value == "auto":
        return "promote" if is_promotion(messages) else "normal"
    return value


def _priority_for_classification(classification: str, previous: Any = None) -> dict[str, Any] | None:
    if classification == "promote":
        return {"code": 3, "label": "推广"}
    if classification == "important":
        return {"code": 4, "label": "重要"}
    if classification == "normal":
        if isinstance(previous, Mapping) and isinstance(previous.get("code"), int):
            return dict(previous)
        return {"code": 2, "label": "普通"}
    return previous if isinstance(previous, Mapping) else None


def profile_summary(profile: Mapping[str, Any] | None) -> dict[str, Any] | None:
    if not isinstance(profile, Mapping):
        return None
    def clean_list(field):
        return [_text(x,180) for x in profile.get(field,[]) if isinstance(x,str)
                and x.strip() and not PRIVATE.search(x) and not x.startswith("本人回复样本：")][:8]
    frequency = profile.get("stickerFrequency")
    return {"style":_private_text(profile.get("style"),500)[0],
            "memory":clean_list("memory"),"evidence":clean_list("evidence"),
            "intimacy":_private_text(profile.get("intimacy"),32)[0] or "未判断",
            "stickerFrequency":frequency if frequency in {"more","less","off"} else "less",
            "version":max(0,int(profile.get("version") or 0)),
            "memoryPaused":profile.get("memoryPaused") is True,
            "memoryCleared":profile.get("memoryCleared") is True,
            "updatedAtMs":max(0,int(profile.get("updatedAtMs") or 0)),
            "memorySources":clean_list("memorySources"),
            "sampleCount":max(0,int(profile.get("sampleCount") or 0)),
            **({"classification":profile["classification"]} if profile.get("classification") in CLASSIFICATIONS else {}),
            **({"similarPolicy":profile["similarPolicy"]} if profile.get("similarPolicy") in CLASSIFICATIONS else {})}


def sticker_allowed(profile: Mapping[str, Any] | None, last_sent_at: Any, *, now: int | None = None,
                    minimum_seconds: int = STICKER_GAP_SECONDS) -> bool:
    if (profile or {}).get("stickerFrequency") == "off":
        return False
    last = _epoch(last_sent_at)
    return last is None or (_epoch(now) or int(time.time())) - last >= max(STICKER_GAP_SECONDS,minimum_seconds)


def to_phone_snapshot(snapshot: Mapping[str, Any], *, accounts: Sequence[Mapping[str, Any]] | None = None,
                      generator=None, now: int | None = None, ttl_seconds: int = 4500) -> dict[str, Any]:
    now = _epoch(now) or int(time.time())
    status = snapshot.get("completeness")
    roles = account_cards(accounts)
    issues = list(snapshot.get("issues") or [])
    source = _epoch(snapshot.get("source_at"))
    scan = _epoch(snapshot.get("scan_at_min",source))
    expires = min(source,scan) + ttl_seconds if source and scan else None
    raw_items = list(snapshot.get("items") or [])
    if status == "read_failed":
        raw_items = []
    elif not expires or source > now or scan > now:
        status = "partial"
        issues.append("source_time_unknown")
    elif now >= expires or status == "stale":
        status = "stale"
        issues.append("source_stale")
    elif status != "complete" or not snapshot.get("counts_complete") or not snapshot.get("is_current",True):
        status = "partial"
    elif (len(roles)!=2 or {a["accountRole"] for a in roles}!=set(ROLES)
          or not all(a["nameComplete"] for a in roles)):
        status = "partial"
        issues.append("account_name_incomplete")
    elif len({r["row_key"] for r in raw_items})!=len(raw_items) or any(
            r.get("account_role") not in ROLES for r in raw_items):
        status = "partial"
        issues.append("incomplete_binding")
    elif (snapshot.get("counts") or {}).get("total") != len(raw_items):
        status = "partial"
        issues.append("count_mismatch")
    out = []
    for row in raw_items:
        key = row.get("row_key")
        role = row.get("account_role")
        messages = normalize_messages(row.get("messages")) if row.get("_bound") else []
        context = normalize_messages(row.get("context")) if row.get("_bound") else []
        if messages and context:
            messages[0]["gapBefore"]=messages[0]["atMs"]-context[-1]["atMs"]>=3600000
        profile = profile_summary(row.get("profile")) if row.get("_bound") else None
        policy_row = {**row, **(profile or {})}
        classification = classification_value(policy_row)
        effective = effective_classification(policy_row, messages)
        promotion = effective == "promote"
        complete = bool(messages and len(messages)==len(row.get("messages") or [])
                        and not any(m.get("masked") or m["text"]=="[内容暂不可读]" for m in messages))
        opts = []
        suggestion_generated_ms = None
        suggestion_uses_memory = None
        if complete and status == "complete" and row.get("state") == "open" and not promotion:
            opts, error = build_options(generator=generator, account_role=role,target_key=key,
                messages=messages,context=context,profile=profile,
                previous_text=messages[-1]["text"],previous_own=row.get("previous_own",[]))
            if error:
                issues.append(error)
            elif opts:
                suggestion_generated_ms = time.time_ns() // 1_000_000
                suggestion_uses_memory = bool(profile and not profile.get("memoryPaused")
                                              and not profile.get("memoryCleared")
                                              and (profile.get("memory") or profile.get("style")
                                                   or profile.get("intimacy")))
        item = {"rowKey":key,"p":int(row["display_id"][1:]) if re.fullmatch(r"P\d+",row.get("display_id","")) else None,
                "accountRole":role,"displayName":_private_text(row.get("display_name"),32)[0] or None,
                "topic":_private_text(row.get("topic"),64)[0] or "待复核","topicMasked":bool(row.get("topic_masked")),
                "priority":row.get("priority"),"state":row.get("state"),
                "waitingSinceMs":(_epoch(row.get("waiting_since")) or 0)*1000 or None,
                "waitingSeconds":row.get("waiting_seconds"),"wakeAtMs":(_epoch(row.get("wake_at")) or 0)*1000 or None,
                "itemVersion":row.get("item_version"),"messages":messages,"messagesComplete":complete,
                "bindingComplete":bool(row.get("_bound")),
                "context":context,"contextComplete":row.get("contextComplete") is True,
                "classification":classification,
                "similarPolicy":profile.get("similarPolicy") if profile else None,
                "promotion":promotion,
                "suggestionSource":(generator.selected if isinstance(generator,ReplyGenerator) else "rules") if opts else "none",
                "options":opts,"optionsVersion":version_of(row.get("item_version"),opts) if opts else None,
                "profile":profile,"directions":[d for d in row.get("directions",[]) if d in VALID_DIRECTIONS],
                "contactKey":row.get("contactKey"),"pinned":bool(row.get("pinned")),
                "continuousChat":bool(row.get("continuousChat")),
                "continuityOnly":bool(row.get("continuityOnly"))}
        avatar=_preview(row.get("avatar")) if row.get("_bound") else None
        if avatar:
            item["avatar"]=avatar
        if suggestion_generated_ms is not None:
            item["suggestionGeneratedAtMs"] = suggestion_generated_ms
            item["suggestionUsesMemory"] = bool(suggestion_uses_memory)
        effective_priority = _priority_for_classification(effective, row.get("priority"))
        if classification == "normal":
            effective_priority = {"code": 2, "label": "普通"}
        if effective_priority is not None:
            item["priority"] = effective_priority
        if effective == "promote":
            item.update(topic="活动推广")
        elif effective == "important":
            item.update(topic="重要待办")
        out.append(item)
    out.sort(key=lambda item:item["promotion"])
    counts = None if status == "read_failed" else {"total":len(out),
        "by_role":dict(Counter(i["accountRole"] for i in out)),
        "by_state":dict(Counter(i["state"] for i in out))}
    return {"contract":CONTRACT,"completeness":status,
            "countsComplete":status=="complete","isCurrent":status=="complete",
            "sourceAtMs":source*1000 if source else None,"expiresAtMs":expires*1000 if expires else None,
            "scanAtMinMs":scan*1000 if scan else None,
            "lastSuccessfulReadAtMs":(_epoch(snapshot.get("last_successful_read_at")) or 0)*1000 or None,
            "counts":counts,"accounts":roles,"items":out,"issues":sorted(set(issues)),"enabledActions":[]}


def validate_command(command: Mapping[str, Any], snapshot: Mapping[str, Any], *,
                     now: int | None = None) -> dict[str, Any]:
    now_ms = _epoch(now)*1000 if _epoch(now) else time.time_ns()//1_000_000
    op = command.get("operationId")
    def fail(reason,status="rejected"):
        return {"ok":False,"status":status,"reason":reason}
    if not isinstance(op,str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}",op):
        return fail("invalid_operation")
    action = command.get("action")
    if not isinstance(action,str) or action not in ACTIONS:
        return fail("unknown_action")
    created = _epoch(command.get("createdAtMs"))
    scoped = snapshot.get("actionScope") == "row-v1"
    partial_ok = scoped and snapshot.get("completeness") == "partial"
    if (not created or not now_ms-300000 <= created <= now_ms+30000 or
        snapshot.get("contract")!=CONTRACT or
        (snapshot.get("completeness")!="complete" and not partial_ok) or
        (snapshot.get("isCurrent") is not True and not partial_ok) or
        (snapshot.get("countsComplete") is not True and not partial_ok) or
        not (_epoch(snapshot.get("sourceAtMs")) or now_ms+1) <= now_ms or
        (_epoch(snapshot.get("expiresAtMs")) or 0)<=now_ms):
        return fail("snapshot_not_current","stale")
    if action not in snapshot.get("enabledActions",[]):
        return fail("action_not_enabled","unavailable")
    key,role = command.get("rowKey"),command.get("accountRole")
    rows = [i for i in snapshot["items"] if i["rowKey"]==key]
    if role not in ROLES or len(rows)!=1 or rows[0]["accountRole"]!=role:
        return fail("account_binding_mismatch","stale")
    item = rows[0]
    if not item.get("bindingComplete") or not item.get("itemVersion") or item["itemVersion"]!=command.get("itemVersion"):
        return fail("item_version_mismatch","stale")
    if (action=="resume" and item.get("state")!="deferred") or (
            action in ("send","ignore","defer") and item.get("state")!="open") or (
            action=="regenerate" and item.get("state") not in ("open","continuous","live")):
        return fail("invalid_state","stale")
    if scoped and (action not in item.get("enabledActions",[]) or
                   now_ms - snapshot["sourceAtMs"] >= 60_000):
        return fail("item_not_available","unavailable")
    if action != "regenerate" and command.get("confirmed") is not True:
        return fail("confirmation_required")
    result = dict(operationId=op,action=action,rowKey=key,itemVersion=item["itemVersion"],
                  accountRole=role,createdAtMs=created,checkedAtMs=now_ms,confirmed=command.get("confirmed") is True)
    if action in ("pin","continuous","proactive") or "contactKey" in command or item.get("state") in ("live","continuous"):
        contact=command.get("contactKey")
        if (not scoped or not isinstance(contact,str) or not re.fullmatch(r"[a-f0-9]{32}",contact)
                or contact!=item.get("contactKey")):
            return fail("contact_binding_changed","stale")
        result["contactKey"]=contact
    if item.get("state") in ("live","continuous"):
        keep=item["state"]=="continuous"
        if (keep and (not item.get("continuityOnly") or not item.get("continuousChat") or item.get("liveOnly"))
                or not keep and (not item.get("liveOnly") or item.get("continuityOnly"))):
            return fail("invalid_state","stale")
        messages=item.get("messages") or []
        if action in ("proactive","regenerate") and (item.get("currentHead") is not True or not messages
                or not keep and messages[-1].get("direction")!="in"
                or any(m.get("truncated") or m.get("masked") for m in messages)):
            return fail("message_content_incomplete","stale")
    if action in ("pin", "continuous"):
        if type(command.get("enabled")) is not bool:
            return fail("flag_value_required")
        result["enabled"] = command["enabled"]
    elif action in ("send","proactive"):
        if action=="proactive":
            if item.get("state") not in ("live","continuous") or command.get("proactiveConfirmed") is not True:
                return fail("proactive_confirmation_required")
            result["proactiveConfirmed"]=True
        elif item.get("continuityOnly") or item.get("liveOnly"):
            return fail("invalid_state","stale")
        if not item.get("messagesComplete"):
            return fail("message_content_incomplete","stale")
        if scoped:
            account=next((a for a in snapshot.get("accounts",[]) if a["accountRole"]==role),None)
            if (not account or account.get("online") is not True or not account.get("nameComplete")
                    or not item.get("displayName") or command.get("confirmedAccount")!=account.get("displayName")
                    or command.get("confirmedRecipient")!=item.get("displayName")):
                return fail("confirmation_changed","stale")
            result.update(confirmedAccount=command["confirmedAccount"],confirmedRecipient=command["confirmedRecipient"])
        choice = command.get("choice")
        bubbles = _command_bubbles(command.get("bubbles"))
        if choice not in ("A","B","C","D") or not bubbles:
            return fail("missing_confirmed_body")
        sticker = command.get("stickerId") or None
        if scoped and sticker is not None:
            if (not isinstance(sticker,str) or not re.fullmatch("[a-f0-9]{32}",sticker)
                    or command.get("stickerConfirmed") is not True
                    or account.get("stickerStatus")!="ready"
                    or (item.get("profile") or {}).get("stickerFrequency")=="off"
                    or not any(x.get("id")==sticker and x.get("preview") for x in account.get("stickerChoices",[]))):
                return fail("sticker_unavailable","unavailable")
            result["stickerConfirmed"]=True
        if choice!="D":
            version=command.get("optionsVersion")
            if not version:
                return fail("options_changed","stale")
            options=(item.get("options") if version==item.get("optionsVersion") else
                     item.get("assistantOptions") if version==item.get("assistantOptionsVersion") else None)
            option=next((o for o in options or [] if o["key"]==choice),None)
            if (not option or option["bubbles"]!=bubbles or
                    not scoped and (option.get("sticker") or {}).get("id")!=sticker):
                return fail("options_changed","stale")
            result["optionsVersion"]=version
        elif sticker and not scoped:
            return fail("unverified_sticker")
        if command.get("draftOrigin")=="brain" and choice=="D":
            result["draftOrigin"]="brain"
        result.update(choice=choice,bubbles=bubbles,stickerId=sticker)
    elif action=="defer":
        minutes=command.get("minutes")
        if type(minutes) is not int or not 1<=minutes<=10080:
            return fail("defer_range")
        result["minutes"]=minutes
    elif action=="regenerate":
        if not item.get("messagesComplete"):
            return fail("message_content_incomplete","stale")
        dirs = command.get("directions",[])
        note = command.get("instruction","")
        if (not isinstance(dirs,list) or not all(d in VALID_DIRECTIONS for d in dirs)
                or not isinstance(note,str) or len(note)>240):
            return fail("invalid_direction_or_instruction")
        if "bubbleCount" in command:
            count=command["bubbleCount"]
            if type(count) is not int or not 1<=count<=MAX_BUBBLES:
                return fail("invalid_bubble_count")
            result["bubbleCount"]=count
        if item.get("state")=="continuous":
            intent=command.get("chatIntent")
            if intent not in ("start","followup"):
                return fail("chat_intent_required")
            result["chatIntent"]=intent
        elif command.get("chatIntent") not in (None,"reply"):
            return fail("invalid_chat_intent")
        result.update(directions=list(dict.fromkeys(dirs)),instruction=note)
        use_memory=command.get("useMemory",True)
        if type(use_memory) is not bool:
            return fail("invalid_memory_option")
        result["useMemory"]=use_memory
        route=command.get("route","dot")
        if route not in ("assistant","brain","local","dot","rules") or (route=="brain") != ("brainOptions" in command):
            return fail("invalid_route")
        result["route"]=route
        if "brainOptions" in command:
            if not isinstance(command["brainOptions"],list) or len(command["brainOptions"])!=3:
                return fail("invalid_brain_options")
            result["brainOptions"]=command["brainOptions"]
    elif action=="profile":
        version=command.get("profileVersion")
        if type(version) is not int or version!=(item.get("profile") or {}).get("version",0):
            return fail("profile_changed","stale")
        result["profileVersion"]=version
        for field,limit in (("style",500),("intimacy",32),("stickerFrequency",4)):
            if field not in command:
                continue
            value=command[field]
            if (not isinstance(value,str) or len(value)>limit or PRIVATE.search(value)
                or field=="stickerFrequency" and value not in ("off","less","more")):
                return fail("invalid_profile")
            result[field]=value.strip()
        if "memory" in command:
            memory=command["memory"]
            if (not isinstance(memory,list) or len(memory)>8 or
                    any(not isinstance(x,str) or not x.strip() or len(x)>180 or PRIVATE.search(x) for x in memory)):
                return fail("invalid_memory")
            result["memory"]=[x.strip() for x in memory]
        has_policy = "classification" in command or "similarPolicy" in command
        for field in ("classification", "similarPolicy"):
            if field in command:
                value=command[field]
                if not isinstance(value,str) or value not in CLASSIFICATIONS:
                    return fail("invalid_profile")
                result[field]=value
        if has_policy:
            contact=command.get("contactKey")
            if (not scoped or not isinstance(contact,str) or not re.fullmatch(r"[a-f0-9]{32}",contact)
                    or contact!=item.get("contactKey")):
                return fail("contact_binding_changed","stale")
            result["contactKey"]=contact
        for flag in ("memoryPaused","memoryCleared","resetStyle"):
            if flag in command:
                if type(command[flag]) is not bool:
                    return fail("invalid_profile")
                result[flag]=command[flag]
        if "restoreVersion" in command:
            restore=command["restoreVersion"]
            if type(restore) is not int or not 1<=restore<version:
                return fail("invalid_restore_version")
            result["restoreVersion"]=restore
        if not any(field in result for field in ("style","intimacy","stickerFrequency","memory",
                                                 "memoryPaused","memoryCleared","resetStyle",
                                                 "restoreVersion","classification","similarPolicy")):
            return fail("missing_profile")
    return {"ok":True,"status":"prepared","reason":"validated",**result}


def receipt(operation_id: str, command: Mapping[str, Any], *, status: str, reason: str,
            at: int | None = None, options=()) -> dict[str, Any]:
    return {"type":"wechat_todo_receipt","receipt":{
        "operationId":operation_id,"rowKey":command.get("rowKey"),"itemVersion":command.get("itemVersion"),
        "accountRole":command.get("accountRole"),"action":command.get("action"),
        "status":status,"reason":reason,"atMs":(_epoch(at) or int(time.time()))*1000,
        "options":list(options)}}
