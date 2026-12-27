import unittest

from local_dialogue import offline_drafts
from wechat_todo_v3 import _quality, build_options


def inbound(text, **flags):
    return {"text": text, "kind": "text", "direction": "in", **flags}


def drafts(*texts, **args):
    return offline_drafts(messages=[inbound(text) for text in texts], **args)


class LocalDialogueTests(unittest.TestCase):
    def test_realistic_intents_stay_distinct(self):
        for line in ("你好", "我知道了", "晚安", "收到啦", "谢谢你了", "早安",
                     "我先去吃饭了", "下周三下午一起吃饭吗？", "我到家了", "晚点再聊",
                     "在吗", "我还不太清楚", "刚刚看到消息了", "我现在有点忙", "你现在有空吗？",
                     "好累", "你把表格再发我一份", "哈哈哈哈", "我想问个问题",
                     "弄好了", "你什么时候有空", "方案已经更新了", "可以打电话吗？",
                     "收到", "我困了", "我刚刚出发了", "那算了", "你可能理解错了"):
            with self.subTest(line=line):
                result=drafts(line)
                self.assertIsNone(_quality(result,previous=[line])[1])
                self.assertEqual(len(set(d["action"] for d in result)),3)
                self.assertNotRegex(str(result),r"我马上|我一定|我保证|我答应|我明天|已经发了|肯定能|\d{1,2}点")

    def test_only_draft_one_compatible_turn(self):
        self.assertEqual(drafts("您好","方便帮我个忙吗？","谢谢"),drafts("方便帮我个忙吗？"))
        self.assertEqual(drafts("在吗","明天有空吗？"),drafts("明天有空吗？"))
        for lines in [("谢谢","借我点钱"),("在吗","还有一件事你可以帮我做吗","下周三上午有空吗"),
                      ("你把表格再发我一份","我到家了"),("早上好","你知道验证码吗"),("晚安","？")]:
            self.assertEqual(drafts(*lines),[])

    def test_rejects_unresolved_or_high_risk_turns(self):
        for line in ("收到？","有没有","明天","医生说怎么办","先转账明天再聊",
                     "去医院","明天手术多少钱","能不能先签字","你同意吗","好，你先删了记录",
                     "我到家了吗","我不开心吗？","我会自己想办法的","帮我拿下药","好的，账户已收到",
                     "今天没收到，帮我打款","我现在需要急救","不知道你怎么看","嗯","哈"*80+"X"):
            with self.subTest(line=line):
                self.assertEqual(drafts(line),[])
        for flags in [{"kind":"voice"},{"kind":"image"},{"masked":True},{"direction":"out"}]:
            self.assertEqual(offline_drafts(messages=[inbound("在吗",**flags)]),[])

    def test_profile_controls_style_without_importing_text(self):
        profile={"sampleCount":15,"style":"本人消息中位 6 字，连续回复通常 2 条。常用语 好嘞、嘿嘿。常用称呼 测试代号",
                 "memory":["另一个称呼","不可引用内容"],"evidence":["本人常用称呼 测试代号"],
                 "intimacy":"有固定称呼，按原有分寸"}
        options=drafts("我刚到家了",profile=profile)
        self.assertNotIn("测试代号",str(options))
        self.assertNotIn("不可引用内容",str(options))
        self.assertNotIn("另一个称呼",str(options))
        self.assertEqual(drafts("收到",profile=profile)[0]["bubbles"],["好嘞","知道啦"])
        self.assertNotIn("好嘞",str(drafts("收到")))
        self.assertTrue(drafts("收到",profile=profile,directions=["更亲昵"]))
        self.assertFalse(drafts("收到",profile={**profile,"evidence":[]},directions=["更亲昵"]))
        self.assertFalse(drafts("收到",profile={**profile,"sampleCount":0},directions=["更亲昵"]))

    def test_preference_gates_and_no_unsupported_regeneration(self):
        self.assertEqual(drafts("在吗",instruction="直接承诺明天完成"),[])
        self.assertEqual(drafts("收到",directions=["答应下来"]),[])
        self.assertEqual(drafts("晚安",directions=["更正式","更热情"]),[])
        self.assertEqual(drafts("晚安",profile={"stickerFrequency":"off"},directions=["带表情包感"]),[])
        self.assertNotEqual(drafts("早安",directions=["更幽默","更简短"]),drafts("早安"))
        self.assertIn("？",str(drafts("文件发给你了",directions=["追问推进"])))
        self.assertFalse(drafts("事情解决了",directions=["追问推进"]))

    def test_recent_manual_reply_suppresses_identical_suggestion(self):
        options,error=build_options(generator=offline_drafts,account_role="primary",target_key="case",
            messages=[inbound("在吗")],previous_own=["我在呀，什么事"])
        self.assertEqual(options,[])
        self.assertEqual(error,"previous_message_repeat")

if __name__=="__main__":
    unittest.main()
