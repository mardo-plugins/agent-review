// Git and unified patches are data. Paths never become filesystem targets.
function invalid(reason) { throw Error("Invalid patch · " + reason); }

function pathName(raw, prefix = "") {
  let path = raw.split("\t")[0];
  if (path.startsWith('"')) {
    // Git quotes UTF-8 bytes as C-style octal escapes.
    path = path.replace(/(?:\\[0-3][0-7]{2})+/g, s => {
      const bytes = s.split("\\").slice(1).map(n => "%" + parseInt(n,8).toString(16).padStart(2,"0"));
      return JSON.stringify(decodeURIComponent(bytes.join(""))).slice(1,-1);
    });
    path = JSON.parse(path);
  }
  if (typeof path !== "string" || !path || path.includes("\0")) invalid("path");
  if (prefix && path.startsWith(prefix)) path = path.slice(2);
  if (!path) invalid("empty path");
  return path;
}

export function parseUnifiedDiff(text) {
  if (typeof text !== "string" || text.length > 4194304 || text.includes("\0")) invalid("size or binary input");
  // Bound the line array before splitting a clipboard full of newlines.
  if (text.length > 120000) {
    let count = 1;
    for (let at=text.indexOf("\n"); at>=0; at=text.indexOf("\n",at+1))
      if (++count>120000) invalid("too many lines");
  }
  const lines = text.split("\n");
  lines[0] = lines[0].replace(/^\uFEFF/,"");
  if (lines.at(-1) === "") lines.pop();
  const files = [];
  let file, h, old, added, previous;
  function start() {
    if (files.length >= 10000) invalid("too many files");
    file = {oldPath:"", newPath:"", kind:"modify", binary:false, hunks:[]};
    files.push(file);
    previous = null;
  }
  function finish() {
    if (h && (old || added)) invalid("incomplete hunk");
    if (h && !h.lines.some(l => l.sign !== " ")) invalid("hunk has no changes");
    h = null;
  }
  for (let i=0; i<lines.length; i++) {
    const line = lines[i].replace(/\r$/, "");
    if (h && line === "\\ No newline at end of file") {
      const last = h.lines.at(-1);
      if (!last || last.noEol || (last.sign !== "+" && old) || (last.sign !== "-" && added))
        invalid("newline marker");
      // The patch terminator after an unterminated record isn't part of
      // the file. A CR before that LF is actual data, even at EOF.
      if (last.cr && !h.crlf) last.text += "\r";
      last.noEol = true;
      if (last.sign !== "+") file.oldEnd = true;
      if (last.sign !== "-") file.newEnd = true;
      continue;
    }
    if (h && (old || added)) {
      const sign = line[0];
      if (sign !== " " && sign !== "+" && sign !== "-") invalid("line prefix");
      if (sign !== "+" && --old < 0) invalid("old line count");
      if (sign !== "-" && --added < 0) invalid("new line count");
      const cr = lines[i].endsWith("\r");
      // A CR in a record but not its header identifies raw line endings
      // for the whole file, including other hunks containing only LF.
      if (!h.crlf && cr) file.explicitEol = true;
      h.lines.push({sign, text:line.slice(1), cr, noEol:false});
      continue;
    }
    finish();
    if (line.startsWith("diff --git ")) {
      start();
      file.explicitEol = true;
      const fields = /^diff --git ("(?:\\.|[^"\\])*"|a\/.*?) ("(?:\\.|[^"\\])*"|b\/.*)$/.exec(line);
      if (fields) {
        file.oldPath = pathName(fields[1],"a/");
        file.newPath = pathName(fields[2],"b/");
      }
    } else if (line.startsWith("--- ") && lines[i+1]?.startsWith("+++ ")) {
      if (!file || file.headers || file.hunks.length || file.binary) start();
      file.headers = true;
      file.oldPath = pathName(line.slice(4),"a/");
      file.newPath = pathName(lines[++i].replace(/\r$/, "").slice(4),"b/");
      if (file.oldPath === "/dev/null" && file.newPath === "/dev/null") invalid("two null paths");
      if (file.oldPath === "/dev/null") file.kind = "create";
      else if (file.newPath === "/dev/null") file.kind = "delete";
    } else if (line.startsWith("@@")) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@([ \t].*|)$/.exec(line);
      if (!m || !file || file.binary || !file.headers) invalid("hunk header");
      const a=Number(m[1]), b=Number(m[3]);
      old=Number(m[2] ?? 1); added=Number(m[4] ?? 1);
      if (![a,b,old,added].every(Number.isSafeInteger) || a+old>2147483647 || b+added>2147483647 ||
          (!old && !added) || (old && !a) || (added && !b)) invalid("line coordinates");
      const from = a - Number(old>0), to = b - Number(added>0);
      const prev = previous;
      if (prev && (from < prev.from+prev.oldCount || to < prev.to+prev.newCount ||
          (from===prev.from && !prev.oldCount))) invalid("overlapping hunks");
      if ((file.oldEnd && old) || (file.newEnd && added)) invalid("record after end of file");
      if ((file.kind==="create" && (old || from)) || (file.kind==="delete" && (added || to)))
        invalid("null path coordinates");
      if (from - (prev ? prev.from+prev.oldCount : 0) !== to - (prev ? prev.to+prev.newCount : 0))
        invalid("inconsistent offsets");
      h = previous = {from,to,oldCount:old,newCount:added,heading:m[5].trim(),crlf:lines[i].endsWith("\r"),lines:[]};
      file.hunks.push(h);
    } else if (file?.headers && line) invalid("unexpected line");
    else if (/^(rename|copy) (from|to) /.test(line)) {
      if (!file) invalid("metadata");
      const [,kind,side,path] = /^(rename|copy) (from|to) (.*)$/.exec(line);
      file.kind = kind;
      file[side === "from" ? "oldPath" : "newPath"] = pathName(path);
    } else if (/^(?:Binary files .* differ|GIT binary patch)$/.test(line)) {
      if (!file) start();
      file.binary=true;
    } else if (file && line.startsWith("new file mode ")) file.kind="create";
    else if (file && line.startsWith("deleted file mode ")) file.kind="delete";
    else if (file && !file.binary && (/^[+\- ]/.test(line) || file.hunks.length && line)) invalid("unexpected line");
  }
  finish();
  if (!files.length) invalid("no files");
  return files;
}

