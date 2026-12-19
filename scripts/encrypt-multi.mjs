#!/usr/bin/env node
/**
 * Zero-dependency multi-password page encryption.
 *
 * Usage: node scripts/encrypt-multi.mjs <clear.html> <out.html> <PASSWORD_ENV_NAME> [PASSWORD_ENV_NAME ...]
 *
 * Passwords are read from environment variables (never argv), so they do not
 * appear in process listings.
 *
 * Design (envelope encryption):
 *   - Fresh random 256-bit AES-GCM data key (DEK) + 96-bit IV per page.
 *   - Cleartext HTML encrypted with AES-256-GCM under the DEK.
 *   - For each authorized password: fresh 16-byte salt, KEK = PBKDF2-HMAC-SHA256
 *     (310,000 iterations, 256-bit), DEK wrapped with AES-256-GCM (fresh 12-byte IV).
 *   - Output is a self-contained lock screen that unwraps the DEK in the browser
 *     with WebCrypto (crypto.subtle).
 *
 * "Remember for 14 days" stores the unwrapped DEK (base64) + expiry in
 * localStorage under a key scoped to location.pathname, so remembering one page
 * never unlocks another page.
 */
import fs from "fs";
import path from "path";
import crypto from "crypto";

const ITERATIONS = 310000;
const REMEMBER_DAYS = 14;

const [input, output, ...envNames] = process.argv.slice(2);
if (!input || !output || envNames.length === 0) {
  console.error("usage: encrypt-multi.mjs <clear.html> <out.html> <PASSWORD_ENV> [PASSWORD_ENV ...]");
  process.exit(1);
}

const passwords = [];
for (const name of envNames) {
  const v = process.env[name];
  if (typeof v !== "string" || v.length === 0) {
    console.error("Missing or empty password environment variable: " + name);
    process.exit(1);
  }
  if (!passwords.includes(v)) passwords.push(v);
}

function gcmEncrypt(key, iv, plaintext) {
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([c.update(plaintext), c.final()]);
  return Buffer.concat([enc, c.getAuthTag()]); // WebCrypto expects ct||tag
}

const clear = fs.readFileSync(input);
const dek = crypto.randomBytes(32);
const iv = crypto.randomBytes(12);
const ct = gcmEncrypt(dek, iv, clear);

const slots = passwords.map((pw) => {
  const salt = crypto.randomBytes(16);
  const kek = crypto.pbkdf2Sync(Buffer.from(pw, "utf8"), salt, ITERATIONS, 32, "sha256");
  const wiv = crypto.randomBytes(12);
  return {
    salt: salt.toString("base64"),
    iv: wiv.toString("base64"),
    ct: gcmEncrypt(kek, wiv, dek).toString("base64"),
  };
});

const payload = JSON.stringify({
  v: 1,
  kdf: "PBKDF2-SHA256",
  iter: ITERATIONS,
  iv: iv.toString("base64"),
  ct: ct.toString("base64"),
  slots,
}).replace(/</g, "\\u003c");

