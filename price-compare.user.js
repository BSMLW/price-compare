// ==UserScript==
// @name         価格比較(Amazon × ヨドバシ)
// @description  買う物リストを、Amazon とヨドバシのポイント込みの単価でまとめて比べる。価格は「更新」を押したときに取得し、端末の中にだけ保存する。
// @version      3.4
// @match        https://bsmlw.github.io/price-compare/*
// @match        https://www.amazon.co.jp/dp/*
// @match        https://www.amazon.co.jp/*/dp/*
// @match        https://www.amazon.co.jp/gp/product/*
// @match        https://www.amazon.co.jp/gp/aw/d/*
// @grant        GM.xmlHttpRequest
// @grant        GM.getValue
// @grant        GM.setValue
// @updateURL    https://bsmlw.github.io/price-compare/price-compare.meta.js
// @downloadURL  https://bsmlw.github.io/price-compare/price-compare.user.js
// @run-at       document-end
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  // ================= 共通 =================
  const NUM = '(\\d{1,3}(?:,\\d{3})+|\\d+)';
  const toInt = (s) => parseInt(String(s).replace(/,/g, ''), 10);
  const nf = (s) => String(s || '').normalize('NFKC');
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const esc = (t) => String(t).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const yen = (n) => '￥' + Math.round(n).toLocaleString('ja-JP');
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const PC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
  const GAP_MS = 1500;          // 取得の間隔(連続で取りに行かない)
  const VERSION = '3.4';        // 上げるたびに @version と必ず揃える(案内ページ・新しい版のお知らせが使う)
  const verCmp = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0 ? 1 : -1; } return 0; };
  const LIST_KEY = 'items';     // 保存するのは商品の識別子と名前だけ(価格は保存しない)

  const getList = async () => (await GM.getValue(LIST_KEY, [])) || [];
  const setList = (list) => GM.setValue(LIST_KEY, list);

  function fetchDoc(url, pc) {
    return new Promise((resolve) => {
      GM.xmlHttpRequest({
        method: 'GET',
        url,
        headers: pc ? { 'User-Agent': PC_UA } : {},
        timeout: 20000,
        onload: (res) => {
          const text = String(res.responseText || res.response || '');
          resolve({ ok: res.status === 200, status: res.status, text, finalUrl: res.finalUrl || '', doc: new DOMParser().parseFromString(text, 'text/html') });
        },
        onerror: () => resolve({ ok: false, status: 0, text: '', doc: null }),
        ontimeout: () => resolve({ ok: false, status: -1, text: '', doc: null }),
      });
    });
  }

  // 容量の読み取り(900ml×3個 → 2700ml、２３００ｇ → 2300g)
  function parseCapacity(name) {
    const s = nf(name)
      .replace(/ミリリットル/g, 'ml').replace(/リットル/g, 'l')
      .replace(/キログラム/g, 'kg').replace(/グラム/g, 'g');
    const m = s.match(/(\d+(?:\.\d+)?)\s*(ml|l|kg|g)(?![a-z])/i);
    if (!m) return null;
    let value = parseFloat(m[1]);
    let unit = m[2].toLowerCase();
    if (unit === 'l') { value *= 1000; unit = 'ml'; }
    if (unit === 'kg') { value *= 1000; unit = 'g'; }
    const after = s.slice(m.index + m[0].length, m.index + m[0].length + 20);
    let count = 1;
    const c1 = after.match(/^\s*[×xX*]\s*(\d+)/);
    const c2 = s.match(/(\d+)\s*(?:個|本|袋|パック)\s*(?:セット|入り?|組)?/);
    if (c1) count = parseInt(c1[1], 10);
    else if (c2) count = parseInt(c2[1], 10);
    return { total: value * count, unit };
  }

  // ================= Amazon の読み取り =================
  function amazonTitle(root) {
    const el = root.querySelector('#productTitle') || root.querySelector('#title');
    return clean(el ? el.textContent : '');
  }
  function amazonPrice(root) {
    const sels = [
      '#corePrice_mobile_feature_div .a-price .a-offscreen',
      '#corePriceDisplay_desktop_feature_div .a-price .a-offscreen',
      '#corePrice_feature_div .a-price .a-offscreen',
      '.priceToPay .a-offscreen',
      '#apex_offerDisplay_mobile .a-price .a-offscreen',
      '#priceblock_ourprice',
    ];
    for (const sel of sels) {
      for (const el of root.querySelectorAll(sel)) {
        const m = nf(el.textContent).match(new RegExp('[¥￥]\\s?' + NUM));
        if (m) return toInt(m[1]);
      }
    }
    const whole = root.querySelector('#corePrice_mobile_feature_div .a-price-whole, .priceToPay .a-price-whole, #corePriceDisplay_desktop_feature_div .a-price-whole');
    if (whole) {
      const m = nf(whole.textContent).match(new RegExp(NUM));
      if (m) return toInt(m[1]);
    }
    return null;
  }
  function amazonPoints(root) {
    const re = new RegExp(NUM + '\\s*(?:ポイント|pt)');
    for (const sel of ['#points_feature_div', '#mobile_points_feature_div', '#loyaltyPoints_feature_div']) {
      const el = root.querySelector(sel);
      if (!el) continue;
      const m = nf(el.textContent).match(re);
      if (m) return toInt(m[1]);
    }
    // 「ポイント: 20pt (1%)」の行(カードの「+2.0%ポイント」は拾わない)
    const re2 = new RegExp('^ポイント\\s*[:：]\\s*' + NUM + '\\s*(?:pt|ポイント)');
    let best = null;
    for (const el of root.querySelectorAll('div, span, p, td, tr, li')) {
      const t = clean(nf(el.textContent));
      if (t.length > 60) continue;
      const m = t.match(re2);
      if (m && (!best || t.length < best.len)) best = { pt: toInt(m[1]), len: t.length };
    }
    return best ? best.pt : 0;
  }
  function asinFromUrl(u) {
    const m = String(u).match(/\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})/);
    return m ? m[1] : null;
  }

  // ================= ヨドバシの読み取り(検索結果から) =================
  const fixName = (n) => n.replace(/^(.{2,12}?)\1/, '$1');   // アタックアタックZERO → アタックZERO
  function itemBlock(a) {
    let p = a;
    for (let i = 0; i < 6 && p; i++, p = p.parentElement) {
      for (const el of p.querySelectorAll('*')) {
        if (el.children.length) continue;
        if (/^[¥￥]\s?\d{1,3}(?:,\d{3})*$/.test(nf(el.textContent).trim())) return p;
      }
    }
    return null;
  }
  function readYodoBlock(block) {
    const t = nf(clean(block.textContent));
    const pm = t.match(/[¥￥]\s?(\d{1,3}(?:,\d{3})*)/);
    if (!pm) return null;
    const price = toInt(pm[1]);
    const rest = t.slice(pm.index + pm[0].length);
    let pt = 0, ptGuess = false;
    const p1 = rest.match(new RegExp('^\\s*' + NUM + '\\s*(?:ゴールドポイント|ポイント|pt)'));
    const p2 = rest.match(new RegExp('^\\s*' + NUM));
    if (p1) pt = toInt(p1[1]);
    else if (p2 && toInt(p2[1]) <= price * 0.3) { pt = toInt(p2[1]); ptGuess = true; }
    return { price, pt, ptGuess };
  }
  async function yodoSearch(word) {
    const r = await fetchDoc('https://www.yodobashi.com/?word=' + encodeURIComponent(word), true);
    if (!r.doc) return { ok: false, status: r.status, items: [] };
    const items = new Map();
    r.doc.querySelectorAll('.srcResultItem a[href*="/product/"]').forEach((a) => {
      const id = (a.getAttribute('href').match(/\/product\/(\d+)/) || [])[1];
      if (!id) return;
      const name = fixName(clean(a.textContent));
      const it = items.get(id) || { id, name: '', block: itemBlock(a) };
      if (name.length > it.name.length) it.name = name;
      items.set(id, it);
    });
    const list = [...items.values()].filter(it => it.name).map((it) => {
      const p = it.block ? readYodoBlock(it.block) : null;
      return { id: it.id, name: it.name, price: p && p.price, pt: p ? p.pt : 0, ptGuess: p ? p.ptGuess : false, cap: parseCapacity(it.name) };
    });
    return { ok: true, status: r.status, items: list };
  }
  const searchWord = (title) => nf(title)
    .replace(/【[^】]*】|\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ').trim().split(' ').slice(0, 3).join(' ');

  // ================= 画面の部品 =================
  const SITE = 'https://bsmlw.github.io/price-compare/';
  const CSS = `
    .pcx,.pcx *{box-sizing:border-box}
    .pcx{position:fixed;z-index:2147483647;color:#1d1d1f;font:15px/1.4 -apple-system,BlinkMacSystemFont,"Hiragino Sans",sans-serif;-webkit-font-smoothing:antialiased}
    .pcx button{font:inherit;border:0;border-radius:999px;padding:8px 14px;background:#e8e8ed;color:#1d1d1f;font-weight:600;cursor:pointer}
    .pcx button.pri{background:#ff9500;color:#fff}
    .pcx button.ghost{background:transparent;color:#0071e3;padding:6px 8px}
    .pcx a{color:#0071e3;text-decoration:none}
    .pcx .mut{color:#86868b;font-size:13px}
    .pcx input{font:inherit;font-size:16px;width:100%;padding:12px 14px;border:1px solid #d2d2d7;border-radius:12px;margin:8px 0}
    .pcx-fab{right:12px;bottom:96px;display:flex;gap:8px;filter:drop-shadow(0 4px 12px rgba(0,0,0,.18))}
    .pcx-fab button{padding:11px 18px;font-size:16px}
    .pcx-sheet{left:8px;right:8px;bottom:8px;max-height:75vh;overflow:auto;background:#fff;border-radius:18px;padding:16px;box-shadow:0 8px 30px rgba(0,0,0,.25)}
    .pcx-opt{display:block;width:100%;text-align:left;margin:8px 0;padding:12px 14px!important;border-radius:14px!important;background:#f5f5f7!important;font-weight:500!important}
    .pcx-page{inset:0;overflow:auto;-webkit-overflow-scrolling:touch;background:#eceef2;padding:22px max(14px,calc((100% - 540px)/2)) 90px}
    .pcx-h1{font-size:30px;font-weight:800;letter-spacing:-.02em;margin:0}
    .pcx-top{display:flex;align-items:flex-end;justify-content:space-between;gap:8px;margin-bottom:6px}
    .pcx-bar{display:flex;align-items:center;justify-content:space-between;margin:6px 0 18px}
    .pcx-bar button{padding:9px 18px}
    .pcx-card{background:#fff;border-radius:22px;padding:16px;margin-bottom:24px;border:1px solid #d5d9e0;box-shadow:0 8px 22px rgba(20,30,50,.12)}
    .pcx-head{padding-bottom:12px;margin-bottom:6px;border-bottom:1px solid #eceef2}
    .pcx-name{font-weight:800;font-size:17px;line-height:1.35}
    .pcx-badge{display:inline-block;margin-top:9px;font-size:14px;font-weight:800;padding:5px 13px;border-radius:999px}
    .pcx-badge.a{background:#ff9500;color:#fff}
    .pcx-badge.y{background:#c8102e;color:#fff}
    .pcx-badge.eq{background:#636366;color:#fff}
    .pcx-badge.n{background:#e8e8ed;color:#6e6e73}
    .pcx a.pcx-shop{display:block;color:#1d1d1f;padding:12px 14px;border-radius:16px;margin-top:8px;background:#f5f5f7;border:2px solid transparent}
    .pcx-shop .top{display:flex;align-items:center;gap:8px}
    .pcx-shop .lbl{font-weight:700;font-size:15px}
    .pcx-shop .tag{font-size:12px;font-weight:800;color:#fff;background:#1a7f3c;border-radius:999px;padding:2px 10px}
    .pcx-shop .per{margin-left:auto;font-size:22px;font-weight:800;color:#6e6e73;font-variant-numeric:tabular-nums;letter-spacing:-.01em}
    .pcx-shop .per small{font-size:12px;font-weight:600;color:#86868b;margin-left:3px}
    .pcx-shop .det{margin-top:4px;font-size:12px;color:#86868b;font-variant-numeric:tabular-nums}
    .pcx-shop .det b{color:#3a3a3c;font-size:13px}
    .pcx a.pcx-shop.win{background:#e8f7ee;border-color:#1a7f3c;padding:16px 14px}
    .pcx-shop.win .lbl{font-size:17px}
    .pcx-shop.win .per{font-size:40px;line-height:1;color:#1a7f3c}
    .pcx-shop.win .per small{font-size:14px;color:#1a7f3c}
    .pcx-shop.win .det{color:#4d6b57}
    .pcx-shop.eq .per{color:#1d1d1f}
    .pcx-shop.na .per{font-size:14px;color:#86868b;font-weight:600}
    .pcx-save{margin-top:12px;padding:11px 12px;border-radius:12px;background:#1a7f3c;color:#fff;font-size:14px;font-weight:700;text-align:center}
    .pcx-skel{height:210px;background:linear-gradient(90deg,#fff 0%,#f0f0f2 50%,#fff 100%);background-size:200% 100%;animation:pcxs 1.2s infinite;border-radius:22px;margin-bottom:24px}
    @keyframes pcxs{0%{background-position:200% 0}100%{background-position:-200% 0}}
    .pcx-edit{display:flex;align-items:center;gap:6px;background:#fff;border:1px solid #d5d9e0;border-radius:16px;padding:12px 12px 12px 14px;margin-bottom:12px;box-shadow:0 2px 8px rgba(20,30,50,.06)}
    .pcx-edit .t{flex:1;font-weight:600;font-size:14px;line-height:1.3}
    .pcx-edit button{padding:8px 12px;font-size:15px;min-width:40px}
    .pcx-edit button.del{color:#c8102e}
    .pcx-empty{background:#fff;border:1px solid #d5d9e0;border-radius:22px;padding:20px;line-height:1.7}
    .pcx-updbox{background:#fff4e0;border:2px solid #ff9500;border-radius:16px;padding:12px 14px;margin:8px 0 14px;font-size:14px;line-height:1.5}
    .pcx a.pcx-updbtn{display:block;margin-top:10px;text-align:center;background:#ff9500;color:#fff;font-weight:700;border-radius:999px;padding:11px}`;
  function el(cls) {
    if (!document.getElementById('pcx-css')) {
      const st = document.createElement('style');
      st.id = 'pcx-css';
      st.textContent = CSS;
      document.head.appendChild(st);
    }
    const d = document.createElement('div');
    d.className = 'pcx ' + cls;
    document.body.appendChild(d);
    return d;
  }
  const shortName = (it) => it.label || nf(it.aName)
    .replace(/【[^】]*】|\[[^\]]*\]|\([^)]*\)/g, ' ')
    .split(/[、。!！]/)[0].replace(/\s+/g, ' ').trim().slice(0, 40);

  // ================= 追加の共通部分: ヨドバシで同じ商品を選んで保存 =================
  async function pickAndSave(sheet, asin, title, onDone) {
    sheet.innerHTML = '<div class="mut">ヨドバシで同じ商品を探しています…</div>';
    const word = searchWord(title);
    const r = await yodoSearch(word);
    const cap = parseCapacity(title);
    const cands = r.items.filter(it => it.price && it.cap && (!cap || it.cap.unit === cap.unit)).slice(0, 8);
    sheet.innerHTML = `<div style="font-weight:800;font-size:17px">ヨドバシの同じ商品を選択</div>
      <div class="mut" style="margin-bottom:4px">${esc(shortName({ aName: title }))}</div>
      ${cands.map((c, i) => `<button class="pcx-opt" data-i="${i}">${esc(c.name.replace(/\s*\[[^\]]*\]\s*$/, ''))}<br><span class="mut">${yen(c.price)}・${c.cap.total.toLocaleString()}${c.cap.unit}</span></button>`).join('')}
      ${cands.length ? '' : '<div class="mut" style="margin:8px 0">候補が見つかりませんでした</div>'}
      <button class="pcx-opt none">ヨドバシには無い(Amazonだけで追加)</button>
      <button class="pcx-opt cancel" style="color:#86868b">やめる</button>`;
    const save = async (y) => {
      const list = await getList();
      const old = list.find(it => it.asin === asin);
      const item = { asin, aName: title, yId: y ? y.id : null, yName: y ? y.name : null, label: old ? old.label : undefined };
      if (old) list[list.indexOf(old)] = item; else list.push(item);
      await setList(list);
      onDone(true);
    };
    sheet.querySelectorAll('button[data-i]').forEach((b) => { b.onclick = () => save(cands[+b.dataset.i]); });
    sheet.querySelector('.none').onclick = () => save(null);
    sheet.querySelector('.cancel').onclick = () => onDone(false);
  }

  // ================= 1) Amazon の商品ページ(Safari で開いたとき) =================
  async function onAmazonProduct() {
    const asin = asinFromUrl(location.pathname);
    const title = amazonTitle(document);
    if (!asin || !title) return;
    const fab = el('pcx-fab');
    let sheet = null;
    const closeSheet = () => { if (sheet) { sheet.remove(); sheet = null; } };
    const render = async () => {
      const has = (await getList()).some(it => it.asin === asin);
      fab.innerHTML = `${has ? '<button class="rm">✓ リストにあり</button>' : '<button class="pri add">＋ 比較リスト</button>'}
        <button class="go">比較ページ ›</button>`;
      fab.querySelector('.go').onclick = () => { location.href = SITE; };
      const add = fab.querySelector('.add');
      const rm = fab.querySelector('.rm');
      if (add) add.onclick = () => {
        closeSheet(); sheet = el('pcx-sheet');
        pickAndSave(sheet, asin, title, (ok) => {
          if (!ok) { closeSheet(); return; }
          sheet.innerHTML = `<div style="font-weight:700">追加しました</div>
            <button class="pcx-opt open">比較ページを開く ›</button><button class="pcx-opt close">閉じる</button>`;
          sheet.querySelector('.open').onclick = () => { location.href = SITE; };
          sheet.querySelector('.close').onclick = closeSheet;
          render();
        });
      };
      if (rm) rm.onclick = () => {
        closeSheet(); sheet = el('pcx-sheet');
        sheet.innerHTML = `<div style="font-weight:700;margin-bottom:4px">比較リストから外しますか?</div>
          <div class="mut">${esc(shortName({ aName: title }))}</div>
          <button class="pcx-opt yes" style="color:#c8102e">外す</button><button class="pcx-opt no">やめる</button>`;
        sheet.querySelector('.yes').onclick = async () => {
          await setList((await getList()).filter(it => it.asin !== asin));
          closeSheet(); render();
        };
        sheet.querySelector('.no').onclick = closeSheet;
      };
    };
    render();
  }

  // ================= 2) 配布ページ(案内と比較ページ) =================
  async function onSite() {
    const root = document.documentElement;
    // 案内のページに「スクリプトが動いている」ことを知らせる(ステップ4の ✓)
    root.dataset.pcx = 'installed';
    root.dataset.pcxVersion = VERSION;
    document.dispatchEvent(new Event('pcx:ready'));   // 先に知らせる(あとの読み込みを待たない)

    // 許可の確認: 各サイトの robots.txt を1回だけ読む(価格は取らない)
    const probe = (url) => new Promise((resolve) => {
      GM.xmlHttpRequest({
        method: 'GET', url, timeout: 15000,
        // 中身が空のサイトもあるので、応答が返ってきたかだけを見る
        onload: (res) => resolve(res.status >= 200 && res.status < 400),
        onerror: () => resolve(false), ontimeout: () => resolve(false),
      });
    });
    const check = async () => {
      root.dataset.pcxAmazon = 'checking'; root.dataset.pcxYodo = 'checking';
      document.dispatchEvent(new Event('pcx:status'));
      const [a, y] = await Promise.all([probe('https://www.amazon.co.jp/robots.txt'), probe('https://www.yodobashi.com/robots.txt')]);
      root.dataset.pcxAmazon = a ? 'ok' : 'ng';
      root.dataset.pcxYodo = y ? 'ok' : 'ng';
      document.dispatchEvent(new Event('pcx:status'));
    };
    document.addEventListener('pcx:check', check);
    document.addEventListener('pcx:finish', async () => {
      await GM.setValue('setupDone', true);
      location.hash = '';
      onComparePage();
    });

    const done = await GM.getValue('setupDone', false);
    if (done && location.hash !== '#setup') onComparePage();
    else {
      root.dataset.pcxReady = '1';
      document.dispatchEvent(new Event('pcx:ready'));
    }
  }

  // ================= 3) 比較ページ =================
  let pageEl = null;
  async function onComparePage() {
    if (pageEl) pageEl.remove();
    const page = pageEl = el('pcx-page');
    document.documentElement.style.overflow = 'hidden';
    // 取得した価格は「更新」を押すまで、この iPhone の Userscripts の中にだけ保存する(Hiroki 決定 12/3)
    const CACHE_KEY = 'priceCache';
    const cache = (await GM.getValue(CACHE_KEY, {})) || {};   // { asin: { a, y, yId, t } }
    const saveCache = () => {
      const out = {};
      for (const k in cache) { const { fresh, ...rest } = cache[k]; out[k] = rest; }
      return GM.setValue(CACHE_KEY, out);
    };
    // 新しい版のお知らせ: 開いたときに1回だけ meta.js の @version を読む(Userscripts の自動更新に頼らない)
    let newer = null;
    const paintBanner = () => {
      const box = page.querySelector('.pcx-upd');
      if (!box) return;
      box.innerHTML = newer ? `<div class="pcx-updbox"><b>新しい版 v${esc(newer)} があります</b>(いまは v${VERSION})<br>下のボタンで開いたページで、アドレスバーの ページメニュー → 機能拡張 → Userscripts →「インストール」を押してください。<a class="pcx-updbtn" href="${SITE}price-compare.user.js">更新する</a></div>` : '';
    };
    (async () => {
      const r = await fetchDoc(SITE + 'price-compare.meta.js?t=' + Date.now(), false);
      const m = String(r.text || '').match(/@version\s+(\S+)/);
      if (r.ok && m && verCmp(m[1], VERSION) > 0) { newer = m[1]; paintBanner(); }
    })();
    const fmtTime = (t) => new Date(t).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

    async function fetchAmazon(it) {
      let a = null, aErr = '';
      const ar = await fetchDoc('https://www.amazon.co.jp/dp/' + it.asin, false);
      if (!ar.doc) aErr = '読み込めませんでした';
      else if (/captcha|ロボットでないこと|validateCaptcha/i.test(ar.text)) aErr = 'Amazonが確認画面を返しました';
      else {
        const price = amazonPrice(ar.doc);
        const cap = parseCapacity(amazonTitle(ar.doc) || it.aName);
        if (!price) aErr = '価格を読めません(在庫切れかも)';
        else if (!cap) aErr = '容量を読めません';
        else { const pt = amazonPoints(ar.doc); a = { price, pt, net: price - pt, cap, per: (price - pt) / cap.total }; }
      }
      return { a, aErr };
    }
    async function fetchYodo(it) {
      let y = null, yErr = '';
      if (!it.yId) return { y, yErr: '登録なし', skipped: true };
      const yr = await yodoSearch(it.yName);
      const hit = yr.items.find(x => x.id === it.yId);
      if (!yr.ok) yErr = '読み込めませんでした';
      else if (!hit) yErr = '見つかりません(販売終了かも)';
      else if (!hit.price || !hit.cap) yErr = '価格か容量を読めません';
      else y = { price: hit.price, pt: hit.pt, net: hit.price - hit.pt, cap: hit.cap, per: (hit.price - hit.pt) / hit.cap.total };
      return { y, yErr };
    }
    // お店ごとに順に取る。同じお店への間は GAP_MS 空ける(2つのお店は同時に進む)
    async function runShop(list, key, fetcher, onDone, isCurrent) {
      let first = true;
      for (let i = 0; i < list.length; i++) {
        if (!isCurrent()) return;
        const it = list[i];
        if (cache[it.asin] && cache[it.asin].yId !== (it.yId || null)) delete cache[it.asin];   // ヨドバシの組を選び直した
        const c = cache[it.asin] || (cache[it.asin] = { yId: it.yId || null });
        if (!(key in c)) {
          if (!first) await sleep(GAP_MS);
          if (!isCurrent()) return;
          const r = await fetcher(it);
          c[key] = r;
          if ('a' in c && 'y' in c) { c.t = Date.now(); c.fresh = true; saveCache(); }
          if (!r.skipped) first = false;
        }
        onDone(i);
      }
    }

    let runId = 0;
    async function showCompare() {
      const myRun = ++runId;
      const isCurrent = () => myRun === runId;
      const list = await getList();
      const head = `<div class="pcx-top"><h1 class="pcx-h1">価格比較</h1>
          <div><button class="ghost add">＋追加</button>${list.length ? '<button class="ghost edit">編集</button>' : ''}</div></div><div class="pcx-upd"></div>`;
      const foot = `<p class="mut" style="margin-top:16px">単価はポイント込み(価格 − ポイント、1pt=1円。ヨドバシはゴールドポイント)。価格は「更新」を押したときに取得し、この iPhone の中にだけ保存します。<br><a href="#setup" class="setup">設定の手順を見る</a>・v${VERSION}</p>`;
      if (!list.length) {
        page.innerHTML = head + `<div class="pcx-empty" style="margin-top:14px"><b>比較リストは空です</b><br>
          右上の「＋追加」から、Amazon の商品のリンクを貼り付けて追加します。<br>
          <span class="mut">Amazon アプリなら、商品ページの共有ボタン →「コピー」でリンクをコピーできます。</span></div>` + foot;
        bindHead(); return;
      }
      page.innerHTML = head + `
        <div class="pcx-bar">
          <span class="mut st">読み込み中…</span><button class="refresh pri">↻ 更新</button></div>
        <div class="cards">${list.map(() => '<div class="pcx-skel"></div>').join('')}</div>` + foot;
      bindHead();
      page.querySelector('.refresh').onclick = async () => { for (const k in cache) delete cache[k]; await saveCache(); showCompare(); };
      const st = page.querySelector('.st');
      const cards = page.querySelector('.cards').children;
      let doneCount = 0;
      const drawn = {};
      const need = list.filter(it => !(cache[it.asin] && 'a' in cache[it.asin] && 'y' in cache[it.asin] && cache[it.asin].yId === (it.yId || null))).length;
      let fetched = 0;

      const tryRender = (i) => {
        if (!isCurrent()) return;
        const it = list[i];
        const c = cache[it.asin];
        if (!c || !('a' in c) || !('y' in c) || drawn[it.asin]) return;
        drawn[it.asin] = true;
        const { a, aErr } = c.a;
        const { y, yErr } = c.y;
        const same = a && y && a.cap.unit === y.cap.unit;
        const r2 = (v) => Math.round(v * 100) / 100;
        let win = '', diff = 0;
        if (same) {
          const lo = a.per <= y.per ? a : y, hi = lo === a ? y : a;
          diff = Math.round((hi.per - lo.per) * lo.cap.total);
          // 画面の小数2桁で同じ、または差が1円未満なら「同じ値段」(Hiroki 決定 12/12)
          win = (r2(a.per) === r2(y.per) || diff < 1) ? 'eq' : (lo === a ? 'a' : 'y');
        }
        const unit = (a || y) ? (a || y).cap.unit : '';
        const shop = (key, label, v, err, href) => {
          const cls = win === 'eq' ? (v ? 'eq' : '') : win === key ? 'win' : win ? 'lose' : '';
          return v
            ? `<a class="pcx-shop ${cls}" href="${href}">
                 <div class="top"><span class="lbl">${label}</span>${win === key ? '<span class="tag">安い</span>' : ''}<span class="per">${v.per.toFixed(2)}<small>円/${unit}</small></span></div>
                 <div class="det">${yen(v.price)} − ${v.pt}pt = <b>${yen(v.net)}</b>・${v.cap.total.toLocaleString()}${v.cap.unit}</div></a>`
            : `<a class="pcx-shop na" href="${href}"><div class="top"><span class="lbl">${label}</span><span class="per">${esc(err)}</span></div></a>`;
        };
        let save = '';
        if (win === 'a' || win === 'y') {
          const w = win === 'a' ? a : y;
          save = `<div class="pcx-save">${win === 'a' ? 'Amazon' : 'ヨドバシ'}で買うと ${w.cap.total.toLocaleString()}${unit} 分で 約${yen(diff)} おトク</div>`;
        }
        const badge = win === 'a' ? 'Amazonが安い' : win === 'y' ? 'ヨドバシが安い' : win === 'eq' ? '同じ値段' : '比較できません';
        cards[i].outerHTML = `<div class="pcx-card">
            <div class="pcx-head"><div class="pcx-name">${esc(shortName(it))}</div>
            <span class="pcx-badge ${win || 'n'}">${badge}</span></div>
            ${shop('a', 'Amazon', a, aErr, 'https://www.amazon.co.jp/dp/' + it.asin)}
            ${shop('y', 'ヨドバシ', y, yErr, it.yId ? 'https://www.yodobashi.com/product/' + it.yId + '/' : 'javascript:void(0)')}
            ${save}
            </div>`;
        doneCount++;
        if (c.fresh) { fetched++; delete c.fresh; }
        if (doneCount < list.length) st.textContent = need ? `取得中… ${fetched} / ${need}` : '読み込み中…';
        else {
          const ts = list.map(x => cache[x.asin] && cache[x.asin].t).filter(Boolean);
          st.textContent = ts.length ? `最終更新 ${fmtTime(Math.min(...ts))}` : '';
        }
      };
      await Promise.all([
        runShop(list, 'a', fetchAmazon, tryRender, isCurrent),
        runShop(list, 'y', fetchYodo, tryRender, isCurrent),
      ]);
    }
    function bindHead() {
      paintBanner();
      page.querySelector('.add').onclick = showAdd;
      const ed = page.querySelector('.edit');
      if (ed) ed.onclick = () => { runId++; showEdit(); };
      page.querySelector('.setup').onclick = (e) => { e.preventDefault(); runId++; location.hash = '#setup'; location.reload(); };
    }

    // 追加: Amazon のリンクを貼り付ける(アプリの共有 →「コピー」のリンクでもよい)
    function showAdd() {
      const sheet = el('pcx-sheet');
      const close = () => sheet.remove();
      sheet.innerHTML = `<div style="font-weight:800;font-size:17px">商品を追加</div>
        <div class="mut">Amazon の商品のリンクを貼り付けてください</div>
        <input class="url" type="url" placeholder="https://amzn.asia/… または https://www.amazon.co.jp/…" autocomplete="off">
        <div class="msg mut" style="min-height:1.4em"></div>
        <button class="pri go" style="width:100%;padding:12px">次へ</button>
        <button class="pcx-opt cancel" style="color:#86868b;text-align:center">やめる</button>`;
      const input = sheet.querySelector('.url');
      const msg = sheet.querySelector('.msg');
      sheet.querySelector('.cancel').onclick = close;
      sheet.querySelector('.go').onclick = async () => {
        const text = input.value.trim();
        const url = (text.match(/https?:\/\/\S+/) || [])[0];
        if (!url || !/amazon\.co\.jp|amzn\.(asia|to)|a\.co\//.test(url)) { msg.textContent = 'Amazon のリンクが見つかりません'; return; }
        msg.textContent = '商品を確かめています…';
        // 短いリンク(amzn.asia など)は1回開いて、行き先の商品番号を読む
        let asin = asinFromUrl(url);
        let doc = null;
        if (!asin) {
          const r = await fetchDoc(url, false);
          asin = asinFromUrl(r.finalUrl || '');
          doc = r.doc;
          if (!asin && doc) {
            const canon = doc.querySelector('link[rel="canonical"]');
            asin = (canon && asinFromUrl(canon.getAttribute('href') || '')) ||
              ((doc.querySelector('input[name="ASIN"], #ASIN') || {}).value || null);
          }
        }
        if (!asin) { msg.textContent = '商品番号を読み取れませんでした'; return; }
        if (!doc || !amazonTitle(doc)) doc = (await fetchDoc('https://www.amazon.co.jp/dp/' + asin, false)).doc;
        const title = doc ? amazonTitle(doc) : '';
        if (!title) { msg.textContent = '商品名を読み取れませんでした'; return; }
        pickAndSave(sheet, asin, title, async (ok) => { close(); if (ok) { delete cache[asin]; await saveCache(); showCompare(); } });
      };
      setTimeout(() => input.focus(), 50);
    }

    // 編集: 並べ替え・名前・外す(価格は取りに行かない)
    async function showEdit() {
      const list = await getList();
      page.innerHTML = `
        <div class="pcx-top"><h1 class="pcx-h1">リストを編集</h1><button class="ghost done">完了</button></div>
        <p class="mut" style="margin:6px 0 14px">↑↓で並べ替え、名前を押すと表示名を変えられます。</p>
        <div class="rows">${list.map((it, i) => `
          <div class="pcx-edit">
            <span class="t" data-i="${i}">${esc(shortName(it))}<br><span class="mut">${it.yId ? 'Amazon・ヨドバシ' : 'Amazonのみ'}</span></span>
            <button data-up="${i}" ${i === 0 ? 'disabled style="opacity:.3"' : ''}>↑</button>
            <button data-down="${i}" ${i === list.length - 1 ? 'disabled style="opacity:.3"' : ''}>↓</button>
            <button class="del" data-del="${i}">外す</button>
          </div>`).join('')}</div>`;
      const move = async (i, j) => { const l = await getList(); [l[i], l[j]] = [l[j], l[i]]; await setList(l); showEdit(); };
      page.querySelectorAll('[data-up]').forEach(b => { b.onclick = () => move(+b.dataset.up, +b.dataset.up - 1); });
      page.querySelectorAll('[data-down]').forEach(b => { b.onclick = () => move(+b.dataset.down, +b.dataset.down + 1); });
      page.querySelectorAll('[data-del]').forEach(b => {
        b.onclick = async () => {
          if (!confirm('「' + shortName(list[+b.dataset.del]) + '」を外しますか?')) return;
          const l = await getList(); const [gone] = l.splice(+b.dataset.del, 1); await setList(l);
          delete cache[gone.asin]; await saveCache(); showEdit();
        };
      });
      page.querySelectorAll('.t[data-i]').forEach(t => {
        t.onclick = async () => {
          const l = await getList(); const it = l[+t.dataset.i];
          const v = window.prompt('表示名(空にすると元に戻ります)', shortName(it));
          if (v === null) return;
          it.label = v.trim() || undefined; await setList(l); showEdit();
        };
      });
      page.querySelector('.done').onclick = () => showCompare();
    }

    showCompare();
  }

  // ================= 振り分け =================
  if (location.hostname === 'www.amazon.co.jp') onAmazonProduct();
  else if (location.hostname === 'bsmlw.github.io' && location.pathname.startsWith('/price-compare/')) onSite();
})();
