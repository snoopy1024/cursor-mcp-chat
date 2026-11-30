#!/usr/bin/env python3
"""
max_guard.py - Cursor hook for beforeSubmitPrompt and beforeMCPExecution.

Blocks Cursor-billed:
  - MAX Mode                      (legacy request-based plan -> MAX is billed per token at API price +20%)
  - Effort / Reasoning = Max
  - Fast mode

MAX is decided the way Cursor itself decides it (model-selection/helpers/mode.js, core/solve.js):
    maxMode = the conversation's toggle
              OR the model has no non-MAX variant (MAX-only model)
              OR the selected variant is flagged isMaxMode (e.g. 1M context)
Cursor does NOT pass maxMode to hooks (and MCP hooks get no model_params at all), so we read it,
read-only, from Cursor's own state.vscdb:
    1. cursorDiskKV  composerData:<conversation_id> -> modelConfig {modelName, maxMode, selectedModels}
    2. ItemTable     applicationUser -> availableDefaultModels2 (variants/isMaxMode), useOpenAIKey, openAIBaseUrl
    3. global aiSettings.modelConfig.composer when the conversation is not stored yet
Payload fields (model / model_id / model_params) are merged in: they are the freshest at submit time.

Exempt (allowed): OpenAI-family models while "OpenAI API Key" + base URL override is on (they go to our
own sub2api, no Cursor charge), Auto, and Claude Sonnet 5.5 (explicit local policy exemption).

Fail-open: any unexpected error lets the action through and is logged.
Log: <data dir>/max-guard.log (model + decision only, never prompt text or tool input).
     <data dir> follows the app's own rule (src/utils/data-dir.ts): $MCP_FEEDBACK_DATA_DIR, else ~/.cursor-mcp-chat
     for an npm install, else <package root>/data for a source checkout. Never written next to the script.
Test hooks: env MAX_GUARD_DB (state db path), MAX_GUARD_LOG (log path).
"""
import json
import os
import re
import sqlite3
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))


def data_dir():
    """Same rule as src/utils/data-dir.ts: env override > ~/.cursor-mcp-chat (npm install) > <package root>/data (source)."""
    env = os.environ.get("MCP_FEEDBACK_DATA_DIR")
    if env:
        return env
    root = os.path.dirname(os.path.dirname(HERE))          # hooks/max-guard/ -> package root
    if "node_modules" in root.replace("\\", "/").split("/"):
        return os.path.join(os.path.expanduser("~"), ".cursor-mcp-chat")
    return os.path.join(root, "data")


LOG = os.environ.get("MAX_GUARD_LOG") or os.path.join(data_dir(), "max-guard.log")
if sys.platform == "darwin":
    _USER_DATA = os.path.join(os.path.expanduser("~"), "Library", "Application Support")
elif sys.platform.startswith("win"):
    _USER_DATA = os.environ.get("APPDATA", "")
else:
    _USER_DATA = os.environ.get("XDG_CONFIG_HOME") or os.path.join(os.path.expanduser("~"), ".config")
DB = os.environ.get("MAX_GUARD_DB") or os.path.join(
    _USER_DATA, "Cursor", "User", "globalStorage", "state.vscdb")
APP_KEY = "src.vs.platform.reactivestorage.browser.reactiveStorageServiceImpl.persistentStorage.applicationUser"
BIG_CONTEXT = 400_000          # 1m / 500k context = MAX tier; 200k-300k = normal
OPENAI_FAMILY = re.compile(r"^(gpt|o\d|chatgpt|codex)", re.I)


def log(line):
    try:
        os.makedirs(os.path.dirname(LOG), exist_ok=True)
        if os.path.exists(LOG) and os.path.getsize(LOG) > 1_000_000:
            os.replace(LOG, LOG + ".1")
        with open(LOG, "a", encoding="utf-8") as f:
            f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + line + "\n")
    except Exception:
        pass


def emit(event, allow, user_msg="", agent_msg=""):
    if event == "beforeMCPExecution":
        out = {"permission": "allow"} if allow else {
            "permission": "deny", "user_message": user_msg, "agent_message": agent_msg or user_msg}
    else:
        out = {"continue": True} if allow else {"continue": False, "user_message": user_msg}
    sys.stdout.write(json.dumps(out, ensure_ascii=True))   # pure ASCII: immune to console code pages
    sys.stdout.flush()


def as_text(v):
    if isinstance(v, (bytes, bytearray)):
        return bytes(v).decode("utf-8", "replace")
    return v


