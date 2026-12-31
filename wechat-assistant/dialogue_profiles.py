"""Private local derived profiles. No transport, no write into Weixin or the assistant."""
from __future__ import annotations

from collections import Counter
from contextlib import closing
from datetime import datetime
from pathlib import Path
import json
import re
import sqlite3
import statistics
import time

from wechat_todo_v3 import PRIVATE, version_of, profile_summary

TOPICS = {"时间安排": r"下周|明天|时间|几点|上午|下午|周末|星期",
          "见面出行": r"见面|出发|到了|出门|开车|机场|地铁",
          "工作进度": r"工作|方案|文件|进度|开会|项目|资料|审核",
          "餐饮": r"吃饭|喝茶|奶茶|火锅|咖啡|晚饭|午餐",
          "日常问候": r"你好|早安|晚安|早点睡|休息",
          "情绪关心": r"难过|委屈|开心|不舒服|生气|担心|累死"}
SPEECH = re.compile(r"哈哈+|嘿嘿+|好呀|好啦|行呀|明白|没事|收到|好嘞|可以的|好哒|知道啦|我看看|是的|我去|确实|好吧|辛苦啦")
TITLES = re.compile(r"^(宝宝|宝贝|亲爱[的哒]|哥[哥]?|姐[姐]?|老师|老板|同学|亲亲|老朋友)(?:[，,！!。～~ ]|$)")
COMMITMENT = re.compile(r"我(等下|回去|明天|下周|稍后|晚点|一会|先|帮你).{0,12}(发|问|查|确认|给你|联系)")
PREFERENCE = re.compile(r"我(更喜欢|喜欢|不喜欢|讨厌|不吃|不喝|不想|不太喜欢)(.{1,14}?)(?:[，。！？,!?；;]|$)")
CATEGORIES = {"fact":"事实","preference":"偏好","plan":"约定","relationship":"关系","person_reference":"称呼"}
ALGORITHM = "dialogue-v3.2"
CLASSIFICATIONS = frozenset(("promote", "normal", "important", "auto"))


