/* ============================================================
   NÚCLEO COMPARTILHADO — sessão, tema, perfil, chamadas e avisos.
   Usado por todas as páginas logadas.
   ============================================================ */
(function (global) {
  'use strict';

  var TOKEN_KEY = 'bs.token', USER_KEY = 'bs.user', THEME_KEY = 'bs.theme';

  function token() { return localStorage.getItem(TOKEN_KEY) || ''; }
  function user()  { return localStorage.getItem(USER_KEY) || ''; }
  function setSession(t, u) { localStorage.setItem(TOKEN_KEY, t); localStorage.setItem(USER_KEY, u); }
  function clearSession() { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(USER_KEY); }

  function requireLogin() {
    if (!token()) { location.replace('/login.html?next=' + encodeURIComponent(location.pathname)); return false; }
    return true;
  }
  function logout() { clearSession(); location.replace('/login.html'); }

  // -------------------------------------------------------- chamadas
  async function api(method, path, body) {
    var opt = { method: method, headers: { Authorization: 'Bearer ' + token() } };
    if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    var res = await fetch(path, opt);
    if (res.status === 401) { clearSession(); location.replace('/login.html'); throw new Error('Sessão expirada'); }
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) throw new Error((data && data.error) || ('Erro ' + res.status));
    return data;
  }
  async function apiText(path) {
    var res = await fetch(path, { headers: { Authorization: 'Bearer ' + token() } });
    if (res.status === 401) { clearSession(); location.replace('/login.html'); throw new Error('Sessão expirada'); }
    return res.text();
  }

  // -------------------------------------------------------- avisos
  function toast(msg, kind) {
    var wrap = document.querySelector('.toast-wrap');
    if (!wrap) { wrap = document.createElement('div'); wrap.className = 'toast-wrap'; document.body.appendChild(wrap); }
    var t = document.createElement('div');
    t.className = 'toast';
    if (kind === 'bad')  t.style.background = 'var(--bad)';
    if (kind === 'ok')   t.style.background = 'var(--ok)';
    if (kind) t.style.color = '#fff';
    t.textContent = msg;
    wrap.appendChild(t);
    setTimeout(function () { t.style.opacity = '0'; t.style.transition = 'opacity .3s'; setTimeout(function () { t.remove(); }, 300); }, 2600);
  }

  // -------------------------------------------------------- tema
  function applyTheme(mode) {
    document.documentElement.setAttribute('data-theme', mode === 'dark' ? 'dark' : 'light');
    localStorage.setItem(THEME_KEY, mode);
    var b = document.getElementById('themeBtn');
    if (b) {
      b.innerHTML = mode === 'dark' ? sunIcon() : moonIcon();
      b.setAttribute('aria-label', mode === 'dark' ? 'Mudar para modo claro' : 'Mudar para modo escuro');
      b.title = mode === 'dark' ? 'Modo claro' : 'Modo escuro';
    }
  }
  function currentTheme() { return localStorage.getItem(THEME_KEY) || 'light'; }
  function toggleTheme() {
    var next = currentTheme() === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    if (token()) api('POST', '/api/profile', { theme: next }).catch(function () {});
  }
  function initTheme() { applyTheme(currentTheme()); }

  function moonIcon() { return '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>'; }
  function sunIcon()  { return '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>'; }

  // -------------------------------------------------------- perfil
  var _profile = null;
  async function profile(force) {
    if (_profile && !force) return _profile;
    _profile = await api('GET', '/api/profile');
    if (_profile.theme && !localStorage.getItem(THEME_KEY)) applyTheme(_profile.theme);
    return _profile;
  }
  function initials(name) {
    var p = String(name || '?').trim().split(/\s+/);
    return ((p[0] || '?')[0] + (p[1] ? p[1][0] : '')).toUpperCase();
  }
  function avatarHtml(p, cls) {
    var c = 'avatar' + (cls ? ' ' + cls : '');
    if (p && p.avatar) return '<div class="' + c + '"><img src="' + p.avatar + '" alt=""></div>';
    var bg = (p && p.accent) || 'var(--accent)';
    return '<div class="' + c + '" style="background:' + bg + '">' + initials(p && (p.displayName || p.user)) + '</div>';
  }

  // -------------------------------------------------------- cabeçalho
  var _activeTab = null;
  async function mountHeader(active) {
    if (active) _activeTab = active; else active = _activeTab;
    var host = document.getElementById('masthead');
    if (!host) return null;
    var p;
    try { p = await profile(); } catch (e) { return null; }
    var admin = p.role === 'admin';
    host.innerHTML =
      '<div class="masthead-in">' +
        '<div class="brand">' +
          '<div class="brand-mark">B</div>' +
          '<div><div class="brand-name">Baccarat Sinal</div><div class="brand-sub">Leitura de mesa</div></div>' +
        '</div>' +
        '<nav class="nav">' +
          link('/index.html', 'Mesa', active) +
          link('/comunidade.html', 'Comunidade', active) +
          (admin ? link('/admin.html', 'Administração', active) : '') +
          link('/intro.html', 'Como funciona', active) +
        '</nav>' +
        '<div class="spacer"></div>' +
        '<button class="icon-btn" id="themeBtn" type="button"></button>' +
        '<button class="btn btn-ghost btn-sm" id="profileBtn" style="gap:9px;padding-left:5px">' +
          avatarHtml(p) + '<span>' + escapeHtml(p.displayName) + '</span>' +
        '</button>' +
      '</div>';
    applyTheme(currentTheme());
    document.getElementById('themeBtn').addEventListener('click', toggleTheme);
    document.getElementById('profileBtn').addEventListener('click', openProfile);
    return p;
  }

  function link(href, label, active) {
    var on = active === href ? ' class="on"' : '';
    return '<a href="' + href + '"' + on + '>' + label + '</a>';
  }

  // -------------------------------------------------------- perfil (diálogo)
  async function openProfile() {
    var p = await profile(true);
    var ov = document.createElement('div');
    ov.className = 'overlay';
    ov.innerHTML =
      '<div class="modal">' +
        '<div class="eyebrow">Perfil</div>' +
        '<h2 style="margin:6px 0 20px">Como você aparece</h2>' +
        '<div class="pf-top">' +
          '<div id="pvAvatar">' + avatarHtml(p, 'avatar-xl') + '</div>' +
          '<div class="pf-photo-actions">' +
            '<label class="btn btn-sm" for="pfFile">Escolher foto</label>' +
            '<input type="file" id="pfFile" accept="image/png,image/jpeg,image/webp,image/*" class="sr-only">' +
            (p.avatar ? '<button class="btn btn-sm btn-ghost" id="pfRemove" type="button">Remover foto</button>' : '') +
          '</div>' +
        '</div>' +
        '<label class="field" style="margin-bottom:16px"><span>Nome de exibição</span>' +
          '<input type="text" id="pfName" maxlength="28" autocomplete="nickname" value="' + escapeHtml(p.displayName) + '"></label>' +
        '<label class="field" style="margin-bottom:20px"><span>Cor do seu círculo</span>' +
          '<input type="color" id="pfAccent" value="' + escapeHtml(p.accent) + '" style="height:44px;padding:4px"></label>' +
        '<div class="notice" style="margin-bottom:20px">Usuário <strong>' + escapeHtml(p.user) + '</strong> · perfil <strong>' + (p.role === 'admin' ? 'administrador' : 'jogador') + '</strong></div>' +
        '<div class="pf-actions">' +
          '<button class="btn" id="pfExit" type="button">Sair da conta</button>' +
          '<div class="spacer"></div>' +
          '<button class="btn" id="pfCancel" type="button">Cancelar</button>' +
          '<button class="btn btn-primary" id="pfSave" type="button">Salvar</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(ov);
    var pending = { avatar: undefined };

    ov.addEventListener('click', function (e) { if (e.target === ov) ov.remove(); });
    ov.querySelector('#pfCancel').addEventListener('click', function () { ov.remove(); });
    ov.querySelector('#pfExit').addEventListener('click', logout);
    ov.querySelector('#pfAccent').addEventListener('input', function () {
      var a = ov.querySelector('#pvAvatar .avatar');
      if (a && !a.querySelector('img')) a.style.background = this.value;
    });
    ov.querySelector('#pfFile').addEventListener('change', function () {
      var f = this.files && this.files[0];
      if (!f) return;
      var save = ov.querySelector('#pfSave');
      save.disabled = true; save.textContent = 'Processando foto…';
      shrinkImage(f, 256, function (dataUrl) {
        pending.avatar = dataUrl;
        ov.querySelector('#pvAvatar').innerHTML = '<div class="avatar avatar-lg"><img src="' + dataUrl + '" alt=""></div>';
        save.disabled = false; save.textContent = 'Salvar';
      }, function (msg) {
        toast(msg, 'bad');
        save.disabled = false; save.textContent = 'Salvar';
      });
    });
    var rm = ov.querySelector('#pfRemove');
    if (rm) rm.addEventListener('click', function () {
      pending.avatar = null;
      ov.querySelector('#pvAvatar').innerHTML = avatarHtml({ displayName: ov.querySelector('#pfName').value, accent: ov.querySelector('#pfAccent').value }, 'avatar-xl');
    });
    ov.querySelector('#pfSave').addEventListener('click', async function () {
      var name = ov.querySelector('#pfName').value.trim();
      if (!name) { toast('Escreva um nome.', 'bad'); ov.querySelector('#pfName').focus(); return; }
      this.disabled = true; this.textContent = 'Salvando…';
      var patch = { displayName: name, accent: ov.querySelector('#pfAccent').value };
      if (pending.avatar !== undefined) patch.avatar = pending.avatar;
      try {
        _profile = await api('POST', '/api/profile', patch);
        if (pending.avatar && !_profile.avatar) throw new Error('A foto foi recusada pelo servidor.');
        toast('Perfil salvo');
        ov.remove();
        await mountHeader();
      } catch (e) { toast(e.message, 'bad'); this.disabled = false; this.textContent = 'Salvar'; }
    });
    document.addEventListener('keydown', function esc(e) {
      if (e.key === 'Escape') { ov.remove(); document.removeEventListener('keydown', esc); }
    });
  }

  // Reduz a foto para caber com folga no limite do servidor.
  //
  // Lê o arquivo como data: URL (FileReader), e não como blob: URL. A política
  // de conteúdo do servidor só libera imagens 'self' e data:, então uma URL
  // blob: era bloqueada em silêncio: o onload nunca disparava, a prévia não
  // aparecia e a foto nunca chegava a ser enviada — sem nenhum erro na tela.
  function shrinkImage(file, size, done, fail) {
    fail = fail || function () {};
    if (!file || !/^image\//.test(file.type || 'image/')) { fail('Escolha um arquivo de imagem.'); return; }
    if (file.size > 25 * 1024 * 1024) { fail('Imagem grande demais (máx. 25 MB).'); return; }
    var fr = new FileReader();
    fr.onerror = function () { fail('Não consegui ler esse arquivo.'); };
    fr.onload = function () {
      var img = new Image();
      img.onerror = function () {
        fail('Formato não suportado neste navegador. Use JPG, PNG ou WEBP.');
      };
      img.onload = function () {
        try {
          var c = document.createElement('canvas'); c.width = c.height = size;
          var g = c.getContext('2d');
          g.fillStyle = '#fff'; g.fillRect(0, 0, size, size);
          var s = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
          var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
          g.drawImage(img, (w - s) / 2, (h - s) / 2, s, s, 0, 0, size, size);
          done(c.toDataURL('image/jpeg', 0.84));
        } catch (e) { fail('Não consegui processar a imagem.'); }
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  }

  // -------------------------------------------------------- utilidades
  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pct(v, digits) {
    if (v == null || isNaN(v)) return '—';
    return (v * 100).toFixed(digits == null ? 1 : digits).replace('.', ',') + '%';
  }
  function timeAgo(iso) {
    if (!iso) return '—';
    var s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return 'agora';
    if (s < 3600) return Math.floor(s / 60) + ' min';
    if (s < 86400) return Math.floor(s / 3600) + ' h';
    return Math.floor(s / 86400) + ' d';
  }
  function hhmm(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  global.App = {
    token: token, user: user, setSession: setSession, clearSession: clearSession,
    requireLogin: requireLogin, logout: logout,
    api: api, apiText: apiText, toast: toast,
    initTheme: initTheme, applyTheme: applyTheme, toggleTheme: toggleTheme, currentTheme: currentTheme,
    profile: profile, avatarHtml: avatarHtml, initials: initials, mountHeader: mountHeader, openProfile: openProfile,
    escapeHtml: escapeHtml, pct: pct, timeAgo: timeAgo, hhmm: hhmm
  };
})(window);