def load_state(conv_id):
    """-> (conversation modelConfig | None, applicationUser dict | None). Read-only."""
    if not os.path.exists(DB):
        return None, None
    con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=2)
    try:
        conv = None
        if conv_id:
            r = con.execute("SELECT json_extract(CAST(value AS TEXT), '$.modelConfig') FROM cursorDiskKV WHERE key = ?",
                            ("composerData:" + conv_id,)).fetchone()
            if r and r[0]:
                conv = json.loads(r[0])
        r = con.execute("SELECT value FROM ItemTable WHERE key = ?", (APP_KEY,)).fetchone()
        app = json.loads(as_text(r[0])) if r and r[0] else None
        return conv, app
    finally:
        con.close()


def norm_params(lst):
    out = []
    for p in lst or []:
        if isinstance(p, dict) and p.get("id") is not None:
            out.append({"id": str(p.get("id")), "value": str(p.get("value"))})
    return out


def first_selection(cfg):
    """(model, params) from a modelConfig dict {modelName, selectedModels:[{modelId, parameters}]}"""
    if not isinstance(cfg, dict):
        return None, []
    sel = cfg.get("selectedModels") or []
    if sel and isinstance(sel[0], dict) and sel[0].get("modelId"):
        return sel[0].get("modelId"), norm_params(sel[0].get("parameters"))
    return cfg.get("modelName"), []


def find_model(app, name):
    """Match a model id or legacy slug against Cursor's cached model table -> (model, variant|None)."""
    s = (name or "").lower()
    if not s or not app:
        return None, None
    models = app.get("availableDefaultModels2") or []
    for m in models:
        if s in ((m.get("name") or "").lower(), (m.get("serverModelName") or "").lower()):
            return m, None
    for m in models:
        if s in [str(x).lower() for x in (m.get("legacySlugs") or [])]:
            return m, None
        for v in m.get("variants") or []:
            if (v.get("legacySlug") or "").lower() == s:
                return m, v
    return None, None


def non_max_ok(m):
    """Cursor helpers/mode.js: can this model run without MAX?"""
    vs = m.get("variants") or []
    return m.get("supportsNonMaxMode") is not False and (not vs or any(v.get("isMaxMode") is not True for v in vs))


def match_variant(m, params):
    if not params:
        return None
    want = {p["id"]: p["value"] for p in params}
    for v in m.get("variants") or []:
        have = {str(x.get("id")): str(x.get("value")) for x in v.get("parameterValues") or []}
        if have and all(want[k] == val for k, val in have.items() if k in want) and \
                all(k in have for k in want if k in ("context", "effort", "reasoning", "fast")):
            return v
    return None


def ctx_tokens(v):
    mm = re.fullmatch(r"\s*(\d+(?:\.\d+)?)\s*([km]?)\s*", str(v).lower())
    if not mm:
        return None
    return int(float(mm.group(1)) * {"m": 1_000_000, "k": 1_000, "": 1}[mm.group(2)])