// Check every original range, even when accepting only later hunks. Walk
// once in original coordinates, so earlier skips never shift later targets.
export function applyHunks(source, file, accepted = null, baseline = source) {
  if (source !== baseline) throw Error("Stale patch · document changed");
  if (file.binary) throw Error("Binary patches cannot be applied to text.");
  const picks = accepted === null ? null : new Set(accepted);
  if (picks) for (const i of picks)
    if (!Number.isInteger(i) || !file.hunks[i]) invalid("unknown hunk");
  if (file.kind === "create" && source) throw Error("Stale patch · expected an empty file");
  const nl = source.match(/\r?\n/)?.[0] || (file.hunks[0]?.crlf ? "\r\n" : "\n");
  const lines = source.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const terminated = source.endsWith("\n");
  const raw = i=>lines[i]+(i+1<lines.length || terminated ? "\n" : "");
  const out = [];
  let cursor = 0, pastEnd=false;
  function emit(text) {
    if (pastEnd) invalid("text after missing newline");
    out.push(text);
    pastEnd = !text.endsWith("\n");
  }
  for (let i=0; i<file.hunks.length; i++) {
    const h=file.hunks[i], take=!picks || picks.has(i);
    const explicitEol = file.explicitEol && !h.crlf;
    if (cursor>h.from || h.from+h.oldCount>lines.length) throw Error("Stale or overlapping patch");
    while (cursor<h.from) emit(raw(cursor++));
    for (const l of h.lines) {
      if (l.sign === "+") {
        // Git uses LF for patch metadata even when records contain CRLF.
        // Clipboard transport may also convert the entire diff to CRLF.
        const eol = explicitEol ? (l.cr ? "\r\n" : "\n") : nl;
        if (take) emit(l.text + (l.noEol ? "" : eol));
      } else {
        const original=raw(cursor);
        if (original.replace(/\r?\n$/,"") !== l.text || l.noEol !== !original.endsWith("\n") ||
            (explicitEol && !l.noEol && l.cr !== original.endsWith("\r\n")))
          throw Error("Stale patch at line " + (cursor+1));
        if (!take || l.sign === " ") emit(original);
        cursor++;
      }
    }
  }
  if (file.kind === "delete" && file.hunks.length && cursor !== lines.length)
    throw Error("Stale patch · incomplete deletion");
  while (cursor<lines.length) emit(raw(cursor++));
  return out.join("");
}
