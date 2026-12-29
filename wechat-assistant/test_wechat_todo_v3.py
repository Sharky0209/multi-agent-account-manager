import unittest

from wechat_todo_v3 import ReplyGenerator, build_options, normalize_messages, receipt, to_phone_snapshot, validate_command


def good_generator(**kwargs):
    return [{"bubbles": ["收到，我先记下"], "action": "回应"},
            {"bubbles": ["我今晚先看一下", "明天给你结果"], "action": "推进"},
            {"bubbles": ["这个方向可以，下一步很清楚"], "action": "确认"}]


class V3Tests(unittest.TestCase):
    def item(self):
        return {"rowKey": "primary:P12", "display_id": "P12", "account_role": "primary",
                "display_name": "Example", "topic": "Topic", "state": "open",
                "item_version": "version-12", "waiting_since": 1_799_999_000,
                "waiting_seconds": 1000, "messages": [
                    {"create_time": 1_800_000_000, "is_self": False, "type": "text", "content": "Are you there?"},
                    {"create_time": 1_800_004_000, "is_self": False, "type": "image", "content": ""},
                ]}

    def test_messages_have_time_gap_and_media(self):
        rows = normalize_messages(self.item()["messages"])
        self.assertEqual([x["kind"] for x in rows], ["text", "image"])
        self.assertTrue(rows[1]["gapBefore"])
        self.assertEqual(rows[0]["atMs"], 1_800_000_000_000)

    def test_three_options_are_distinct_and_route_fallback(self):
        opts, error = build_options(generator=ReplyGenerator(api=good_generator),
                                    account_role="primary", target_key="primary:P12", messages=[])
        self.assertIsNone(error)
        self.assertEqual([x["key"] for x in opts], ["A", "B", "C"])
        self.assertEqual(ReplyGenerator(api=good_generator)(messages=[])[1]["key"], "B")

    def test_bad_duplicate_options_are_rejected(self):
        opts, error = build_options(generator=lambda **_: ["same", "same", "same"],
                                    account_role="primary", target_key="p", messages=[])
        self.assertEqual(opts, [])
        self.assertEqual(error, "options_not_distinct")

    def test_snapshot_stale_and_name_redaction(self):
        snap = {"completeness": "complete", "counts_complete": True, "source_at": 1_800_000_000,
                "last_successful_read_at": 1_800_000_000, "counts": {"total": 1},
                "items": [{**self.item(), "display_name": "wxid_secret"}], "issues": []}
        out = to_phone_snapshot(snap, accounts=[{"accountRole": "primary", "displayName": "Example"}],
                                generator=good_generator, now=1_800_005_000, ttl_seconds=4500)
        self.assertEqual(out["completeness"], "stale")
        self.assertEqual(out["accounts"][0]["displayName"], "Example")
        self.assertNotIn("wxid_secret", repr(out))

    def test_command_requires_exact_binding_and_confirmation(self):
        now = 1_800_000_000
        snap = {"contract": "wechat-todo/v3", "completeness": "complete", "isCurrent": True,
                "countsComplete": True, "sourceAtMs": now * 1000, "expiresAtMs": now * 1000 + 4_500_000,
                "enabledActions": ["send"], "items": [{"rowKey": "primary:P12", "itemVersion": "version-12",
                "accountRole": "primary", "bindingComplete": True, "messagesComplete": True,
                "state": "open", "optionsVersion": "V1", "messages": [{"direction": "in"}],
                "options": [{"key": "A", "bubbles": ["I will reply"]}]}]}
        base = {"operationId": "op-1", "rowKey": "primary:P12", "itemVersion": "version-12",
                "accountRole": "primary", "action": "send", "choice": "A", "bubbles": ["I will reply"],
                "optionsVersion": "V1", "createdAtMs": now * 1000}
        self.assertEqual(validate_command(base, snap, now=now)["reason"], "confirmation_required")
        base["confirmed"] = True
        self.assertTrue(validate_command(base, snap, now=now)["ok"])
        self.assertEqual(validate_command({**base, "operationId": "op-2", "itemVersion": "old"}, snap, now=now)["status"], "stale")

    def test_defer_regenerate_and_receipt(self):
        now = 1_800_000_000
        snap = {"contract": "wechat-todo/v3", "completeness": "complete", "isCurrent": True,
                "countsComplete": True, "sourceAtMs": now * 1000, "expiresAtMs": now * 1000 + 4_500_000,
                "enabledActions": ["defer", "regenerate"], "items": [{"rowKey": "primary:P12",
                "itemVersion": "v", "accountRole": "primary", "bindingComplete": True,
                "messagesComplete": True, "state": "open", "messages": [{"direction": "in"}]}]}
        cmd = {"operationId": "d", "rowKey": "primary:P12", "itemVersion": "v", "accountRole": "primary",
               "action": "defer", "minutes": 0, "confirmed": True, "createdAtMs": now * 1000}
        self.assertEqual(validate_command(cmd, snap, now=now)["reason"], "defer_range")
        cmd.update(action="regenerate", minutes=None, directions=["更简短"])
        self.assertTrue(validate_command(cmd, snap, now=now)["ok"])
        cmd["useMemory"] = False
        checked = validate_command(cmd, snap, now=now)
        self.assertTrue(checked["ok"])
        self.assertFalse(checked["useMemory"])
        cmd["useMemory"] = "no"
        self.assertEqual(validate_command(cmd, snap, now=now)["reason"], "invalid_memory_option")
        cmd["useMemory"] = True
        cmd.update(action="profile",profileVersion=0,memory=["喜欢咖啡"],memoryPaused=True,memoryCleared=False,resetStyle=True)
        profile_snap=dict(snap,enabledActions=["profile"],items=[dict(snap["items"][0],profile={"version":0})])
        checked=validate_command(cmd,profile_snap,now=now)
        self.assertTrue(checked["ok"])
        self.assertEqual(checked["memory"],["喜欢咖啡"])
        self.assertTrue(checked["resetStyle"])
        self.assertEqual(receipt("d", cmd, status="verified", reason="ok", at=1_800_000_000)["type"],
                         "wechat_todo_receipt")


if __name__ == "__main__":
    unittest.main()