def decide(payload, conv, app):
    """-> dict(allow, line, who, max_reasons, effort_label|None, fast)"""
    g_cfg = ((app or {}).get("aiSettings") or {}).get("modelConfig", {}).get("composer") if app else None
    conv_model, conv_params = first_selection(conv)
    g_model, g_params = first_selection(g_cfg)
    p_id = payload.get("model_id")
    p_slug = payload.get("model") if payload.get("model") not in (None, "", "unknown") else None
    p_params = norm_params(payload.get("model_params"))

    # model: payload model_id > conversation > payload slug > global picker
    if p_id:
        model, src = p_id, "payload"
    elif conv_model:
        model, src = conv_model, "conv"
    elif p_slug:
        model, src = p_slug, "payload-slug"
    elif g_model:
        model, src = g_model, "global"
    else:
        model, src = "unknown", "none"
    # params: payload (freshest) > the config the model came from
    params = p_params or (conv_params if src == "conv" else g_params if src == "global" else [])
    # MAX toggle: this conversation's; a conversation not stored yet uses the global picker state
    toggle = conv.get("maxMode") if isinstance(conv, dict) else (g_cfg or {}).get("maxMode") if g_cfg else None

    m, v_slug = find_model(app, model)
    if m is None and p_slug:
        m, v_slug = find_model(app, p_slug)
    base = (m.get("name") if m else model) or model
    if app:
        own_api = bool(OPENAI_FAMILY.match(base) and app.get("useOpenAIKey") and app.get("openAIBaseUrl"))
    else:
        own_api = bool(OPENAI_FAMILY.match(base))       # state unreadable: assume GPT still goes to our API
    is_auto = base.lower() in ("default", "auto") or base.lower().startswith("auto")

    # ---- rule: driven live by Cursor's own model list (the "MAX Only" badge) ----
    # Block ONLY models the list marks MAX-only (no non-MAX variant). Everything else is not restricted.
    reasons = []
    if toggle is True:
        reasons.append("MAX Mode 开关已打开")
    if m and not non_max_ok(m):
        reasons.append("这个模型在你的套餐里只能以 MAX 运行（模型列表标记 MAX Only）")

    detail = "src=%s model=%s params=[%s] maxMode=%s" % (
        src, model, ",".join("%s=%s" % (p["id"], p["value"]) for p in params), toggle)
    res = {"who": base, "max_reasons": reasons, "effort_label": None, "fast": False}
    if own_api:
        res.update(allow=True, line="ALLOW own-api %s%s" % (detail, " (MAX-only ignored: our sub2api)" if reasons else ""))
    elif is_auto:
        res.update(allow=True, line="ALLOW auto %s" % detail)
    elif reasons:
        res.update(allow=False, line="BLOCK %s reason=MAX | %s" % (detail, "; ".join(reasons)))
    elif m is None:
        res.update(allow=True, line="ALLOW not-in-list %s" % detail)
    else:
        res.update(allow=True, line="ALLOW not-max-only %s" % detail)
    return res


def build_messages(event, r):
    what, fix = [], []
    if r["max_reasons"]:
        what.append("MAX 模式（" + "；".join(r["max_reasons"]) + "）")
        fix.append("关掉 MAX Mode，换成非 MAX 模型（例如 Auto、Claude Opus 4.6、Sonnet 4.6）或走自家 API 的 GPT")
    if r["effort_label"]:
        what.append(r["effort_label"] + " = Max")
        fix.append("把 %s 调回 High 或 Medium" % r["effort_label"])
    if r["fast"]:
        what.append("Fast 模式")
        fix.append("关掉 Fast")
    what_s, fix_s = "、".join(what), "；".join(fix)
    if event == "beforeMCPExecution":
        user = "⛔ 已拦截 MCP 调用：当前对话 %s 开着 %s，会按 token 计费。请点输入框下方的模型名：%s，然后再继续。" % (r["who"], what_s, fix_s)
        agent = ("BLOCKED BY LOCAL COST POLICY: this conversation runs %s in Cursor MAX / high-cost mode. "
                 "Do not retry this or any other tool. End your turn now and tell the user to turn off MAX Mode "
                 "(or switch to a non-MAX model) before continuing." % r["who"])
        return user, agent
    user = "⛔ 已拦截，这条消息没有发出去：当前模型 %s 开着 %s，会按 token 计费。请点输入框下方的模型名：%s，然后重新发送。" % (r["who"], what_s, fix_s)
    return user, ""


def main():
    # hooks.json passes the event name as argv[1], so the reply schema is right even if stdin is unreadable
    # (beforeMCPExecution is a permission hook: a reply in the wrong schema would BLOCK the tool call).
    event = sys.argv[1] if len(sys.argv) > 1 else "beforeSubmitPrompt"
    try:
        raw = sys.stdin.buffer.read().decode("utf-8", "replace").lstrip("\ufeff")
        payload = json.loads(raw) if raw.strip() else {}
        event = payload.get("hook_event_name") or event
        conv_id = payload.get("conversation_id") or payload.get("session_id")
        try:
            conv, app = load_state(conv_id)
        except Exception as e:                      # state unreadable -> decide from payload only
            conv, app = None, None
            log("WARN state unreadable (%s): %s" % (type(e).__name__, str(e)[:120]))
        r = decide(payload, conv, app)
        tag = "mcp:%s" % payload.get("tool_name") if event == "beforeMCPExecution" else "prompt"
        log("%s %s conv=%s" % (r["line"], tag, (conv_id or "-")[:8]))
        if r["allow"]:
            emit(event, True)
        else:
            user, agent = build_messages(event, r)
            emit(event, False, user, agent)
    except Exception as e:
        log("ERROR fail-open (%s): %s" % (type(e).__name__, str(e)[:160]))
        emit(event, True)


if __name__ == "__main__":
    main()
