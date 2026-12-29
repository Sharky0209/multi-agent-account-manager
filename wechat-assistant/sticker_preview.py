"""Read-only native sticker preview selection.

This module never calls the native media sender. It selects a locally reviewed
asset, verifies the account-scoped manifest, and returns a bounded image data
URI for the phone read model. A preview is never evidence that the media can be
sent. ``sendVerified`` stays false unless the manifest and the account runtime
prove that separately.
"""
from __future__ import annotations

import base64
import io
import json
import os
import re
import time
from pathlib import Path
from typing import Any, Callable, Mapping

MAX_PREVIEW_BYTES = 120_000
MIN_GAP_SECONDS = 300
_ASSET = re.compile(r"[a-f0-9]{32}")


def _asset_root(account: str) -> Path:
    if not isinstance(account, str) or not account or account in {".", ".."}:
        raise ValueError("invalid account path component")
    component = Path(account)
    if component.is_absolute() or len(component.parts) != 1 or component.name != account:
        raise ValueError("invalid account path component")
    return Path(os.environ.get("LOCALAPPDATA", "C:/Users/shark/AppData/Local")) / (
        "WeixinHook.FastGroup/native-sticker-assets" / Path(account)
    )


def _data_uri(path: Path) -> str | None:
    try:
        from PIL import Image

        with Image.open(path) as source:
            source.seek(0)
            image = source.convert("RGBA")
            image.thumbnail((256, 256))
            out = io.BytesIO()
            image.save(out, format="PNG", optimize=True)
            raw = out.getvalue()
            if len(raw) > MAX_PREVIEW_BYTES:
                out = io.BytesIO()
                image.convert("RGB").save(out, format="JPEG", quality=68, optimize=True)
                raw = out.getvalue()
            if len(raw) > MAX_PREVIEW_BYTES or not raw.startswith(b"\x89PNG") and not raw.startswith(b"\xff\xd8"):
                return None
            mime = "image/png" if raw.startswith(b"\x89PNG") else "image/jpeg"
            return f"data:{mime};base64," + base64.b64encode(raw).decode("ascii")
    except (OSError, ValueError, ImportError):
        return None


def _registered_preview(account: str, asset_id: str, *, root: Path | None = None) -> dict[str, Any] | None:
    if not _ASSET.fullmatch(asset_id):
        return None
    try:
        folder = (root or _asset_root(account)) / asset_id
    except (TypeError, ValueError):
        return None
    manifest_path, preview_path = folder / "manifest.json", folder / "preview.gif"
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
        if manifest.get("accountWxid") != account or manifest.get("assetId") != asset_id:
            return None
        if not manifest.get("nativeAbiVerified") or manifest.get("registrationMethod") not in {"favorite_registry", "native"}:
            send_verified = False
        else:
            send_verified = True
        data = _data_uri(preview_path)
        if not data:
            return None
        return {
            "id": asset_id,
            "preview": data,
            "sendVerified": send_verified,
            "previewVerified": True,
            "frames": int(manifest.get("frames") or 0),
        }
    except (OSError, ValueError, TypeError):
        return None


def _last_used(ledger: Path, account: str, target: str) -> float:
    latest = 0.0
    if not ledger.is_dir():
        return latest
    for path in ledger.glob("*.json"):
        try:
            row = json.loads(path.read_text(encoding="utf-8"))
            if row.get("account") == account and row.get("target") == target:
                latest = max(latest, float(row.get("submitted_at") or 0))
        except (OSError, ValueError, TypeError):
            continue
    return latest


def _select_native(account: str, target: str, messages: list[Mapping[str, Any]], text: str,
                   *, now: int, selector: Callable[..., Mapping[str, Any] | None] | None = None,
                   ledger: Path | None = None) -> Mapping[str, Any] | None:
    """Use the existing account-scoped selector without invoking its sender."""
    if selector is not None:
        return selector(account=account, target=target, messages=messages, text=text, now=now)
    try:
        import native_sticker_auto as native

        cfg, legacy = native._settings(account)
        frequency = "less"
        if frequency == "off" or not cfg.get("enabled"):
            return None
        gap = max(MIN_GAP_SECONDS, int(float(cfg.get("min_gap_minutes") or 5) * 60))
        if now - _last_used(ledger or native._ledger(account, legacy), account, target) < gap:
            return None
        entry = {
            "target_id": target,
            "last_message_id": str(messages[-1].get("local_id") or messages[-1].get("atMs") or "0") if messages else "0",
            "last_message": text,
            "_intimacy_enabled": True,
        }
        receipt = {"sent": True, "delivery_confirmed": True, "selected_text": text,
                   "partial": False, "partial_stopped": False}
        return native.pick(entry, receipt, account)
    except (ImportError, OSError, ValueError, TypeError, KeyError):
        return None


