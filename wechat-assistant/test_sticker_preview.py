import base64
import json
import tempfile
import unittest
from pathlib import Path

from sticker_preview import _asset_root, attach_sticker


PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=")


class StickerPreviewTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.root.mkdir(parents=True, exist_ok=True)
        self.asset = "a" * 32
        folder = self.root / self.asset
        folder.mkdir()
        (folder / "preview.gif").write_bytes(PNG)
        (folder / "manifest.json").write_text(json.dumps({
            "accountWxid": "account", "assetId": self.asset,
            "nativeAbiVerified": True, "registrationMethod": "favorite_registry",
            "frames": 1,
        }), encoding="utf-8")

    def tearDown(self):
        self.temp.cleanup()

    def options(self):
        return [{"key": "A", "bubbles": ["收到"], "action": "回应"},
                {"key": "B", "bubbles": ["我看看"], "action": "推进"},
                {"key": "C", "bubbles": ["可以"], "action": "确认"}]

    def selector(self, **kwargs):
        return {"asset_id": self.asset, "option_index": 1, "scene": "gentle"}

    def test_preview_is_bounded_and_stable(self):
        a = attach_sticker(self.options(), account="account", target="peer", item_version="v1",
                           messages=[{"local_id": "10", "text": "好呀"}], selector=self.selector, asset_root=self.root)
        b = attach_sticker(self.options(), account="account", target="peer", item_version="v1",
                           messages=[{"local_id": "10", "text": "好呀"}], selector=self.selector, asset_root=self.root)
        self.assertEqual(a, b)
        sticker = a[1]["sticker"]
        self.assertTrue(sticker["preview"].startswith("data:image/"))
        self.assertFalse(sticker["sendVerified"])
        self.assertEqual(sticker["selectionVersion"], "v1")

    def test_disabled_frequency_and_missing_asset_do_not_attach(self):
        self.assertFalse(any("sticker" in x for x in attach_sticker(
            self.options(), account="account", target="peer", profile={"stickerFrequency": "off"},
            messages=[{"local_id": "10", "text": "好呀"}], selector=self.selector, asset_root=self.root)))
        missing = lambda **kwargs: {"asset_id": "b" * 32, "option_index": 0}
        self.assertFalse(any("sticker" in x for x in attach_sticker(
            self.options(), account="account", target="peer", messages=[{"local_id": "10", "text": "好呀"}],
            selector=missing, asset_root=self.root)))

    def test_unverified_manifest_is_preview_only(self):
        manifest = self.root / self.asset / "manifest.json"
        data = json.loads(manifest.read_text(encoding="utf-8"))
        data["nativeAbiVerified"] = False
        manifest.write_text(json.dumps(data), encoding="utf-8")
        out = attach_sticker(self.options(), account="account", target="peer", messages=[{"local_id": "10", "text": "好呀"}],
                             selector=self.selector, asset_root=self.root)
        self.assertFalse(out[1]["sticker"]["sendVerified"])

    def test_pairing_is_visible_but_cannot_dispatch_media(self):
        import sys, re
        from types import SimpleNamespace
        from unittest.mock import patch
        from sticker_preview import suggest_pairing
        fake=SimpleNamespace(_settings=lambda a:({"enabled":True,"account_wxid":a},False),
            _ledger=lambda a,b:self.root/"empty",_catalog=lambda a,c:{},
            _eligible_assets=lambda c:[dict(scene="comfort",asset_id=self.asset)],
            NEUTRAL_SCENES={"comfort"},SERIOUS=re.compile("医院"),NO_STICKER=re.compile("不要发"))
        raw=dict(account="account",target="peer",messages=[dict(type="1",content="有点委屈")])
        opts=self.options()
        opts[2]["scene"]="comfort"
        with patch.dict(sys.modules,{"native_sticker_auto":fake}),patch("sticker_preview._asset_root",return_value=self.root):
            suggest_pairing(opts,raw,{"stickerFrequency":"off"})
            self.assertNotIn("stickerSuggestion",opts[2])
            suggest_pairing(opts,raw,{"stickerFrequency":"less"})
            self.assertTrue(opts[2]["stickerSuggestion"]["preview"].startswith("data:image/"))
            self.assertNotIn("sticker",opts[2])
        self.assertEqual(opts[2]["stickerSuggestion"]["id"],self.asset)

    def test_account_path_cannot_escape_asset_root(self):
        with self.assertRaises(ValueError):
            _asset_root("../outside")


if __name__ == "__main__":
    unittest.main()
