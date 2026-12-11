(function () {
  "use strict";

  var tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  var API_BASE = window.RADAR_API_BASE || "";
  var devAuth = null;
  var state = {
    me: null,
    nav: null,
    tab: "waiting",
    threads: [],
    activeUser: null,
    thread: null,
    apps: [],
    templates: [],
    commandInfo: null,
    seenIds: null,
    appOpen: {},
    pointerDown: false,
    pointerTimer: null,
    blocked: [],
    sending: false,
    lastIds: {}
  };
  var root = document.getElementById("app");
  var pollTimer = null;

  // ---------- utils ----------
  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function initials(name) {
    var p = String(name || "?").trim().replace(/^@/, "").split(/[\s_.-]+/);
    return ((p[0] || "?")[0] + (p[1] ? p[1][0] : "")).toUpperCase();
  }
  function rate(v) {
    if (v == null) return "—";
    var whole = Math.floor(v / 100), frac = v % 100;
    return frac ? whole + "," + String(frac).padStart(2, "0").replace(/0$/, "") + "%" : whole + "%";
  }
  function parseRate(text) {
    var clean = String(text || "").replace("%", "").replace(",", ".").trim();
    if (!/^[0-9]{1,3}(\.[0-9]{1,2})?$/.test(clean)) return null;
    var value = Math.round(parseFloat(clean) * 100);
    return value >= 0 && value <= 10000 ? value : null;
  }
  function clock(ts) {
    if (!ts) return "";
    var d = new Date(ts * 1000);
    return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  }
  function markSeen(messages) {
    if (!state.seenIds) state.seenIds = {};
    messages.forEach(function (m) { state.seenIds[m.id] = 1; });
  }

  async function loadMedia() {
    var nodes = document.querySelectorAll("[data-src]");
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (node.dataset.loaded) continue;
      node.dataset.loaded = "1";
      try {
        var res = await fetch(node.getAttribute("data-src"), { headers: headers() });
        if (!res.ok) continue;
        var blob = await res.blob();
        var url = URL.createObjectURL(blob);
        if (node.tagName === "IMG" || node.tagName === "VIDEO") node.src = url;
        else { node.href = url; node.target = "_blank"; }
      } catch (error) {}
    }
  }

  function msgsBox() {
    return document.getElementById("msgs");
  }
  function nearBottom() {
    var box = msgsBox();
    if (!box) return true;
    return box.scrollHeight - box.scrollTop - box.clientHeight < 160;
  }
  function toBottom() {
    var box = msgsBox();
    if (box) box.scrollTop = box.scrollHeight;
  }

  function statusChip(status, rateValue) {
    if (!status) return "";
    var map = { pending: "на рассмотрении", approved: "одобрена", rejected: "отклонена" };
    var label = map[status] || status;
    if (rateValue != null) label += " · " + rate(rateValue);
    return '<span class="chip ' + status + '">' + esc(label) + "</span>";
  }

  function themeIcon() {
    var light = document.documentElement.getAttribute("data-theme") === "light";
    if (light) {
      return '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"' +
        ' stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M20.5 14.3A8.5 8.5 0 1 1 9.7 3.5a6.8 6.8 0 0 0 10.8 10.8z"/></svg>';
    }
    return '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"' +
      ' stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
      '<circle cx="12" cy="12" r="4.1"/>' +
      '<path d="M12 2.4v2.3M12 19.3v2.3M4.3 4.3l1.6 1.6M18.1 18.1l1.6 1.6M2.4 12h2.3M19.3 12h2.3' +
      'M4.3 19.7l1.6-1.6M18.1 5.9l1.6-1.6"/></svg>';
  }
  function apiUrl(path) {
    return path.indexOf("http") === 0 ? path : API_BASE + path;
  }

  function headers() {
    var h = { "Accept": "application/json", "ngrok-skip-browser-warning": "1" };
    if (tg && tg.initData) h["X-Telegram-Init-Data"] = tg.initData;
    if (devAuth) h["X-Dev-Auth"] = devAuth;
    return h;
  }
  async function apiGet(path) {
    var res = await fetch(apiUrl(path), { headers: headers(), cache: "no-store" });
    if (!res.ok) throw httpError(res.status, path);
    return res.json();
  }
  async function apiSend(method, path, body) {
    var h = headers();
    var init = { method: method, headers: h };
    if (body !== undefined) { h["Content-Type"] = "application/json"; init.body = JSON.stringify(body); }
    var res = await fetch(apiUrl(path), init);
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) {
      var err = httpError(res.status, path);
      err.data = data;
      throw err;
    }
    return data;
  }
  function httpError(status, path) {
    var err = new Error(status + " " + path);
    err.status = status;
    return err;
  }
  function sheet(html, options) {
    options = options || {};
    closeSheets();
    var wrap = document.createElement("div");
    wrap.className = "sheet-backdrop";
    wrap.innerHTML = '<div class="sheet">' + html + "</div>";
    document.body.appendChild(wrap);
    wrap.addEventListener("click", function (event) {
      if (event.target === wrap && options.dismissible !== false) wrap.remove();
    });
    return wrap;
  }
  function closeSheets() {
    var nodes = document.querySelectorAll(".sheet-backdrop");
    for (var i = 0; i < nodes.length; i++) nodes[i].remove();
  }
  function toast(text) {
    if (tg && tg.showAlert) { tg.showAlert(text); return; }
    var el = document.createElement("div");
    el.textContent = text;
    el.style.cssText = "position:fixed;left:50%;bottom:100px;transform:translateX(-50%);background:#111f33;color:#fff;padding:10px 16px;border-radius:14px;z-index:99;font-size:13px;max-width:80%;text-align:center";
    document.body.appendChild(el);
    setTimeout(function () { el.remove(); }, 2200);
  }
  function theme() {
    var value = localStorage.getItem("theme") || "dark";
    document.documentElement.setAttribute("data-theme", value);
    return value;
  }
  function toggleTheme() {
    var next = (localStorage.getItem("theme") || "dark") === "dark" ? "light" : "dark";
    localStorage.setItem("theme", next);
    document.documentElement.setAttribute("data-theme", next);
  }

  // ---------- shell ----------
  function dockHtml(items) {
    return '<nav class="dock">' + items.map(function (item) {
      var active = state.nav === item.id ? " active" : "";
      var badgeClass = item.alert ? "badge alert" : "badge";
      return '<button class="' + active + '" data-nav="' + item.id + '">' +
        '<span class="ico">' + item.icon + "</span>" + esc(item.label) +
        (item.badge ? '<span class="' + badgeClass + '">' + item.badge + "</span>" : "") +
        "</button>";
    }).join("") + "</nav>";
  }

  function renderCurator() {
    var counts = state.counts || {};
    var waiting = (state.byTab && state.byTab.waiting ? state.byTab.waiting.length : 0);
    var unread = (state.me && state.me.unread) || 0;
    var items = [
      { id: "chats", icon: "💬", label: "Диалоги", badge: unread || "", alert: true },
      { id: "more", icon: "⚙️", label: "Ещё" }
    ];
    root.innerHTML =
      '<div class="screen' + (state.animate ? " anim-in" : "") + '">' +
        '<div id="header"></div>' +
        '<div class="content" id="content"></div>' +
        dockHtml(items) +
      "</div>";
    state.animate = false;
    renderHeader();
    renderCuratorContent();
  }

  function renderHeader() {
    var box = document.getElementById("header");
    if (!box) return;
    if (state.nav === "chats") {
      box.innerHTML =
        '<div class="hdr"><div><h1>Партнёры</h1>' +
        '<div class="sub">' + waitingLabel() + "</div></div>" +
        '<div class="grow"></div>' +
        '<button class="icon-btn" id="themeBtn">' + themeIcon() + "</button></div>";
    } else {
      box.innerHTML = '<div class="hdr"><div><h1>Ещё</h1><div class="sub">шаблоны, рассылка, бэкап</div></div>' +
        '<div class="grow"></div><button class="icon-btn" id="themeBtn">' + themeIcon() + "</button></div>";
    }
    var themeBtn = document.getElementById("themeBtn");
    if (themeBtn) themeBtn.addEventListener("click", toggleTheme);
  }

  function waitingLabel() {
    var waiting = state.byTab && state.byTab.waiting ? state.byTab.waiting.length : 0;
    var counts = state.counts || {};
    var total = (counts.waiting || 0) + (counts.answered || 0) + (counts.archive || 0);
    if (!total) return "пока никого";
    if (!waiting) return "всё прочитано";
    return waiting + " " + (waiting === 1 ? "ждёт ответа" : "ждут ответа");
  }

  function renderCuratorContent() {
    var box = document.getElementById("content");
    if (!box) return;
    if (state.nav === "chats") {
      box.innerHTML = chatsHtml();
      wireChats();
    }
    if (state.nav === "more") box.innerHTML = moreHtml();
  }

  function chatsHtml() {
    var count = function (tab) { return (state.counts && state.counts[tab]) || 0; };
    var query = (state.search || "").trim().toLowerCase();
    var filtered = (state.threads || []).filter(function (t) {
      if (state.onlyUnread && !t.unread) return false;
      if (!query) return true;
      var hay = ((t.username || "") + " " + t.user_id + " " + (t.last_text || "")).toLowerCase();
      return hay.indexOf(query) !== -1;
    });
    var html =
      '<div class="seg">' +
        segBtn("waiting", "Ждут", count("waiting")) +
        segBtn("answered", "Ответил", count("answered")) +
        segBtn("archive", "Архив", count("archive")) +
      "</div>" +
      '<div class="search-row">' +
        '<input id="q" class="search-input" placeholder="Поиск: ник, ID или сообщение" value="' + esc(state.search || "") + '">' +
        '<button class="chip-toggle' + (state.onlyUnread ? " on" : "") + '" data-toggle-unread>Непрочитанные</button>' +
      "</div>";
    if (!state.threads.length) {
      return html + '<div class="empty">Здесь пусто. Новые вопросы появятся сами.</div>';
    }
    if (!filtered.length) {
      return html + '<div class="empty">Ничего не найдено.</div>';
    }
    html += '<div class="list-card">' + filtered.map(function (t, index) {
      var name = t.username ? "@" + t.username : "ID " + t.user_id;
      return '<div class="thread' + (t.blocked ? " blocked" : "") + '" style="--i:' + index + '" data-open="' + t.user_id + '">' +
        '<div class="ava' + (t.username ? "" : " ghost") + '">' + esc(initials(t.username || "ID")) + "</div>" +
        '<div class="t-body"><div class="t-top"><span class="t-name">' + esc(name) + "</span>" +
          (t.blocked
            ? '<span class="chip rejected">блок</span>'
            : statusChip(
                t.application_status,
                t.application_status === "pending" ? t.application_rate : t.application_agreed_rate
              )) + "</div>" +
          '<div class="t-prev">' + (t.last_outgoing ? "Вы: " : "") + esc(t.last_text) + "</div></div>" +
        '<div class="t-meta">' + (t.last_at ? '<span class="tiny muted">' + clock(t.last_at) + "</span>" : "") +
          (t.unread ? '<span class="badge">' + t.unread + "</span>" : "") + "</div>" +
        "</div>";
    }).join("") + "</div>";
    return html;
  }

  function wireChats() {
    var input = document.getElementById("q");
    if (input) {
      input.addEventListener("input", function () {
        state.search = input.value;
        var box = document.getElementById("content");
        if (!box) return;
        box.innerHTML = chatsHtml();
        wireChats();
        var again = document.getElementById("q");
        if (again) {
          again.focus();
          again.setSelectionRange(again.value.length, again.value.length);
        }
      });
    }
    var toggle = document.querySelector("[data-toggle-unread]");
    if (toggle) {
      toggle.addEventListener("click", function () {
        state.onlyUnread = !state.onlyUnread;
        var box = document.getElementById("content");
        if (!box) return;
        box.innerHTML = chatsHtml();
        wireChats();
      });
    }
  }

  function segBtn(id, label, n) {
    return '<button class="' + (state.tab === id ? "active" : "") + '" data-tab="' + id + '">' +
      label + (n ? ' <span class="n">' + n + "</span>" : "") + "</button>";
  }

  function appsHtml() {
    if (!state.apps.length) return '<div class="empty">Заявок пока нет.</div>';
    return state.apps.map(function (a) {
      var who = a.username ? "@" + a.username : "ID " + a.user_id;
      return '<div class="card">' +
        '<div class="row-between"><div><div class="kicker">Заявка #' + a.id + "</div>" +
        '<div style="font-weight:700;margin-top:4px">' + esc(who) + "</div></div>" + statusChip(a.status) + "</div>" +
        '<div class="row-between" style="margin-top:14px"><div><div class="muted small">просит</div>' +
        '<div class="big" style="font-size:28px">' + rate(a.requested_rate) + "</div></div>" +
        (a.agreed_rate != null ? '<div style="text-align:right"><div class="muted small">согласовано</div>' +
          '<div class="big" style="font-size:28px;color:var(--ok)">' + rate(a.agreed_rate) + "</div></div>" : "") +
        "</div>" +
        '<div class="muted small" style="margin-top:12px">' + esc(a.method) + " · " + esc(a.channels) + "</div>" +
        (a.experience ? '<div class="muted tiny" style="margin-top:6px">Опыт: ' + esc(a.experience) + "</div>" : "") +
        (a.status === "pending"
          ? '<div class="btn-row" style="margin-top:14px">' +
            '<button class="btn primary" data-approve="' + a.id + '">Одобрить ' + rate(a.requested_rate) + "</button>" +
            '<button class="btn bad" data-reject="' + a.id + '">Отклонить</button></div>'
          : '<div class="btn-row" style="margin-top:14px"><button class="btn ghost" data-open-chat="' + a.user_id + '">Открыть диалог</button></div>') +
        "</div>";
    }).join("");
  }

  function moreHtml() {
    var rows = [
      {
        id: "templates",
        title: "Шаблоны ответов",
        sub: state.templates.length ? state.templates.length + " шт." : "пусто"
      },
      { id: "broadcast", title: "Рассылка", sub: "всем одобренным партнёрам" },
      { id: "backup", title: "💾 Бэкап базы", sub: "скачать копию сейчас" },
      {
        id: "blocked",
        title: "Заблокированные",
        sub: state.blocked.length ? state.blocked.length + " чел." : "никто"
      },
      {
        id: "theme",
        title: "Тема",
        sub: localStorage.getItem("theme") === "light" ? "светлая" : "тёмная"
      }
    ];
    return rows.map(function (row) {
      return '<div class="list-item" data-more="' + row.id + '">' +
        '<div class="txt"><div class="title">' + row.title + "</div>" +
        '<div class="sub">' + row.sub + "</div></div>" +
        '<span class="chev">›</span></div>';
    }).join("");
  }

  // ---------- chat ----------
  async function openChat(userId) {
    state.activeUser = userId;
    state.nav = "chat";
    state.animate = true;
    state.seenIds = null;
    await loadThread();
    renderChat();
    try { await apiSend("POST", "/api/thread/" + userId + "/read", {}); } catch (e) {}
    poll();
  }

  async function loadThread() {
    var data = await apiGet("/api/thread/" + state.activeUser);
    state.thread = data;
  }

  function findThread(userId) {
    var byTab = state.byTab || {};
    var tabs = ["waiting", "answered", "archive"];
    for (var i = 0; i < tabs.length; i++) {
      var found = (byTab[tabs[i]] || []).filter(function (x) { return x.user_id === userId; })[0];
      if (found) return found;
    }
    return state.threads.filter(function (x) { return x.user_id === userId; })[0] || {};
  }

  function applicationCard(app) {
    var openKey = state.activeUser;
    var isOpen = state.appOpen[openKey] !== false;
    var rows = [
      ["как привлекает", app.method],
      ["соцсети и ссылки", app.channels],
      ["опыт", app.experience || "—"]
    ];
    var body =
      '<div class="app-body' + (isOpen ? "" : " hidden") + '">' +
        rows.map(function (row) {
          return '<div class="app-field"><div class="kicker">' + esc(row[0]) + "</div>" +
            '<div class="app-value">' + esc(row[1]) + "</div></div>";
        }).join("") +
        (app.agreed_rate != null
          ? '<div class="app-field"><div class="kicker">согласовано</div>' +
            '<div class="app-value" style="color:var(--ok);font-weight:700">' + rate(app.agreed_rate) + "</div></div>"
          : "") +
        (app.status === "pending"
          ? '<div class="btn-row" style="margin-top:12px">' +
            '<button class="btn primary" data-approve="' + app.id + '">Одобрить ' + rate(app.requested_rate) + "</button>" +
            '<button class="btn ghost" data-custom="' + app.id + '">Свой %</button>' +
            '<button class="btn bad" data-reject="' + app.id + '">Отклонить</button></div>'
          : "") +
      "</div>";
    return '<div class="app-card">' +
      '<button class="app-head" id="appToggle" data-act="toggleApp">' +
        '<div style="min-width:0"><div class="kicker">заявка #' + app.id + "</div>" +
        '<div class="app-sum">' +
          (app.status === "approved" && app.agreed_rate != null
            ? "одобрена · " + rate(app.agreed_rate)
            : app.status === "rejected"
              ? "отклонена · просил " + rate(app.requested_rate)
              : "просит " + rate(app.requested_rate)) +
          "</div></div>" +
        statusChip(app.status) +
        '<span class="app-chev' + (isOpen ? " open" : "") + '">⌄</span>' +
      "</button>" + body + "</div>";
  }

  function renderChat() {
    var t = state.thread;
    if (!t || state.activeUser == null) {
      state.nav = "chats";
      state.activeUser = null;
      state.thread = null;
      renderCurator();
      return;
    }
    var thread = findThread(state.activeUser);
    var name = thread.username ? "@" + thread.username : "ID " + state.activeUser;
    var app = t.application;
    var appBadge = app ? applicationCard(app) : "";
    root.innerHTML =
      '<div class="chat">' +
        '<div class="chat-head"><button class="icon-btn" id="chatBack" data-act="back">←</button>' +
          '<div class="ava' + (thread.username ? "" : " ghost") + '">' + esc(initials(thread.username || "ID")) + "</div>" +
          '<div style="min-width:0"><div class="name">' + esc(name) + "</div>" +
          '<div class="sub">ID ' + state.activeUser + (t.blocked ? " · заблокирован" : "") + "</div></div>" +
          '<div style="flex:1"></div><button class="icon-btn" id="chatMenu" data-act="menu">⋯</button></div>' +
        (t.note ? '<div class="note-strip"><span>📝</span><span>' + esc(t.note) + "</span></div>" : "") +
        appBadge +
        '<div class="msgs" id="msgs"></div>' +
        '<div class="composer">' +
          '<button class="round" id="attachBtn" data-act="attach">📎</button>' +
          '<button class="round" id="tplBtn" data-act="tpl">⚡</button>' +
          '<textarea id="input" rows="1"></textarea>' +
          '<button class="round primary" id="sendBtn" data-act="send">➤</button>' +
        "</div>" +
        '<input type="file" id="fileInput" class="hidden" style="display:none">' +
      "</div>";
    renderMessages();
    document.getElementById("input").addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); sendCurator(); }
    });
    document.getElementById("fileInput").addEventListener("change", function (event) {
      if (event.target.files && event.target.files[0]) uploadMedia(event.target.files[0]);
      event.target.value = '';
    });
  }

  function renderMessages() {
    var box = document.getElementById("msgs");
    if (!box || !state.thread) return;
    var near = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
    var last = state.thread.messages[state.thread.messages.length - 1];
    box.innerHTML = state.thread.messages.map(function (m) {
      var inner = "";
      if (m.kind === "photo" && m.media_url) {
        inner = '<img data-src="' + esc(apiUrl(m.media_url)) + '" alt="фото">';
      } else if (m.kind === "video" && m.media_url) {
        inner = '<video data-src="' + esc(apiUrl(m.media_url)) + '" controls playsinline></video>';
      } else if (m.kind === "document" && m.media_url) {
        inner = '<a class="file" data-src="' + esc(apiUrl(m.media_url)) + '" rel="noopener">📎 ' +
          esc(m.media_name || "файл") + "</a>";
      }
      var caption = m.text && m.kind !== "text" ? '<div class="small" style="margin-top:6px">' + esc(m.text) + "</div>" : (m.kind === "text" ? esc(m.text) : "");
      var fresh = state.seenIds && !state.seenIds[m.id] ? " is-new" : "";
      return '<div class="bubble' + (m.outgoing ? " out" : "") + fresh + '">' + inner + caption +
        (last && last.id === m.id && m.created_at ? '<span class="time">' + clock(m.created_at) + "</span>" : "") + "</div>";
    }).join("") || '<div class="empty">Начни переписку — сообщение придёт партнёру в Telegram.</div>';
    if (near || state.lastMsgId !== (last ? last.id : 0)) box.scrollTop = box.scrollHeight;
    state.lastMsgId = last ? last.id : 0;
    markSeen(state.thread.messages);
    loadMedia();
  }

  function chatMenu() {
    var t = state.thread || {};
    var wrap = sheet(
      "<h3>Действия с диалогом</h3>" +
      '<div class="list-item" data-act="note"><div class="txt"><div class="title">📝 Заметка</div>' +
        '<div class="sub">' + (t.note ? "есть, видишь только ты" : "видна только тебе") + "</div></div></div>" +
      (t.application ? '<div class="list-item" data-act="app"><div class="txt"><div class="title">📄 Заявка</div>' +
        '<div class="sub">#' + t.application.id + " · " + rate(t.application.requested_rate) + "</div></div></div>" : "") +
      '<div class="list-item" data-act="command"><div class="txt"><div class="title">🔑 Команда для бота</div>' +
        '<div class="sub">' + (t.command ? "/" + esc(t.command) : (t.requested_nick ? "просит ник " + esc(t.requested_nick) : "не задана")) + "</div></div></div>" +
      '<div class="list-item" data-act="copy-user"><div class="txt"><div class="title">📋 Скопировать ник</div>' +
        '<div class="sub">' + (t.username ? "@" + esc(t.username) : "ника нет") + "</div></div></div>" +
      '<div class="list-item" data-act="copy-id"><div class="txt"><div class="title">🆔 Скопировать ID</div>' +
        '<div class="sub">' + esc(String(state.activeUser)) + "</div></div></div>" +
      '<div class="list-item" data-act="archive"><div class="txt"><div class="title">' +
        (findThread(state.activeUser).archived ? "📤 Вернуть из архива" : "🗄 В архив") + "</div>" +
        '<div class="sub">' + (findThread(state.activeUser).archived
          ? "диалог вернётся в «Ждут»"
          : "убрать из списка, не удаляя") + "</div></div></div>" +
      '<div class="list-item" data-act="block"><div class="txt"><div class="title">' +
        (t.blocked ? "✅ Разблокировать" : "🚫 Заблокировать") + "</div>" +
        '<div class="sub">' + (t.blocked ? "снова принимать сообщения" : "сообщения не будут приходить") + "</div></div></div>"
    );
    wrap.addEventListener("click", function (event) {
      var item = event.target.closest("[data-act]");
      if (!item) return;
      wrap.remove();
      var act = item.getAttribute("data-act");
      if (act === "note") noteSheet();
      if (act === "app") applicationSheet(t.application);
      if (act === "block") blockConfirm();
      if (act === "command") commandSheet();
      if (act === "archive") toggleArchive();
      if (act === "copy-user") copyText(t.username ? "@" + t.username : "");
      if (act === "copy-id") copyText(String(state.activeUser));
    });
  }

  function copyText(value) {
    if (!value) {
      toast("Нечего копировать");
      return;
    }
    var done = function () { toast("Скопировано: " + value); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value).then(done).catch(function () { toast(value); });
      return;
    }
    toast(value);
  }

  function applicationSheet(app) {
    if (!app) return;
    var wrap = sheet(
      "<h3>Заявка #" + app.id + " " + statusChip(app.status) + "</h3>" +
      '<div class="field-label">просит</div><div class="big" style="font-size:32px">' + rate(app.requested_rate) + "</div>" +
      '<div class="field-label">привлечение</div><div>' + esc(app.method) + "</div>" +
      '<div class="field-label">соцсети</div><div>' + esc(app.channels) + "</div>" +
      '<div class="field-label">опыт</div><div>' + esc(app.experience || "—") + "</div>" +
      (app.status === "pending"
        ? '<div class="btn-row" style="margin-top:16px">' +
          '<button class="btn primary" id="okBtn">Одобрить ' + rate(app.requested_rate) + "</button>" +
          '<button class="btn bad" id="noBtn">Отклонить</button></div>' +
          '<div class="field-label" style="margin-top:14px">свой процент</div>' +
          '<div class="form-row"><input id="rateInput" inputmode="decimal">' +
          '<button class="btn" id="rateBtn">Одобрить</button></div>'
        : "")
    );
    var ok = wrap.querySelector("#okBtn");
    if (ok) ok.addEventListener("click", function () { wrap.remove(); decide(app.id, "approve", app.requested_rate); });
    var no = wrap.querySelector("#noBtn");
    if (no) no.addEventListener("click", function () { wrap.remove(); decide(app.id, "reject"); });
    var custom = wrap.querySelector("#rateBtn");
    if (custom) custom.addEventListener("click", function () {
      var value = parseRate(wrap.querySelector("#rateInput").value);
      if (value == null) { toast("Процент числом, например 12,5"); return; }
      wrap.remove();
      decide(app.id, "approve", value);
    });
  }

  async function decide(appId, action, value) {
    var label = action === "approve" ? "Одобрить на " + rate(value) + "?" : "Отклонить заявку?";
    var hint = action === "approve"
      ? "Партнёр сразу увидит процент и команду для бота."
      : "Партнёр получит отказ и сможет подать заново.";
    var wrap = sheet(
      "<h3>" + esc(label) + '</h3><div class="muted small">' + esc(hint) + "</div>" +
      '<div class="btn-row" style="margin-top:16px"><button class="btn primary" id="yes">Да</button>' +
      '<button class="btn ghost" id="cancel">Отмена</button></div>'
    );
    wrap.querySelector("#cancel").addEventListener("click", function () { wrap.remove(); });
    wrap.querySelector("#yes").addEventListener("click", async function () {
      try {
        await apiSend("POST", "/api/application/" + appId + "/decide", {
          action: action, rate: value, confirm: true
        });
        wrap.remove();
        await refreshAll();
        if (state.nav === "chat") { await loadThread(); renderChat(); }
        toast(action === "approve" ? "Одобрено" : "Отклонено");
      } catch (e) {
        toast("Не вышло: " + (e.data && e.data.max_rate ? "максимум " + rate(e.data.max_rate) : e.message));
      }
    });
  }

  function noteSheet() {
    var t = state.thread || {};
    var wrap = sheet(
      "<h3>📝 Заметка о партнёре</h3>" +
      '<textarea id="noteText">' + esc(t.note || "") + "</textarea>" +
      '<div class="btn-row"><button class="btn primary" id="save">Сохранить</button>' +
      '<button class="btn ghost" id="clear">Удалить</button></div>'
    );
    wrap.querySelector("#save").addEventListener("click", async function () {
      var text = wrap.querySelector("#noteText").value.trim();
      await apiSend("POST", "/api/thread/" + state.activeUser + "/note", { note: text });
      wrap.remove();
      await loadThread();
      renderChat();
    });
    wrap.querySelector("#clear").addEventListener("click", async function () {
      await apiSend("POST", "/api/thread/" + state.activeUser + "/note", { note: "" });
      wrap.remove();
      await loadThread();
      renderChat();
    });
  }

  function commandSheet() {
    var t = state.thread || {};
    var hint = t.requested_nick
      ? "Партнёр просит ник: " + t.requested_nick
      : "Задай команду для бота — партнёр получит кнопку ссылки.";
    var wrap = sheet(
      "<h3>🔑 Команда для бота</h3>" +
      '<div class="muted small">' + esc(hint) + "</div>" +
      '<div class="field-label" style="margin-top:10px">команда без слэша</div>' +
      '<input id="cmdInput" maxlength="48" value="' + esc(t.command || "") + '">' +
      '<div class="muted tiny">Партнёр получит кнопку «Получить ссылку»: откроется @radarsmen_bot с командой.</div>' +
      '<div class="btn-row" style="margin-top:14px"><button class="btn primary" id="cmdSave">Сохранить</button>' +
      '<button class="btn ghost" id="cmdCancel">Отмена</button></div>'
    );
    wrap.querySelector("#cmdCancel").addEventListener("click", function () { wrap.remove(); });
    wrap.querySelector("#cmdSave").addEventListener("click", async function () {
      var value = wrap.querySelector("#cmdInput").value.trim();
      try {
        await apiSend("POST", "/api/thread/" + state.activeUser + "/command", { command: value });
        wrap.remove();
        await loadThread();
        renderChat();
        toast("Команда сохранена");
      } catch (e) {
        toast("Команда: латиница, цифры и _");
      }
    });
  }

  async function blockConfirm() {
    var t = state.thread || {};
    var wrap = sheet(
      "<h3>" + (t.blocked ? "Разблокировать?" : "Заблокировать партнёра?") + "</h3>" +
      '<div class="muted small">' + (t.blocked
        ? "Он снова сможет писать и подавать заявки."
        : "Его сообщения не будут приходить, писать он не сможет.") + "</div>" +
      '<div class="btn-row" style="margin-top:16px"><button class="btn ' + (t.blocked ? "ok" : "bad") + '" id="yes">' +
      (t.blocked ? "Разблокировать" : "Заблокировать") + "</button>" +
      '<button class="btn ghost" id="cancel">Отмена</button></div>'
    );
    wrap.querySelector("#cancel").addEventListener("click", function () { wrap.remove(); });
    wrap.querySelector("#yes").addEventListener("click", async function () {
      await apiSend("POST", "/api/thread/" + state.activeUser + "/block", { blocked: !t.blocked });
      wrap.remove();
      await refreshAll();
      await loadThread();
      renderChat();
    });
  }

  async function sendCurator() {
    var input = document.getElementById("input");
    if (!input || state.sending) return;
    var text = input.value.trim();
    if (!text) return;
    state.sending = true;
    input.value = "";
    try {
      await apiSend("POST", "/api/thread/" + state.activeUser + "/message", { text: text });
      await loadThread();
      renderMessages();
    } catch (e) {
      input.value = text;
      toast("Не отправилось");
    } finally {
      state.sending = false;
    }
  }

  async function uploadMedia(file) {
    var form = new FormData();
    form.append("file", file);
    var caption = document.getElementById("input");
    if (caption && caption.value.trim()) form.append("caption", caption.value.trim());
    try {
      var res = await fetch(apiUrl("/api/thread/" + state.activeUser + "/media"), {
        method: "POST", headers: headers(), body: form
      });
      if (!res.ok) throw new Error("upload");
      if (caption) caption.value = "";
      await loadThread();
      renderMessages();
    } catch (e) {
      toast("Файл не прикрепился");
    }
  }

  async function templatesSheet() {
    var data;
    try {
      data = await apiGet("/api/templates");
    } catch (error) {
      toast("Шаблоны не загрузились: " + (error && error.message ? error.message : "ошибка"));
      return;
    }
    state.templates = data.items;
    var html = "<h3>⚡ Шаблоны</h3>";
    if (!data.items.length) html += '<div class="muted small">Пока пусто. Добавь первый — он появится в чате.</div>';
    html += data.items.map(function (t) {
      return '<div class="list-item" data-tpl="' + t.id + '"><div class="txt"><div class="title">' + esc(t.title) +
        '</div><div class="sub">' + esc(t.text.slice(0, 80)) + "</div></div></div>";
    }).join("");
    html += '<div class="btn-row" style="margin-top:14px"><button class="btn primary" id="addTpl">Добавить шаблон</button></div>';
    var wrap = sheet(html);
    wrap.addEventListener("click", async function (event) {
      var item = event.target.closest("[data-tpl]");
      if (!item) return;
      var id = Number(item.getAttribute("data-tpl"));
      var tpl = state.templates.filter(function (t) { return t.id === id; })[0];
      if (!tpl) return;
      wrap.remove();
      var input = document.getElementById("input");
      if (input) {
        input.value = tpl.text;
        input.focus();
        input.style.height = "auto";
        input.style.height = Math.min(120, input.scrollHeight) + "px";
      }
    });
    wrap.querySelector("#addTpl").addEventListener("click", function () {
      wrap.remove();
      addTemplateSheet();
    });
  }

  function addTemplateSheet() {
    var wrap = sheet(
      "<h3>Новый шаблон</h3>" +
      '<div class="field-label">название</div><input id="tplTitle" maxlength="40">' +
      '<div class="field-label">текст</div><textarea id="tplText"></textarea>' +
      '<div class="btn-row"><button class="btn primary" id="saveTpl">Сохранить</button>' +
      '<button class="btn ghost" id="cancelTpl">Отмена</button></div>'
    );
    wrap.querySelector("#cancelTpl").addEventListener("click", function () { wrap.remove(); });
    wrap.querySelector("#saveTpl").addEventListener("click", async function () {
      var title = wrap.querySelector("#tplTitle").value.trim();
      var text = wrap.querySelector("#tplText").value.trim();
      if (!title || !text) { toast("Заполни название и текст"); return; }
      await apiSend("POST", "/api/templates", { title: title, text: text });
      wrap.remove();
      templatesSheet();
    });
  }

  function broadcastSheet() {
    var wrap = sheet(
      "<h3>📢 Рассылка партнёрам</h3>" +
      '<div class="muted small">Уйдёт всем, чья заявка одобрена.</div>' +
      '<div class="field-label" style="margin-top:10px">текст</div>' +
      '<textarea id="bcText"></textarea>' +
      '<div class="btn-row"><button class="btn primary" id="bcSend">Отправить</button>' +
      '<button class="btn ghost" id="bcCancel">Отмена</button></div>'
    );
    wrap.querySelector("#bcCancel").addEventListener("click", function () { wrap.remove(); });
    wrap.querySelector("#bcSend").addEventListener("click", async function () {
      var text = wrap.querySelector("#bcText").value.trim();
      if (!text) { toast("Пустой текст"); return; }
      try {
        var preview = await apiSend("POST", "/api/broadcast", { text: text });
        var confirmWrap = sheet(
          "<h3>Отправить " + preview.recipients + " партнёрам?</h3>" +
          '<div class="muted small" style="white-space:pre-wrap">' + esc(text) + "</div>" +
          '<div class="btn-row" style="margin-top:16px"><button class="btn primary" id="go">Отправить</button>' +
          '<button class="btn ghost" id="no">Отмена</button></div>'
        );
        confirmWrap.querySelector("#no").addEventListener("click", function () { confirmWrap.remove(); });
        confirmWrap.querySelector("#go").addEventListener("click", async function () {
          var result = await apiSend("POST", "/api/broadcast", { text: text, send: true });
          confirmWrap.remove();
          toast("Отправлено: " + result.sent);
        });
      } catch (e) {
        toast("Не вышло");
      }
    });
  }

  async function backupNow() {
    try {
      var res = await fetch(apiUrl("/api/backup?download=1"), { headers: headers() });
      if (!res.ok) throw new Error("backup");
      var blob = await res.blob();
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = "partners-backup.sqlite3";
      a.click();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      toast("Бэкап скачан");
    } catch (e) {
      toast("Бэкап не вышел");
    }
  }

  async function blockedSheet() {
    var data = await apiGet("/api/blocked");
    var html = "<h3>Заблокированные</h3>";
    if (!data.items.length) html += '<div class="muted small">Никого нет.</div>';
    html += data.items.map(function (b) {
      return '<div class="list-item"><div class="txt"><div class="title">' +
        esc(b.username ? "@" + b.username : "ID " + b.user_id) + "</div>" +
        '<div class="sub">' + esc(b.reason || "без причины") + "</div></div>" +
        '<button class="btn small" data-unblock="' + b.user_id + '">Вернуть</button></div>';
    }).join("");
    var wrap = sheet(html);
    wrap.addEventListener("click", async function (event) {
      var btn = event.target.closest("[data-unblock]");
      if (!btn) return;
      await apiSend("POST", "/api/thread/" + btn.getAttribute("data-unblock") + "/block", { blocked: false });
      wrap.remove();
      refreshAll();
    });
  }

  async function toggleArchive() {
    var thread = findThread(state.activeUser);
    var next = !thread.archived;
    try {
      await apiSend("POST", "/api/thread/" + state.activeUser + "/archive", { archived: next });
    } catch (error) {
      toast("Не получилось");
      return;
    }
    closeSheets();
    state.activeUser = null;
    state.thread = null;
    state.tab = next ? "archive" : "waiting";
    state.animate = true;
    await refreshAll();
    switchNav("chats");
    toast(next ? "Убрал в архив" : "Вернул в работу");
  }

  function approveSheet(appId, presetRate) {
    var app = null;
    if (state.thread && state.thread.application && state.thread.application.id === appId) {
      app = state.thread.application;
    }
    if (!app) app = (state.apps || []).filter(function (a) { return a.id === appId; })[0];
    var asked = app ? app.requested_rate : null;
    var start = presetRate != null ? presetRate : asked;
    var value = start != null ? rate(start).replace("%", "") : "";
    var chips = [1000, 1200, 1500, 1800].map(function (item) {
      return '<button data-chip="' + item + '" class="' + (item === start ? "active" : "") + '">' +
        rate(item) + "</button>";
    }).join("");
    var wrap = sheet(
      "<h3>Одобрить заявку" + (app ? " #" + app.id : "") + "</h3>" +
      '<div class="muted small">' +
        (asked != null ? "кандидат просит " + rate(asked) + ". " : "") +
        "Партнёр сразу увидит процент и команду для бота.</div>" +
      '<div class="rate-field"><input id="rateInput" inputmode="decimal" value="' + value + '"><span>%</span></div>' +
      '<div class="rate-chips">' + chips + "</div>" +
      '<button class="btn primary block" id="applyBtn">' +
        (start != null ? "Одобрить на " + rate(start) : "Одобрить") + "</button>" +
      '<button class="btn ghost block" id="cancelBtn" style="margin-top:8px">Отмена</button>'
    );
    var input = wrap.querySelector("#rateInput");
    var applyBtn = wrap.querySelector("#applyBtn");
    function refreshLabel() {
      var parsed = parseRate(input.value);
      applyBtn.textContent = parsed != null ? "Одобрить на " + rate(parsed) : "Одобрить";
      var chipsNodes = wrap.querySelectorAll("[data-chip]");
      for (var i = 0; i < chipsNodes.length; i++) {
        chipsNodes[i].classList.toggle(
          "active", parsed === Number(chipsNodes[i].getAttribute("data-chip"))
        );
      }
    }
    input.addEventListener("input", refreshLabel);
    input.addEventListener("keydown", function (event) {
      if (event.key === "Enter") { event.preventDefault(); apply(); }
    });
    wrap.addEventListener("click", function (event) {
      var chip = event.target.closest("[data-chip]");
      if (!chip) return;
      input.value = String(Number(chip.getAttribute("data-chip")) / 100).replace(".", ",");
      refreshLabel();
      input.focus();
    });
    async function apply() {
      var parsed = parseRate(input.value);
      if (parsed == null) { toast("Впиши процент числом"); input.focus(); return; }
      applyBtn.disabled = true;
      try {
        await apiSend("POST", "/api/application/" + appId + "/decide", {
          action: "approve", rate: parsed, confirm: true
        });
        closeSheets();
        await refreshAll();
        if (state.nav === "chat") { await loadThread(); renderChat(); }
        else renderCurator();
        toast("Одобрено: " + rate(parsed));
      } catch (e) {
        applyBtn.disabled = false;
        var extra = e.data && e.data.max_rate ? " Максимум " + rate(e.data.max_rate) : "";
        toast("Не вышло" + extra);
      }
    }
    applyBtn.addEventListener("click", apply);
    wrap.querySelector("#cancelBtn").addEventListener("click", function () { wrap.remove(); });
    setTimeout(function () { input.focus(); input.select(); }, 60);
  }

  // ---------- candidate ----------
  function renderCandidate() {
    var candUnread = (state.me && state.me.unread) || 0;
    var items = [
      { id: "status", icon: "🎯", label: "Статус" },
      { id: "chat", icon: "💬", label: "Чат", badge: candUnread || "", alert: true }
    ];
    root.innerHTML =
      '<div class="screen' + (state.animate ? " anim-in" : "") + '">' +
        '<div id="header"></div>' +
        '<div id="content" class="' + (state.nav === "chat" ? "chat-mode" : "content") + '"></div>' +
        dockHtml(items) +
      "</div>";
    state.animate = false;
    var header = document.getElementById("header");
    header.innerHTML =
      '<div class="hdr"><div><h1>Радар Смен</h1></div>' +
      '<div class="grow"></div><button class="icon-btn" id="themeBtn">' + themeIcon() + "</button></div>";
    document.getElementById("themeBtn").addEventListener("click", function () {
      toggleTheme(); renderCandidate();
    });
    if (state.nav === "chat") renderCandidateChat();
    else renderCandidateStatus();
  }

  function commandLink(command) {
    return "https://t.me/radarsmen_bot?text=" + encodeURIComponent("/" + command);
  }

  function linkStepText() {
    var info = state.commandInfo || {};
    if (info.command) return "Нажми «Получить ссылку» — откроется @radarsmen_bot с готовой командой.";
    return "Сначала пришли ник — куратор выдаст команду, потом появится кнопка для ссылки.";
  }

  function commandBlockHtml() {
    var info = state.commandInfo || {};
    if (info.command) {
      return '<a class="btn primary block" style="display:block;text-align:center;margin-top:12px;text-decoration:none" href="' +
        esc(commandLink(info.command)) + '" target="_blank" rel="noopener">Получить ссылку</a>' +
        '<div class="warn-box">' +
          '<div class="warn-title">Только с 10:00 до 20:00 МСК</div>' +
          '<div class="warn-text">В другое время команда не сработает. Если и в рабочие часы ' +
          "бот не ответил — подожди 5 минут и отправь команду ещё раз.</div>" +
        "</div>" +
        '<div class="copy-line"><span>/' + esc(info.command) + "</span>" +
        '<button class="btn small" id="copyCmd">Копировать</button></div>' +
        '<div class="muted tiny" style="margin-top:8px">Откроется @radarsmen_bot — останется нажать «Отправить».</div>';
    }
    if (info.requested_nick) {
      return '<div class="card flat" style="margin-top:12px"><div class="small">Ник отправлен куратору: <b>' +
        esc(info.requested_nick) + "</b></div>" +
        '<div class="muted tiny" style="margin-top:6px">Кнопка появится, как только куратор выдаст команду.</div></div>';
    }
    return '<div class="card flat" style="margin-top:12px"><div class="small">У тебя нет @username — пришли ник, по которому тебя узнают.</div>' +
      '<div class="form-row" style="margin-top:10px"><input id="nickInput" maxlength="32">' +
      '<button class="btn" id="nickBtn">Отправить</button></div></div>';
  }

  function bindCommandBlock() {
    var copy = document.getElementById("copyCmd");
    if (copy) copy.addEventListener("click", function () {
      var info = state.commandInfo || {};
      navigator.clipboard.writeText("/" + info.command).then(function () { toast("Скопировано"); });
    });
    var nickBtn = document.getElementById("nickBtn");
    if (nickBtn) nickBtn.addEventListener("click", async function () {
      var value = document.getElementById("nickInput").value.trim();
      try {
        await apiSend("POST", "/api/me/command-request", { nick: value });
        await refreshAll();
        renderCandidate();
        toast("Ник отправлен куратору");
      } catch (e) {
        toast("Ник: латиница, цифры и _");
      }
    });
  }

  function renderCandidateStatus() {
    var box = document.getElementById("content");
    var app = state.thread ? state.thread.application : null;
    var html = "";
    if (!app) {
      html =
        '<div class="hero"><div class="kicker">первый шаг</div>' +
        '<div class="big" style="margin-top:8px;font-size:38px">Стань партнёром</div>' +
        '<div class="muted small" style="margin-top:8px">Приводи людей в «Радар Смен» и получай процент с их пополнений.</div>' +
        '<div class="btn-row" style="margin-top:16px"><button class="btn primary" id="newApp">Подать заявку</button></div></div>' +
        '<div class="card"><div class="kicker">как это работает</div><div class="steps" style="margin-top:12px">' +
          '<div class="step"><span class="num">1</span><div>Заполни заявку: способ привлечения, соцсети и желаемый процент.</div></div>' +
          '<div class="step"><span class="num">2</span><div>Куратор посмотрит и ответит в рабочее время, 10:00–20:00 МСК.</div></div>' +
          '<div class="step"><span class="num">3</span><div>После одобрения тут появятся твой процент и кнопка со ссылкой.</div></div>' +
        "</div></div>";
    } else if (app.status === "approved") {
      html =
        '<div class="hero"><div class="kicker">твоя доля</div>' +
        '<div class="big" style="margin-top:6px">' + rate(app.agreed_rate) + "</div>" +
        '<div class="muted small">с каждого пополнения привлечённых пользователей</div>' +
        '<div class="row-between" style="margin-top:16px">' + statusChip(app.status) +
        '<span class="muted tiny">заявка #' + app.id + "</span></div></div>" +
        '<div class="card"><div class="kicker">дальше</div><div class="steps" style="margin-top:12px">' +
          '<div class="step"><span class="num">1</span><div>' + linkStepText() + "</div></div>" +
          commandBlockHtml() +
          '<div class="step" style="margin-top:12px"><span class="num">2</span><div>Зайди в чат партнёров, там мануал по прогреву в закрепе.</div></div>' +
          '<div class="step"><span class="num">3</span><div>Выложи первый ролик и смотри, что заходит.</div></div>' +
        "</div></div>";
    } else if (app.status === "pending") {
      html =
        '<div class="hero"><div class="kicker">заявка на рассмотрении</div>' +
        '<div class="big" style="margin-top:6px">' + rate(app.requested_rate) + "</div>" +
        '<div class="muted small">Куратор ответит в рабочее время. Обычно это быстро.</div></div>' +
        '<div class="card"><div class="muted small">Пока ждёшь — можно задать вопрос в чате, кнопка внизу.</div></div>';
    } else {
      html =
        '<div class="hero"><div class="kicker">заявка отклонена</div>' +
        '<div class="big" style="margin-top:6px">Не сейчас</div>' +
        '<div class="muted small">Можно написать куратору или подать заново с другими условиями.</div>' +
        '<div class="btn-row" style="margin-top:16px"><button class="btn primary" id="newApp">Подать заново</button></div></div>';
    }
    box.innerHTML = html;
    var newApp = document.getElementById("newApp");
    if (newApp) newApp.addEventListener("click", applicationForm);
    bindCommandBlock();
  }

  function renderCandidateChat() {
    var box = document.getElementById("content");
    box.innerHTML =
      '<div class="chat">' +
        '<div class="msgs" id="msgs"></div>' +
        '<div class="composer">' +
          '<button class="round" id="attachBtn">📎</button>' +
          '<textarea id="input" rows="1"></textarea>' +
          '<button class="round primary" id="sendBtn">➤</button>' +
        "</div>" +
        '<input type="file" id="fileInput" style="display:none">' +
      "</div>";
    renderCandidateMessages();
    document.getElementById("sendBtn").addEventListener("click", sendCandidate);
    document.getElementById("input").addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); sendCandidate(); }
    });
    document.getElementById("attachBtn").addEventListener("click", function () {
      document.getElementById("fileInput").click();
    });
    document.getElementById("fileInput").addEventListener("change", function (event) {
      if (event.target.files && event.target.files[0]) uploadCandidate(event.target.files[0]);
      event.target.value = "";
    });
  }

  function renderCandidateMessages() {
    var box = document.getElementById("msgs");
    if (!box || !state.thread) return;
    var near = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
    var last = state.thread.messages[state.thread.messages.length - 1];
    box.innerHTML = state.thread.messages.map(function (m) {
      var inner = "";
      if (m.kind === "photo" && m.media_url) inner = '<img data-src="' + esc(apiUrl(m.media_url)) + '" alt="фото">';
      else if (m.kind === "video" && m.media_url) inner = '<video data-src="' + esc(apiUrl(m.media_url)) + '" controls playsinline></video>';
      else if (m.kind === "document" && m.media_url) inner = '<a class="file" data-src="' + esc(apiUrl(m.media_url)) + '">📎 ' + esc(m.media_name || "файл") + "</a>";
      var caption = m.kind === "text" ? esc(m.text) : (m.text ? '<div class="small" style="margin-top:6px">' + esc(m.text) + "</div>" : "");
      var freshCand = state.seenIds && !state.seenIds[m.id] ? " is-new" : "";
      return '<div class="bubble' + (m.outgoing ? "" : " out") + freshCand + '">' + inner + caption +
        (last && last.id === m.id && m.created_at ? '<span class="time">' + clock(m.created_at) + "</span>" : "") + "</div>";
    }).join("") || '<div class="empty">Напиши куратору — ответ придёт сюда и в Telegram.</div>';
    if (near || state.lastCandMsgId !== (last ? last.id : 0)) box.scrollTop = box.scrollHeight;
    state.lastCandMsgId = last ? last.id : 0;
    markSeen(state.thread.messages);
    loadMedia();
  }

  function applicationForm() {
    var wrap = sheet(
      "<h3>Заявка партнёра</h3>" +
      '<div class="field-label">как будешь приводить людей</div><textarea id="fMethod"></textarea>' +
      '<div class="field-label">соцсети и ссылки</div><textarea id="fChannels"></textarea>' +
      '<div class="field-label">Сколько хочешь получать в процентах %</div>' +
      '<input id="fRate" inputmode="decimal">' +
      '<div class="field-label">опыт привлечения</div><textarea id="fExp"></textarea>' +
      '<div class="btn-row"><button class="btn primary" id="fSend">Отправить</button>' +
      '<button class="btn ghost" id="fCancel">Отмена</button></div>'
    );
    wrap.querySelector("#fCancel").addEventListener("click", function () { wrap.remove(); });
    wrap.querySelector("#fSend").addEventListener("click", async function () {
      var rateValue = parseRate(wrap.querySelector("#fRate").value);
      if (rateValue == null) { toast("Процент числом, например 12,5"); return; }
      try {
        await apiSend("POST", "/api/me/application", {
          method: wrap.querySelector("#fMethod").value.trim(),
          channels: wrap.querySelector("#fChannels").value.trim(),
          experience: wrap.querySelector("#fExp").value.trim(),
          rate: rateValue
        });
        wrap.remove();
        await refreshAll();
        renderCandidate();
        toast("Заявка ушла куратору");
      } catch (e) {
        toast("Не вышло: " + e.message);
      }
    });
  }

  async function sendCandidate() {
    var input = document.getElementById("input");
    if (!input || state.sending) return;
    var text = input.value.trim();
    if (!text) return;
    state.sending = true;
    input.value = "";
    try {
      await apiSend("POST", "/api/thread/" + state.me.user_id + "/message", { text: text });
      await loadCandidateThread();
      renderCandidateMessages();
    } catch (e) {
      input.value = text;
      toast("Не отправилось");
    } finally {
      state.sending = false;
    }
  }

  async function uploadCandidate(file) {
    var form = new FormData();
    form.append("file", file);
    try {
      var res = await fetch(apiUrl("/api/thread/" + state.me.user_id + "/media"), {
        method: "POST", headers: headers(), body: form
      });
      if (!res.ok) throw new Error("upload");
      await loadCandidateThread();
      renderCandidateMessages();
    } catch (e) {
      toast("Файл не прикрепился");
    }
  }

  async function loadCandidateThread() {
    var data = await apiGet("/api/thread/" + state.me.user_id);
    state.thread = data;
  }

  // ---------- data ----------
  async function loadThreads() {
    var data = await apiGet("/api/threads?tab=" + state.tab);
    state.threads = data.items.map(function (item) { item.tab = state.tab; return item; });
    state.byTab = state.byTab || {};
    state.byTab[state.tab] = state.threads;
    state.counts = data.counts || {};
  }

  async function refreshAll() {
    state.me = await apiGet("/api/me");
    if (state.me.role === "curator") {
      await loadThreads();
    } else {
      await loadCandidateThread();
      state.commandInfo = await apiGet("/api/me/command");
    }
  }

  var streamController = null;

  async function startStream() {
    if (streamController) streamController.abort();
    streamController = new AbortController();
    try {
      var res = await fetch(apiUrl("/api/stream"), {
        headers: headers(),
        cache: "no-store",
        signal: streamController.signal,
      });
      if (!res.ok || !res.body) throw new Error("stream unavailable");
      var reader = res.body.getReader();
      var decoder = new TextDecoder();
      var buffer = "";
      while (true) {
        var chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        var events = buffer.split("\n\n");
        buffer = events.pop();
        for (var i = 0; i < events.length; i++) {
          if (events[i].indexOf("data: change") === 0) poll();
        }
      }
    } catch (error) {}
    window.setTimeout(startStream, 3000);
  }

  async function poll() {
    if (state.pausedUntil && Date.now() < state.pausedUntil) return;
    if (state.pointerDown) return;
    try {
      await refreshAll();
      if (state.me.role === "curator") {
        if (state.nav === "chat" && state.activeUser) {
          var input = document.getElementById("input");
          var typed = input ? input.value : "";
          var focused = document.activeElement === input;
          var wasNear = nearBottom();
          var beforeSig = signature();
          await loadThread();
          if (state.nav !== "chat" || state.activeUser == null) return;
          if (signature() === beforeSig) {
            state.sig = beforeSig;
            return;
          }
          renderChat();
          markRead(state.activeUser);
          var again = document.getElementById("input");
          if (again) {
            again.value = typed;
            if (focused) again.focus();
          }
          if (wasNear) toBottom();
          state.sig = signature();
          return;
        }
        if (signature() !== state.sig) renderCurator();
      } else {
        var candInput = document.getElementById("input");
        var typedCand = candInput ? candInput.value : "";
        var focusedCand = document.activeElement === candInput;
        var nearCand = nearBottom();
        renderCandidate();
        var candAgain = document.getElementById("input");
        if (candAgain && typedCand) {
          candAgain.value = typedCand;
          if (focusedCand) candAgain.focus();
        }
        if (nearCand) toBottom();
        if (state.nav === "chat") markRead(state.activeUser != null ? state.activeUser : state.me.user_id);
        state.sig = signature();
      }
    } catch (e) {
      if (e.status === 401) showAuthError();
    }
  }

  async function markRead(userId) {
    if (!state.me) return;
    var thread = findThread(userId);
    var pending = thread ? thread.unread || 0 : 0;
    if (thread && !pending) return;
    if (!thread && !state.me.unread) return;
    try {
      await apiSend("POST", "/api/thread/" + userId + "/read", {});
      if (thread) thread.unread = 0;
      state.me.unread = Math.max(0, (state.me.unread || 0) - pending);
      var badge = document.querySelector('[data-nav="chat"] .badge');
      if (badge) {
        if (state.me.unread > 0) {
          badge.textContent = state.me.unread > 99 ? "99+" : String(state.me.unread);
          badge.hidden = false;
        } else {
          badge.textContent = "";
          badge.hidden = true;
        }
      }
    } catch (e) {}
  }

  function signature() {
    if (!state.me) return "";
    if (state.me.role === "candidate") {
      var lastId = state.thread && state.thread.messages.length
        ? state.thread.messages[state.thread.messages.length - 1].id : 0;
      var status = state.thread && state.thread.application ? state.thread.application.status : "";
      return [state.nav, lastId, status, JSON.stringify(state.commandInfo)].join("|");
    }
    var activeLast = state.thread && state.thread.messages.length
      ? state.thread.messages[state.thread.messages.length - 1].id : 0;
    var rows = (state.threads || []).map(function (t) {
      return [t.user_id, t.last_id, t.unread, t.blocked ? 1 : 0].join(",");
    }).join(";");
    var apps = (state.apps || []).map(function (a) { return a.id + ":" + a.status; }).join(",");
    return [
      state.nav, state.tab, rows, apps, activeLast,
      state.thread ? (state.thread.note || "") : "",
      state.thread && state.thread.application ? state.thread.application.status : "",
      state.templates.length, state.blocked.length
    ].join("|");
  }

  async function loadMore() {
    var apps = await apiGet("/api/applications");
    state.apps = apps.items;
    var templates = await apiGet("/api/templates");
    state.templates = templates.items;
    var blocked = await apiGet("/api/blocked");
    state.blocked = blocked.items;
  }

  function showOffline() {
    var app = document.getElementById("app");
    if (!app) return;
    app.innerHTML = '<div class="boot">Нет связи с сервером.<br>Повторяю через 5 секунд…</div>';
  }

  function showAuthError() {
    root.innerHTML = '<div class="boot">Открой мини-апп через Telegram.<br><br>Локально: <b>?dev=curator</b> или <b>?dev=candidate&id=2</b></div>';
  }

  async function switchNav(next) {
    state.nav = next;
    state.animate = true;
    if (next === "more" && state.me.role === "curator") {
      try { await loadMore(); } catch (e) {}
    }
    if (state.me.role === "curator") {
      renderCurator();
    } else {
      renderCandidate();
      if (state.nav === "chat") markRead(state.activeUser != null ? state.activeUser : state.me.user_id);
    }
  }

  function onAction(event) {
    var el = event.target.closest(
      "[data-act],[data-nav],[data-tab],[data-open],[data-open-chat],[data-approve],[data-reject],[data-custom],[data-more]"
    );
    if (!el) return;
    pausePolling();
    var act = el.getAttribute("data-act");
    if (act === "back") {
      state.nav = "chats";
      state.activeUser = null;
      state.thread = null;
      renderCurator();
      poll();
      return;
    }
    if (act === "menu") { chatMenu(); return; }
    if (act === "send") { sendCurator(); return; }
    if (act === "tpl") { templatesSheet(); return; }
    if (act === "attach") {
      var fileInput = document.getElementById("fileInput");
      if (fileInput) fileInput.click();
      return;
    }
    if (act === "toggleApp") {
      state.appOpen[state.activeUser] = state.appOpen[state.activeUser] === false;
      renderChat();
      return;
    }
    var nav = el.getAttribute("data-nav");
    if (nav) { switchNav(nav); return; }
    var tab = el.getAttribute("data-tab");
    if (tab) {
      state.tab = tab;
      state.animate = true;
      loadThreads().then(function () { renderCurator(); });
      return;
    }
    var open = el.getAttribute("data-open") || el.getAttribute("data-open-chat");
    if (open) { openChat(Number(open)); return; }
    var appr = el.getAttribute("data-approve");
    if (appr) { approveSheet(Number(appr), null); return; }
    var custom = el.getAttribute("data-custom");
    if (custom) { approveSheet(Number(custom), null); return; }
    var rej = el.getAttribute("data-reject");
    if (rej) { decide(Number(rej), "reject"); return; }
    var more = el.getAttribute("data-more");
    if (more) {
      if (more === "templates") templatesSheet();
      if (more === "broadcast") broadcastSheet();
      if (more === "backup") backupNow();
      if (more === "blocked") blockedSheet();
      if (more === "theme") { toggleTheme(); renderCurator(); }
    }
  }

  function pausePolling() {
    state.pausedUntil = Date.now() + 900;
    state.pointerDown = true;
    window.clearTimeout(state.pointerTimer);
    state.pointerTimer = window.setTimeout(function () { state.pointerDown = false; }, 700);
  }



  function garland() {
    var host = document.getElementById("garland");
    if (!host) return;
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    var width = Math.max(320, window.innerWidth);
    var height = 38;
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 " + width + " " + height);
    svg.setAttribute("preserveAspectRatio", "none");

    var startX = -12;
    var endX = width + 12;
    var sag = 11;
    function point(t) {
      var x = startX + (endX - startX) * t;
      var y = 7 + sag * (4 * t * (1 - t));
      return { x: x, y: y };
    }
    var wire = document.createElementNS(ns, "path");
    var d = "M " + startX + " 7 Q " + width / 2 + " " + (7 + sag * 2) + " " + endX + " 7";
    wire.setAttribute("d", d);
    wire.setAttribute("class", "garland-wire");
    svg.appendChild(wire);

    var palette = ["#f2c879", "#e05a4f", "#4fb37a", "#5b8def", "#b07ad6", "#e8a94b"];
    var count = Math.max(9, Math.min(15, Math.round(width / 38)));
    for (var i = 0; i < count; i++) {
      var t2 = (i + 0.5) / count;
      var pt = point(t2);
      var glow = document.createElementNS(ns, "circle");
      glow.setAttribute("cx", pt.x);
      glow.setAttribute("cy", pt.y + 3);
      glow.setAttribute("r", 4.2);
      glow.setAttribute("class", "garland-glow");
      glow.style.fill = palette[i % palette.length];
      glow.style.opacity = "0.16";
      svg.appendChild(glow);

      var bulb = document.createElementNS(ns, "ellipse");
      bulb.setAttribute("cx", pt.x);
      bulb.setAttribute("cy", pt.y + 3);
      bulb.setAttribute("rx", 1.5);
      bulb.setAttribute("ry", 2.1);
      bulb.setAttribute("class", "garland-bulb");
      bulb.style.fill = palette[i % palette.length];
      bulb.style.animationDelay = (i * 0.37).toFixed(2) + "s";
      bulb.style.animationDuration = (4.2 + (i % 3) * 0.5).toFixed(2) + "s";
      svg.appendChild(bulb);
    }
    host.textContent = "";
    host.appendChild(svg);
  }

  function snow() {
    var canvas = document.getElementById("snow");
    if (!canvas) return;
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    var ctx = canvas.getContext("2d");
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var flakes = [];
    var width = window.innerWidth;
    var height = window.innerHeight;
    function resize() {
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    resize();
    window.addEventListener("resize", resize);
    var count = Math.min(54, Math.max(18, Math.round(width / 16)));
    for (var i = 0; i < count; i++) {
      flakes.push({
        x: Math.random() * width,
        y: Math.random() * height,
        r: 0.7 + Math.random() * 1.8,
        v: 0.22 + Math.random() * 0.5,
        d: Math.random() * Math.PI * 2,
        o: 0.18 + Math.random() * 0.4,
      });
    }
    var last = 0;
    function frame(ts) {
      requestAnimationFrame(frame);
      if (document.hidden) return;
      if (ts - last < 33) return;
      last = ts;
      ctx.clearRect(0, 0, width, height);
      for (var j = 0; j < flakes.length; j++) {
        var f = flakes[j];
        f.y += f.v;
        f.d += 0.012;
        f.x += Math.sin(f.d) * 0.4;
        if (f.y > height + 4) { f.y = -4; f.x = Math.random() * width; }
        if (f.x < -4) f.x = width + 4; else if (f.x > width + 4) f.x = -4;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        var light = document.documentElement.getAttribute("data-theme") === "light";
        ctx.fillStyle = light
          ? "rgba(122, 158, 214, " + (f.o * 0.7) + ")"
          : "rgba(228, 238, 255, " + f.o + ")";
        ctx.fill();
      }
    }
    requestAnimationFrame(frame);
  }

  async function boot() {
    theme();
    var params = new URLSearchParams(location.search);
    var dev = params.get("dev");
    if (dev === "curator") devAuth = "curator";
    if (dev === "candidate") devAuth = "candidate:" + (params.get("id") || "2");
    if (devAuth) localStorage.setItem("devAuth", devAuth);
    else devAuth = localStorage.getItem("devAuth");

    if (tg) { tg.ready(); tg.expand(); }
    garland();
    snow();
    try {
      await refreshAll();
    } catch (e) {
      if (e && e.status === 401) {
        showAuthError();
        return;
      }
      showOffline();
      window.setTimeout(boot, 5000);
      return;
    }
    var paramsTheme = new URLSearchParams(location.search).get("theme");
    if (paramsTheme === "light" || paramsTheme === "dark") {
      localStorage.setItem("theme", paramsTheme);
      theme();
    }
    state.nav = state.me.role === "curator" ? "chats" : "status";
    state.animate = true;
    root.addEventListener("click", onAction);
    root.addEventListener("pointerdown", pausePolling, true);
    root.addEventListener("touchstart", pausePolling, { passive: true, capture: true });
    if (state.me.role === "curator") renderCurator();
    else renderCandidate();
    var deep = /^#chat=(\d+)$/.exec(location.hash);
    if (deep && state.me.role === "curator") openChat(Number(deep[1]));
    if (location.hash === "#chat" && state.me.role === "candidate") {
      state.nav = "chat";
      renderCandidate();
    }
    pollTimer = setInterval(poll, 20000);
    startStream();
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) {
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
        if (streamController) streamController.abort();
        return;
      }
      poll();
      if (!pollTimer) pollTimer = setInterval(poll, 20000);
      startStream();
    });
  }

  boot();
})();