def suggest_pairing(options, raw, profile, *, requested=False, now=None):
    """Return one visual suggestion only. No media ID is accepted from an AI reply."""
    if not raw or not raw.get("target") or not raw.get("account") or not raw.get("messages"):
        return options
    frequency=profile.get("stickerFrequency","less")
    if frequency=="off":
        return options
    try:
        import native_sticker_auto as native
        account=raw["account"]
        target=raw["target"]
        cfg,legacy=native._settings(account)
        if not cfg.get("enabled") or cfg.get("account_wxid")!=account:
            return options
        when=int(time.time() if now is None else now)
        gap=max(MIN_GAP_SECONDS,int(float(cfg.get("min_gap_minutes") or 5)*60))
        if when-_last_used(native._ledger(account,legacy),account,target)<gap:
            return options
        incoming=" ".join(str(m.get("content") or "")[:180] for m in raw["messages"][-6:] if m.get("type")=="1")
        if native.SERIOUS.search(incoming) or native.NO_STICKER.search(incoming):
            return options
        assets=native._eligible_assets(native._catalog(account,cfg))
        for option in sorted(options,key=lambda o:o.get("scene") in ("","none",None)):
            text=" ".join(option["bubbles"])
            if len(text)>100 or native.SERIOUS.search(text) or native.NO_STICKER.search(text):
                continue
            scene=option.get("scene")
            if scene not in native.NEUTRAL_SCENES:
                if frequency!="more" and not requested:
                    continue
                scene=next((label for label,rx in native.SCENES+native.CASUAL_SCENES
                            if label in native.NEUTRAL_SCENES and rx.search(text)),None)
            if scene is None:
                continue
            for entry in assets:
                if entry.get("scene")!=scene:
                    continue
                found=_registered_preview(account,entry.get("asset_id",""))
                if found and found["previewVerified"]:
                    option["stickerSuggestion"]={"id":entry.get("asset_id"),"preview":found["preview"],"label":scene}
                    return options
    except (ImportError, OSError, ValueError, TypeError, KeyError):
        # An unavailable optional preview does not invalidate the text.
        return options
    return options


def attach_sticker(options: list[dict[str, Any]], *, account: str, target: str,
                   messages: list[Mapping[str, Any]], profile: Mapping[str, Any] | None = None,
                   item_version: str = "", now: int | None = None,
                   selector: Callable[..., Mapping[str, Any] | None] | None = None,
                   asset_root: Path | None = None, ledger: Path | None = None) -> list[dict[str, Any]]:
    """Add at most one verified local preview to a fresh options list.

    The same ``item_version`` and last inbound ID produce the same selected
    asset. ``item_version`` is accepted as an identity input by callers even
    though the native selector uses the inbound ID for compatibility.
    """
    result = [dict(option, bubbles=list(option.get("bubbles") or [])) for option in options]
    frequency = str((profile or {}).get("stickerFrequency") or "less")
    if frequency == "off" or not result or not messages:
        return result
    text = " ".join(str(m.get("text") or "") for m in messages[-8:]).strip()
    chosen = _select_native(account, target, messages, text, now=int(now or time.time()), selector=selector, ledger=ledger)
    if not chosen:
        return result
    asset_id = str(chosen.get("asset_id") or chosen.get("id") or "")
    preview = _registered_preview(account, asset_id, root=asset_root)
    if not preview:
        return result
    index = int(chosen.get("option_index") or 0) % len(result)
    result[index]["sticker"] = preview
    result[index]["sticker"]["sendVerified"] = False
    result[index]["sticker"]["selectionVersion"] = item_version
    return result


__all__ = ["attach_sticker"]
