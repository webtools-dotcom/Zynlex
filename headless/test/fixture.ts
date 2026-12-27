/**
 * A small app with the kinds of bugs agents chase: a form posting to the wrong
 * endpoint, a delete behind confirm(), an exception on a button, an API to mock.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

const PAGE = `<!doctype html><meta name="viewport" content="width=device-width"><title>Fixture</title>
<h1>Events</h1>
<ul id="comments"><li>Anna: hi</li></ul>
<label>Comment <input id="text"></label>
<button id="post">Post</button>
<button id="del">Delete</button>
<button id="boom">Boom</button>
<p id="orders">loading</p>
<p id="status" role="status"></p>
<input type="file" id="file" aria-label="Photo">
<div id="src" style="width:40px;height:40px">Card</div><div id="dst" style="width:40px;height:40px">Bin</div>
<p id="drop"></p><p id="clicked"></p><p id="boot"></p>
<script>
document.getElementById('boot').textContent = (window.seed || 'none') + ' ' + (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
const $ = (s) => document.querySelector(s);
$('#post').onclick = async () => {
  const r = await fetch('/api/comment', { method: 'POST', body: $('#text').value });
  $('#text').value = '';
  if (r.ok) $('#comments').insertAdjacentHTML('beforeend', '<li>You: ' + await r.text() + '</li>');
};
$('#del').onclick = () => { if (confirm('Delete it?')) $('#status').textContent = 'Deleted'; };
$('#boom').onclick = () => { null.x; };
$('#file').onchange = () => { $('#drop').textContent = 'file ' + $('#file').files[0].name; };
let held = '';
$('#src').onmousedown = () => { held = 'Card'; };
$('#dst').onmouseup = () => { if (held) $('#drop').textContent = held + ' dropped'; held = ''; };
document.addEventListener('click', (e) => { $('#clicked').textContent = e.clientX + ',' + e.clientY; });
fetch('/api/orders').then(r => r.ok ? r.json() : Promise.reject(r.status))
  .then(o => $('#orders').textContent = o.length + ' orders', s => $('#orders').textContent = 'error ' + (s.name || s));
</script>`;

/** Controls agents stumble on: pickers, styled checkboxes, shadow DOM, late buttons. */
const HARD = `<!doctype html><title>Hard</title>
<input id="date" type="date" aria-label="Date"><input id="range" type="range" max="10"><input id="txt" aria-label="Text">
<label><input id="cb" type="checkbox" style="position:absolute;opacity:0"><span>Fancy box</span></label>
<select id="multi" multiple><option>a<option>b<option>c</select>
<button id="dbl">Dbl</button><button id="ctx">Ctx</button>
<div style="cursor:pointer" onclick="this.textContent='In cart'">Red shirt</div><my-card></my-card><button id="late" disabled>Late</button><button id="hid" style="display:none">Hid</button>
<div class="row"><b>Apple</b> <button>Buy</button></div><div class="row"><b>Pear</b> <button>Buy</button></div>
<h2>Same</h2><h3>Same</h3><p>3 items</p><p>no items</p>
<a id="dl" href="/file.csv" download>CSV</a><p id="out"></p>
<script>
const out = (t) => { document.getElementById('out').textContent = t; };
const keys = [];
document.addEventListener('keydown', (e) => keys.push(e.code + (e.shiftKey ? '+shift' : '')));
dbl.ondblclick = () => out('double');
ctx.oncontextmenu = () => out('context');
late.onclick = () => out('late');
customElements.define('my-card', class extends HTMLElement {
  connectedCallback() {
    this.attachShadow({ mode: 'open' }).innerHTML = '<button>Inside</button>';
    this.shadowRoot.querySelector('button').onclick = () => out('shadow');
  }
});
document.querySelectorAll('.row button').forEach((b) => { b.onclick = () => out(b.parentNode.textContent.split(' ')[0]); });
</script>`;

export async function startFixture(): Promise<{ url: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    if (req.url === "/") return res.end(PAGE);
    if (req.url === "/hard") return res.end(HARD);
    if (req.url === "/file.csv") return res.end("a,b");
    if (req.url === "/500") {
      res.statusCode = 500;
      return res.end("broken");
    }
    if (req.url === "/api/orders") {
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify([{ id: 1 }, { id: 2 }]));
    }
    if (req.url === "/api/comments" && req.method === "POST") {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => res.end(body));
      return;
    }
    res.statusCode = 404;
    res.end("not found");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/`, close: () => server.close() };
}