def _policy_tables(db):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS profile_policies (
          scope TEXT NOT NULL, item_version TEXT NOT NULL,
          classification TEXT, similar_policy TEXT, updated INTEGER NOT NULL,
          PRIMARY KEY(scope,item_version));
        CREATE TABLE IF NOT EXISTS account_similar_policies (
          account TEXT PRIMARY KEY, policy TEXT NOT NULL, updated INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS profile_scope_bindings (
          scope TEXT PRIMARY KEY, account TEXT NOT NULL, target TEXT NOT NULL, updated INTEGER NOT NULL);
    """)


def _valid_policy(value):
    return value if value in CLASSIFICATIONS else None


def connect(path: Path):
    db = sqlite3.connect(path,timeout=4)
    db.row_factory=sqlite3.Row
    db.executescript("""
        CREATE TABLE IF NOT EXISTS profiles (
          scope TEXT PRIMARY KEY, generation TEXT NOT NULL, version INTEGER NOT NULL,
          value TEXT NOT NULL, manual TEXT NOT NULL, updated INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS profile_versions (
          scope TEXT NOT NULL, version INTEGER NOT NULL, value TEXT NOT NULL, manual TEXT NOT NULL,
          updated INTEGER NOT NULL, PRIMARY KEY(scope,version));
        CREATE TABLE IF NOT EXISTS phone_reply_evidence (
          scope TEXT NOT NULL, operation TEXT NOT NULL, part INTEGER NOT NULL,
          sort_seq INTEGER NOT NULL, local_id INTEGER NOT NULL, stamp INTEGER NOT NULL,
          metrics TEXT, PRIMARY KEY(scope,operation,part), UNIQUE(scope,sort_seq,local_id,stamp));
        CREATE TABLE IF NOT EXISTS dialogue_refresh (
          slot INTEGER PRIMARY KEY CHECK(slot=1), token TEXT, started INTEGER,
          state TEXT, updated INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS preferences (
          scope TEXT NOT NULL, direction TEXT NOT NULL, uses INTEGER NOT NULL,
          PRIMARY KEY(scope,direction));
        CREATE TABLE IF NOT EXISTS suggestions (
          scope TEXT NOT NULL, item_version TEXT NOT NULL, options_version TEXT NOT NULL,
          profile_version INTEGER NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL,
          PRIMARY KEY(scope,item_version,options_version));
    """)
    _policy_tables(db)
    return db


def load_profile(db,scope, item_version=None, account=None):
    row=db.execute("SELECT value,manual,version,updated FROM profiles WHERE scope=?",(scope,)).fetchone()
    derived=json.loads(row["value"]) if row else {}
    manual_payload=json.loads(row["manual"]) if row else {}
    p=dict(derived)
    # Phone evidence is derived, while manual fields always win over it.
    phone=p.get("phoneStyle")
    if isinstance(phone,dict):
        phone_samples=max(0,int(phone.get("samples") or 0))
        p["sampleCount"]=max(0,int(p.get("sampleCount") or 0))+phone_samples
        phone_style=str(phone.get("style") or "")
        if phone_style:
            p["style"]="。".join(filter(None,(phone_style,p.get("style") or "")))
        if phone.get("last"):
            p["evidence"]=[f"手机亲自编写并核验 {phone_samples} 条，最近 {_date(phone['last'])}"]+list(p.get("evidence") or [])
    p.update(manual_payload)
    raw_memory=p.get("memory") if isinstance(p.get("memory"),list) else []
    if p.get("memoryCleared") is True:
        p["memory"]=[]
    else:
        p["memory"]=[re.sub(r"^(\d{4})-(\d{2})-(\d{2}) · ",r"\1年\2月\3日 · ",m)
                      for m in raw_memory if isinstance(m,str)]
    p["updatedAtMs"]=(int(row["updated"])*1000 if row and row["updated"] else 0)
    p["memorySources"]=(
        (["user_edit"] if any(k in manual_payload for k in
                              ("style","intimacy","stickerFrequency","memory",
                               "memoryPaused","memoryCleared","resetStyle")) else [])
        + (["verified_contact_messages"] if p.get("verifiedHints") else [])
        + (["conversation_profile"] if p.get("sampleCount") or p.get("incomingCount") or p.get("phoneStyle") else [])
    )
    p.update(scope=scope,version=row["version"] if row else 0)
    p["directions"]=[x[0] for x in db.execute(
        "SELECT direction FROM preferences WHERE scope=? ORDER BY uses DESC,direction",(scope,))]
    if item_version:
        policy=db.execute("""SELECT classification,similar_policy FROM profile_policies
                            WHERE scope=? AND item_version=?""",(scope,item_version)).fetchone()
        classification=_valid_policy(policy["classification"]) if policy else None
        similar=_valid_policy(policy["similar_policy"]) if policy else None
        if account and similar is None:
            row2=db.execute("SELECT policy FROM account_similar_policies WHERE account=?",(account,)).fetchone()
            similar=_valid_policy(row2[0]) if row2 else None
        if classification is None:
            classification=similar
        if classification is not None:
            p["classification"]=classification
        if similar is not None:
            p["similarPolicy"]=similar
    return p


def store(db,scope,generation,derived,manual,version):
    data=json.dumps(derived,ensure_ascii=False)
    overrides=json.dumps(manual,ensure_ascii=False)
    now=int(time.time())
    db.execute("INSERT INTO profile_versions VALUES(?,?,?,?,?)",(scope,version,data,overrides,now))
    db.execute("INSERT OR REPLACE INTO profiles VALUES(?,?,?,?,?,?)",(scope,generation,version,data,overrides,now))


def edit_profile(db,scope,command,*,account=None,target=None):
    _policy_tables(db)
    with db:
        db.execute("BEGIN IMMEDIATE")
        prior=db.execute("SELECT * FROM profiles WHERE scope=?",(scope,)).fetchone()
        if (prior["version"] if prior else 0)!=command["profileVersion"]:
            return None
        derived=json.loads(prior["value"]) if prior else {}
        manual=json.loads(prior["manual"]) if prior else {}
        if account and target:
            db.execute("INSERT OR REPLACE INTO profile_scope_bindings VALUES(?,?,?,?)",
                       (scope,account,target,int(time.time()*1000)))
        if command.get("restoreVersion") is not None:
            old=db.execute("SELECT * FROM profile_versions WHERE scope=? AND version=?",
                           (scope,command["restoreVersion"])).fetchone()
            if not old:
                return None
            manual=json.loads(old["manual"])
            derived=json.loads(old["value"])
        else:
            current=profile_summary(load_profile(db,scope))
            for key in ("style","intimacy","stickerFrequency","memoryPaused","memoryCleared"):
                # The phone posts all form fields. An unchanged derived value
                # must not become a permanent manual override on frequency edits.
                if key in command and command[key]!=current.get(key):
                    if command[key]:
                        manual[key]=command[key]
                    else:
                        manual.pop(key,None)
            if "memory" in command:
                manual["memory"]=list(command["memory"])
            if command.get("memoryCleared") is True:
                # This is a new learning epoch. The cutoff prevents a later
                # rebuild from reviving summaries produced before the clear.
                manual["memoryCleared"]=True
                manual["memoryResetAtMs"]=int(time.time()*1000)
                manual.pop("memory",None)
                derived["memory"]=[]
            if command.get("resetStyle") is True:
                manual.pop("style",None)
                manual["resetStyle"]=True
                derived["style"]=""
                derived.pop("phoneStyle",None)
            elif "resetStyle" in command and command["resetStyle"] is False:
                manual.pop("resetStyle",None)
            if command.get("memoryCleared") is False:
                manual.pop("memoryCleared",None)
            if command.get("memoryPaused") is False:
                manual.pop("memoryPaused",None)
        next_version=command["profileVersion"]+1
        store(db,scope,prior["generation"] if prior else "",derived,manual,next_version)
        item_version=command.get("itemVersion")
        classification=_valid_policy(command.get("classification"))
        similar=_valid_policy(command.get("similarPolicy"))
        if item_version and (classification is not None or similar is not None):
            old_policy=db.execute("""SELECT classification,similar_policy FROM profile_policies
                                  WHERE scope=? AND item_version=?""",(scope,item_version)).fetchone()
            saved_classification=classification if classification is not None else (old_policy[0] if old_policy else None)
            saved_similar=similar if similar is not None else (old_policy[1] if old_policy else None)
            db.execute("INSERT OR REPLACE INTO profile_policies VALUES(?,?,?,?,?)",
                       (scope,item_version,saved_classification,saved_similar,int(time.time()*1000)))
            if similar is not None and account:
                db.execute("INSERT OR REPLACE INTO account_similar_policies VALUES(?,?,?)",
                           (account,similar,int(time.time()*1000)))
    return profile_summary(load_profile(db,scope,item_version=command.get("itemVersion"),account=account))


def _date(stamp):
    return datetime.fromtimestamp(stamp).strftime("%Y年%m月%d日")


def _top(counts):
    return "、".join(k for k,n in counts.most_common(5) if n>=2)


def _verified_hints(canonical,memory,account,target,now,cutoff=0):
    """Read only explicit, active peer statements with one exact native source."""
    rows=memory.execute("""SELECT value,source_time,source_sort_seq,source_local_id FROM memory_items
        WHERE target_id=? AND status='active' AND source_role='contact' AND explicitness='explicit'
          AND (expires_at IS NULL OR expires_at>?) AND source_time BETWEEN ? AND ?
        ORDER BY source_time DESC, source_sort_seq DESC LIMIT 12""",(target,now,max(now-180*86400, int(cutoff or 0)),now))
    seen=set()
    hints=[]
    for raw,stamp,seq,local in rows:
        if not raw or not seq or not local or PRIVATE.search(raw) or re.search(r"[?？]|也许|如果|可能|假如|能否",raw):
            continue
        match=re.search(r"(?:^|[，。！？、,;；\s])我((?:最近|平时|通常|习惯|一般|更喜欢|准备|不喜欢|打算|一直|经常)[\u3400-\u9fff]{2,15})(?:[，,。!！;；]|$)",raw)
        if not match or match[1] in seen:
            continue
        source=canonical.execute("""SELECT sender_wxid,message_text FROM messages
            WHERE account_wxid=? AND chat_wxid=? AND create_time=? AND sort_seq=?
              AND local_id=? AND local_type=1""",(account,target,stamp,seq,local)).fetchall()
        if len(source)!=1 or source[0][0]!=target or " ".join((source[0][1] or "").split())!=raw:
            continue
        seen.add(match[1])
        hints.append({"at":stamp,"sourceId":local,"sortSeq":seq,"role":"peer",
                      "label":f"{_date(stamp)} · 对方曾说“我{match[1]}”（旧线索，需核实）"})
        if len(hints)==3:
            break
    return hints


def analyse(canonical, memory, account, target, now, known_auto, curated, machine_filter, scene_of,
            *, phone_ids=frozenset(), suggestions=(), memory_cutoff=0):
    """Reselect by account + peer, ordered native IDs and exact text. No nickname join."""
    examples={(r["sort_seq"],r["local_id"],r["create_time"]): r["text"]
              for r in memory.execute("SELECT * FROM reply_examples WHERE target_id=?",(target,))}
    auto_ids = {r[0] for r in memory.execute("SELECT local_id FROM confirmed_auto_outbound WHERE target_id=?",(target,))}
    feedback = list(memory.execute("SELECT * FROM reply_feedback WHERE account_wxid=? AND target_id=?",(account,target)))
    machine_texts = {v for r in feedback for v in [r["suggested_a"],r["suggested_b"],r["suggested_c"]] if v}
    machine_texts.update(r["actual_text"] for r in feedback if r["source"] not in {"manual_custom","manual_edit"})
    machine_texts.update(suggestions)
    machine_texts={" ".join(chunk.split()) for s in machine_texts if s for chunk in [s,*s.splitlines()]}
    first_auto = known_auto.get(target)
    inbound, human, matched, auto_excluded = 0,0,0,0
    own_lengths,examples_kept,bursts = [],[],[]
    closings,topics,own_titles,their_titles,scenes = Counter(),Counter(),Counter(),Counter(),Counter()
    recent_topics={}
    days=set()
    recent_days=set()
    pref={}
    commitments=[]
    first,last,previous_at,burst=0,0,0,0
    recent_in=None
    cases=[]
    last_replies=[]
    seen_ids=set()
    for msg in canonical.execute("""
            SELECT local_id,server_id,sort_seq,sender_wxid,create_time,message_text,local_type
            FROM messages WHERE account_wxid=? AND chat_wxid=? AND local_type=1
            ORDER BY create_time,sort_seq,local_id""",(account,target)):
        stamp=msg["create_time"]
        if not stamp or stamp>now or msg["sender_wxid"] not in (target,account):
            continue
        ident=(msg["sort_seq"],msg["local_id"],stamp)
        if ident in seen_ids:
            continue
        seen_ids.add(ident)
        text=" ".join((msg["message_text"] or "").split())
        if not text or PRIVATE.search(text) or text.startswith(("<","{","[")):
            continue
        title=TITLES.search(text)
        if msg["sender_wxid"]==target:
            inbound+=1
            if title:
                their_titles[title[1]]+=1
            for label,pattern in TOPICS.items():
                if stamp >= int(memory_cutoff or 0) and re.search(pattern,text):
                    topics[label]+=1
                    recent_topics[label]=stamp
            match=PREFERENCE.search(text)
            if stamp >= int(memory_cutoff or 0) and match and now-stamp<=180*86400 and not re.search(r"吗|么|[？?]|如果|假如",text):
                pref.pop(match[2],None)
                pref[match[2]]={"kind":"偏好线索","label":match[1]+match[2],"at":stamp,
                                "sourceId":msg["local_id"],"role":"peer"}
            recent_in=(text,stamp)
            if burst:
                bursts.append(burst)
                burst=0
        else:
            if ident in phone_ids or msg["local_id"] in auto_ids or text in machine_texts:
                auto_excluded+=1
                recent_in=None
                continue
            # For contacts with automation, do not train on ambiguous human/bot
            # messages since automation started, even when a receipt is missing.
            if (first_auto and stamp>=first_auto) or examples.get(ident)!=text or not machine_filter(target,text):
                recent_in=None
                continue
            matched+=1
            if title:
                own_titles[title[1]]+=1
            own_lengths.append(len(text))
            closings.update(SPEECH.findall(text))
            if previous_at and stamp-previous_at>90 and burst:
                bursts.append(burst)
                burst=0
            burst+=1
            previous_at=stamp
            human+=1
            if 4<=len(text)<=36 and not re.search(r"\d",text):
                examples_kept.append({"text":text,"at":stamp,"sourceId":msg["local_id"],"role":"self"})
            if stamp >= int(memory_cutoff or 0) and COMMITMENT.search(text) and 0<=now-stamp<=14*86400:
                commitments.append({"kind":"待核实承诺","at":stamp,"sourceId":msg["local_id"],"role":"self"})
            if recent_in and 0<=stamp-recent_in[1]<=3600:
                scene=scene_of(recent_in[0])
                scenes[scene]+=1
                cases.append((recent_in[0],text,scene,last_replies[-2:]))
            recent_in=None
            last_replies.append(text)
        days.add(stamp//86400)
        if stamp>=now-30*86400:
            recent_days.add(stamp//86400)
        first=first or stamp
        last=stamp
    if burst:
        bursts.append(burst)
    if human:
        style=f"本人消息中位 {int(statistics.median(own_lengths))} 字，连续回复通常 {int(statistics.median(bursts))} 条"
        if _top(closings):style+="。常用语 "+_top(closings)
        if _top(own_titles):style+="。常用称呼 "+_top(own_titles)
    else:
        style="本人有效样本不足，沿用账号偏好"
    evidence=[f"本人有效样本 {human} 条，对方可读文本 {inbound} 条",
              f"近 30 天互动 {len(recent_days)} 天，累计 {len(days)} 天"]
    if first:
        evidence.append(f"{_date(first)} 至 {_date(last)}")
    if _top(their_titles):
        evidence.append("对方常用称呼 "+_top(their_titles))
    if _top(own_titles):
        evidence.append("本人常用称呼 "+_top(own_titles))
    if curated:
        evidence.append("已有联系人专属语气设置")
    intimacy="依据不足"
    if human>=5 and inbound>=5:
        if len(days)>=5 and (_top(own_titles) or _top(their_titles)):
            intimacy="有固定称呼，按原有分寸"
        elif scenes["work"]+scenes["coordination"]>human/3:
            intimacy="事务沟通为主"
        elif len(recent_days)>=4 and scenes["banter"]>=2:
            intimacy="互动活跃，语气较熟悉"
        else:
            intimacy="日常往来，保持自然"
    recent=sorted((k for k in recent_topics if now-recent_topics[k]<=90*86400),key=recent_topics.get,reverse=True)[:3]
    verified=_verified_hints(canonical,memory,account,target,now,memory_cutoff)
    summary=[hint["label"] for hint in verified]
    summary.extend(f"{_date(recent_topics[k])} · {k}" for k in recent)
    if commitments:
        summary.append("近期有承诺线索，待本人核实是否完成")
    for p in list(pref.values())[-3:]:
        if re.fullmatch(r"[\u3400-\u9fff]{3,14}",p["label"]) and not PRIVATE.search(p["label"]):
            summary.append(f"{_date(p['at'])} · 对方曾说{p['label']}（待核实）")
    profile={"style":style,"memory":summary,"intimacy":intimacy,"evidence":evidence,
             "sampleCount":human,"stickerFrequency":"less","incomingCount":inbound,
             "sourceRange":[first,last],"topics":recent_topics,"markers":closings.most_common(12),
             "calling":own_titles.most_common(6),"called":their_titles.most_common(6),
             "preferences":list(pref.values())[-12:],"commitments":commitments[-12:],"verifiedHints":verified,
             "localExamples":examples_kept[-12:],"scenes":scenes, "excluded":auto_excluded,
             "existingStyle":curated, "algorithm":ALGORITHM}
    return profile,cases[-3:]


def record_delivery(db,raw,cmd,proof):
    """Only native, message-bound delivery readback may provide authorship evidence.

    Every selected part gets a permanent exclusion key, including unedited AI
    text, so a later history rebuild cannot rediscover it as a human example.
    Store metrics for verified D parts and never duplicate the private text.
    """
    try:
        if (not raw or not isinstance(proof,dict) or proof.get("verified") is not True
                or cmd.get("action") not in ("send","proactive") or cmd.get("confirmed") is not True
                or cmd.get("action")=="proactive" and (cmd.get("proactiveConfirmed") is not True
                    or cmd.get("contactKey")!=version_of(raw.get("account"),raw.get("target")))
                or not cmd.get("operationId") or proof.get("operationId")!=cmd["operationId"]
                or raw.get("accountRole")!=cmd.get("accountRole") or raw.get("rowKey")!=cmd.get("rowKey")
                or not raw.get("account") or not raw.get("target") or raw["account"]==raw["target"]
                or raw["target"].endswith("@chatroom") or raw["target"].startswith("gh_")
                or proof.get("account")!=raw["account"] or proof.get("target")!=raw["target"]):
            return {"status":"unverified"}
        parts=proof["parts"]
        if not parts or [p["text"] for p in parts]!=cmd["bubbles"]:
            return {"status":"mismatch"}
        scope=version_of(raw["account"],raw["target"])
        from contact_memory import _style_training_example_eligible
        now=int(time.time())
        with db:
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT 1 FROM phone_reply_evidence WHERE operation=? LIMIT 1",(cmd["operationId"],)).fetchone():
                return {"status":"duplicate"}
            proposed=set(_suggested_texts(db,scope,cmd["itemVersion"]))
            proposed.update(_option_texts(cmd.get("displayedOptions",[])))
            proposed={"".join(text.split()) for text in proposed}
            custom=(cmd.get("choice")=="D" and cmd.get("draftOrigin")!="brain" and "".join("".join(cmd["bubbles"]).split()) not in proposed)
            current_profile=load_profile(db,scope)
            learning_allowed=not current_profile.get("memoryPaused")
            inserted=0
            for i,part in enumerate(parts):
                seq,local_id=map(int,str(part["messageId"]).split(":"))
                stamp=int(part["at"])
                if seq<0 or local_id<=0 or not 0<stamp<=now+30 or stamp<int(raw["stamp"])-2:
                    raise ValueError("invalid_delivery_time_or_id")
                text=" ".join(part["text"].split())
                metrics=None
                if (learning_allowed and custom and "".join(text.split()) not in proposed and text and not PRIVATE.search(text)
                        and _style_training_example_eligible(raw["target"],text)):
                    title=TITLES.search(text)
                    metrics=json.dumps([len(text),SPEECH.findall(text),title[1] if title else None],ensure_ascii=False)
                    inserted+=1
                db.execute("INSERT INTO phone_reply_evidence VALUES(?,?,?,?,?,?,?)",
                           (scope,cmd["operationId"],i,seq,local_id,stamp,metrics))
            if inserted:
                row=db.execute("SELECT * FROM profiles WHERE scope=?",(scope,)).fetchone()
                data=json.loads(row["value"]) if row else {}
                examples=db.execute("""SELECT metrics FROM phone_reply_evidence WHERE scope=? AND metrics IS NOT NULL
                                    ORDER BY stamp DESC,sort_seq DESC,local_id DESC LIMIT 48""",(scope,)).fetchall()
                lengths,words,titles=[],Counter(),Counter()
                for example in examples:
                    length,markers,title=json.loads(example[0])
                    lengths.append(length)
                    words.update(markers)
                    if title:
                        titles[title]+=1
                count,last=db.execute("SELECT count(*),max(stamp) FROM phone_reply_evidence WHERE scope=? AND metrics IS NOT NULL",
                                      (scope,)).fetchone()
                style=f"近期本人亲写中位 {int(statistics.median(lengths))} 字"
                if _top(words):
                    style+="。常用语 "+_top(words)
                if _top(titles):
                    style+="。常用称呼 "+_top(titles)
                data["phoneStyle"]={"samples":count,"last":last,"style":style}
                store(db,scope,"",data,json.loads(row["manual"]) if row else {},row["version"]+1 if row else 1)
        return {"status":"recorded","learned":inserted,"excluded":len(parts)-inserted}
    except (ImportError,OSError,KeyError,TypeError,ValueError,sqlite3.Error) as exc:
        return {"status":"evidence_error","error":type(exc).__name__}


def refresh_active(db,raw_messages):
    from dialogue_refresh import schedule
    return schedule(db,raw_messages)


def _generation(db,canonical,memory,account,target,specialized,now):
    # Session polling touches updated_at even with no new messages. Compare
    # content cursors instead, so opening the board is not a full rebuild.
    meta=canonical.execute("""SELECT indexed_max_sort_seq,indexed_max_create_time FROM chats
                           WHERE account_wxid=? AND chat_wxid=?""",(account,target)).fetchone()
    mem=memory.execute("SELECT message_count,self_reply_count FROM contacts WHERE target_id=?",(target,)).fetchone()
    auto=memory.execute("SELECT max(observed_at),count(*) FROM confirmed_auto_outbound WHERE target_id=?",(target,)).fetchone()
    feedback=memory.execute("SELECT max(id),count(*) FROM reply_feedback WHERE account_wxid=? AND target_id=?",
                            (account,target)).fetchone()
    hints=memory.execute("""SELECT count(*),max(updated_at) FROM memory_items WHERE target_id=?
            AND status='active' AND source_role='contact' AND explicitness='explicit'
            AND (expires_at IS NULL OR expires_at>?)""",(target,now)).fetchone()
    phone=db.execute("SELECT count(*),max(stamp) FROM phone_reply_evidence WHERE scope=?",
                     (version_of(account,target),)).fetchone()
    return version_of(ALGORITHM,tuple(meta or ()),tuple(mem or ()),tuple(auto),tuple(feedback),tuple(phone),tuple(hints),
                      specialized,now//86400)


def _suggested_texts(db,scope,item_version=None):
    query="SELECT body FROM suggestions WHERE scope=?"
    params=(scope,)
    if item_version is not None:
        query+=" AND item_version=?"
        params+=(item_version,)
    for row in db.execute(query,params):
        value=json.loads(row[0])
        yield from _option_texts(value.get("options",[]) if isinstance(value,dict) else value)


def _option_texts(options):
    for option in options:
        bubbles=option.get("bubbles",[])
        if bubbles:
            yield " ".join(bubbles)
            yield from bubbles


def train(db,canonical,memory,account,targets,now,curated,evaluate=None,*,replay=False,worker=None):
    from contact_memory import _style_training_example_eligible
    from contact_dialogue_style import _scene
    known_auto={r[0]:r[1] for r in memory.execute(
        "SELECT target_id,min(created_at)-240 FROM auto_reply_decisions WHERE account_wxid=? GROUP BY target_id",(account,))}
    stats=Counter(total=len(targets),with_samples=0,no_evidence=0,unchanged=0,updated=0)
    batches=[]
    batch=Counter()
    for i,target in enumerate(sorted(targets),1):
        scope=version_of(account,target)
        specialized=curated.get(target,{}).get("style_digest_20261227")
        generation=_generation(db,canonical,memory,account,target,specialized,now)
        prior=db.execute("SELECT * FROM profiles WHERE scope=?",(scope,)).fetchone()
        prior_manual=json.loads(prior["manual"]) if prior else {}
        if prior and prior_manual.get("memoryPaused") is True:
            value=json.loads(prior["value"])
            stats["unchanged"]+=1
        elif prior and prior["generation"]==generation and not replay:
            value=json.loads(prior["value"])
            stats["unchanged"]+=1
        else:
            phone_ids={tuple(r) for r in db.execute(
                "SELECT sort_seq,local_id,stamp FROM phone_reply_evidence WHERE scope=?",(scope,))}
            cutoff=int(prior_manual.get("memoryResetAtMs") or 0)//1000
            value,cases=analyse(canonical,memory,account,target,now,known_auto,specialized,
                                _style_training_example_eligible,_scene,phone_ids=phone_ids,
                                suggestions=_suggested_texts(db,scope),memory_cutoff=cutoff)
            if evaluate:
                for case in cases:
                    evaluate(case)
            with db:
                db.execute("BEGIN IMMEDIATE")
                old=db.execute("SELECT * FROM profiles WHERE scope=?",(scope,)).fetchone()
                if worker and not db.execute("SELECT 1 FROM dialogue_refresh WHERE slot=1 AND token=? AND state='running'",(worker,)).fetchone():
                    raise RuntimeError("learning_owner_changed")
                if (old["version"] if old else 0)!=(prior["version"] if prior else 0):
                    stats["changed_during_analysis"]+=1
                    continue
                if old:
                    phone=json.loads(old["value"]).get("phoneStyle")
                    if phone:
                        value["phoneStyle"]=phone
                if old and json.loads(old["value"])==value:
                    db.execute("UPDATE profiles SET generation=? WHERE scope=?",(generation,scope))
                    stats["unchanged"]+=1
                else:
                    store(db,scope,generation,value,json.loads(old["manual"]) if old else {},
                          old["version"]+1 if old else 1)
                    stats["updated"]+=1
        stats["sample_count"]+=value["sampleCount"]
        stats["excluded"]+=value["excluded"]
        stats["with_samples"]+=bool(value["sampleCount"])
        stats["with_inbound"]+=bool(value["incomingCount"])
        stats["no_evidence"]+=not(value["sampleCount"] or value["incomingCount"])
        batch["contacts"]+=1
        batch["samples"]+=value["sampleCount"]
        if i%100==0 or i==len(targets):
            batches.append(dict(batch))
            batch.clear()
    stats["readback"]=sum(bool(db.execute("SELECT 1 FROM profiles WHERE scope=?",
                                          (version_of(account,t),)).fetchone()) for t in targets)
    return {**stats,"batches":batches}
