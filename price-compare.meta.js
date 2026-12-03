// ==UserScript==
// @name         価格比較(Amazon × ヨドバシ)
// @description  買う物リストを、Amazon とヨドバシのポイント込みの単価でまとめて比べる。価格は「更新」を押したときに取得し、端末の中にだけ保存する。
// @version      3.1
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
