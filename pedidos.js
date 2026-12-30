/* GM Traduções — sistema de pedidos de tradução.
   Conta por e-mail/senha ou login com Google (Supabase Auth).
   Regras anti-bagunça garantidas no banco:
   - 1 pedido por jogo no site inteiro: quem quer o mesmo jogo apoia o pedido que já existe.
   - 1 apoio por conta em cada pedido.
   - Pedido novo nasce "aguardando" e só aparece na fila pública depois que o Gean aprova. */
(function () {
  "use strict";
  var cfg = window.GM_PEDIDOS_CONFIG || {};
  var root = document.getElementById("pedidos-app");
  if (!root) return;

  var STATUS = {
    aguardando: { label: "Aguardando aprovação", cls: "st-wait" },
    aprovado: { label: "Na fila", cls: "st-queue" },
    em_traducao: { label: "Em tradução", cls: "st-doing" },
    pronto: { label: "Pronto", cls: "st-done" },
    recusado: { label: "Recusado", cls: "st-no" }
  };

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function gameKey(name) {
    return String(name || "")
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }
  function el(html) {
    var d = document.createElement("div");
    d.innerHTML = html;
    return d.firstElementChild;
  }

  if (!cfg.supabaseUrl || !cfg.supabaseAnonKey) {
    root.innerHTML =
      '<div class="ped-card ped-soon">' +
      "<h3>Pedidos de tradução abrindo em breve</h3>" +
      "<p>Você vai poder criar sua conta ou entrar com o Google, pedir um jogo " +
      "e acompanhar a fila aqui. O Gean aprova cada pedido antes de entrar na fila.</p>" +
      "</div>";
    return;
  }

  var sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
  var user = null, isAdmin = false, queue = [], supports = {}, mySupports = {}, myRequests = [], pending = [];
  var mode = "signup"; // ou "login"

  root.innerHTML =
    '<div id="ped-auth"></div>' +
    '<div id="ped-admin"></div>' +
    '<h3 class="ped-queue-title">Fila de pedidos</h3>' +
    '<div id="ped-queue"><p class="ped-muted">Carregando a fila…</p></div>' +
    '<p class="ped-muted ped-foot">1 conta = 1 pedido por jogo, sem repetir. ' +
    "Se o jogo já estiver na fila, apoia o pedido que já existe. " +
    "O Gean aprova antes de entrar na fila.</p>";

  var authBox = root.querySelector("#ped-auth");
  var adminBox = root.querySelector("#ped-admin");
  var queueBox = root.querySelector("#ped-queue");

  function displayName(u) {
    if (!u) return "";
    var m = u.user_metadata || {};
    return m.display_name || m.full_name || m.name || (u.email || "").split("@")[0];
  }
  function msg(box, text, ok) {
    var m = box.querySelector(".ped-msg");
    if (!m) { m = el('<p class="ped-msg"></p>'); box.appendChild(m); }
    m.textContent = text;
    m.className = "ped-msg " + (ok ? "ok" : "err");
  }

  var GOOGLE_G =
    '<svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true">' +
    '<path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z"/>' +
    '<path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/>' +
    '<path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/>' +
    '<path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.3-2.3 4.3-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/></svg>';

  function renderAuth() {
    if (user) {
      authBox.innerHTML =
        '<div class="ped-card">' +
        '<div class="ped-user"><span>Olá, <strong>' + esc(displayName(user)) + "</strong></span>" +
        '<button type="button" class="ped-link" id="ped-logout">Sair</button></div>' +
        '<form id="ped-form">' +
        '<label>Nome do jogo<input name="game" required maxlength="80" placeholder="Ex.: The Chronicles of Narnia"></label>' +
        '<label>Console<select name="console">' +
        "<option>PS2</option><option>Android</option><option>PC</option><option>Outro</option></select></label>" +
        '<label>Recado pro Gean (opcional)<input name="note" maxlength="160" placeholder="Por que esse jogo merece tradução?"></label>' +
        '<button type="submit" class="ped-btn">Enviar pedido</button>' +
        "</form>" +
        '<div id="ped-mine"></div>' +
        "</div>";
      authBox.querySelector("#ped-logout").addEventListener("click", function () { sb.auth.signOut(); });
      authBox.querySelector("#ped-form").addEventListener("submit", submitRequest);
      renderMine();
      return;
    }
    authBox.innerHTML =
      '<div class="ped-card">' +
      '<button type="button" class="ped-google" id="ped-google">' + GOOGLE_G +
      "<span>Continuar com o Google</span></button>" +
      '<p class="ped-or"><span>ou com e-mail e senha</span></p>' +
      '<div class="ped-tabs">' +
      '<button type="button" data-mode="signup" class="' + (mode === "signup" ? "on" : "") + '">Criar conta</button>' +
      '<button type="button" data-mode="login" class="' + (mode === "login" ? "on" : "") + '">Entrar</button>' +
      "</div>" +
      '<form id="ped-auth-form">' +
      (mode === "signup"
        ? '<label>Seu nome<input name="name" required maxlength="40" placeholder="Como quer aparecer na fila" autocomplete="name"></label>'
        : "") +
      '<label>E-mail<input name="email" type="email" required placeholder="seu@email.com" autocomplete="email"></label>' +
      '<label>Senha<input name="password" type="password" required minlength="6" placeholder="••••••••" autocomplete="' +
      (mode === "signup" ? "new-password" : "current-password") + '"></label>' +
      '<button type="submit" class="ped-btn">' +
      (mode === "signup" ? "Criar conta e pedir" : "Entrar") + "</button>" +
      "</form></div>";
    authBox.querySelector("#ped-google").addEventListener("click", function () {
      sb.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: window.location.origin + window.location.pathname + "#pedidos" }
      }).then(function (r) {
        if (r.error) msg(authBox, "Não consegui abrir o login do Google: " + r.error.message);
      });
    });
    authBox.querySelectorAll(".ped-tabs button").forEach(function (b) {
      b.addEventListener("click", function () { mode = b.dataset.mode; renderAuth(); });
    });
    authBox.querySelector("#ped-auth-form").addEventListener("submit", function (e) {
      e.preventDefault();
      var f = new FormData(e.target);
      var email = String(f.get("email") || "").trim();
      var password = String(f.get("password") || "");
      var done = function (r) {
        if (r.error) { msg(authBox, traduzErro(r.error.message)); return; }
        if (mode === "signup" && !r.data.session) {
          msg(authBox, "Conta criada! Confere seu e-mail pra confirmar e depois entra aqui.", true);
        }
      };
      if (mode === "signup") {
        sb.auth.signUp({
          email: email, password: password,
          options: { data: { display_name: String(f.get("name") || "").trim() } }
        }).then(done);
      } else {
        sb.auth.signInWithPassword({ email: email, password: password }).then(done);
      }
    });
  }

  function traduzErro(m) {
    if (/already registered/i.test(m)) return "Esse e-mail já tem conta. Toca em Entrar.";
    if (/invalid login/i.test(m)) return "E-mail ou senha errados.";
    if (/email not confirmed/i.test(m)) return "Confirma seu e-mail primeiro, depois entra.";
    if (/password/i.test(m)) return "Senha precisa de pelo menos 6 caracteres.";
    return m;
  }

  function renderMine() {
    var box = authBox.querySelector("#ped-mine");
    if (!box) return;
    if (!myRequests.length) { box.innerHTML = ""; return; }
    box.innerHTML = '<h4 class="ped-mine-title">Meus pedidos</h4>' + myRequests.map(function (r) {
      var st = STATUS[r.status] || STATUS.aguardando;
      return '<div class="ped-row"><div><strong>' + esc(r.game) + "</strong>" +
        '<small>' + esc(r.console) + "</small></div>" +
        '<span class="ped-status ' + st.cls + '">' + st.label + "</span></div>";
    }).join("");
  }

  function submitRequest(e) {
    e.preventDefault();
    var f = new FormData(e.target);
    var game = String(f.get("game") || "").trim();
    var key = gameKey(game);
    if (!key) return;
    var existing = queue.concat(myRequests).filter(function (r) {
      return r.game_key === key && r.status !== "recusado";
    })[0];
    if (existing) {
      if (existing.user_id === user.id) {
        msg(authBox, "Você já pediu esse jogo. Ele está como: " + STATUS[existing.status].label + ".");
      } else {
        msg(authBox, "Esse jogo já foi pedido e está na fila. Apoia o pedido que já existe aqui embaixo, sem repetir.");
      }
      return;
    }
    sb.from("requests").insert({
      user_id: user.id,
      requester_name: displayName(user),
      game: game,
      game_key: key,
      console: String(f.get("console") || "PS2"),
      note: String(f.get("note") || "").trim() || null,
      status: "aguardando"
    }).then(function (r) {
      if (r.error) {
        if (/duplicate|unique/i.test(r.error.message)) {
          msg(authBox, "Esse jogo já foi pedido. Apoia o pedido que já existe na fila, sem repetir.");
          loadAll();
        } else {
          msg(authBox, "Não consegui enviar: " + r.error.message);
        }
        return;
      }
      e.target.reset();
      msg(authBox, "Pedido enviado! O Gean aprova antes de entrar na fila.", true);
      loadAll();
    });
  }

  function renderQueue() {
    if (!queue.length) {
      queueBox.innerHTML = '<p class="ped-muted">Nenhum pedido na fila ainda. Seja o primeiro a pedir um jogo.</p>';
      return;
    }
    queueBox.innerHTML = queue.map(function (r, i) {
      var st = STATUS[r.status] || STATUS.aprovado;
      var count = supports[r.id] || 0;
      var mine = !!mySupports[r.id];
      var own = user && r.user_id === user.id;
      var supportBtn = "";
      if (!own) {
        supportBtn = '<button type="button" class="ped-support' + (mine ? " on" : "") +
          '" data-support="' + r.id + '">' + (mine ? "Apoiado ✓" : "Apoiar") +
          (count ? " · " + count : "") + "</button>";
      } else if (count) {
        supportBtn = '<span class="ped-muted">' + count + (count === 1 ? " apoio" : " apoios") + "</span>";
      }
      var adminBtns = "";
      if (isAdmin) {
        adminBtns = '<span class="ped-admin-btns">' +
          ["aprovado", "em_traducao", "pronto"].map(function (s) {
            return '<button type="button" data-status="' + s + '" data-id="' + r.id + '"' +
              (r.status === s ? ' class="on"' : "") + ">" + STATUS[s].label + "</button>";
          }).join("") + "</span>";
      }
      return '<div class="ped-row"><span class="ped-pos">' + (i + 1) + "</span>" +
        "<div class=\"ped-grow\"><strong>" + esc(r.game) + "</strong>" +
        "<small>" + esc(r.console) + " · pedido por " + esc(r.requester_name || "jogador") + "</small>" +
        adminBtns + "</div>" +
        supportBtn +
        '<span class="ped-status ' + st.cls + '">' + st.label + "</span></div>";
    }).join("");
    queueBox.querySelectorAll("[data-support]").forEach(function (b) {
      b.addEventListener("click", function () { toggleSupport(b.dataset.support); });
    });
    queueBox.querySelectorAll("[data-status]").forEach(function (b) {
      b.addEventListener("click", function () { setStatus(b.dataset.id, b.dataset.status); });
    });
  }

  function toggleSupport(id) {
    if (!user) {
      msg(authBox, "Cria sua conta ou entra com o Google pra apoiar.");
      authBox.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    var q = mySupports[id]
      ? sb.from("supports").delete().eq("request_id", id).eq("user_id", user.id)
      : sb.from("supports").insert({ request_id: id, user_id: user.id });
    q.then(function (r) {
      if (r.error) { msg(authBox, "Não consegui registrar o apoio: " + r.error.message); return; }
      loadAll();
    });
  }

  function setStatus(id, status) {
    sb.from("requests").update({ status: status }).eq("id", id).then(function (r) {
      if (r.error) { msg(adminBox, "Não consegui mudar: " + r.error.message); return; }
      loadAll();
    });
  }

  function renderAdmin() {
    if (!isAdmin) { adminBox.innerHTML = ""; return; }
    var html = '<div class="ped-card ped-admin"><h4>Só o Gean vê: pedidos aguardando aprovação</h4>';
    if (!pending.length) {
      html += '<p class="ped-muted">Nenhum pedido aguardando agora.</p>';
    } else {
      html += pending.map(function (r) {
        return '<div class="ped-row"><div class="ped-grow"><strong>' + esc(r.game) + "</strong>" +
          "<small>" + esc(r.console) + " · pedido por " + esc(r.requester_name || "jogador") +
          (r.note ? " · “" + esc(r.note) + "”" : "") + "</small></div>" +
          '<button type="button" class="ped-ok" data-approve="' + r.id + '">Aprovar</button>' +
          '<button type="button" class="ped-no" data-refuse="' + r.id + '">Recusar</button></div>';
      }).join("");
    }
    adminBox.innerHTML = html + "</div>";
    adminBox.querySelectorAll("[data-approve]").forEach(function (b) {
      b.addEventListener("click", function () { setStatus(b.dataset.approve, "aprovado"); });
    });
    adminBox.querySelectorAll("[data-refuse]").forEach(function (b) {
      b.addEventListener("click", function () { setStatus(b.dataset.refuse, "recusado"); });
    });
  }

  function loadAll() {
    var jobs = [
      sb.from("requests").select("*")
        .in("status", ["aprovado", "em_traducao", "pronto"])
        .order("created_at", { ascending: true }),
      sb.from("supports").select("request_id,user_id")
    ];
    if (user) {
      jobs.push(sb.from("requests").select("*").eq("user_id", user.id)
        .order("created_at", { ascending: true }));
      jobs.push(sb.from("admins").select("user_id").eq("user_id", user.id));
    }
    Promise.all(jobs).then(function (res) {
      queue = res[0].data || [];
      supports = {}; mySupports = {};
      (res[1].data || []).forEach(function (s) {
        supports[s.request_id] = (supports[s.request_id] || 0) + 1;
        if (user && s.user_id === user.id) mySupports[s.request_id] = true;
      });
      myRequests = user && res[2] ? (res[2].data || []) : [];
      isAdmin = !!(user && res[3] && res[3].data && res[3].data.length);
      renderAuth(); renderQueue();
      if (isAdmin) {
        sb.from("requests").select("*").eq("status", "aguardando")
          .order("created_at", { ascending: true })
          .then(function (r) { pending = r.data || []; renderAdmin(); });
      } else {
        renderAdmin();
      }
    }).catch(function () {
      queueBox.innerHTML = '<p class="ped-muted">Não consegui carregar a fila agora. Tenta de novo já já.</p>';
    });
  }

  sb.auth.onAuthStateChange(function (_event, session) {
    user = session ? session.user : null;
    loadAll();
  });
  sb.auth.getSession().then(function (r) {
    user = r.data.session ? r.data.session.user : null;
    loadAll();
  });
})();
