export function mount(root, {document, window, ResizeObserver, requestAnimationFrame, cancelAnimationFrame, mardo} = globalThis) {
  const view = root.querySelector(".ar-list"), rail = root.querySelector(".ar-rail");
  const summary = root.querySelector(".ar-summary"), status = root.querySelector(".ar-status");
  const buttons = root.querySelectorAll("header button");
  const name = root.querySelector(".ar-name"), author = root.querySelector(".ar-author");
  const severity = root.querySelector(".ar-severity"), statusFilter = root.querySelector(".ar-filter");
  const height = 76, pool = [];
  let state = root.data, dirty = 0, frame = 0, last = -1;
  function queue(flag) {
    dirty |= flag;
    if (!frame) frame = requestAnimationFrame(renderFrame);
  }
  function send(command, index = -1) {
    if (!state?.ready) return;
    const data = { command, index, revision: state.revision };
    if (command === "annotate") data.author = name.value || "";
    if (command === "filter") data.filters = {
      status: statusFilter.value || "open", severity: severity.value || "", author: author.value || ""
    };
    mardo.send({ id: "review", data });
  }
  for (const b of buttons) b.onclick = () => send(b.value);
  statusFilter.onchange = severity.onchange = author.onchange = () => send("filter");
  author.onkeydown = e => { if (e.key === "Enter") author.blur(); };
  for (let i = 0; i < 96; i++) {
    const el = document.createElement("div");
    el.className = "ar-row";
    el.hidden = true;
    function child(tag, label) {
      const node = document.createElement(tag);
      node.appendChild(document.createTextNode(label));
      el.appendChild(node);
      return node;
    }
    const title = child("strong", ""), text = child("div", ""), detail = child("div", "");
    const resolve = child("button", "Resolve"), attach = child("button", "Attach");
    const slot = { el, title, text, detail, resolve, attach, index: -1, row: null };
    el.tabIndex = 0;
    el.setAttribute("role", "button");
    el.onclick = ev => {
      const row = slot.row;
      if (!row || slot.el.hidden || slot.revision !== state?.revision) return;
      if (ev.target === resolve && row.change !== undefined) send("accept-change",row.change);
      else if (ev.target === resolve) send(row.resolved ? "reopen" : "resolve", row.note);
      else if (ev.target === attach) send(row.resolved ? "remove" : "attach", row.note);
      else if (row.change !== undefined) send("jump", row.change);
      else send("show", row.note);
    };
    el.onkeydown = e => { if (e.target === el && e.key === "Enter") el.click(); };
    pool.push(slot);
    rail.appendChild(el);
  }
  function renderFrame() {
    frame = 0;
    const top = view.scrollTop, size = view.clientHeight, s = state;
    const flags = dirty;
    dirty = 0;
    if (!s) return;
    const start = Math.max(0, Math.floor(top / height) - 3);
    if (start === last && flags === 1) return;
    last = start;
    const stop = Math.min(s.rows.length, start + pool.length, start + Math.ceil(size / height) + 7);
    if (flags & 2) {
      rail.style.height = (s.rows.length * height) + "px";
      summary.firstChild.nodeValue = s.count + " notes  ·  " + s.changes + " changes";
      statusFilter.value = s.filters?.status || "open";
      severity.value = s.filters?.severity || "";
      if (document.activeElement !== author) author.value = s.filters?.author || "";
      status.firstChild.nodeValue = [s.warning, s.status].filter(Boolean).join(" · ") ||
        (s.rows.length ? "Click a row to inspect its lines." : "Select lines and add a note, or edit the document to see changes.");
      for (const b of buttons) b.disabled = !s.ready;
    }
    for (let i = 0; i < pool.length; i++) {
      const slot = pool[i];
      if (slot.index >= 0 && (slot.index < start || slot.index >= stop)) {
        slot.el.hidden = true; slot.index = -1;
      }
    }
    for (let i = start; i < stop; i++) {
      const slot = pool[i % pool.length], row = s.rows[i];
      slot.revision = s.revision;
      if (slot.index === i && slot.row === row) {
        slot.el.classList.toggle("active", row.change === s.cursor);
        continue;
      }
      slot.index = i; slot.row = row;
      slot.el.style.transform = "translate3d(0," + i * height + "px,0)";
      slot.el.style.borderLeftColor = "var(--mardo-" + row.color + ")";
      slot.el.classList.toggle("active", row.change === s.cursor);
      slot.title.firstChild.nodeValue = row.label + (row.author ? " · " + row.author : "");
      slot.text.firstChild.nodeValue = row.text;
      slot.detail.firstChild.nodeValue = row.detail;
      slot.el.title = row.text + "\n" + row.detail;
      slot.resolve.hidden = false;
      slot.resolve.firstChild.nodeValue = row.change !== undefined ? "Accept" : row.resolved ? "Reopen" : "Resolve";
      slot.attach.hidden = !row.detached && !row.resolved;
      slot.attach.firstChild.nodeValue = row.resolved ? "Delete" : "Attach";
      slot.el.hidden = false;
    }
  }
  view.onscroll = () => queue(1);
  root.addEventListener("mardodata", () => { state = root.data; queue(2); });
  const observer = new ResizeObserver(() => queue(2));
  observer.observe(view);
  window.addEventListener("pagehide", () => { observer.disconnect(); cancelAnimationFrame(frame); }, { once: true });
  queue(2);
}

