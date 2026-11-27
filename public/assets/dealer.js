/* ============================================================
   DEALER — ilustração viva da tela de login.

   Uma crupiê em vetor que reage a quem está entrando. O rosto inteiro se
   mexe, não só os olhos: a cabeça vira e inclina, as sobrancelhas sobem e
   franzem, a boca muda de forma, as bochechas coram e ela respira.

   Como a virada de cabeça parece 3D num desenho plano: paralaxe em camadas.
   Quando ela vira para um lado, os traços do rosto andam mais, a franja anda
   menos, as orelhas andam para o lado oposto e o coque atrás anda ao
   contrário. O olho lê isso como uma cabeça girando, não como um desenho
   deslizando.

   Todo movimento é uma mola (massa, rigidez, amortecimento), não uma
   transição CSS: o rosto acelera, passa um tico do ponto e assenta, como
   carne e osso. Um laço de requestAnimationFrame integra as molas e para
   sozinho quando a aba fica escondida.

   API (a mesma que o login já usava, mais duas):
     Dealer.mount(elemento)
     Dealer.look(progresso 0..1)   -> rosto acompanha o texto do campo
     Dealer.focus(true|false)      -> atenção num campo / volta a observar
     Dealer.key()                  -> reação curta a cada tecla
     Dealer.react('ok' | 'erro')   -> reação ao resultado do login
     Dealer.idle()                 -> volta à expressão neutra
     Dealer.cover()                -> sem efeito (mantida por compatibilidade)
   ============================================================ */
