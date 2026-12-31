// 微信防撤回 v1.0 — 目标 com.tencent.xin
//
// MessageRevokeMgr 是微信处理“消息撤回”的地方（selector 取自 WeChatTweak.dylib 实际引用）：
//   RevokeMsg:MsgWrap:Counter:                                 服务器命令入口（对方撤回）
//   RevokeMsg:MsgWrap:Counter:revokeTicket:viewController:
//   OnRevokeMsg:MsgWrap:ResultCode:ResultMsg:EducationMsg:     推送入口
//   onRevokeMsg:                                               统一入口
//   addRevokeWrap:toChat:originMsgWrap:                        插入“撤回了一条消息”灰气泡
//   addRevokeWrapLegacy:toChat:originMsgWrap:
//   addRevokeWrapNewFormat:toChat:originMsgWrap:
//
// 不是自己发的撤回 → 吞掉调用：原消息不动、无灰气泡、无“撤回了一条消息”提示。
// 自己发的 → 照常显示撤回，除非打开“自己撤回也保留”。
// 吞掉 = JS 返回真值且不调 orig；透传 = 显式 orig(...)。

const UD_KEY = "wx.antirecall.revoked";
const CAP = 4000;
let revoked = new Set();

function defaults() {
  try { const ud = cls("NSUserDefaults"); return ud ? ud.standardUserDefaults() : null; } catch (e) { return null; }
}
function restore() {
  try {
    const ud = defaults(); if (!ud) return;
    const saved = ud.objectForKey_(UD_KEY);
    if (saved) for (const k of saved) revoked.add(String(k));
    log("已恢复", revoked.size, "条撤回记录");
  } catch (e) { log("restore failed:", String(e)); }
}
function store() {
  try {
    const ud = defaults(); if (!ud) return;
    ud.setObject_forKey_([...revoked], UD_KEY);
  } catch (e) { log("store failed:", String(e)); }
}

function currentUserName() {
  try { const n = cls("MMContext").currentUserName(); return n ? String(n) : ""; } catch (e) { return ""; }
}
function senderOf(w) { try { return w ? String(w.m_nsFromUsr() || "") : ""; } catch (e) { return ""; } }
function contentOf(w) { try { return w ? String(w.m_nsContent() || "") : ""; } catch (e) { return ""; } }

function pick(content, tag) {
  const m = content.match(new RegExp("<" + tag + ">\\s*(?:<!\\[CDATA\\[)?(.*?)(?:\\]\\]>)?\\s*</" + tag + ">"));
  return m ? m[1] : "";
}

// 核心决策：这条撤回吞不吞。target 优先用原消息 wrap（发件人最准）。
function decide(where, wrap, origin) {
  const target = origin || wrap;
  const content = contentOf(target);
  const svrId = pick(content, "newmsgid");
  const localId = pick(content, "msgid");
  const from = senderOf(target);
  const me = currentUserName();
  const keepOwn = pref("keepOwn") === true;
  const mine = from !== "" && from === me;
  const swallow = from === "" || keepOwn || !mine;  // 读不发件人时倾向吞（防撤回优先）
  const id = svrId ? "s:" + svrId : (localId ? "l:" + localId : "");
  if (id) {
    revoked.add(id);
    if (revoked.size > CAP) revoked = new Set([...revoked].slice(-CAP));
    store();
  }
  log("[防撤回] " + where + " svr=" + (svrId || "?") + " local=" + (localId || "?") +
      " from=" + (from || "?") + " me=" + (me || "?") + " -> " + (swallow ? "吞掉(原消息保留)" : "透传(照常撤回)"));
  return swallow;
}

const MGR = "MessageRevokeMgr";
let hooks = 0;
function tryHook(sel, fn) {
  try { if (hook(MGR, sel, fn)) hooks++; else log("hook 不存在:", sel); }
  catch (e) { log("hook failed", sel, String(e)); }
}

// 入口层：wrap 即被撤回的消息
tryHook("onRevokeMsg:", (self, orig, wrap) => {
  if (decide("onRevokeMsg:", wrap, null)) return true;
});
tryHook("OnRevokeMsg:MsgWrap:ResultCode:ResultMsg:EducationMsg:", (self, orig, a, wrap, rc, rm, edu) => {
  if (decide("OnRevokeMsg", wrap, null)) return true;
  orig(a, wrap, rc, rm, edu);
});
tryHook("RevokeMsg:MsgWrap:Counter:", (self, orig, a, wrap, c) => {
  if (decide("RevokeMsg", wrap, null)) return true;
  orig(a, wrap, c);
});
tryHook("RevokeMsg:MsgWrap:Counter:revokeTicket:viewController:", (self, orig, a, wrap, c, t, vc) => {
  if (decide("RevokeMsg2", wrap, null)) return true;
  orig(a, wrap, c, t, vc);
});

// 灰气泡层：originMsgWrap 是原消息，判断发件人最准
for (const sel of ["addRevokeWrap:toChat:originMsgWrap:", "addRevokeWrapLegacy:toChat:originMsgWrap:", "addRevokeWrapNewFormat:toChat:originMsgWrap:"]) {
  tryHook(sel, (self, orig, rw, chat, origin) => {
    if (decide(sel.substring(0, sel.indexOf(":")), rw, origin)) return true;
    orig(rw, chat, origin);
  });
}

restore();
onSwitch(on => log("switch:", on ? "on" : "off"));
onPrefs(() => log("prefs: keepOwn =", pref("keepOwn")));
log("微信防撤回 v1.0:", hooks, "个 hook 就绪");
