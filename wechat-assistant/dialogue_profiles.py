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
ALGORITHM = "dialogue-v3.1"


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
        CREATE TABLE IF NOT EXISTS preferences (
          scope TEXT NOT NULL, direction TEXT NOT NULL, uses INTEGER NOT NULL,
          PRIMARY KEY(scope,direction));
        CREATE TABLE IF NOT EXISTS suggestions (
          scope TEXT NOT NULL, item_version TEXT NOT NULL, options_version TEXT NOT NULL,
          profile_version INTEGER NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL,
          PRIMARY KEY(scope,item_version,options_version));
    """)
    return db


def load_profile(db,scope):
    row=db.execute("SELECT value,manual,version FROM profiles WHERE scope=?",(scope,)).fetchone()
    p=json.loads(row["value"]) if row else {}
    if row:
        p.update(json.loads(row["manual"]))
    p.update(scope=scope,version=row["version"] if row else 0)
    p["directions"]=[x[0] for x in db.execute(
        "SELECT direction FROM preferences WHERE scope=? ORDER BY uses DESC,direction",(scope,))]
    return p


def store(db,scope,generation,derived,manual,version):
    data=json.dumps(derived,ensure_ascii=False)
    overrides=json.dumps(manual,ensure_ascii=False)
    now=int(time.time())
    db.execute("INSERT INTO profile_versions VALUES(?,?,?,?,?)",(scope,version,data,overrides,now))
    db.execute("INSERT OR REPLACE INTO profiles VALUES(?,?,?,?,?,?)",(scope,generation,version,data,overrides,now))


def edit_profile(db,scope,command):
    with db:
        db.execute("BEGIN IMMEDIATE")
        prior=db.execute("SELECT * FROM profiles WHERE scope=?",(scope,)).fetchone()
        if (prior["version"] if prior else 0)!=command["profileVersion"]:
            return None
        derived=json.loads(prior["value"]) if prior else {}
        manual=json.loads(prior["manual"]) if prior else {}
        if command.get("restoreVersion") is not None:
            old=db.execute("SELECT * FROM profile_versions WHERE scope=? AND version=?",
                           (scope,command["restoreVersion"])).fetchone()
            if not old:
                return None
            manual=json.loads(old["manual"])
            derived=json.loads(old["value"])
        else:
            for key in ("style","intimacy","stickerFrequency"):
                if key in command:
                    if command[key]:
                        manual[key]=command[key]
                    else:
                        manual.pop(key,None)
        store(db,scope,prior["generation"] if prior else "",derived,manual,command["profileVersion"]+1)
    return profile_summary(load_profile(db,scope))


def _date(stamp):
    return datetime.fromtimestamp(stamp).strftime("%Y-%m-%d")


def _top(counts):
    return "、".join(k for k,n in counts.most_common(5) if n>=2)


def analyse(canonical, memory, account, target, now, known_auto, curated, machine_filter, scene_of):
    """Reselect by account + peer, ordered native IDs and exact text. No nickname join."""
    examples={(r["sort_seq"],r["local_id"],r["create_time"]): r["text"]
              for r in memory.execute("SELECT * FROM reply_examples WHERE target_id=?",(target,))}
    auto_ids = {r[0] for r in memory.execute("SELECT local_id FROM confirmed_auto_outbound WHERE target_id=?",(target,))}
    feedback = list(memory.execute("SELECT * FROM reply_feedback WHERE account_wxid=? AND target_id=?",(account,target)))
    machine_texts = {v for r in feedback for v in [r["suggested_a"],r["suggested_b"],r["suggested_c"]] if v}
    machine_texts.update(r["actual_text"] for r in feedback if r["source"]=="auto")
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
                if re.search(pattern,text):
                    topics[label]+=1
                    recent_topics[label]=stamp
            match=PREFERENCE.search(text)
            if match and not re.search(r"吗|么|[？?]|如果|假如",text):
                pref[match[2]]={"kind":"偏好线索","label":match[1]+match[2],"at":stamp,
                                "sourceId":msg["local_id"],"role":"peer"}
            recent_in=(text,stamp)
            if burst:
                bursts.append(burst)
                burst=0
        else:
            if msg["local_id"] in auto_ids or text in machine_texts:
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
            if COMMITMENT.search(text) and 0<=now-stamp<=14*86400:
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
    recent=sorted(recent_topics,key=recent_topics.get,reverse=True)[:3]
    summary=[f"{_date(recent_topics[k])} · {k}" for k in recent]
    if commitments:
        summary.append("近期有承诺线索，待本人核实是否完成")
    for p in list(pref.values())[-3:]:
        if re.fullmatch(r"[\u3400-\u9fff]{3,14}",p["label"]) and not PRIVATE.search(p["label"]):
            summary.append(f"{_date(p['at'])} · 对方曾说{p['label']}（待核实）")
    profile={"style":style,"memory":summary,"intimacy":intimacy,"evidence":evidence,
             "sampleCount":human,"stickerFrequency":"less","incomingCount":inbound,
             "sourceRange":[first,last],"topics":recent_topics,"markers":closings.most_common(12),
             "calling":own_titles.most_common(6),"called":their_titles.most_common(6),
             "preferences":list(pref.values())[-12:],"commitments":commitments[-12:],
             "localExamples":examples_kept[-12:],"scenes":scenes, "excluded":auto_excluded,
             "existingStyle":curated, "algorithm":ALGORITHM}
    return profile,cases[-3:]


def train(db,canonical,memory,account,targets,now,curated,evaluate=None,*,replay=False):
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
        meta=canonical.execute("SELECT indexed_max_sort_seq,updated_at FROM chats WHERE account_wxid=? AND chat_wxid=?",
                               (account,target)).fetchone()
        mem=memory.execute("SELECT updated_at,message_count FROM contacts WHERE target_id=?",(target,)).fetchone()
        auto=memory.execute("SELECT max(observed_at),count(*) FROM confirmed_auto_outbound WHERE target_id=?",(target,)).fetchone()
        generation=version_of(ALGORITHM,tuple(meta or ()),tuple(mem or ()),tuple(auto),specialized,now//86400)
        prior=db.execute("SELECT * FROM profiles WHERE scope=?",(scope,)).fetchone()
        if prior and prior["generation"]==generation and not replay:
            value=json.loads(prior["value"])
            stats["unchanged"]+=1
        else:
            value,cases=analyse(canonical,memory,account,target,now,known_auto,specialized,
                                _style_training_example_eligible,_scene)
            if evaluate:
                for case in cases:
                    evaluate(case)
            with db:
                db.execute("BEGIN IMMEDIATE")
                old=db.execute("SELECT * FROM profiles WHERE scope=?",(scope,)).fetchone()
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
