import { parseUnifiedDiff, applyHunks } from "./patch.js";
import { anchor, authorOf, changeSteps, location, matchesNote, prompt, range, reanchor, severity, short, snapshot, storageKey, types } from "./review.js";
import { precise, passage, checkPassages, sections, packet, markdownChanges, verifyReferences, referencesCurrent } from "./packet.js";
import { drawer } from "./drawer.js";

const colors = ["warning", "info", "accent", "success", "error", "warning"];
const MAX_NOTES = 512;
const openFilter = {status:"open", author:"", severity:""};

export function onLoad({ mardo, doc }) {
  const editor = doc.id;
  let path, win, active = true, epoch = 0, version = -1, ready = false;
  let base, current, notes = [], hunks = [], picked = null, cursor = -1;
  let targets = new Map();
  let filters = openFilter, headings = [], evidence = [], verification = 0, noteCursor = -1;
  let changeRows=[], comparison=null;
  function* compareSteps(next,edits) {
    const names=sections(next), rows=[];
    yield;
    const diff=edits ?? (yield* changeSteps(base,next));
    let oldHeadings;
    for (let i=0;i<diff.length;i++) {
      if (i && i%512===0) yield;
      const h=diff[i];
      h.section=h.added ? names[h.first] : (oldHeadings ||= sections(base))[h.old];
      const label=h.added ? location(h.first,h.added) : "Deleted " + location(h.old,h.removed);
      rows.push({label:label + "  +" + h.added + "  −" + h.removed + (h.section ? " · " + h.section : ""),
        change:i, color:"muted", text:h.removed ? "− " + short(base.lines[h.old],140) : "",
        detail:h.added ? "+ " + short(next.lines[h.first],140) : ""});
    }
    return {headings:names,hunks:diff,changeRows:rows};
  }
  function compare() {
    const steps=compareSteps(current);
    let part;
    do { part=steps.next(); } while (!part.done);
    ({headings,hunks,changeRows}=part.value);
    cursor=-1;
  }
  let pending = [], scene = [], dirty = true, alarm = null;
  let status = "", warning = "", revision = 0, serial = Promise.resolve();
  let patchSerial = 0;
  let writable = false, moved = false;
  const badges = [];
  function badgeFor(i) {
    return badges[i] ||= {
      kind: "draw", id: "badge-" + i, at: { editor, range: [0, 0] }, flow: "overlay",
      ops: [{ op: "rect", x: -11, y: 3, w: 8, h: 10, fill: "var(--mardo-accent)" }],
      click: { note: i }, hover: { text: "" }
    };
  }

  function info() {
    return active ? mardo.editorInfo({ editor }) : null;
  }

  function sameEditor() {
    const meta = info();
    return !!meta && !meta.capped && meta.focused !== false && meta.path === path && meta.window === win;
  }

  function publish() {
    dirty = true;
    const meta = info();
    if (!meta || meta.capped || !meta.window) { pending = []; return; }
    win = meta.window;
    const rows = [];
    scene = [{
      id: "review", kind: "html", at: { window: win, place: "right" }, html: drawer,
      data: { revision: ++revision, rows, status, warning, ready, count: 0, filters, changes: hunks.length, cursor }
    }];
    if (picked) picked.item.at.window = win;
    if (ready && version === doc.version) {
      const occupied = new Set();
      notes.forEach((n, i) => {
        if (!matchesNote(n,filters)) return;
        const label = n.type + " · " + (n.resolved ? "Resolved · " : "") +
          (n.detached ? "Detached · " : "") + location(n.first, n.quote.length);
        const color = colors[types.indexOf(n.type)];
        rows.push({ label, color, text: n.comment, detail: short(n.exact?.text ?? n.quote.join(" "), 180), note: i,
          author: authorOf(n), severity: severity[n.type], resolved: !!n.resolved, detached: n.detached });
        if (n.detached) return;
        const hover = {text: label + "\n" + n.comment};
        if (!occupied.has(n.first)) {
          occupied.add(n.first);
          const badge = badgeFor(i);
          badge.at.range = range(current, n.first, 1);
          badge.ops[0].x = -Math.max(9, Math.min(16, meta.metrics?.gutterGap || 11));
          badge.ops[0].fill = "var(--mardo-" + color + ")";
          badge.hover = hover;
          scene.push(badge);
        }
        const span = passage(current, n);
        if (span[0] < span[1]) scene.push({
          kind: "style", id: "passage-" + i, at: { editor, range: span },
          style: "text-decoration: underline; text-decoration-color: var(--mardo-" + color + "); text-underline-offset: 3px",
          hover
        });
      });
      scene[0].data.count = rows.length;
      if (changeRows.length) scene[0].data.rows=rows.concat(changeRows);
    }
    pending = picked ? scene.concat(picked.item) : scene;
    if (alarm) pending = pending.concat(alarm);
  }

  // Serialize overlapping writes so a slow previous save cannot replace a new one.
  async function persist() {
    if (!path || !ready || !writable) return;
    moved = false;
    const token = epoch;
    const key = storageKey(path);
    const value = { path, baseline: base.text, notes };
    const job = serial.then(async () => {
      if (!active || token !== epoch) return;
      try {
        if (value.baseline.length > 1000000 || !(await mardo.storage({ mode: "write", key, value })))
          throw Error("storage");
        if (token === epoch && warning) { warning = ""; publish(); }
      } catch {
        if (token === epoch && active) {
          warning = "Session only · review could not be saved to private storage.";
          publish();
        }
      }
    });
    serial = job;
    await job;
  }

  function read() {
    if (doc.length > 1048576 || doc.lineAt({ offset: doc.length }).line >= 40000) return null;
    const text=doc.readText({ all: true });
    return typeof text==="string" && text.length===doc.length ? snapshot(text) : null;
  }

  // Keep new offsets and drawer rows private until they describe one whole
  // revision. A keystroke while suspended discards the in-progress comparison.
  function* revise(next) {
    const sameBase=base===current || base.text===current.text;
    const edits=notes.length || picked?.anchor || sameBase ? yield* changeSteps(current,next) : null;
    yield;
    const nextNotes=checkPassages(reanchor(notes,next,current,edits),next);
    yield;
    const view=yield* compareSteps(next,sameBase ? edits : null);
    return {next,nextNotes,view,edits};
  }

  function refresh(cooperative=false,save=false) {
    const meta=info();
    if (!meta || meta.capped || meta.path!==path || !ready) return false;
    const target=doc.version;
    if (version===target) return true;
    const start=Date.now();
    alarm=null;
    if (comparison?.version!==target) {
      comparison=null;
      const next=read();
      if (!next) {
        ready=false;
        status="Review paused · incomplete read or over 1 Mi characters or 40,000 lines.";
        publish();
        return false;
      }
      evidence=[]; ++verification;
      if (picked?.evidence) picked=null;
      const large=next.lines.length>=10000 || current.lines.length>=10000 || next.text.length>=131072;
      comparison={version:target,steps:revise(next),large,save:false};
    }
    comparison.save ||= save;
    let part;
    do {
      part=comparison.steps.next();
      if (!part.done && cooperative && comparison.large && Date.now()-start>=7) {
        alarm={id:"compare",kind:"alarm",at:{scope:"session"},time:Date.now()+1};
        status="Comparing changes…";
        publish();
        return false;
      }
    } while (!part.done);
    const {next,nextNotes,view,edits}=part.value;
    comparison=null;
    if (nextNotes.some((n,i)=>n.first!==notes[i].first || n.detached!==notes[i].detached ||
        n.before!==notes[i].before || n.after!==notes[i].after || n.quote!==notes[i].quote ||
        n.exact!==notes[i].exact)) moved=true;
    notes=nextNotes;
    if (picked?.anchor) picked.anchor=checkPassages(reanchor([picked.anchor],next,current,edits),next)[0];
    current=next;
    version=target;
    ({headings,hunks,changeRows}=view);
    cursor=-1;
    status="";
    publish();
    return true;
  }

  async function initialize() {
    const token = ++epoch;
    const meta = info();
    path = meta?.path;
    ready = false;
    alarm = picked = base = current = comparison = null;
    cursor = version = -1;
    notes = []; hunks = []; filters = openFilter; evidence = []; ++verification; noteCursor = -1;
    writable = false; moved = false;
    status = "Loading review…"; warning = "";
    if (!meta || meta.capped) { publish(); return; }
    const initial = read();
    if (!initial) { status = "Review paused · exceeds 1 Mi characters or 40,000 lines."; publish(); return; }
    const initialVersion = doc.version;
    let saved = null, canSave = true;
    if (path) {
      try {
        saved = await mardo.storage({ mode: "read", key: storageKey(path) });
        if (saved && (saved.path !== path || typeof saved.baseline !== "string" ||
            saved.baseline.length > 1048576 || !Array.isArray(saved.notes))) {
          saved = null;
          canSave = false;
        }
      } catch { canSave = false; }
    }
    const latest = info();
    if (!active || token !== epoch || !latest || latest.capped || latest.path !== path) return;
    writable = canSave;
    if (!writable) warning = "Session only · could not restore the previous review.";
    if (!path) warning = "Untitled · session only";
    base = saved && saved.baseline !== initial.text ? snapshot(saved.baseline) : initial;
    current = initial;
    version = initialVersion;
    notes = reanchor((saved?.notes || []).filter(n => n && types.includes(n.type) &&
      Number.isInteger(n.first) && n.first >= 0 && typeof n.comment === "string" &&
      (n.before == null || typeof n.before === "string") && (n.after == null || typeof n.after === "string") &&
      Array.isArray(n.quote) && n.quote.length && n.quote.every(s => typeof s === "string")).slice(0, MAX_NOTES), initial);
    notes = checkPassages(notes, initial);
    compare();
    ready = true;
    status = "";
    if (!refresh()) return;
    publish();
    if (!saved && writable) await persist();
  }

  function navigate(index) {
    if (!hunks.length) { status = "No changes since baseline."; publish(); return; }
    cursor = (index + hunks.length) % hunks.length;
    const h = hunks[cursor];
    doc.select({ range: range(current, h.first, h.added), align: "center" });
    status = "Change " + (cursor + 1) + " of " + hunks.length;
    publish();
  }

  function patchPicker(review) {
    const {file, accepted} = review;
    const id = "patch-" + (++patchSerial);
    const choices = file.hunks.map((h, i) => {
      const first = h.lines.find(l => l.sign === "+") || h.lines[0];
      return { title: (accepted.has(i) ? "✓ " : "○ ") + "L" + (h.from+1) + " " + short(h.heading, 80),
        detail: short(first.sign + first.text, 150), data: {i} };
    });
    choices.push({title: "Copy result · " + accepted.size + " accepted", data: {copy:true}});
    picked = {review, item:{kind:"picker", id, at:{window:win}, mode:"filter",
      placeholder:"Toggle hunks, then copy result · " + file.newPath, choices}};
  }

  async function reviewPatch() {
    const token = epoch, start = version, serial = ++patchSerial;
    try {
      const text = await mardo.clipboard({mode:"read"});
      if (token !== epoch || serial !== patchSerial || picked || !sameEditor()) return;
      if (start !== doc.version) throw Error("Document changed. Review again.");
      const files = parseUnifiedDiff(text);
      const matches = files.filter(f => {
        const name = f.kind === "create" ? f.newPath : f.oldPath;
        return path === name || path?.endsWith("/" + name);
      });
      const file = !path && files.length === 1 ? files[0] : matches.length === 1 ? matches[0] : null;
      if (!file) throw Error("No unique patch for this file.");
      if (file.binary || !file.hunks.length) throw Error("No text hunks to review.");
      if (file.hunks.length > 1000) throw Error("Too many hunks to display.");
      applyHunks(current.text, file);
      patchPicker({file, accepted:new Set(), start});
    } catch (error) {
      if (token !== epoch || serial !== patchSerial || !sameEditor()) return;
      status = error.message;
    }
    publish();
  }

  async function action(command, index, data = {}) {
    if (!refresh()) return;
    status = "";
    const note = Number.isInteger(index) && notes[index];
    switch (command) {
      case "accept-change": {
        const h = hunks[index ?? cursor];
        if (!h) { status = "Step to a change before accepting it."; break; }
        const lines = base.text ? base.lines : [];
        const accepted = lines.slice(0,h.old).concat(current.lines.slice(h.first,h.first+h.added),
          lines.slice(h.old+h.removed));
        base = snapshot(accepted.join(current.text.includes("\r\n") ? "\r\n" : "\n"));
        compare();
        status = "Change accepted into the baseline. Source unchanged.";
        break;
      }
      case "next-note": {
        const visible = notes.map((n,i)=>!n.detached && !n.resolved &&
          matchesNote(n,{...filters,status:"open"}) ? i : -1).filter(i=>i>=0);
        if (!visible.length) { status = "No attached open annotations in this filter."; break; }
        visible.sort((a,b)=>notes[a].first-notes[b].first);
        noteCursor = visible[(visible.indexOf(noteCursor)+1)%visible.length];
        if (filters.status==="resolved") filters = {...filters,status:"open"};
        return action("show",noteCursor);
      }
      case "verify": {
        const serial = ++verification, start = doc.version;
        const valid = () => serial===verification && sameEditor() && doc.version===start;
        try {
          const versions = new Map();
          evidence = [];
          const results = await verifyReferences(mardo,info(),current,valid,versions);
          if (!valid()) return;
          if (!referencesCurrent(mardo,info().root,versions)) {
            status="A target changed. Check references again.";
            break;
          }
          targets = versions;
          evidence = results;
          if (!results.length) { status="No local references found."; break; }
          picked = {evidence:true, item:{id:"references-"+serial,kind:"picker",at:{window:win},mode:"filter",
            placeholder:"Local evidence · select to inspect the claim",
            choices:results.map((r,i)=>({title:r.status+" · "+r.reference,detail:"L"+r.sourceLine,data:{i}}))}};
        } catch { if (valid()) status="Open a project folder to check references."; }
        break;
      }
      case "patch": if (!picked) return reviewPatch(); return;
      case "next": return navigate(cursor + 1);
      case "prev": return navigate(cursor < 0 ? hunks.length - 1 : cursor - 1);
      case "jump": if (hunks[index]) navigate(index); return;
      case "show":
        if (note && !note.detached)
          doc.select({ range: passage(current,note), align: "center" });
        status = note?.detached ? "Select the new passage, then choose Attach." : note?.comment || "";
        break;
      case "baseline": base = current; hunks = []; changeRows=[]; cursor = -1; status = "Baseline marked."; break;
      case "filter": {
        const f = {...openFilter,...data.filters};
        if (!["open","resolved","all"].includes(f.status) ||
            (f.severity && !Object.values(severity).includes(f.severity)) || typeof f.author !== "string") return;
        filters = {status:f.status, severity:f.severity || "", author:f.author.trim()};
        break;
      }
      case "resolve":
      case "reopen":
        if (!note) return;
        notes = notes.map(n => n === note ? {...n, resolved:command === "resolve"} : n);
        status = command === "resolve" ? "Annotation resolved." : "Annotation reopened.";
        break;
      case "remove":
        if (!note?.resolved) return;
        notes = notes.filter(n => n !== note);
        status = "Resolved annotation deleted.";
        break;
      case "attach":
      case "annotate": {
        if (command === "attach" && !note) return;
        if (command === "annotate" && notes.length >= MAX_NOTES) { status = "Delete a resolved annotation before adding another."; break; }
        const selection = doc.selection();
        if (Math.abs(selection[1] - selection[0]) > 65536) { status = "Select a shorter passage."; break; }
        const span = precise(current, anchor(current, selection), selection);
        if (span.quote.join("\n").length > 65536) { status = "Passage exceeds 65,536 characters."; break; }
        if (command === "attach") {
          notes = notes.map(n => n === note ? { ...n, ...span } : n);
          status = "Annotation attached.";
          break;
        }
        picked = { anchor: span, author: short(authorOf(data), 80),
          item: { kind: "picker", id: "type", at: { window: win }, mode: "filter",
          placeholder: "Review " + location(span.first, span.quote.length), choices: types.map(title => ({ title, data: { type: title } })) } };
        break;
      }
      case "copy-markdown":
      case "copy-json":
      case "copy": {
        const token = epoch;
        try {
          const root = info()?.root;
          const file = root && path?.startsWith(root+"/") ? path.slice(root.length+1) : path || "Untitled";
          const visible = notes.filter(n => matchesNote(n,filters));
          const stale = command!=="copy" && evidence.length && !referencesCurrent(mardo,root,targets);
          if (stale) evidence = [];
          const data = command==="copy" ? null : packet(file,visible,base,current,hunks,headings,evidence);
          const text = command==="copy-json" ? JSON.stringify(data,null,2) :
            prompt(file,visible)+(data ? markdownChanges(data) : "");
          const ok = await mardo.clipboard({ mode: "write", text });
          if (token !== epoch) return;
          status = !ok ? "Clipboard unavailable." : stale ?
            "Copied without stale evidence. Check references again." : "Review prompt copied.";
        } catch { if (token === epoch) status = "Copy failed · check clipboard size."; }
        if (!active || token !== epoch) return;
        break;
      }
      default: return;
    }
    publish();
    if (["resolve","reopen","remove","baseline","attach","accept-change"].includes(command)) await persist();
  }

  return {
    on: {
      ready: initialize,
      async editorChanged({ editor: id }) {
        if (id !== editor || !active) return;
        const meta = info();
        if (!meta || meta.capped) { ++epoch; ready = false; current = comparison = alarm = picked = null; publish(); return; }
        if (meta.path !== path || !current) return initialize();
        if (meta.focused === false || win !== meta.window) {
          ++patchSerial; ++verification;
          picked = null;
          publish();
        }
        if (version !== doc.version) refresh(true);
      },
      change() {
        if (!active || !ready || version === doc.version || alarm) return;
        // Coalesce typing and external reloads. Cursor and scroll events cost O(1).
        const meta = info();
        if (!meta || meta.capped) { publish(); return; }
        alarm = { id: "compare", kind: "alarm", at: { scope: "session" }, time: Date.now() + 90 };
        pending = [scene[0], alarm];
        if (picked) pending.push(picked.item);
        dirty = true;
      },
      alarm({ id }) {
        if (id!=="compare" || !alarm) return;
        const save=comparison?.save;
        if (refresh(true,save) && save && moved) return persist();
      },
      pause() {
        if (!active) return;
        if (!ready) return initialize();
        if (refresh(true,true) && moved) return persist();
      },
      save() { if (active && refresh(true,true) && moved) return persist(); },
      files({root}) {
        if (info()?.root!==root || !active) return;
        ++verification;
        if (evidence.length) {
          evidence = [];
          if (picked?.evidence) picked = null;
          status = "Project changed. Check references again.";
          publish();
        }
      },
      command({ command }) { return action(command); },
      message({ id, data }) {
        if (id === "review" && data?.revision === revision) {
          if (data.command==="accept-change" && version!==doc.version) return;
          return action(data.command, data.index, data);
        }
      },
      click({ id, data }) {
        if (id === "badge-" + data?.note) return action("show", data.note);
      },
      async pick({ id, data, query, cancelled, editor:target, window }) {
        if ((target && target!==editor) || (window && window!==win)) return;
        if (!picked || id !== picked.item.id || !refresh() || !picked || !sameEditor()) return;
        if (cancelled) { picked = null; publish(); return; }
        if (picked.evidence) {
          const check = evidence[data?.i];
          if (!referencesCurrent(mardo,info().root,targets)) {
            evidence = [];
            status = "A target changed. Check references again.";
          } else if (check) doc.select({range:range(current,check.sourceLine-1,1),align:"center"});
          picked = null;
          publish();
          return;
        }
        if (picked.review) {
          const {review} = picked;
          picked = null;
          if (review.start !== doc.version) status = "Document changed. Review again.";
          else if (data?.copy === true) {
            const token = epoch;
            try {
              const text = applyHunks(current.text, review.file, review.accepted);
              const ok = await mardo.clipboard({mode:"write", text});
              if (!active || token !== epoch) return;
              status = ok ? "Patched text copied." : "Clipboard unavailable.";
            } catch (error) {
              if (!active || token !== epoch) return;
              status = error.message;
            }
          } else if (Number.isInteger(data?.i) && review.file.hunks[data.i]) {
            if (!review.accepted.delete(data.i)) review.accepted.add(data.i);
            patchPicker(review);
          }
          publish();
          return;
        }
        if (id === "type" && types.includes(data?.type)) {
          picked.type = data.type;
          picked.item = { kind: "picker", id: "comment", at: { window: win }, mode: "prompt",
            placeholder: picked.type + " · " + location(picked.anchor.first, picked.anchor.quote.length) };
          publish();
          return;
        }
        const comment = (query || "").trim();
        if (id === "comment" && comment) {
          const note = { ...picked.anchor, type: picked.type, author: picked.author, resolved:false, comment };
          notes = notes.concat(note);
          if (!matchesNote(note,filters)) filters = openFilter;
        }
        else status = "Annotation cancelled.";
        picked = null;
        publish();
        if (id === "comment" && comment) await persist();
      }
    },
    onRender() {
      if (!dirty) return false;
      dirty = false;
      return pending;
    },
    onUnload() {
      active = false; ++epoch;
      current = base = picked = alarm = comparison = null;
      changeRows=[];
      scene = pending = notes = hunks = [];
      dirty = true;
    }
  };
}