(function (global) {
  'use strict';

  var SVG = `
<svg id="dl-svg" viewBox="0 0 320 320" xmlns="http://www.w3.org/2000/svg" role="img"
     aria-label="Ilustração de uma crupiê que acompanha o preenchimento do formulário">
  <defs>
    <linearGradient id="dl-dress" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%"  stop-color="#a42a3c"/>
      <stop offset="100%" stop-color="#7c1626"/>
    </linearGradient>
    <linearGradient id="dl-hair" x1="0" y1="0" x2="0.3" y2="1">
      <stop offset="0%"  stop-color="#3a2c2a"/>
      <stop offset="55%" stop-color="#231a19"/>
      <stop offset="100%" stop-color="#171110"/>
    </linearGradient>
    <linearGradient id="dl-skin" x1="0.2" y1="0" x2="0.8" y2="1">
      <stop offset="0%"  stop-color="#fbe2cd"/>
      <stop offset="100%" stop-color="#f2cdaf"/>
    </linearGradient>
    <radialGradient id="dl-blush" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0%"  stop-color="#f08a8f" stop-opacity="0.75"/>
      <stop offset="100%" stop-color="#f08a8f" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="dl-shade" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0%"  stop-color="#c98e6f" stop-opacity="0.28"/>
      <stop offset="100%" stop-color="#c98e6f" stop-opacity="0"/>
    </radialGradient>
    <clipPath id="dl-clip-eye-l"><ellipse cx="135" cy="150" rx="15" ry="11.5"/></clipPath>
    <clipPath id="dl-clip-eye-r"><ellipse cx="185" cy="150" rx="15" ry="11.5"/></clipPath>
    <clipPath id="dl-clip-face"><path d="M104 133 C104 96 128 74 160 74 C192 74 216 96 216 133 C216 168 196 200 160 200 C124 200 104 168 104 133 Z"/></clipPath>
  </defs>

  <!-- ombros / vestido com gola mandarim (respira) -->
  <g id="dl-body">
    <path d="M52 320 C54 268 86 240 122 231 L160 224 L198 231 C234 240 266 268 268 320 Z" fill="url(#dl-dress)"/>
    <path d="M122 231 L160 252 L198 231 L191 228 L160 243 L129 228 Z" fill="#fdf7f0" opacity="0.92"/>
    <path d="M136 226 C144 240 152 248 160 252 C168 248 176 240 184 226 L176 223 L160 240 L144 223 Z" fill="url(#dl-skin)"/>
    <path d="M139 222 C146 234 153 241 160 245 C167 241 174 234 181 222 L188 226 C179 242 170 251 160 256 C150 251 141 242 132 226 Z" fill="#fdf7f0"/>
    <path d="M139 222 C146 234 153 241 160 245 C167 241 174 234 181 222" fill="none" stroke="#c9a34e" stroke-width="2.2" stroke-linecap="round"/>
    <circle cx="160" cy="262" r="4.2" fill="#c9a34e"/>
    <circle cx="160" cy="262" r="1.6" fill="#8d6c26"/>
  </g>

  <!-- pescoço (a sombra do queixo anda com a cabeça) -->
  <path d="M141 196 L141 224 C141 234 179 234 179 224 L179 196 Z" fill="#eebf9f"/>
  <ellipse id="dl-chin-shadow" cx="160" cy="203" rx="22" ry="7" fill="#d9a584" opacity=".55"/>

  <g id="dl-head">
    <!-- camada de trás: coque (anda ao contrário da virada) -->
    <g id="dl-bun">
      <ellipse cx="160" cy="52" rx="30" ry="25" fill="url(#dl-hair)"/>
      <path d="M143 44 C150 36 170 36 177 44" stroke="#4a3836" stroke-width="2" fill="none" opacity=".7"/>
      <rect x="176" y="40" width="34" height="3.4" rx="1.7" fill="#c9a34e" transform="rotate(-22 176 40)"/>
      <circle cx="209" cy="27" r="4.6" fill="#c9a34e"/>
      <circle cx="209" cy="27" r="1.8" fill="#8d6c26"/>
    </g>

    <!-- orelhas (andam para o lado oposto; a do lado da virada encolhe) -->
    <g id="dl-ear-l">
      <ellipse cx="100" cy="152" rx="9" ry="13" fill="#f2cdaf"/>
      <path d="M99 145 C95 149 96 157 100 160" stroke="#dcaa8a" stroke-width="1.6" fill="none" stroke-linecap="round"/>
      <circle cx="100" cy="163" r="2.6" fill="#c9a34e"/>
    </g>
    <g id="dl-ear-r">
      <ellipse cx="220" cy="152" rx="9" ry="13" fill="#f2cdaf"/>
      <path d="M221 145 C225 149 224 157 220 160" stroke="#dcaa8a" stroke-width="1.6" fill="none" stroke-linecap="round"/>
      <circle cx="220" cy="163" r="2.6" fill="#c9a34e"/>
    </g>

    <!-- rosto -->
    <g id="dl-face">
      <path d="M104 133 C104 96 128 74 160 74 C192 74 216 96 216 133 C216 168 196 200 160 200 C124 200 104 168 104 133 Z" fill="url(#dl-skin)"/>
      <!-- sombra lateral: cresce no lado que se afasta quando ela vira -->
      <g clip-path="url(#dl-clip-face)">
        <ellipse id="dl-side-shade" cx="104" cy="140" rx="26" ry="70" fill="url(#dl-shade)" opacity="0"/>
      </g>
    </g>

    <!-- traços (a camada que mais anda) -->
    <g id="dl-features">
      <path id="dl-brow-l" d="M121 129 C127 123 142 122 149 127" stroke="#2b2120" stroke-width="4.2" stroke-linecap="round" fill="none"/>
      <path id="dl-brow-r" d="M171 127 C178 122 193 123 199 129" stroke="#2b2120" stroke-width="4.2" stroke-linecap="round" fill="none"/>

      <g id="dl-eyes">
        <ellipse cx="135" cy="150" rx="15" ry="11.5" fill="#ffffff"/>
        <ellipse cx="185" cy="150" rx="15" ry="11.5" fill="#ffffff"/>
        <g clip-path="url(#dl-clip-eye-l)">
          <g id="dl-pupil-l">
            <circle cx="135" cy="150" r="7.4" fill="#33221e"/>
            <circle cx="135" cy="150" r="3.4" fill="#120b09"/>
            <circle cx="132.2" cy="146.6" r="2.5" fill="#ffffff" opacity=".95"/>
            <circle cx="138.4" cy="153.2" r="1.1" fill="#ffffff" opacity=".6"/>
          </g>
          <ellipse id="dl-lid-l" cx="135" cy="138.5" rx="16" ry="0" fill="#f6d3b6"/>
          <ellipse id="dl-lower-l" cx="135" cy="161.5" rx="16" ry="0" fill="#f6d3b6"/>
        </g>
        <g clip-path="url(#dl-clip-eye-r)">
          <g id="dl-pupil-r">
            <circle cx="185" cy="150" r="7.4" fill="#33221e"/>
            <circle cx="185" cy="150" r="3.4" fill="#120b09"/>
            <circle cx="182.2" cy="146.6" r="2.5" fill="#ffffff" opacity=".95"/>
            <circle cx="188.4" cy="153.2" r="1.1" fill="#ffffff" opacity=".6"/>
          </g>
          <ellipse id="dl-lid-r" cx="185" cy="138.5" rx="16" ry="0" fill="#f6d3b6"/>
          <ellipse id="dl-lower-r" cx="185" cy="161.5" rx="16" ry="0" fill="#f6d3b6"/>
        </g>
        <path id="dl-lash-l" d="M120 150 C124 140 146 140 150 150" stroke="#2b2120" stroke-width="3" fill="none" stroke-linecap="round"/>
        <path id="dl-lash-r" d="M170 150 C174 140 196 140 200 150" stroke="#2b2120" stroke-width="3" fill="none" stroke-linecap="round"/>
      </g>

      <path id="dl-nose" d="M160 155 C157 164 156 169 160 171 C163 171 164 169 163 167" stroke="#dba883" stroke-width="2.6" fill="none" stroke-linecap="round"/>

      <g id="dl-cheeks" opacity=".55">
        <ellipse cx="124" cy="170" rx="14" ry="8.5" fill="url(#dl-blush)"/>
        <ellipse cx="196" cy="170" rx="14" ry="8.5" fill="url(#dl-blush)"/>
      </g>

      <path id="dl-mouth" d="M149 180 C154 187 166 187 171 180" stroke="#b5485a" stroke-width="3.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    </g>

    <!-- camada da frente: franja e mechas (andam menos que os traços) -->
    <g id="dl-hairfront">
      <path d="M103 137 C99 98 124 68 160 68 C196 68 221 98 217 137 C214 120 208 108 200 101
               C188 112 172 117 160 117 C148 117 132 112 120 101 C112 108 106 120 103 137 Z" fill="url(#dl-hair)"/>
      <path d="M120 101 C133 113 148 118 160 118 C155 106 143 96 128 92 Z" fill="#2b2120"/>
      <path d="M200 101 C187 113 172 118 160 118 C165 106 177 96 192 92 Z" fill="#2b2120"/>
      <path d="M106 130 C103 152 105 170 110 182 C106 162 106 144 109 128 Z" fill="url(#dl-hair)"/>
      <path d="M214 130 C217 152 215 170 210 182 C214 162 214 144 211 128 Z" fill="url(#dl-hair)"/>
    </g>
  </g>
</svg>`;

  // ------------------------------------------------------------ molas
  // Cada canal é uma mola criticamente pouco amortecida: chega rápido, passa
  // um pouquinho e assenta. k = rigidez, c = amortecimento.
  function Spring(x, k, c) { this.x = x; this.v = 0; this.t = x; this.k = k; this.c = c; }
  Spring.prototype.step = function (dt) {
    var a = this.k * (this.t - this.x) - this.c * this.v;
    this.v += a * dt; this.x += this.v * dt;
  };
  Spring.prototype.rest = function () { return Math.abs(this.t - this.x) < 1e-3 && Math.abs(this.v) < 1e-3; };

  var S = {
    turn:  new Spring(0, 90, 15),    // -1 esquerda .. 1 direita (virada da cabeça)
    lookY: new Spring(0, 90, 15),    // -1 cima .. 1 baixo
    eyeX:  new Spring(0, 260, 26),   // olhos vão na frente da cabeça
    eyeY:  new Spring(0, 260, 26),
    tilt:  new Spring(0, 70, 11),    // graus
    nod:   new Spring(0, 220, 13),   // px (aceno)
    brow:  new Spring(0, 160, 16),   // -1 franze .. 1 ergue
    smile: new Spring(0.35, 120, 16),// -1 bravo .. 1 sorriso aberto
    open:  new Spring(0, 140, 18),   // boca aberta 0..1
    blush: new Spring(0.35, 40, 12),
    squint:new Spring(0, 120, 16)    // olhos apertados de sorriso
  };

  var el = {};
  var st = {
    mounted: false, focused: false, progress: 0.5, lastInput: 0,
    blink: 0, blinkUntil: 0, nextBlink: 0,
    pointer: null, pointerAt: 0, nextWander: 0,
    raf: 0, last: 0, t0: 0, reactUntil: 0,
    reduce: false
  };

  function q(id) { return document.getElementById(id); }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function f(n) { return Math.round(n * 100) / 100; }

  // ------------------------------------------------------------ formas
  // Boca desenhada a partir de parâmetros, para poder interpolar qualquer
  // expressão (sorriso, neutro, bravo, aberta) sem trocar de caminho.
  function mouthPath(s, o) {
    var cx = 160, cy = 182;
    var w = 10.5 + s * 2.2 + o * 1.5;
    var corner = cy - s * 3.6;
    var low = cy + 2.5 + s * 6 + o * 9;
    if (o < 0.06) {
      return 'M' + f(cx - w) + ' ' + f(corner) + ' C' + f(cx - w * 0.45) + ' ' + f(low) + ' '
        + f(cx + w * 0.45) + ' ' + f(low) + ' ' + f(cx + w) + ' ' + f(corner);
    }
    var top = corner + 1.2 - o * 1.5 + Math.max(0, s) * 1.5;
    return 'M' + f(cx - w) + ' ' + f(corner) + ' C' + f(cx - w * 0.45) + ' ' + f(low) + ' '
      + f(cx + w * 0.45) + ' ' + f(low) + ' ' + f(cx + w) + ' ' + f(corner)
      + ' C' + f(cx + w * 0.4) + ' ' + f(top) + ' ' + f(cx - w * 0.4) + ' ' + f(top) + ' '
      + f(cx - w) + ' ' + f(corner) + ' Z';
  }
  function browPath(side, r) {
    // side -1 = esquerda (ponta interna em x=149), 1 = direita (interna em x=171)
    var up = r * 4.2;
    var inner = r >= 0 ? up * 0.8 : r * 6;   // bravo: a ponta interna desce
    if (side < 0) {
      return 'M121 ' + f(129 - up * 0.7) + ' C127 ' + f(123 - up) + ' 142 ' + f(122 - up) + ' 149 ' + f(127 - inner);
    }
    return 'M171 ' + f(127 - inner) + ' C178 ' + f(122 - up) + ' 193 ' + f(123 - up) + ' 199 ' + f(129 - up * 0.7);
  }

  // ------------------------------------------------------------ desenho
  function paint(now) {
    var turn = S.turn.x, ly = S.lookY.x;
    var breathe = st.reduce ? 0 : Math.sin((now - st.t0) / 1000 * 1.35);   // ~13 respirações/min
    var bob = st.reduce ? 0 : Math.sin((now - st.t0) / 1000 * 0.7) * 0.6;

    // cabeça inteira: inclina, acena, sobe e desce com a respiração
    var hx = turn * 3.5;
    var hy = S.nod.x + ly * 2.2 - breathe * 0.7 + bob;
    el.head.setAttribute('transform',
      'translate(' + f(hx) + ' ' + f(hy) + ') rotate(' + f(S.tilt.x + turn * 3) + ' 160 196)');

    // paralaxe: cada camada anda uma fração diferente da virada
    el.features.setAttribute('transform',
      'translate(' + f(turn * 11) + ' ' + f(ly * 4) + ') '
      + 'translate(160 150) scale(' + f(1 - Math.abs(turn) * 0.035) + ' 1) translate(-160 -150)');
    el.hairfront.setAttribute('transform', 'translate(' + f(turn * 4.5) + ' ' + f(ly * 1.2) + ')');
    el.face.setAttribute('transform', 'translate(' + f(turn * 1.5) + ' 0)');
    el.bun.setAttribute('transform', 'translate(' + f(-turn * 7) + ' ' + f(-ly * 2.5) + ')');
    // orelha do lado para onde ela vira some atrás do rosto; a outra aparece
    el.earL.setAttribute('transform', 'translate(' + f(-turn * 5 + Math.max(0, -turn) * 4) + ' ' + f(ly * 1.5) + ') '
      + 'translate(100 152) scale(' + f(clamp(1 - Math.max(0, -turn) * 0.55, 0.3, 1)) + ' 1) translate(-100 -152)');
    el.earR.setAttribute('transform', 'translate(' + f(-turn * 5 - Math.max(0, turn) * 4) + ' ' + f(ly * 1.5) + ') '
      + 'translate(220 152) scale(' + f(clamp(1 - Math.max(0, turn) * 0.55, 0.3, 1)) + ' 1) translate(-220 -152)');
    el.shade.setAttribute('cx', turn > 0 ? 104 : 216);
    el.shade.setAttribute('opacity', f(Math.min(1, Math.abs(turn) * 1.4)));
    el.chin.setAttribute('cx', f(160 + turn * 6));

    // olhos: pupilas vão na frente da cabeça
    var ex = clamp(S.eyeX.x, -1.2, 1.2) * 6.5, ey = clamp(S.eyeY.x, -1.2, 1.2) * 3.4 + 0.6;
    var pt = 'translate(' + f(ex) + ' ' + f(ey) + ')';
    el.pupilL.setAttribute('transform', pt);
    el.pupilR.setAttribute('transform', pt);

    // pálpebras: piscada + olhar para baixo + olhos de sorriso
    var lid = Math.max(st.blink, clamp(ly, 0, 1) * 0.28 + Math.max(0, -S.brow.x) * 0.25);
    el.lidL.setAttribute('ry', f(lid * 23.5));
    el.lidR.setAttribute('ry', f(lid * 23.5));
    var lower = clamp(S.squint.x, 0, 1) * 5.5 + st.blink * 1.5;
    el.lowerL.setAttribute('ry', f(lower));
    el.lowerR.setAttribute('ry', f(lower));
    var lashY = lid * 7;
    el.lashL.setAttribute('d', 'M120 ' + f(150) + ' C124 ' + f(140 + lashY * 1.4) + ' 146 ' + f(140 + lashY * 1.4) + ' 150 150');
    el.lashR.setAttribute('d', 'M170 150 C174 ' + f(140 + lashY * 1.4) + ' 196 ' + f(140 + lashY * 1.4) + ' 200 150');

    el.browL.setAttribute('d', browPath(-1, S.brow.x));
    el.browR.setAttribute('d', browPath(1, S.brow.x));
    var o = clamp(S.open.x, 0, 1);
    el.mouth.setAttribute('d', mouthPath(clamp(S.smile.x, -1, 1.2), o));
    el.mouth.setAttribute('fill', o >= 0.06 ? '#8e2c3d' : 'none');
    el.cheeks.setAttribute('opacity', f(clamp(S.blush.x, 0, 1)));

    // corpo respira
    var sy = 1 + breathe * 0.009;
    el.body.setAttribute('transform', 'translate(160 320) scale(' + f(1 + breathe * 0.004) + ' ' + f(sy) + ') translate(-160 -320)');
  }

  // ------------------------------------------------------------ comportamento
  function schedule(now) {
    // piscar: 2,5 a 6 s, às vezes duas seguidas
    if (!st.nextBlink) st.nextBlink = now + 1500;
    if (now >= st.nextBlink && st.blinkUntil < now) {
      st.blinkUntil = now + 150;
      st.nextBlink = now + (Math.random() < 0.18 ? 260 : 2500 + Math.random() * 3500);
    }
    var bt = st.blinkUntil - now;
    st.blink = bt > 0 ? Math.sin((1 - bt / 150) * Math.PI) : 0;

    if (now < st.reactUntil) return;

    if (st.focused) {
      // lendo o campo: rosto acompanha o texto, olhar um pouco para baixo
      var p = st.progress;
      S.turn.t = (p - 0.5) * 1.5;
      S.eyeX.t = (p - 0.5) * 1.9;
      S.lookY.t = 0.45; S.eyeY.t = 0.75;
      S.tilt.t = (p - 0.5) * 7;
      var typing = now - st.lastInput < 700;
      S.brow.t = typing ? 0.25 : 0.45;
      S.smile.t = typing ? 0.28 : 0.5;
      S.squint.t = typing ? 0 : 0.25;
      return;
    }

    // observando: segue o ponteiro; sem ponteiro recente, olha em volta
    var recent = st.pointer && now - st.pointerAt < 4000;
    if (recent) {
      S.turn.t = clamp(st.pointer.x * 0.9, -0.9, 0.9);
      S.eyeX.t = clamp(st.pointer.x * 1.4, -1.1, 1.1);
      S.lookY.t = clamp(st.pointer.y * 0.8, -0.7, 0.8);
      S.eyeY.t = clamp(st.pointer.y * 1.3, -1, 1);
      S.tilt.t = st.pointer.x * 3;
    } else if (!st.reduce && now >= st.nextWander) {
      var wx = (Math.random() * 2 - 1) * 0.55, wy = (Math.random() * 2 - 1) * 0.3;
      if (Math.random() < 0.35) { wx = 0; wy = 0; }   // volta a olhar para quem está na tela
      S.turn.t = wx * 0.7; S.eyeX.t = wx; S.lookY.t = wy * 0.6; S.eyeY.t = wy; S.tilt.t = wx * 4;
      st.nextWander = now + 2200 + Math.random() * 3000;
    }
    S.brow.t = 0; S.smile.t = 0.38; S.open.t = 0; S.squint.t = 0.1; S.blush.t = 0.35;
  }

  function frame(now) {
    st.raf = 0;
    if (!st.last) st.last = now;
    var dt = Math.min(0.05, (now - st.last) / 1000);
    st.last = now;
    schedule(now);
    // integra em passos pequenos para a mola não explodir num quadro lento
    var steps = Math.max(1, Math.ceil(dt / (1 / 120)));
    for (var i = 0; i < steps; i++) for (var k in S) S[k].step(dt / steps);
    paint(now);
    run();
  }
  function run() {
    if (!st.raf && st.mounted && !document.hidden) st.raf = requestAnimationFrame(frame);
  }

  // ------------------------------------------------------------ API
  function mount(host) {
    host.innerHTML = SVG;
    el.body = q('dl-body'); el.head = q('dl-head'); el.features = q('dl-features');
    el.hairfront = q('dl-hairfront'); el.face = q('dl-face'); el.bun = q('dl-bun');
    el.earL = q('dl-ear-l'); el.earR = q('dl-ear-r');
    el.shade = q('dl-side-shade'); el.chin = q('dl-chin-shadow');
    el.pupilL = q('dl-pupil-l'); el.pupilR = q('dl-pupil-r');
    el.lidL = q('dl-lid-l'); el.lidR = q('dl-lid-r');
    el.lowerL = q('dl-lower-l'); el.lowerR = q('dl-lower-r');
    el.lashL = q('dl-lash-l'); el.lashR = q('dl-lash-r');
    el.browL = q('dl-brow-l'); el.browR = q('dl-brow-r');
    el.mouth = q('dl-mouth'); el.cheeks = q('dl-cheeks');

    st.reduce = !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (st.reduce) for (var k in S) { S[k].k *= 1.8; S[k].c *= 1.6; }
    st.t0 = performance.now();
    st.mounted = true;

    // Ponteiro: mouse no desktop, toque no celular. Coordenadas relativas ao
    // centro do rosto, em "raios" de ~300px.
    function onPoint(x, y) {
      var r = host.getBoundingClientRect();
      var cx = r.left + r.width / 2, cy = r.top + r.height * 0.45;
      st.pointer = { x: clamp((x - cx) / 300, -1.2, 1.2), y: clamp((y - cy) / 300, -1.2, 1.2) };
      st.pointerAt = performance.now();
      run();
    }
    global.addEventListener('pointermove', function (e) { if (e.pointerType === 'mouse') onPoint(e.clientX, e.clientY); }, { passive: true });
    global.addEventListener('pointerdown', function (e) { onPoint(e.clientX, e.clientY); }, { passive: true });
    document.addEventListener('visibilitychange', function () { st.last = 0; run(); });

    paint(st.t0);
    run();
  }

  function look(progress) {
    st.progress = clamp(progress == null ? 0.5 : progress, 0, 1);
    run();
  }

  function focus(on) {
    var was = st.focused;
    st.focused = !!on;
    if (st.focused && !was && performance.now() >= st.reactUntil) {
      // chegou num campo: ergue as sobrancelhas por um instante
      S.brow.v += 9; S.nod.v += 25;
    }
    run();
  }

  function key() {
    st.lastInput = performance.now();
    if (performance.now() < st.reactUntil) return;
    S.nod.v += st.reduce ? 8 : 34;       // aceno curto a cada tecla
    S.brow.v += 2.5;
    run();
  }

  function react(kind) {
    var now = performance.now();
    if (kind === 'ok') {
      st.reactUntil = now + 2200;
      S.turn.t = 0; S.eyeX.t = 0; S.lookY.t = -0.15; S.eyeY.t = -0.2;
      S.smile.t = 1.05; S.open.t = 0.38; S.brow.t = 0.8; S.blush.t = 1; S.squint.t = 0.9; S.tilt.t = -6;
      S.nod.v += 90;
      setTimeout(function () { S.nod.v += 80; run(); }, 300);
    } else {
      st.reactUntil = now + 1700;
      S.smile.t = -0.7; S.open.t = 0; S.brow.t = -1; S.blush.t = 0.15; S.squint.t = 0; S.tilt.t = 0;
      S.lookY.t = 0.1; S.eyeY.t = 0.1;
      // balança a cabeça: "não"
      var seq = st.reduce ? [0.25, -0.25, 0] : [0.75, -0.7, 0.55, -0.45, 0.25, 0];
      seq.forEach(function (v, i) {
        setTimeout(function () { S.turn.t = v; S.eyeX.t = v * 0.6; run(); }, i * 110);
      });
    }
    run();
  }

  function idle() { st.reactUntil = 0; run(); }
  function cover() {}

  global.Dealer = { mount: mount, look: look, focus: focus, key: key, react: react, idle: idle, cover: cover };
})(window);
