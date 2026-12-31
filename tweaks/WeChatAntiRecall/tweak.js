// 微信防撤回 v1.1.0 — 目标 com.tencent.xin
//
// 核心策略：
//   1. 拦截对方撤回（不调用 orig），无损保留原消息。
//   2. 默认在聊天流中插入一条原生居中灰色系统提示（CMessageWrap type=10000，不发系统通知/不加未读红点）：
//        "<昵称>" 阻止了一条撤回消息
//   3. 可在 jinsb 插件设置中随时开关「聊天中显示防撤回提示」（默认开启）与「自己撤回也保留」（默认关闭）。
//   4. 严格隔离异常与 64 位精度：
//      - 不将 64 位 <newmsgid> 转为 JS Number（避免 53 位截断），统一使用原始字符串去重；
//      - 所有提示构造与入库逻辑独立 try/catch，确保任何异常都不会导致 jinsb 放行 orig 删掉原消息。

const VERSION = "1.1.0";
const UD_TIP_KEY = "wx.antirecall.tipped";
const TIP_CAP = 1500;
const FP_TTL_MS = 10000;

let tipped = new Set();
const fpRecent = new Map();
let capturedMsgMgr = null;
let capturedMsgMgrFrom = "";
let capturedContactMgr = null;
let capturedContactMgrFrom = "";

function safeCall(obj, sel, ...args) {
  if (!obj) return null;
  try { return obj.call(sel, ...args); } catch (e) { return null; }
}

function safeStr(obj, sel, ...args) {
  const v = safeCall(obj, sel, ...args);
  return v !== null && v !== undefined ? String(v) : "";
}