// Script raw text needs JavaScript escapes for HTML delimiters. Only embed
// the local mount function here. Review data arrives separately via root.data.
function escapeHtml() {
  return mount.toString().replace(/<(?=\/?script\b|!--)/gi, "\\x3c");
}

export const drawer = `<style>
.ar{display:flex;flex-direction:column;height:100vh;color:var(--mardo-text);font:13px var(--mardo-font,system-ui)}
.ar header{padding:12px;display:grid;gap:8px}.ar h2{margin:0;font-size:15px}.ar button{color:inherit;border:1px solid var(--mardo-border);border-radius:6px;background:var(--mardo-panel);font:inherit;padding:5px;cursor:pointer}
.ar button:hover,.ar-row:hover,.ar-row.active{background:var(--mardo-highlight)}
.ar-nav{display:grid;grid-template-columns:1fr 1fr;gap:6px}.ar-summary,.ar-status,.ar-row div:last-of-type{color:var(--mardo-muted);font-size:12px}
.ar-status{overflow:hidden;overflow-wrap:anywhere;max-height:56px}.ar-list{overflow:auto;flex:1;min-height:0}.ar-rail{position:relative}
.ar-row{position:absolute;inset:0 0 auto;height:76px;box-sizing:border-box;border-top:1px solid var(--mardo-border);border-left:3px solid;padding:6px 10px;contain:layout style paint;will-change:transform;cursor:pointer}
.ar-row div,.ar-row strong{display:block;overflow:hidden;white-space:pre;text-overflow:ellipsis;line-height:20px}
.ar-row button{position:absolute;right:6px;bottom:5px;font-size:11px;padding:2px 4px}.ar-row button:last-child{right:64px}
.ar header .ar-copy{border-color:var(--mardo-accent);color:var(--mardo-accent)}
.ar input,.ar select{min-width:0;padding:4px;color:inherit;background:var(--mardo-panel);border:1px solid var(--mardo-border);border-radius:5px;font:inherit}
.ar header{grid-template-columns:minmax(0,1fr)}.ar-nav{grid-template-columns:repeat(2,minmax(0,1fr))}
</style><section class="ar">
<header><h2>Review Drawer</h2><div class="ar-summary">…</div>
<div class="ar-nav"><button value="prev">← Prev</button><button value="next">Next →</button></div>
<button value="baseline">Mark Snapshot as Baseline</button>
<div class="ar-nav"><input class="ar-name" aria-label="Name for new notes" placeholder="Reviewer name" maxlength="80">
<button value="annotate">＋ Annotate selection</button></div>
<div class="ar-nav"><select class="ar-filter" aria-label="Note status"><option value="open">Open</option>
<option value="resolved">Resolved</option><option value="all">All notes</option></select>
<select class="ar-severity" aria-label="Severity"><option value="">All severities</option>
<option value="blocking">Blocking</option><option value="change">Change</option><option value="clarify">Clarify</option>
<option value="check">Check</option><option value="accepted">Accepted</option></select></div>
<input class="ar-author" placeholder="Filter by reviewer name" aria-label="Filter by reviewer name">
<div class="ar-nav"><button value="next-note">Next open note</button><button value="verify">Check references</button>
<button class="ar-copy" value="copy-markdown">Packet · MD</button><button value="copy-json">Packet · JSON</button></div>
<button value="copy">Copy filtered notes only</button>
<div class="ar-status" role="status">…</div></header>
<div class="ar-list"><div class="ar-rail"></div></div></section>
<script>(${escapeHtml()})(document.currentScript?.closest("mardo-item") || document.querySelector('mardo-item[item="review"]'))</script>`;