const html = [
'<!DOCTYPE html>',
'<html lang="en">',
'<head>',
'<meta charset="utf-8" />',
'<meta name="viewport" content="width=device-width, initial-scale=1" />',
'<meta name="robots" content="noindex, nofollow" />',
'<title>Gary A · Danelfin dashboards</title>',
'<style>',
'  html, body { margin: 0; padding: 0; background: #0f172a; color: #e2e8f0;',
'    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }',
'  .lock-wrap { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px; box-sizing: border-box; }',
'  .lock-card { width: 100%; max-width: 360px; background: #1e293b; border: 1px solid #334155; border-radius: 12px;',
'    padding: 32px 28px; box-sizing: border-box; box-shadow: 0 10px 30px rgba(0,0,0,.35); }',
'  .lock-card h1 { font-size: 1.15rem; margin: 0 0 6px; color: #f8fafc; text-align: center; }',
'  .lock-card p.hint { margin: 0 0 20px; color: #94a3b8; font-size: .9rem; text-align: center; }',
'  .lock-card label.pw { display: block; font-size: .85rem; color: #cbd5e1; margin-bottom: 6px; }',
'  .lock-card input[type=password] { width: 100%; box-sizing: border-box; padding: 10px 12px; font-size: 16px;',
'    border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #f8fafc; outline: none; }',
'  .lock-card input[type=password]:focus { border-color: #3b82f6; }',
'  .remember { display: flex; align-items: center; gap: 8px; margin: 14px 0 18px; font-size: .88rem; color: #cbd5e1; }',
'  .lock-card button { width: 100%; padding: 11px 12px; font-size: 1rem; font-weight: 600; border: 0; border-radius: 8px;',
'    background: #3b82f6; color: #fff; cursor: pointer; }',
'  .lock-card button:disabled { opacity: .6; cursor: default; }',
'  .lock-error { min-height: 1.2em; margin: 14px 0 0; text-align: center; color: #f87171; font-size: .9rem; }',
'</style>',
'</head>',
'<body class="dash-locked">',
'<div class="lock-wrap">',
'  <form class="lock-card" id="dash-lock-form" autocomplete="off">',
'    <h1>Gary A · Danelfin dashboards</h1>',
'    <p class="hint">Enter the password to view this research dashboard.</p>',
'    <label class="pw" for="dash-password">Password</label>',
'    <input type="password" id="dash-password" name="password" placeholder="Password" autocomplete="current-password" autofocus />',
'    <label class="remember"><input type="checkbox" id="dash-remember" /> Remember for 14 days</label>',
'    <button type="submit" id="dash-unlock">Unlock</button>',
'    <p class="lock-error" id="dash-error" role="alert" aria-live="polite"></p>',
'  </form>',
'</div>',
'<script type="application/json" id="dash-payload">' + payload + '<\/script>',
'<script>',
'(function () {',
'  "use strict";',
'  var P = JSON.parse(document.getElementById("dash-payload").textContent);',
'  var STORE_KEY = "danelfin_dash_key_" + location.pathname;',
'  var REMEMBER_MS = ' + REMEMBER_DAYS + ' * 24 * 60 * 60 * 1000;',
'  var form = document.getElementById("dash-lock-form");',
'  var pwInput = document.getElementById("dash-password");',
'  var remember = document.getElementById("dash-remember");',
'  var btn = document.getElementById("dash-unlock");',
'  var errEl = document.getElementById("dash-error");',
'  var enc = new TextEncoder();',
'',
'  function b64ToBytes(b) {',
'    var s = atob(b), a = new Uint8Array(s.length);',
'    for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);',
'    return a;',
'  }',
'  function bytesToB64(buf) {',
'    var a = new Uint8Array(buf), s = "";',
'    for (var i = 0; i < a.length; i++) s += String.fromCharCode(a[i]);',
'    return btoa(s);',
'  }',
'  function deriveKek(password, salt) {',
'    return crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]).then(function (base) {',
'      return crypto.subtle.deriveKey(',
'        { name: "PBKDF2", salt: salt, iterations: P.iter, hash: "SHA-256" },',
'        base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);',
'    });',
'  }',
'  function unwrapDek(password) {',
'    var i = 0;',
'    function next() {',
'      if (i >= P.slots.length) return Promise.resolve(null);',
'      var slot = P.slots[i++];',
'      return deriveKek(password, b64ToBytes(slot.salt)).then(function (kek) {',
'        return crypto.subtle.decrypt({ name: "AES-GCM", iv: b64ToBytes(slot.iv) }, kek, b64ToBytes(slot.ct));',
'      }).then(function (raw) { return new Uint8Array(raw); }, function () { return next(); });',
'    }',
'    return next();',
'  }',
'  function decryptHtml(dekBytes) {',
'    return crypto.subtle.importKey("raw", dekBytes, { name: "AES-GCM" }, false, ["decrypt"]).then(function (k) {',
'      return crypto.subtle.decrypt({ name: "AES-GCM", iv: b64ToBytes(P.iv) }, k, b64ToBytes(P.ct));',
'    }).then(function (plain) { return new TextDecoder().decode(plain); });',
'  }',
'  function render(html) {',
'    // If called while the lock page is still parsing (remembered auto-unlock),',
'    // document.write() would INSERT rather than replace. Wait until parsing ends.',
'    if (document.readyState === "loading") {',
'      document.addEventListener("DOMContentLoaded", function () { render(html); }, { once: true });',
'      return;',
'    }',
'    document.open();',
'    document.write(html);',
'    document.close();',
'  }',
'  function saveRemembered(dekBytes) {',
'    try {',
'      localStorage.setItem(STORE_KEY, JSON.stringify({ k: bytesToB64(dekBytes), exp: Date.now() + REMEMBER_MS }));',
'    } catch (e) {}',
'  }',
'  function loadRemembered() {',
'    try {',
'      var raw = localStorage.getItem(STORE_KEY);',
'      if (!raw) return null;',
'      var o = JSON.parse(raw);',
'      if (!o || !o.k || !o.exp || Date.now() > o.exp) { localStorage.removeItem(STORE_KEY); return null; }',
'      return b64ToBytes(o.k);',
'    } catch (e) { return null; }',
'  }',
'  function clearRemembered() { try { localStorage.removeItem(STORE_KEY); } catch (e) {} }',
'',
'  form.addEventListener("submit", function (ev) {',
'    ev.preventDefault();',
'    errEl.textContent = "";',
'    var pw = pwInput.value;',
'    if (!pw) { errEl.textContent = "Incorrect password"; return; }',
'    btn.disabled = true;',
'    btn.textContent = "Unlocking…";',
'    unwrapDek(pw).then(function (dek) {',
'      if (!dek) throw new Error("bad");',
'      return decryptHtml(dek).then(function (html) {',
'        if (remember.checked) saveRemembered(dek); else clearRemembered();',
'        pwInput.value = "";',
'        render(html);',
'      });',
'    }).catch(function () {',
'      errEl.textContent = "Incorrect password";',
'      btn.disabled = false;',
'      btn.textContent = "Unlock";',
'      pwInput.select();',
'    });',
'  });',
'',
'  var saved = loadRemembered();',
'  if (saved) {',
'    decryptHtml(saved).then(render, clearRemembered);',
'  }',
'})();',
'<\/script>',
'</body>',
'</html>',
''].join("\n");

fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, html);

// Self-check: make sure no password leaked into the output.
const out = fs.readFileSync(output, "utf8");
for (const pw of passwords) {
  if (out.includes(pw)) {
    console.error("Refusing to publish: password found in output");
    fs.rmSync(output, { force: true });
    process.exit(1);
  }
}
console.log("encrypted " + input + " -> " + output + " (" + slots.length + " key slot" + (slots.length === 1 ? "" : "s") + ")");
