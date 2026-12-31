/* GM Traduções — sistema de pedidos de tradução.
   Conta por e-mail/senha ou login com Google (Firebase Auth, plano gratuito).
   Regras anti-bagunça garantidas no banco (Firestore):
   - 1 pedido por jogo no site inteiro: o documento do pedido tem o nome do
     jogo como identidade, então repetir é impossível; quem quer o mesmo jogo
     apoia o pedido que já existe (1 apoio por conta).
   - Pedido novo nasce "aguardando" e só aparece na fila pública depois
     da aprovação. */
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
      .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
  }
  function el(html) {
    var d = document.createElement("div");
    d.innerHTML = html;
    return d.firstElementChild;
  }

  if (!cfg.apiKey || !cfg.projectId) {
    root.innerHTML =
      '<div class="ped-card ped-soon">' +
      "<h3>Pedidos de tradução abrindo em breve</h3>" +
      "<p>Você vai poder criar sua conta ou entrar com o Google, pedir um jogo " +
      "e acompanhar a fila aqui. Todo pedido passa por aprovação antes de entrar na fila.</p>" +
      "</div>";
    return;
  }

  firebase.initializeApp(cfg);
  var auth = firebase.auth();
  var db = firebase.firestore();
  var user = null, isAdmin = false, queue = [], mySupports = {}, myRequests = [], pending = [];
  var downloadClicks = null; // leitura pública; null = ainda não carregou/sem regras
  var mode = "signup"; // ou "login"

  root.innerHTML =
    '<div id="ped-auth"></div>' +
    '<div id="ped-admin"></div>' +
    '<h3 class="ped-queue-title">Mais baixados</h3>' +
    '<div id="ped-top"><p class="ped-muted">Carregando os mais baixados…</p></div>' +
    '<h3 class="ped-queue-title">Fila de pedidos</h3>' +
    '<div id="ped-queue"><p class="ped-muted">Carregando a fila…</p></div>' +
    '<p class="ped-muted ped-foot">Cada pessoa pode ter um pedido por vez, sem repetir jogo. ' +
    "Se o jogo já estiver na fila, apoia o pedido que já existe. " +
    "Todo pedido passa por aprovação antes de entrar na fila.</p>";

  var authBox = root.querySelector("#ped-auth");
  var adminBox = root.querySelector("#ped-admin");
  var queueBox = root.querySelector("#ped-queue");
  var topBox = root.querySelector("#ped-top");

  // Cliques no botão Baixar de cada jogo: conta no mesmo sistema do app e
  // o total aparece pro público (cartões e lista dos mais baixados).
  // A divisão site/aplicativo continua só no painel do dono.
  function downloadKey(name) {
    var k = gameKey(name);
    if (k === "scooby-doo-e-o-pantano-assombrado-pt-br") return "scooby-doo-pantano-assombrado-pt-br";
    if (k === "mx-unleashed") return "mx-unleashed-pt-br";
    return k;
  }
  function countDownloadClick(game) {
    try {
      var key = downloadKey(game);
      if (!key) return;
      if (key === "scooby-doo-pantano-assombrado-pt-br") game = "Scooby-Doo Pântano Assombrado PT-BR";
      if (key === "mx-unleashed-pt-br") game = "MX Unleashed PT-BR";
      var docPath = "projects/" + cfg.projectId +
        "/databases/(default)/documents/downloadClicks/" + key;
      function inc(n) { return { integerValue: String(n) }; }
      var body = { writes: [{
        update: { name: docPath, fields: { game: { stringValue: game } } },
        updateMask: { fieldPaths: ["game"] },
        updateTransforms: [
          { fieldPath: "clicks", increment: inc(1) },
          { fieldPath: "siteClicks", increment: inc(1) },
          { fieldPath: "appClicks", increment: inc(0) },
          { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }
        ]
      }] };
      // keepalive: a contagem sai mesmo se a página navegar pro download.
      fetch("https://firestore.googleapis.com/v1/projects/" + cfg.projectId +
        "/databases/(default)/documents:commit?key=" + encodeURIComponent(cfg.apiKey), {
        method: "POST", keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      }).catch(function () {});
      if (downloadClicks) {
        var found = null;
        downloadClicks.forEach(function (r) { if (r.id === key) found = r; });
        if (found) { found.clicks = (found.clicks || 0) + 1; found.siteClicks = (found.siteClicks || 0) + 1; }
        else downloadClicks.push({ id: key, game: game, clicks: 1, siteClicks: 1, appClicks: 0 });
        downloadClicks.sort(function (a, b) { return (b.clicks || 0) - (a.clicks || 0); });
        renderTopDownloads(); annotateCards();
      }
    } catch (e) {}
  }
  document.querySelectorAll(".card .btn").forEach(function (a) {
    a.addEventListener("click", function () {
      var card = a.closest(".card");
      var h = card ? card.querySelector("h3") : null;
      if (h) countDownloadClick(h.textContent.trim());
    });
  });
  function clicksOf(key) {
    if (!downloadClicks) return null;
    for (var i = 0; i < downloadClicks.length; i++)
      if (downloadClicks[i].id === key) return downloadClicks[i].clicks || 0;
    return 0;
  }
  function annotateCards() {
    document.querySelectorAll(".card").forEach(function (card) {
      var h = card.querySelector("h3"), btn = card.querySelector(".btn");
      if (!h || !btn) return;
      var n = clicksOf(downloadKey(h.textContent.trim()));
      var tag = card.querySelector(".dl-count");
      if (n === null) { if (tag) tag.remove(); return; }
      if (!tag) {
        tag = document.createElement("p");
        tag.className = "dl-count";
        tag.style.cssText = "margin:8px 0 0;text-align:center;color:#9db8d2;font-size:.85rem;font-weight:700";
        btn.insertAdjacentElement("afterend", tag);
      }
      tag.textContent = "⬇ " + n + (n === 1 ? " clique em Baixar" : " cliques em Baixar");
    });
  }
  function renderTopDownloads() {
    if (!topBox) return;
    if (downloadClicks === null) {
      topBox.innerHTML = '<p class="ped-muted">Contagem aguardando a publicação das regras novas no Firebase.</p>';
      return;
    }
    var top = downloadClicks.filter(function (r) { return (r.clicks || 0) > 0; }).slice(0, 5);
    if (!top.length) {
      topBox.innerHTML = '<p class="ped-muted">Ainda sem cliques contados. Clica em Baixar num jogo pra ele aparecer aqui.</p>';
      return;
    }
    topBox.innerHTML = top.map(function (r, i) {
      return '<div class="ped-row"><div class="ped-row-top"><span class="ped-pos">' + (i + 1) + "</span>" +
        '<div class="ped-grow"><strong>' + esc(r.game || r.id) + "</strong></div>" +
        '<span class="ped-status st-queue">⬇ ' + (r.clicks || 0) + "</span></div></div>";
    }).join("") +
    '<p class="ped-muted">Contagem de cliques no botão Baixar, no site e no aplicativo.</p>';
  }
  function loadDownloadClicks() {
    db.collection("downloadClicks").get().then(function (snap) {
      downloadClicks = [];
      snap.forEach(function (doc) { var d = doc.data(); d.id = doc.id; downloadClicks.push(d); });
      downloadClicks.sort(function (a, b) { return (b.clicks || 0) - (a.clicks || 0); });
      renderTopDownloads(); annotateCards();
      if (isAdmin) renderAdmin();
    }).catch(function () {
      downloadClicks = null; renderTopDownloads(); annotateCards();
      if (isAdmin) renderAdmin();
    });
  }

  function statusAtivo(st) {
    return st === "aguardando" || st === "aprovado" || st === "em_traducao";
  }
  function meuPedidoAtivo() {
    for (var i = 0; i < myRequests.length; i++) {
      if (statusAtivo(myRequests[i].status)) return myRequests[i];
    }
    return null;
  }
  function displayName(u) {
    if (!u) return "";
    return u.displayName || (u.email || "").split("@")[0];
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
      var ativo = isAdmin ? null : meuPedidoAtivo();
      authBox.innerHTML =
        '<div class="ped-card">' +
        '<div class="ped-user"><span>Olá, <strong>' + esc(displayName(user)) + "</strong></span>" +
        '<button type="button" class="ped-link" id="ped-logout">Sair</button></div>' +
        (ativo
          ? '<p class="ped-muted">Você já tem um pedido: <strong>' + esc(ativo.game) +
            "</strong> (" + STATUS[ativo.status].label + "). Cada pessoa pode ter um pedido " +
            "por vez. Quando a tradução ficar pronta, você pode pedir outro jogo.</p>"
          : '<form id="ped-form">' +
        '<label>Nome do jogo<input name="game" required maxlength="80" placeholder="Ex.: The Chronicles of Narnia"></label>' +
        '<p class="ped-muted">Console: <strong>PlayStation 2</strong></p>' +
        '<label>Recado (opcional)<input name="note" maxlength="160" placeholder="Por que esse jogo merece tradução?"></label>' +
        '<button type="submit" class="ped-btn">Enviar pedido</button>' +
        "</form>") +
        '<div id="ped-mine"></div>' +
        "</div>";
      authBox.querySelector("#ped-logout").addEventListener("click", function () { auth.signOut(); });
      var pedForm = authBox.querySelector("#ped-form");
      if (pedForm) pedForm.addEventListener("submit", submitRequest);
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
      auth.signInWithPopup(new firebase.auth.GoogleAuthProvider()).catch(function (e) {
        if (e.code !== "auth/popup-closed-by-user") {
          msg(authBox, "Não consegui abrir o login do Google: " + traduzErro(e.code));
        }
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
      if (mode === "signup") {
        var name = String(f.get("name") || "").trim();
        auth.createUserWithEmailAndPassword(email, password)
          .then(function (cred) { return cred.user.updateProfile({ displayName: name }); })
          .then(function () { renderAuth(); })
          .catch(function (err) { msg(authBox, traduzErro(err.code)); });
      } else {
        auth.signInWithEmailAndPassword(email, password)
          .catch(function (err) { msg(authBox, traduzErro(err.code)); });
      }
    });
  }

  function traduzErro(code) {
    switch (code) {
      case "auth/email-already-in-use": return "Esse e-mail já tem conta. Toca em Entrar.";
      case "auth/invalid-credential":
      case "auth/wrong-password":
      case "auth/user-not-found": return "E-mail ou senha errados.";
      case "auth/weak-password": return "Senha precisa de pelo menos 6 caracteres.";
      case "auth/invalid-email": return "Esse e-mail não parece válido.";
      case "auth/unauthorized-domain":
        return "O domínio do site ainda precisa ser autorizado para o login funcionar.";
      case "auth/account-exists-with-different-credential":
        return "Esse e-mail já tem conta com senha. Entra com e-mail e senha.";
      default: return "Algo deu errado. Tenta de novo já já.";
    }
  }

  function renderMine() {
    var box = authBox.querySelector("#ped-mine");
    if (!box) return;
    if (!myRequests.length) { box.innerHTML = ""; return; }
    box.innerHTML = '<h4 class="ped-mine-title">Meus pedidos</h4>' + myRequests.map(function (r) {
      var st = STATUS[r.status] || STATUS.aguardando;
      return '<div class="ped-row"><div class="ped-row-top"><div class="ped-grow"><strong>' + esc(r.game) + "</strong>" +
        '<small>' + esc(r.console) + "</small></div></div>" +
        '<div class="ped-row-actions"><span class="ped-status ' + st.cls + '">' + st.label + "</span>" +
        (r.status === "recusado" && r.refuseReason ? '<small class="ped-refuse">Motivo: ' + esc(r.refuseReason) + "</small>" : "") +
        '<button type="button" class="ped-link ped-remove" data-remove="' + r.id + '">Remover</button></div></div>';
    }).join("");
    box.querySelectorAll("[data-remove]").forEach(function (b) {
      b.addEventListener("click", function () { removeRequest(b.dataset.remove); });
    });
  }

  function removeRequest(id) {
    if (!window.confirm("Remover esse pedido da lista?")) return;
    db.collection("requests").doc(id).delete().then(loadAll)
      .catch(function () { msg(authBox, "Não consegui remover. Tenta de novo já já."); });
  }

  function submitRequest(e) {
    e.preventDefault();
    var f = new FormData(e.target);
    var game = String(f.get("game") || "").trim();
    var key = gameKey(game);
    if (!key) return;
    var ref = db.collection("requests").doc(key);
    var data = {
      game: game,
      console: "PS2",
      note: String(f.get("note") || "").trim(),
      requesterName: displayName(user),
      userId: user.uid,
      status: "aguardando",
      supportCount: 0,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    };
    function sent() {
      e.target.reset();
      msg(authBox, "Pedido enviado! Agora é só aguardar a aprovação para entrar na fila.", true);
      loadAll();
    }
    function already(doc) {
      if (doc && doc.exists) {
        var r = doc.data();
        if (r.userId === user.uid) {
          msg(authBox, "Você já pediu esse jogo. Ele está como: " + STATUS[r.status].label + ".");
        } else if (r.status === "recusado") {
          msg(authBox, "Esse jogo já foi pedido antes e foi recusado.");
        } else if (r.status === "aguardando") {
          msg(authBox, "Esse jogo já foi pedido e está aguardando aprovação. Sem repetir.");
        } else {
          msg(authBox, "Esse jogo já está na fila. Apoia o pedido que já existe aqui embaixo, sem repetir.");
        }
      } else {
        // Existe mas a pessoa não pode ver: está aguardando aprovação.
        msg(authBox, "Esse jogo já foi pedido e está aguardando aprovação. Sem repetir.");
      }
    }
    function limiteAtingido(r) {
      msg(authBox, "Você já tem um pedido: " + r.game + " (" + STATUS[r.status].label +
        "). Um pedido por vez: quando a tradução ficar pronta, você pode pedir outro jogo.");
      loadAll();
    }
    function confereLimite() {
      return db.collection("requests").where("userId", "==", user.uid).get()
        .then(function (snap) {
          var achado = null;
          snap.forEach(function (doc) {
            var r = doc.data();
            if (!achado && statusAtivo(r.status)) achado = r;
          });
          return achado;
        });
    }
    if (isAdmin) {
      // Dono consegue ler tudo: confere antes para não sobrescrever pedido alheio.
      ref.get().then(function (doc) {
        if (doc.exists) { already(doc); return null; }
        return ref.set(data).then(sent);
      }).catch(function () {
        msg(authBox, "Não consegui enviar. Confere a internet e tenta de novo.");
      });
      return;
    }
    // Limite: um pedido ativo por pessoa. Confere os próprios pedidos antes
    // de enviar (consulta permitida) e cria pedido + trava no mesmo lote,
    // para as regras do servidor barrarem um segundo pedido ativo.
    confereLimite().then(function (ativo) {
      if (ativo) { limiteAtingido(ativo); return; }
      var batch = db.batch();
      batch.set(ref, data);
      batch.set(db.collection("requestLocks").doc(user.uid), {
        requestId: key,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
      batch.commit().then(sent).catch(function () {
        // Regras novas ainda não publicadas: a trava é negada e o lote cai.
        // Sem pedido ativo, tenta do jeito antigo; se o jogo já foi pedido,
        // a criação é negada e nada é sobrescrito.
        confereLimite().then(function (ativo2) {
          if (ativo2) { limiteAtingido(ativo2); return; }
          ref.set(data).then(sent).catch(function () {
            ref.get().then(already).catch(function () { already(null); });
          });
        }).catch(function () {
          msg(authBox, "Não consegui enviar. Confere a internet e tenta de novo.");
        });
      });
    }).catch(function () {
      msg(authBox, "Não consegui enviar. Confere a internet e tenta de novo.");
    });
  }

  function renderQueue() {
    if (!queue.length) {
      queueBox.innerHTML = '<p class="ped-muted">Nenhum pedido na fila ainda. Seja o primeiro a pedir um jogo.</p>';
      return;
    }
    queueBox.innerHTML = queue.map(function (r, i) {
      var st = STATUS[r.status] || STATUS.aprovado;
      var count = r.supportCount || 0;
      var mine = !!mySupports[r.id];
      var own = user && r.userId === user.uid;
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
      return '<div class="ped-row"><div class="ped-row-top"><span class="ped-pos">' + (i + 1) + "</span>" +
        "<div class=\"ped-grow\"><strong>" + esc(r.game) + "</strong>" +
        "<small>" + esc(r.console) + " · pedido por " + esc(r.requesterName || "jogador") + "</small></div></div>" +
        '<div class="ped-row-actions">' + supportBtn +
        '<span class="ped-status ' + st.cls + '">' + st.label + "</span>" +
        (r.status === "recusado" && r.refuseReason ? '<small class="ped-refuse">Motivo: ' + esc(r.refuseReason) + "</small>" : "") +
        ((isAdmin || own) ? '<button type="button" class="ped-link ped-remove" data-remove="' + r.id + '">Remover</button>' : "") +
        adminBtns + "</div></div>";
    }).join("");
    queueBox.querySelectorAll("[data-support]").forEach(function (b) {
      b.addEventListener("click", function () { toggleSupport(b.dataset.support); });
    });
    queueBox.querySelectorAll("[data-status]").forEach(function (b) {
      b.addEventListener("click", function () { setStatus(b.dataset.id, b.dataset.status); });
    });
    queueBox.querySelectorAll("[data-remove]").forEach(function (b) {
      b.addEventListener("click", function () { removeRequest(b.dataset.remove); });
    });
  }

  function toggleSupport(id) {
    if (!user) {
      msg(authBox, "Cria sua conta ou entra com o Google pra apoiar.");
      authBox.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    var ref = db.collection("requests").doc(id);
    var supRef = ref.collection("supports").doc(user.uid);
    db.runTransaction(function (tx) {
      return tx.get(supRef).then(function (doc) {
        if (doc.exists) {
          tx.delete(supRef);
          tx.update(ref, { supportCount: firebase.firestore.FieldValue.increment(-1) });
        } else {
          tx.set(supRef, { uid: user.uid, createdAt: firebase.firestore.FieldValue.serverTimestamp() });
          tx.update(ref, { supportCount: firebase.firestore.FieldValue.increment(1) });
        }
      });
    }).then(loadAll).catch(function () {
      msg(authBox, "Não consegui registrar o apoio. Tenta de novo já já.");
    });
  }

  function setStatus(id, status, refuseReason) {
    var data = {
      status: status,
      refuseReason: status === "recusado" ? (refuseReason || "") : "",
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    };
    if (status === "aprovado" && pending.some(function (r) { return r.id === id; })) data.approvedAt = firebase.firestore.FieldValue.serverTimestamp();
    db.collection("requests").doc(id).update(data)
      .then(loadAll)
      .catch(function () { msg(adminBox, "Não consegui mudar o status."); });
  }

  function renderAdmin() {
    if (!isAdmin) { adminBox.innerHTML = ""; return; }
    var html = '<div class="ped-card ped-admin"><h4>Pedidos aguardando aprovação</h4>';
    if (!pending.length) {
      html += '<p class="ped-muted">Nenhum pedido aguardando agora.</p>';
    } else {
      html += pending.map(function (r) {
        return '<div class="ped-row"><div class="ped-row-top"><div class="ped-grow"><strong>' + esc(r.game) + "</strong>" +
          "<small>" + esc(r.console) + " · pedido por " + esc(r.requesterName || "jogador") +
          (r.note ? " · “" + esc(r.note) + "”" : "") + "</small></div></div>" +
          '<div class="ped-row-actions"><button type="button" class="ped-ok" data-approve="' + r.id + '">Aprovar</button>' +
          '<button type="button" class="ped-no" data-refuse="' + r.id + '">Recusar</button>' +
          '<button type="button" class="ped-link ped-remove" data-remove="' + r.id + '">Remover</button></div></div>';
      }).join("");
    }
    html += '<h4 style="margin-top:20px">Cliques no botão Baixar</h4>' +
      '<p class="ped-muted">O total aparece pro público nos cartões e nos Mais baixados. A divisão site/aplicativo só você vê. São cliques no botão Baixar, não downloads concluídos nem quantidade de pessoas.</p>';
    if (downloadClicks === null) {
      html += '<p class="ped-muted">Contagem aguardando a publicação das regras novas no Firebase.</p>';
    } else if (!downloadClicks.length) {
      html += '<p class="ped-muted">Nenhum clique contado ainda.</p>';
    } else {
      html += downloadClicks.map(function (r) {
        return '<div class="ped-row"><div class="ped-row-top"><div class="ped-grow"><strong>' +
          esc(r.game || r.id) + '</strong><small>Site: ' + (r.siteClicks || 0) +
          ' · Aplicativo: ' + (r.appClicks || 0) + '</small></div>' +
          '<span class="ped-status st-queue">' + (r.clicks || 0) + '</span></div></div>';
      }).join("");
    }
    adminBox.innerHTML = html + "</div>";
    adminBox.querySelectorAll("[data-approve]").forEach(function (b) {
      b.addEventListener("click", function () { setStatus(b.dataset.approve, "aprovado"); });
    });
    adminBox.querySelectorAll("[data-remove]").forEach(function (b) {
      b.addEventListener("click", function () { removeRequest(b.dataset.remove); });
    });
    adminBox.querySelectorAll("[data-refuse]").forEach(function (b) {
      b.addEventListener("click", function () {
        var reason = window.prompt("Motivo da recusa (a pessoa vai ver):", "");
        if (reason === null) return;
        if (!reason.trim()) { msg(adminBox, "Escreve o motivo da recusa."); return; }
        setStatus(b.dataset.refuse, "recusado", reason.trim());
      });
    });
  }

  function docsToList(snap) {
    var out = [];
    snap.forEach(function (doc) {
      var d = doc.data();
      d.id = doc.id;
      out.push(d);
    });
    function queueTime(r) {
      var ap = r.approvedAt && r.approvedAt.toMillis ? r.approvedAt.toMillis() : 0;
      var up = r.updatedAt && r.updatedAt.toMillis ? r.updatedAt.toMillis() : 0;
      var cr = r.createdAt && r.createdAt.toMillis ? r.createdAt.toMillis() : 0;
      if (ap > 0 && up > 0 && ap > up) ap = up;
      return ap || up || cr;
    }
    out.sort(function (a, b) { return queueTime(a) - queueTime(b); });
    return out;
  }

  function loadAll() {
    var jobs = [
      db.collection("requests")
        .where("status", "in", ["aprovado", "em_traducao", "pronto"]).get()
    ];
    if (user) {
      jobs.push(db.collection("requests").where("userId", "==", user.uid).get());
      jobs.push(db.collectionGroup("supports").where("uid", "==", user.uid).get()
        .catch(function () { return null; }));
    }
    Promise.all(jobs).then(function (res) {
      queue = docsToList(res[0]);
      myRequests = user && res[1] ? docsToList(res[1]) : [];
      // Painel só do dono: e-mail do Gean verificado. Sem caminho alternativo.
      isAdmin = !!(user && user.emailVerified &&
        (user.email || "").toLowerCase() === "gean.smith1233211@gmail.com");
      mySupports = {};
      if (user && res[2]) {
        res[2].forEach(function (doc) { mySupports[doc.ref.parent.parent.id] = true; });
      }
      renderAuth(); renderQueue(); loadDownloadClicks();
      if (isAdmin) {
        db.collection("requests").where("status", "==", "aguardando").get()
          .then(function (snap) { pending = docsToList(snap); renderAdmin(); });
      } else {
        renderAdmin();
      }
    }).catch(function () {
      queueBox.innerHTML = '<p class="ped-muted">Não consegui carregar a fila agora. Tenta de novo já já.</p>';
    });
  }

  function touchPresence() {
    if (!user) return;
    db.collection("users").doc(user.uid).set({
      name: displayName(user), email: user.email || "",
      lastActive: firebase.firestore.FieldValue.serverTimestamp()
    }, { merge: true }).catch(function () {});
  }
  auth.onAuthStateChanged(function (u) {
    user = u;
    touchPresence();
    loadAll();
  });
  setInterval(function () { touchPresence(); if (user) loadAll(); }, 30000);
})();