function safeUInt(obj, sel, ...args) {
  const v = safeCall(obj, sel, ...args);
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function responds(obj, sel) {
  if (!obj) return false;
  try { return Boolean(obj.call("respondsToSelector:", sel)); } catch (e) { return false; }
}

function defaults() {
  try {
    const ud = cls("NSUserDefaults");
    return ud ? safeCall(ud, "standardUserDefaults") : null;
  } catch (e) {
    return null;
  }
}

function restoreTipped() {
  try {
    const ud = defaults();
    if (!ud) return;
    const saved = safeCall(ud, "objectForKey:", UD_TIP_KEY);
    if (typeof saved === "string" && saved.length > 0) {
      const arr = JSON.parse(saved);
      if (Array.isArray(arr)) {
        for (const k of arr) tipped.add(String(k));
      }
    } else if (Array.isArray(saved)) {
      for (const k of saved) tipped.add(String(k));
    }
    if (tipped.size > TIP_CAP) {
      tipped = new Set([...tipped].slice(-TIP_CAP));
    }
    log("已恢复", tipped.size, "条已提示去重记录");
  } catch (e) {
    log("restoreTipped failed:", String(e));
  }
}

function storeTipped() {
  try {
    const ud = defaults();
    if (!ud) return;
    if (tipped.size > TIP_CAP) {
      tipped = new Set([...tipped].slice(-TIP_CAP));
    }
    // 序列化为单个 JSON 字符串，避免把上千条元素逐个跨进程导出成 NSArray 造成主线程卡顿
    ud.call("setObject:forKey:", JSON.stringify([...tipped]), UD_TIP_KEY);
  } catch (e) {
    log("storeTipped failed:", String(e));
  }
}

function isRealNSObject(obj) {
  if (!obj) return false;
  return safeCall(obj, "classForCoder") !== null;
}

function getService(className) {
  if (className === "CMessageMgr" && capturedMsgMgr) {
    return { service: capturedMsgMgr, source: "cap:" + capturedMsgMgrFrom };
  }
  if (className === "CContactMgr" && capturedContactMgr) {
    return { service: capturedContactMgr, source: "cap:" + capturedContactMgrFrom };
  }
  const serviceCls = cls(className);
  if (!serviceCls) return { service: null, source: "no-cls" };

  try {
    const ctxCls = cls("MMContext");
    const ctx = ctxCls ? safeCall(ctxCls, "currentContext") : null;
    if (ctx) {
      const svc = safeCall(ctx, "getService:", serviceCls);
      if (svc && isRealNSObject(svc)) return { service: svc, source: "ctx+direct" };
    }
  } catch (e) {}

  try {
    const centerCls = cls("MMServiceCenter");
    const center = (centerCls && responds(centerCls, "defaultCenter")) ? safeCall(centerCls, "defaultCenter") : null;
    if (center) {
      const svc = safeCall(center, "getService:", serviceCls);
      if (svc && isRealNSObject(svc)) return { service: svc, source: "center+direct" };
    }
  } catch (e) {}

  return { service: null, source: "waiting-cap" };
}

function currentUserName() {
  try {
    const ctxCls = cls("MMContext");
    const n = ctxCls ? safeStr(ctxCls, "currentUserName") : "";
    if (n) return n;
  } catch (e) {}
  try {
    const su = cls("SettingUtil");
    const n = su ? safeStr(su, "getCurUsrName") : "";
    if (n) return n;
  } catch (e) {}
  try {
    const cm = getService("CContactMgr").service;
    const selfContact = cm ? safeCall(cm, "getSelfContact") : null;
    const n = safeStr(selfContact, "m_nsUsrName");
    if (n) return n;
  } catch (e) {}
  return "";
}

function pickXml(content, tag) {
  if (!content) return "";
  const m = content.match(new RegExp("<" + tag + ">\\s*(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?\\s*</" + tag + ">"));
  return m ? m[1].trim() : "";
}

function isInternalId(s) {
  if (!s) return true;
  return /^(?:wxid_|gh_|fake_)/i.test(s) || /@(?:chatroom|openim)$/i.test(s);
}

function isGenericRecallSubject(s) {
  return /^(?:对方|對方|你|妳|You|Someone|撤回了一条消息)$/i.test(s);
}

function cleanDisplayName(raw, chat) {
  if (!raw) return "";
  let s = String(raw)
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .replace(/^["'“”「」『』]+|["'“”「」『』]+$/g, "")
    .trim()
    .replace(/</g, "＜")
    .replace(/>/g, "＞");
  if (!s || isInternalId(s)) return "";
  if (chat && s === chat && isInternalId(chat)) return "";
  return s;
}

function extractNameFromReplaceMsg(replaceMsg, chat) {
  if (!replaceMsg) return "";
  const quotedPatterns = [
    /"([^"]+)"/,
    /“([^”]+)”/,
    /「([^」]+)」/,
    /『([^』]+)』/
  ];
  for (const re of quotedPatterns) {
    const m = replaceMsg.match(re);
    if (m && m[1]) {
      const n = cleanDisplayName(m[1], chat);
      if (n && !isGenericRecallSubject(n)) return n;
    }
  }
  const prefix = replaceMsg.match(/^(.+?)\s*(?:撤回了一条消息|撤回了一條訊息|已撤回一条消息|已收回一則訊息|recalled a message)/i);
  if (prefix && prefix[1]) {
    const n = cleanDisplayName(prefix[1], chat);
    if (n && !isGenericRecallSubject(n)) return n;
  }
  return "";
}

function displayNameFromContact(contact, fallbackId) {
  if (!contact) return "";
  const remark = cleanDisplayName(safeStr(contact, "m_nsRemark"), fallbackId);
  if (remark) return remark;
  const nick = cleanDisplayName(safeStr(contact, "m_nsNickName"), fallbackId);
  if (nick) return nick;
  if (responds(contact, "getContactDisplayName")) {
    const disp = cleanDisplayName(safeStr(contact, "getContactDisplayName"), fallbackId);
    if (disp) return disp;
  }
  return "";
}

function lookupSingleChatName(chat) {
  try {
    const cm = getService("CContactMgr").service;
    if (!cm) return "";
    const contact = safeCall(cm, "getContactByName:", chat);
    return displayNameFromContact(contact, chat);
  } catch (e) {
    return "";
  }
}

function lookupGroupMemberName(chat, realSender) {
  try {
    const cm = getService("CContactMgr").service;
    if (!cm) return "";
    if (realSender) {
      const room = safeCall(cm, "getContactByName:", chat);
      if (room && responds(room, "getChatRoomMemberDisplayName:")) {
        const roomName = cleanDisplayName(safeStr(room, "getChatRoomMemberDisplayName:", realSender), realSender);
        if (roomName) return roomName;
      }
      const member = safeCall(cm, "getContactByName:", realSender);
      const memberName = displayNameFromContact(member, realSender);
      if (memberName) return memberName;
    }
    return "";
  } catch (e) {
    return "";
  }
}

function resolveSenderName(ctx) {
  if (ctx.isMine) {
    return { name: "你", source: "self" };
  }
  if (ctx.isGroup) {
    const xmlName = extractNameFromReplaceMsg(ctx.replaceMsg, ctx.chat);
    if (xmlName) return { name: xmlName, source: "xml" };
    const groupName = lookupGroupMemberName(ctx.chat, ctx.realSender);
    if (groupName) return { name: groupName, source: "group" };
    return { name: "", source: "fallback" };
  }
  const contactName = lookupSingleChatName(ctx.chat);
  if (contactName) return { name: contactName, source: "contact" };
  const xmlName = extractNameFromReplaceMsg(ctx.replaceMsg, ctx.chat);
  if (xmlName) return { name: xmlName, source: "xml" };
  return { name: "", source: "fallback" };
}

function extractContext(wrap, explicitChat, origin, forceMine) {
  const me = currentUserName();
  const wrapXml = safeStr(wrap, "m_nsContent");
  const origXml = origin ? safeStr(origin, "m_nsContent") : "";
  const xml = (wrapXml.indexOf("<revokemsg") >= 0 || wrapXml.indexOf("<replacemsg") >= 0)
    ? wrapXml
    : (origXml || wrapXml);

  const xmlSession = pickXml(xml, "session");
  const xmlNewMsgId = pickXml(xml, "newmsgid");
  const xmlMsgId = pickXml(xml, "msgid");
  const xmlFromUsr = pickXml(xml, "fromusr");
  const replaceMsg = pickXml(xml, "replacemsg");

  const wrapFrom = safeStr(wrap, "m_nsFromUsr");
  const wrapTo = safeStr(wrap, "m_nsToUsr");
  const wrapReal = safeStr(wrap, "m_nsRealChatUsr");
  const origFrom = safeStr(origin, "m_nsFromUsr");
  const origTo = safeStr(origin, "m_nsToUsr");
  const origReal = safeStr(origin, "m_nsRealChatUsr");

  let chat = explicitChat ? String(explicitChat) : "";
  if (!chat && xmlSession) chat = xmlSession;
  if (!chat) {
    const candidates = [origFrom, origTo, wrapFrom, wrapTo];
    for (const c of candidates) {
      if (c && c.endsWith("@chatroom")) { chat = c; break; }
    }
    if (!chat) {
      for (const c of candidates) {
        if (c && c !== me) { chat = c; break; }
      }
    }
    if (!chat) chat = origFrom || wrapFrom || origTo || wrapTo || "";
  }

  const isGroup = chat.endsWith("@chatroom");
  const realSender = origReal || xmlFromUsr || wrapReal || (!isGroup ? (origFrom || wrapFrom) : "");

  let isMine = Boolean(forceMine);
  if (!isMine && me) {
    if (origin) {
      const originSender = origReal || origFrom;
      if (originSender === me) isMine = true;
    } else {
      if (xmlFromUsr === me || wrapReal === me) {
        isMine = true;
      } else if (!isGroup && wrapFrom === me) {
        isMine = true;
      }
    }
  }
  if (!isMine && replaceMsg && /^(?:你|妳|You)\s*(?:撤回了一条消息|撤回了一條訊息|已撤回一条消息|已收回一則訊息|recalled a message)/i.test(replaceMsg)) {
    isMine = true;
  }

  const localId = safeUInt(origin, "m_uiMesLocalID") || (forceMine ? safeUInt(wrap, "m_uiMesLocalID") : 0);
  const origTime = safeUInt(origin, "m_uiCreateTime");
  const wrapTime = safeUInt(wrap, "m_uiCreateTime");

  return {
    me,
    chat,
    isGroup,
    realSender,
    isMine,
    xmlNewMsgId,
    xmlMsgId,
    replaceMsg,
    localId,
    origTime,
    wrapTime
  };
}

function buildDedupKeys(ctx) {
  const keys = [];
  if (ctx.xmlNewMsgId) keys.push("svr:" + ctx.chat + ":" + ctx.xmlNewMsgId);
  if (ctx.localId > 0) keys.push("loc:" + ctx.chat + ":" + ctx.localId);
  if (keys.length === 0 && ctx.xmlMsgId) keys.push("mid:" + ctx.chat + ":" + ctx.xmlMsgId);
  if (keys.length > 0) {
    return { persistent: true, keys };
  }
  const fp = "fp:" + ctx.chat + ":" + (ctx.origTime || ctx.wrapTime || 0) + ":" + (ctx.replaceMsg || "").slice(0, 32);
  return { persistent: false, keys: [fp] };
}

function checkAndClaimDedup(dedup) {
  const now = Date.now();
  if (dedup.persistent) {
    for (const k of dedup.keys) {
      if (tipped.has(k)) return true;
    }
    for (const k of dedup.keys) {
      tipped.add(k);
    }
    storeTipped();
    return false;
  }
  // 清理过期短期指纹
  for (const [k, ts] of fpRecent.entries()) {
    if (now - ts > FP_TTL_MS) fpRecent.delete(k);
  }
  const fp = dedup.keys[0];
  const prev = fpRecent.get(fp);
  if (prev !== undefined && now - prev <= FP_TTL_MS) return true;
  fpRecent.set(fp, now);
  return false;
}

function insertBlockedTip(ctx) {
  if (!ctx.chat) {
    return { result: "skip:no-chat", nameSource: "none", mgrSource: "none" };
  }
  let nameSource = "init";
  let mgrSource = "init";
  try {
    const resolved = resolveSenderName(ctx);
    nameSource = resolved.source;
    const tipText = resolved.name ? ('"' + resolved.name + '" 阻止了一条撤回消息') : "已阻止一条撤回消息";

    const mgrRes = getService("CMessageMgr");
    mgrSource = mgrRes.source;
    const msgMgr = mgrRes.service;
    if (!msgMgr) {
      return { result: "err:no-msgmgr", nameSource, mgrSource };
    }

    const wrapCls = cls("CMessageWrap");
    if (!wrapCls) {
      return { result: "err:no-wrap-cls", nameSource, mgrSource };
    }

    const alloced = safeCall(wrapCls, "alloc");
    const tip = alloced ? safeCall(alloced, "initWithMsgType:", 10000) : null;
    if (!tip) {
      return { result: "err:init-tip-failed", nameSource, mgrSource };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const ts = ctx.origTime > 0 ? (ctx.origTime + 1) : (ctx.wrapTime > 0 ? ctx.wrapTime : nowSec);

    tip.call("setM_nsFromUsr:", ctx.chat);
    if (ctx.me) tip.call("setM_nsToUsr:", ctx.me);
    tip.call("setM_uiStatus:", 4);
    tip.call("setM_nsContent:", tipText);
    tip.call("setM_uiCreateTime:", ts);

    if (responds(msgMgr, "AddLocalMsg:MsgWrap:fixTime:NewMsgArriveNotify:")) {
      msgMgr.call("AddLocalMsg:MsgWrap:fixTime:NewMsgArriveNotify:", ctx.chat, tip, false, false);
      return { result: "ok", nameSource, mgrSource };
    }
    if (responds(msgMgr, "AddLocalMsg:MsgWrap:")) {
      msgMgr.call("AddLocalMsg:MsgWrap:", ctx.chat, tip);
      return { result: "fallback-ok", nameSource, mgrSource };
    }
    return { result: "err:no-addlocalmsg", nameSource, mgrSource };
  } catch (e) {
    return { result: "err:" + String(e), nameSource, mgrSource };
  }
}

// 核心处理：返回 true 表示吞掉撤回（不调 orig），返回 false 表示透传（显式调 orig）
function processRevoke(where, wrap, explicitChat, origin, forceMine) {
  let ctx;
  try {
    ctx = extractContext(wrap, explicitChat, origin, forceMine);
  } catch (e) {
    log("[防撤回] " + where + " extract-err=" + String(e) + " -> 吞掉(保原消息)");
    return true;
  }

  const keepOwn = pref("keepOwn") === true;
  const showTip = pref("showBlockedTip") !== false;
  const swallow = keepOwn || !ctx.isMine;

  if (!swallow) {
    log("[防撤回] " + where + " chat=" + (ctx.chat || "?") + " mine=1 keepOwn=0 -> 透传(照常撤回)");
    return false;
  }

  // 到这里已确定吞掉撤回、原消息保留；以下提示逻辑全程异常隔离，绝不逃逸
  try {
    const dedup = buildDedupKeys(ctx);
    const keyLabel = dedup.keys.join(",");
    if (!showTip) {
      log("[防撤回] " + where + " chat=" + (ctx.chat || "?") + " keys=" + keyLabel +
          " mine=" + (ctx.isMine ? 1 : 0) + " tipSwitch=0 -> 吞掉(静默保留)");
      return true;
    }
    if (checkAndClaimDedup(dedup)) {
      log("[防撤回] " + where + " chat=" + (ctx.chat || "?") + " keys=" + keyLabel +
          " dedup=skip -> 吞掉(原消息保留)");
      return true;
    }
    const tipRes = insertBlockedTip(ctx);
    log("[防撤回] " + where + " chat=" + (ctx.chat || "?") + " keys=" + keyLabel +
        " mine=" + (ctx.isMine ? 1 : 0) + " name=" + tipRes.nameSource +
        " mgr=" + tipRes.mgrSource + " tip=" + tipRes.result + " -> 吞掉(原消息保留)");
  } catch (e) {
    log("[防撤回][tip-fail] " + where + " err=" + String(e) + " -> 吞掉(原消息保留)");
  }
  return true;
}

const hookedNames = [];
function tryHook(className, sel, fn, optional) {
  try {
    if (optional && !cls(className)) return;
    if (hook(className, sel, fn)) {
      hookedNames.push(className + "." + sel);
    } else if (!optional) {
      log("hook 不存在:", className, sel);
    }
  } catch (e) {
    if (!optional) log("hook failed:", className, sel, String(e));
  }
}

// 1. 收到撤回指令统一入口
tryHook("MessageRevokeMgr", "onRevokeMsg:", (self, orig, wrap) => {
  if (processRevoke("MessageRevokeMgr.onRevokeMsg", wrap, "", null, false)) return true;
  orig(wrap);
}, false);

// 2. 批量撤回 / CMessageMgr 兜底入口（不同版本按需挂载）
tryHook("MessageBatchRevokeMgr", "onRevokeMsg:", (self, orig, wrap) => {
  if (processRevoke("MessageBatchRevokeMgr.onRevokeMsg", wrap, "", null, false)) return true;
  orig(wrap);
}, true);

tryHook("CMessageMgr", "onRevokeMsg:", (self, orig, wrap) => {
  if (processRevoke("CMessageMgr.onRevokeMsg", wrap, "", null, false)) return true;
  orig(wrap);
}, true);

// 3. 灰气泡层兜底：originMsgWrap 为原消息，时间和本地 ID 最准
for (const sel of [
  "addRevokeWrap:toChat:originMsgWrap:",
  "addRevokeWrapLegacy:toChat:originMsgWrap:",
  "addRevokeWrapNewFormat:toChat:originMsgWrap:"
]) {
  const shortName = sel.substring(0, sel.indexOf(":"));
  tryHook("MessageRevokeMgr", sel, (self, orig, rw, chat, origin) => {
    if (processRevoke(shortName, rw, chat ? String(chat) : "", origin, false)) return true;
    orig(rw, chat, origin);
  }, false);
}

// 4. 本机主动撤回入口：默认直接透传，仅在开启 keepOwn 时拦截
tryHook("MessageRevokeMgr", "RevokeMsg:MsgWrap:Counter:revokeTicket:viewController:", (self, orig, chat, wrap, c, t, vc) => {
  if (pref("keepOwn") !== true) return orig(chat, wrap, c, t, vc);
  processRevoke("RevokeMsg5", wrap, chat ? String(chat) : "", wrap, true);
  return true;
}, false);

tryHook("MessageRevokeMgr", "RevokeMsg:MsgWrap:Counter:", (self, orig, chat, wrap, c) => {
  if (pref("keepOwn") !== true) return orig(chat, wrap, c);
  processRevoke("RevokeMsg3", wrap, chat ? String(chat) : "", wrap, true);
  return true;
}, true);

// 5. 捕获真实 CMessageMgr / CContactMgr 实例（绕过 MMServiceWrapper NSProxy）
//    - void 方法必须显式调 orig()（不传参即原样保留寄存器参数）；
//    - 非 void 方法直接 return undefined，jinsb 会原样调用 orig 并保留返回值（无 64 位精度/指针副作用）。
for (const sel of ["AsyncOnAddMsg:MsgWrap:", "AsyncOnAddMsgForSession:MsgWrap:NewMsgArriveNotify:"]) {
  const shortName = sel.substring(0, sel.indexOf(":"));
  tryHook("CMessageMgr", sel, (self, orig) => {
    if (!capturedMsgMgr && self) {
      capturedMsgMgr = self;
      capturedMsgMgrFrom = shortName;
      log("[防撤回] 已捕获真实 CMessageMgr (" + shortName + ")");
    }
    orig();
  }, true);
}

for (const sel of ["GetLastMsg:", "GetMsg:LocalID:"]) {
  const shortName = sel.substring(0, sel.indexOf(":"));
  tryHook("CMessageMgr", sel, (self) => {
    if (!capturedMsgMgr && self) {
      capturedMsgMgr = self;
      capturedMsgMgrFrom = shortName;
      log("[防撤回] 已捕获真实 CMessageMgr (" + shortName + ")");
    }
    // 非 void 方法返回 undefined，jinsb 自动以原始参数透传并原样返回结果
  }, true);
}

tryHook("CContactMgr", "getSelfContact", (self) => {
  if (!capturedContactMgr && self) {
    capturedContactMgr = self;
    capturedContactMgrFrom = "getSelfContact";
    log("[防撤回] 已捕获真实 CContactMgr (getSelfContact)");
  }
}, true);

restoreTipped();
onSwitch(on => log("switch:", on ? "on" : "off"));
onPrefs(() => log("prefs: showBlockedTip =", pref("showBlockedTip") !== false, "keepOwn =", pref("keepOwn") === true));

const readyClasses = ["MMContext", "MMServiceCenter", "CMessageMgr", "CContactMgr", "CMessageWrap"]
  .map(name => name + "=" + (cls(name) ? "1" : "0"))
  .join(" ");
log("微信防撤回 v" + VERSION + ":", hookedNames.length, "个 hook 就绪 [" + hookedNames.join(", ") + "] |",
    readyClasses, "| showBlockedTip=" + (pref("showBlockedTip") !== false) + " keepOwn=" + (pref("keepOwn") === true));
