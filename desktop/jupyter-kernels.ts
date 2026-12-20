// Persistent stateful Jupyter kernel worker manager (`desktop/jupyter-kernels.ts`).
//
// Keeps long-lived Python, Node.js, Denext, and Deno kernel processes alive per notebook session
// so variables, imports, DataFrames, and functions persist across cells — with auto last-expression
// `execute_result` (including `_repr_html_`, `_repr_svg_`, `_repr_png_`, `_repr_latex_`), automatic
// headless `matplotlib` figure capture, IPython-style magics (`!cmd`, `%time`, `%who`, `%whos`,
// `%pwd`, `%cd`, `%reset`, `%matplotlib`), live Variable Explorer inspection, Tab completion,
// interrupt (SIGINT), and restart.

import { programPath, resolveProgram } from "./pty.ts";
import type {
  JupyterCompletionResult,
  JupyterExecuteResult,
  JupyterVariable,
  NotebookOutput,
} from "../lib/jupyter/nbformat.ts";

const dec = new TextDecoder();
const enc = new TextEncoder();

const RESULT_PREFIX = "__QUTTY_KRES__";

// ---------------------------------------------------------------------------------------------
// Persistent Python 3 Kernel Worker
// ---------------------------------------------------------------------------------------------

const PERSISTENT_PY_KERNEL = String.raw`
import ast, base64, contextlib, io, json, os, subprocess, sys, time, traceback

PREFIX = "__QUTTY_KRES__"
os.environ.setdefault("MPLBACKEND", "Agg")
os.environ.setdefault("PYTHONIOENCODING", "utf-8")

_REAL_STDOUT = sys.stdout
_REAL_STDERR = sys.stderr

ns = {"__name__": "__main__", "__builtins__": __builtins__}
_exec_count = 0

def _emit(obj):
    _REAL_STDOUT.write(PREFIX + json.dumps(obj, ensure_ascii=False) + "\n")
    _REAL_STDOUT.flush()

def _inspect_vars():
    out = []
    for k, v in sorted(ns.items()):
        if k.startswith("_"):
            continue
        t = type(v).__name__
        if t in ("module", "function", "type", "builtin_function_or_method"):
            continue
        shape = None
        if hasattr(v, "shape"):
            try:
                shape = str(tuple(v.shape))
            except Exception:
                pass
        elif isinstance(v, (list, tuple, dict, set, str, bytes)):
            shape = f"len={len(v)}"
        try:
            r = repr(v)
        except Exception:
            r = f"<{t}>"
        if len(r) > 120:
            r = r[:117] + "..."
        item = {"name": k, "type": t, "value": r}
        if shape:
            item["shape"] = shape
        out.append(item)
        if len(out) >= 120:
            break
    return out

def _complete(code, cursor):
    before = code[:cursor]
    i = len(before)
    while i > 0 and (before[i - 1].isalnum() or before[i - 1] in "_."):
        i -= 1
    token = before[i:]
    matches = []
    if "." in token:
        parts = token.split(".")
        obj = ns.get(parts[0])
        for p in parts[1:-1]:
            if obj is None:
                break
            obj = getattr(obj, p, None)
        pref = parts[-1]
        if obj is not None:
            for name in sorted(set(dir(obj))):
                if name.startswith(pref) and (pref.startswith("_") or not name.startswith("_")):
                    matches.append(".".join(parts[:-1] + [name]))
    else:
        import keyword
        pool = set(ns.keys()) | set(dir(__builtins__)) | set(keyword.kwlist)
        for name in sorted(pool):
            if name.startswith(token) and (token.startswith("_") or not name.startswith("_")):
                matches.append(name)
    return {"matches": matches[:40], "replaceStart": i}

def _rich_repr(val):
    data = {}
    for attr, mime in (
        ("_repr_html_", "text/html"),
        ("_repr_svg_", "image/svg+xml"),
        ("_repr_png_", "image/png"),
        ("_repr_latex_", "text/latex"),
        ("_repr_markdown_", "text/markdown"),
    ):
        fn = getattr(val, attr, None)
        if callable(fn):
            try:
                res = fn()
                if isinstance(res, bytes):
                    res = base64.b64encode(res).decode("ascii")
                if isinstance(res, str) and res.strip():
                    data[mime] = res
            except Exception:
                pass
    try:
        data["text/plain"] = repr(val)
    except Exception:
        data["text/plain"] = str(type(val))
    return data

def _capture_matplotlib(outputs):
    plt = sys.modules.get("matplotlib.pyplot")
    if plt is None:
        return
    try:
        fignums = list(plt.get_fignums())
        for num in fignums:
            fig = plt.figure(num)
            buf = io.BytesIO()
            fig.savefig(buf, format="png", dpi=130, bbox_inches="tight")
            b64 = base64.b64encode(buf.getvalue()).decode("ascii")
            outputs.append({
                "output_type": "display_data",
                "data": {"image/png": b64},
            })
            plt.close(fig)
    except Exception:
        pass

def _run_code(code, exec_count):
    global ns, _exec_count
    _exec_count = exec_count
    outputs = []
    out_buf, err_buf = io.StringIO(), io.StringIO()
    err_obj = None

    # Pre-process single-line IPython magics & shell escapes cleanly.
    lines = code.splitlines()
    py_lines = []
    shell_outputs = []
    timing_expr = None
    timeit_expr = None
    for raw in lines:
        s = raw.strip()
        if s.startswith("!") and len(s) > 1:
            cmd = s[1:].strip()
            p = subprocess.run(cmd, shell=True, capture_output=True, text=True)
            if p.stdout:
                shell_outputs.append(("stdout", p.stdout))
            if p.stderr:
                shell_outputs.append(("stderr", p.stderr))
            continue
        if s.startswith("%matplotlib"):
            continue
        if s == "%pwd":
            shell_outputs.append(("stdout", os.getcwd() + "\n"))
            continue
        if s.startswith("%cd "):
            target = os.path.expanduser(s[4:].strip())
            try:
                os.chdir(target)
                shell_outputs.append(("stdout", os.getcwd() + "\n"))
            except Exception as e:
                shell_outputs.append(("stderr", str(e) + "\n"))
            continue
        if s in ("%who", "%whos"):
            vs = _inspect_vars()
            if s == "%who":
                shell_outputs.append(("stdout", " ".join(v["name"] for v in vs) + "\n"))
            else:
                rows = [f"{v['name']:<16} {v['type']:<14} {v.get('shape',''):<12} {v['value']}" for v in vs]
                shell_outputs.append(("stdout", ("\n".join(rows) if rows else "(no variables)") + "\n"))
            continue
        if s.startswith("%reset"):
            ns.clear()
            ns["__name__"] = "__main__"
            ns["__builtins__"] = __builtins__
            shell_outputs.append(("stdout", "Namespace cleared.\n"))
            continue
        if s.startswith("%time "):
            timing_expr = s[6:].strip()
            continue
        if s.startswith("%timeit "):
            timeit_expr = s[8:].strip()
            continue
        py_lines.append(raw)

    for stream_name, text in shell_outputs:
        outputs.append({"output_type": "stream", "name": stream_name, "text": text})

    cleaned = "\n".join(py_lines).strip()
    try:
        with contextlib.redirect_stdout(out_buf), contextlib.redirect_stderr(err_buf):
            if cleaned:
                tree = ast.parse(cleaned, "<qutty-cell>", "exec")
                last_val = None
                has_last = False
                if tree.body and isinstance(tree.body[-1], ast.Expr):
                    last_expr = tree.body.pop()
                    if tree.body:
                        exec(compile(tree, "<qutty-cell>", "exec"), ns, ns)
                    val_expr = ast.Expression(body=last_expr.value)
                    last_val = eval(compile(val_expr, "<qutty-cell>", "eval"), ns, ns)
                    if last_val is not None:
                        has_last = True
                        ns["_"] = last_val
                else:
                    exec(compile(tree, "<qutty-cell>", "exec"), ns, ns)
            else:
                has_last = False
                last_val = None
            if timing_expr:
                t0 = time.perf_counter()
                res = eval(compile(timing_expr, "<qutty-time>", "eval"), ns, ns)
                dt_ms = (time.perf_counter() - t0) * 1000.0
                print(f"Wall time: {dt_ms:.2f} ms")
                if res is not None:
                    last_val = res
                    has_last = True
            if timeit_expr:
                import timeit as _ti
                loops = 100
                total = _ti.timeit(timeit_expr, globals=ns, number=loops)
                per_us = (total / loops) * 1_000_000.0
                print(f"{per_us:.2f} µs per loop ({loops} loops)")
    except KeyboardInterrupt:
        err_obj = {
            "ename": "KeyboardInterrupt",
            "evalue": "Execution interrupted by user",
            "traceback": ["KeyboardInterrupt: Execution interrupted by user"],
        }
    except BaseException as e:
        err_obj = {
            "ename": type(e).__name__,
            "evalue": str(e),
            "traceback": traceback.format_exc().splitlines(),
        }

    s_out = out_buf.getvalue()
    s_err = err_buf.getvalue()
    if s_out:
        outputs.append({"output_type": "stream", "name": "stdout", "text": s_out})
    if s_err:
        outputs.append({"output_type": "stream", "name": "stderr", "text": s_err})
    if err_obj is None and has_last:
        outputs.append({
            "output_type": "execute_result",
            "execution_count": exec_count,
            "data": _rich_repr(last_val),
        })
    _capture_matplotlib(outputs)
    if err_obj is not None:
        outputs.append({"output_type": "error", **err_obj})

    return {
        "ok": err_obj is None,
        "outputs": outputs,
        "variables": _inspect_vars(),
        **({"error": err_obj["evalue"]} if err_obj else {}),
    }

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        req = json.loads(line)
    except Exception:
        continue
    rid = req.get("id")
    op = req.get("op")
    if op == "exec":
        if req.get("cwd"):
            try:
                os.chdir(req["cwd"])
            except Exception:
                pass
        res = _run_code(req.get("code", ""), req.get("executionCount", 1))
        _emit({"id": rid, **res})
    elif op == "vars":
        _emit({"id": rid, "ok": True, "variables": _inspect_vars()})
    elif op == "complete":
        c = _complete(req.get("code", ""), int(req.get("cursor", 0)))
        _emit({"id": rid, "ok": True, **c})
`;

// ---------------------------------------------------------------------------------------------
// Persistent Node.js Kernel Worker (stateful vm.Context)
// ---------------------------------------------------------------------------------------------

const PERSISTENT_NODE_KERNEL = String.raw`
const vm = require("node:vm");
const readline = require("node:readline");
const util = require("node:util");

const PREFIX = "__QUTTY_KRES__";
const realWrite = process.stdout.write.bind(process.stdout);
const emit = (obj) => realWrite(PREFIX + JSON.stringify(obj) + "\n");

let outChunks = [];
let errChunks = [];

const sandboxConsole = {
  log: (...a) => outChunks.push(util.format(...a) + "\n"),
  info: (...a) => outChunks.push(util.format(...a) + "\n"),
  warn: (...a) => errChunks.push(util.format(...a) + "\n"),
  error: (...a) => errChunks.push(util.format(...a) + "\n"),
  dir: (x) => outChunks.push(util.inspect(x, { depth: 3 }) + "\n"),
  table: (x) => outChunks.push(util.inspect(x, { depth: 3 }) + "\n"),
};

const baseKeys = new Set(["console", "require", "process", "Buffer", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "URL", "URLSearchParams", "TextEncoder", "TextDecoder", "fetch", "globalThis"]);
const ctx = vm.createContext({
  console: sandboxConsole,
  require,
  process,
  Buffer,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  URL,
  URLSearchParams,
  TextEncoder,
  TextDecoder,
  fetch: globalThis.fetch,
});

function inspectVars() {
  const vars = [];
  for (const k of Object.keys(ctx).sort()) {
    if (baseKeys.has(k) || k.startsWith("_")) continue;
    const v = ctx[k];
    const t = Array.isArray(v) ? "Array" : v === null ? "null" : typeof v === "object" ? (v.constructor?.name || "Object") : typeof v;
    if (t === "function") continue;
    let shape;
    if (Array.isArray(v)) shape = "len=" + v.length;
    else if (typeof v === "string") shape = "len=" + v.length;
    else if (v && typeof v === "object") shape = "keys=" + Object.keys(v).length;
    let preview = util.inspect(v, { depth: 1, maxArrayLength: 10, breakLength: Infinity });
    if (preview.length > 120) preview = preview.slice(0, 117) + "...";
    vars.push({ name: k, type: t, value: preview, ...(shape ? { shape } : {}) });
    if (vars.length >= 120) break;
  }
  return vars;
}

function complete(code, cursor) {
  const before = code.slice(0, cursor);
  let i = before.length;
  while (i > 0 && /[A-Za-z0-9_.$]/.test(before[i - 1])) i--;
  const token = before.slice(i);
  const matches = [];
  if (token.includes(".")) {
    const parts = token.split(".");
    let obj = ctx[parts[0]];
    for (let p = 1; p < parts.length - 1 && obj != null; p++) obj = obj[parts[p]];
    const pref = parts[parts.length - 1];
    if (obj != null) {
      const names = new Set([...Object.keys(obj), ...Object.getOwnPropertyNames(Object.getPrototypeOf(obj) || {})]);
      for (const n of [...names].sort()) {
        if (n.startsWith(pref) && (pref.startsWith("_") || !n.startsWith("_"))) {
          matches.push([...parts.slice(0, -1), n].join("."));
        }
      }
    }
  } else {
    const kws = ["const", "let", "var", "function", "async", "await", "return", "class", "for", "while", "if", "else", "try", "catch", "console", "JSON", "Math", "Array", "Object", "Promise", "Date", "Map", "Set"];
    const pool = new Set([...Object.keys(ctx), ...kws]);
    for (const n of [...pool].sort()) {
      if (n.startsWith(token)) matches.push(n);
    }
  }
  return { matches: matches.slice(0, 40), replaceStart: i };
}

function rewriteTopLevelDecls(src) {
  // Turn top-level 'const'/'let' into 'var' so bindings persist on the VM context across cells.
  return src.replace(/^(\s*)(?:const|let)\s+/gm, "$1var ");
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try { req = JSON.parse(trimmed); } catch { return; }
  const rid = req.id;
  if (req.op === "vars") {
    emit({ id: rid, ok: true, variables: inspectVars() });
    return;
  }
  if (req.op === "complete") {
    emit({ id: rid, ok: true, ...complete(req.code || "", Number(req.cursor || 0)) });
    return;
  }
  if (req.op === "exec") {
    if (req.cwd) { try { process.chdir(req.cwd); } catch {} }
    outChunks = [];
    errChunks = [];
    const outputs = [];
    let errObj = null;
    let lastVal;
    try {
      const src = rewriteTopLevelDecls(req.code || "");
      const hasAwait = /\bawait\b/.test(src);
      if (hasAwait) {
        lastVal = await vm.runInContext("(async () => {\n" + src + "\n})()", ctx, { filename: "<qutty-cell>" });
      } else {
        lastVal = vm.runInContext(src, ctx, { filename: "<qutty-cell>" });
      }
    } catch (e) {
      errObj = {
        ename: (e && e.name) || "Error",
        evalue: (e && e.message) || String(e),
        traceback: String((e && e.stack) || e).split("\n"),
      };
    }
    if (outChunks.length) outputs.push({ output_type: "stream", name: "stdout", text: outChunks.join("") });
    if (errChunks.length) outputs.push({ output_type: "stream", name: "stderr", text: errChunks.join("") });
    if (!errObj && lastVal !== undefined) {
      const data = { "text/plain": util.inspect(lastVal, { depth: 4 }) };
      if (lastVal && typeof lastVal === "object") {
        try { data["application/json"] = JSON.stringify(lastVal, null, 2); } catch {}
      }
      outputs.push({ output_type: "execute_result", execution_count: req.executionCount || 1, data });
    }
    if (errObj) outputs.push({ output_type: "error", ...errObj });
    emit({
      id: rid,
      ok: !errObj,
      outputs,
      variables: inspectVars(),
      ...(errObj ? { error: errObj.evalue } : {}),
    });
  }
});
`;

// ---------------------------------------------------------------------------------------------
// Persistent Deno / Denext Kernel Worker (native SWC TypeScript via data:application/typescript)
// ---------------------------------------------------------------------------------------------

const PERSISTENT_DENO_KERNEL = String.raw`
const PREFIX = "__QUTTY_KRES__";
const enc = new TextEncoder();
const dec = new TextDecoder();

function emit(obj) {
  Deno.stdout.writeSync(enc.encode(PREFIX + JSON.stringify(obj) + "\n"));
}

const ns = Object.create(null);
(globalThis).__qutty_ns = ns;

function inspectVars() {
  const vars = [];
  for (const k of Object.keys(ns).sort()) {
    if (k.startsWith("_")) continue;
    const v = ns[k];
    const t = Array.isArray(v) ? "Array" : v === null ? "null" : typeof v === "object" ? (v.constructor?.name || "Object") : typeof v;
    if (t === "function") continue;
    let shape;
    if (Array.isArray(v)) shape = "len=" + v.length;
    else if (typeof v === "string") shape = "len=" + v.length;
    else if (v && typeof v === "object") shape = "keys=" + Object.keys(v).length;
    let preview = Deno.inspect(v, { depth: 1, colors: false, compact: true });
    if (preview.length > 120) preview = preview.slice(0, 117) + "...";
    vars.push({ name: k, type: t, value: preview, ...(shape ? { shape } : {}) });
    if (vars.length >= 120) break;
  }
  return vars;
}

function complete(code, cursor) {
  const before = code.slice(0, cursor);
  let i = before.length;
  while (i > 0 && /[A-Za-z0-9_.$]/.test(before[i - 1])) i--;
  const token = before.slice(i);
  const matches = [];
  if (token.includes(".")) {
    const parts = token.split(".");
    let obj = parts[0] === "Deno" ? Deno : ns[parts[0]];
    for (let p = 1; p < parts.length - 1 && obj != null; p++) obj = obj[parts[p]];
    const pref = parts[parts.length - 1];
    if (obj != null) {
      const names = new Set([...Object.keys(obj), ...Object.getOwnPropertyNames(Object.getPrototypeOf(obj) || {})]);
      for (const n of [...names].sort()) {
        if (n.startsWith(pref) && (pref.startsWith("_") || !n.startsWith("_"))) {
          matches.push([...parts.slice(0, -1), n].join("."));
        }
      }
    }
  } else {
    const kws = ["const", "let", "interface", "type", "function", "async", "await", "return", "class", "for", "while", "if", "else", "try", "catch", "console", "Deno", "JSON", "Math", "Array", "Object", "Promise", "Date", "Map", "Set"];
    const pool = new Set([...Object.keys(ns), ...kws]);
    for (const n of [...pool].sort()) {
      if (n.startsWith(token)) matches.push(n);
    }
  }
  return { matches: matches.slice(0, 40), replaceStart: i };
}

function extractDeclaredNames(code) {
  const names = new Set();
  for (const m of code.matchAll(/^(?:\s*)(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm)) {
    names.add(m[1]);
  }
  for (const m of code.matchAll(/^(?:\s*)(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm)) {
    names.add(m[1]);
  }
  for (const m of code.matchAll(/^(?:\s*)class\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm)) {
    names.add(m[1]);
  }
  return [...names];
}

function toBase64Utf8(str) {
  const bytes = enc.encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

async function execCell(code, execCount) {
  const outChunks = [];
  const errChunks = [];
  const fmt = (...a) => a.map((x) => typeof x === "string" ? x : Deno.inspect(x, { depth: 3, colors: false })).join(" ") + "\n";
  const fakeConsole = {
    log: (...a) => outChunks.push(fmt(...a)),
    info: (...a) => outChunks.push(fmt(...a)),
    warn: (...a) => errChunks.push(fmt(...a)),
    error: (...a) => errChunks.push(fmt(...a)),
    dir: (x) => outChunks.push(fmt(x)),
    table: (x) => outChunks.push(fmt(x)),
  };

  const existing = Object.keys(ns).filter((k) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k));
  const newlyDeclared = extractDeclaredNames(code);
  const importNames = existing.filter((k) => !newlyDeclared.includes(k));
  const exportNames = [...new Set([...importNames, ...newlyDeclared])];

  // Try returning last expression if it's a single-line expression (not a declaration/control stmt).
  const lines = code.trimEnd().split("\n");
  const lastLine = (lines[lines.length - 1] || "").trim();
  const looksLikeExpr = lastLine.length > 0 &&
    !/^(const|let|var|function|async\s+function|class|interface|type|enum|import|export|if|for|while|switch|try|catch|throw|return|\/\/|\/\*|\}|;)/.test(lastLine) &&
    !lastLine.endsWith("{");

  let body = code;
  if (looksLikeExpr) {
    lines[lines.length - 1] = "var __qutty_ret = (" + lastLine.replace(/;\s*$/, "") + ");";
    body = lines.join("\n");
  }

  const preamble = importNames.length > 0
    ? "let { " + importNames.join(", ") + " } = __ns;\n"
    : "";
  const epilogue = exportNames.map((n) => "try { __ns[" + JSON.stringify(n) + "] = " + n + "; } catch {}").join("\n");

  const modSrc =
    "export default async function(__ns: Record<string, any>, console: any) {\n" +
    preamble +
    body + "\n" +
    epilogue + "\n" +
    (looksLikeExpr ? "return __qutty_ret;\n" : "") +
    "}\n";

  const outputs = [];
  let errObj = null;
  let lastVal;
  try {
    const mod = await import("data:application/typescript;base64," + toBase64Utf8(modSrc));
    lastVal = await mod.default(ns, fakeConsole);
  } catch (e) {
    // If our expression wrapper failed to parse, retry raw body without return capture.
    if (looksLikeExpr && /SyntaxError|Expected|Unexpected/i.test(String(e))) {
      try {
        const rawSrc =
          "export default async function(__ns: Record<string, any>, console: any) {\n" +
          preamble + code + "\n" + epilogue + "\n}\n";
        const mod = await import("data:application/typescript;base64," + toBase64Utf8(rawSrc));
        lastVal = await mod.default(ns, fakeConsole);
      } catch (e2) {
        errObj = {
          ename: (e2 && e2.name) || "Error",
          evalue: (e2 && e2.message) || String(e2),
          traceback: String((e2 && e2.stack) || e2).split("\n"),
        };
      }
    } else {
      errObj = {
        ename: (e && e.name) || "Error",
        evalue: (e && e.message) || String(e),
        traceback: String((e && e.stack) || e).split("\n"),
      };
    }
  }

  if (outChunks.length) outputs.push({ output_type: "stream", name: "stdout", text: outChunks.join("") });
  if (errChunks.length) outputs.push({ output_type: "stream", name: "stderr", text: errChunks.join("") });
  if (!errObj && lastVal !== undefined) {
    const data = { "text/plain": Deno.inspect(lastVal, { depth: 4, colors: false }) };
    if (lastVal && typeof lastVal === "object") {
      try { data["application/json"] = JSON.stringify(lastVal, null, 2); } catch {}
    }
    outputs.push({ output_type: "execute_result", execution_count: execCount, data });
  }
  if (errObj) outputs.push({ output_type: "error", ...errObj });
  return {
    ok: !errObj,
    outputs,
    variables: inspectVars(),
    ...(errObj ? { error: errObj.evalue } : {}),
  };
}

let buf = "";
const reader = Deno.stdin.readable.getReader();
while (true) {
  const { value, done } = await reader.read();
  if (done) break;
  buf += dec.decode(value, { stream: true });
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let req;
    try { req = JSON.parse(line); } catch { continue; }
    const rid = req.id;
    if (req.op === "vars") {
      emit({ id: rid, ok: true, variables: inspectVars() });
    } else if (req.op === "complete") {
      emit({ id: rid, ok: true, ...complete(req.code || "", Number(req.cursor || 0)) });
    } else if (req.op === "exec") {
      if (req.cwd) { try { Deno.chdir(req.cwd); } catch {} }
      const res = await execCell(req.code || "", req.executionCount || 1);
      emit({ id: rid, ...res });
    }
  }
}
`;

// ---------------------------------------------------------------------------------------------
// Kernel Session Manager
// ---------------------------------------------------------------------------------------------

type KernelKind = "python" | "nodejs" | "denext" | "deno";

interface PendingRequest {
  resolve: (data: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface LiveKernel {
  sessionId: string;
  kind: KernelKind;
  child: Deno.ChildProcess;
  writer: WritableStreamDefaultWriter<Uint8Array>;
  pending: Map<number, PendingRequest>;
  nextReqId: number;
  closed: boolean;
}

export function resolveKernelKind(
  language: string,
  kernelName?: string,
): KernelKind | null {
  const lang = (language || "python").toLowerCase();
  const kn = (kernelName || "").toLowerCase();
  if (kn === "denext") return "denext";
  if (kn === "deno") return "deno";
  if (kn === "nodejs" || kn === "javascript" || kn === "ijavascript") {
    return "nodejs";
  }
  if (lang === "python" || kn.startsWith("python")) return "python";
  if (lang === "javascript") return "nodejs";
  if (lang === "typescript") return "deno";
  return null;
}

async function resolveKernelCommand(
  kind: KernelKind,
): Promise<{ bin: string; args: string[] } | { error: string }> {
  if (kind === "python") {
    const py = (await resolveProgram("python3")) ??
      (await resolveProgram("python"));
    if (!py) return { error: "python3 not found on PATH" };
    return { bin: py, args: ["-u", "-c", PERSISTENT_PY_KERNEL] };
  }
  if (kind === "nodejs") {
    const node = await resolveProgram("node");
    if (!node) return { error: "node not found on PATH" };
    return { bin: node, args: ["-e", PERSISTENT_NODE_KERNEL] };
  }
  if (kind === "denext") {
    const denext = await resolveProgram("denext");
    if (denext) {
      return {
        bin: denext,
        args: ["deno", "eval", "--no-lock", PERSISTENT_DENO_KERNEL],
      };
    }
    const deno = await resolveProgram("deno");
    if (!deno) return { error: "denext not found on PATH" };
    return { bin: deno, args: ["eval", "--no-lock", PERSISTENT_DENO_KERNEL] };
  }
  const deno = await resolveProgram("deno");
  if (!deno) return { error: "deno not found on PATH" };
  return { bin: deno, args: ["eval", "--no-lock", PERSISTENT_DENO_KERNEL] };
}

export class KernelSessionManager {
  #sessions = new Map<string, LiveKernel>();

  async #ensure(
    sessionId: string,
    kind: KernelKind,
    cwd?: string,
  ): Promise<LiveKernel | { error: string }> {
    const existing = this.#sessions.get(sessionId);
    if (existing && !existing.closed && existing.kind === kind) {
      return existing;
    }
    if (existing) this.restart(sessionId);

    const spec = await resolveKernelCommand(kind);
    if ("error" in spec) return spec;

    try {
      const child = new Deno.Command(spec.bin, {
        args: spec.args,
        ...(cwd ? { cwd } : {}),
        env: {
          PATH: programPath(spec.bin),
          PYTHONIOENCODING: "utf-8",
          MPLBACKEND: "Agg",
        },
        stdin: "piped",
        stdout: "piped",
        stderr: "piped",
      }).spawn();

      const kernel: LiveKernel = {
        sessionId,
        kind,
        child,
        writer: child.stdin.getWriter(),
        pending: new Map(),
        nextReqId: 1,
        closed: false,
      };
      this.#sessions.set(sessionId, kernel);

      // Pump NDJSON responses from worker stdout.
      const pumpOut = async () => {
        const reader = child.stdout.getReader();
        let buf = "";
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let nl: number;
            while ((nl = buf.indexOf("\n")) >= 0) {
              const line = buf.slice(0, nl);
              buf = buf.slice(nl + 1);
              const idx = line.indexOf(RESULT_PREFIX);
              if (idx < 0) continue;
              try {
                const msg = JSON.parse(
                  line.slice(idx + RESULT_PREFIX.length),
                ) as Record<string, unknown>;
                const id = typeof msg.id === "number" ? msg.id : -1;
                const p = kernel.pending.get(id);
                if (p) {
                  kernel.pending.delete(id);
                  clearTimeout(p.timer);
                  p.resolve(msg);
                }
              } catch { /* ignore malformed line */ }
            }
          }
        } catch {
          /* stream closed */
        } finally {
          reader.releaseLock();
        }
      };
      // Drain stderr so the worker never blocks on a full pipe.
      const drainErr = async () => {
        const reader = child.stderr.getReader();
        try {
          while (!(await reader.read()).done) { /* drain */ }
        } catch {
          /* closed */
        } finally {
          reader.releaseLock();
        }
      };
      void pumpOut();
      void drainErr();
      void child.status.then(() => {
        kernel.closed = true;
        if (this.#sessions.get(sessionId) === kernel) {
          this.#sessions.delete(sessionId);
        }
        for (const [, p] of kernel.pending) {
          clearTimeout(p.timer);
          p.reject(new Error("Kernel exited unexpectedly"));
        }
        kernel.pending.clear();
      }).catch(() => {});

      return kernel;
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }

  #send(
    kernel: LiveKernel,
    payload: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    const id = kernel.nextReqId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        kernel.pending.delete(id);
        reject(new Error(`Kernel request timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      kernel.pending.set(id, { resolve, reject, timer });
      const line = `${JSON.stringify({ id, ...payload })}\n`;
      kernel.writer.write(enc.encode(line)).catch((err) => {
        kernel.pending.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  async execute(opts: {
    sessionId: string;
    kind: KernelKind;
    code: string;
    cwd?: string;
    executionCount: number;
  }): Promise<JupyterExecuteResult> {
    const start = Date.now();
    const kernel = await this.#ensure(opts.sessionId, opts.kind, opts.cwd);
    if ("error" in kernel) {
      return {
        ok: false,
        executionCount: opts.executionCount,
        durationMs: Date.now() - start,
        outputs: [{
          output_type: "error",
          ename: "KernelNotFound",
          evalue: kernel.error,
          traceback: [kernel.error],
        }],
        error: kernel.error,
      };
    }

    try {
      const msg = await this.#send(
        kernel,
        {
          op: "exec",
          code: opts.code,
          cwd: opts.cwd,
          executionCount: opts.executionCount,
        },
        60_000,
      );
      return {
        ok: Boolean(msg.ok),
        executionCount: opts.executionCount,
        durationMs: Date.now() - start,
        outputs: Array.isArray(msg.outputs)
          ? (msg.outputs as NotebookOutput[])
          : [],
        ...(Array.isArray(msg.variables)
          ? { variables: msg.variables as JupyterVariable[] }
          : {}),
        ...(typeof msg.error === "string" ? { error: msg.error } : {}),
      };
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : String(e);
      return {
        ok: false,
        executionCount: opts.executionCount,
        durationMs: Date.now() - start,
        outputs: [{
          output_type: "error",
          ename: "ExecutionError",
          evalue: errMsg,
          traceback: [errMsg],
        }],
        error: errMsg,
      };
    }
  }

  interrupt(sessionId: string): { ok: boolean } {
    const k = this.#sessions.get(sessionId);
    if (!k || k.closed) return { ok: false };
    try {
      // Python catches SIGINT cleanly as KeyboardInterrupt without dying; Node/Deno restart if needed.
      if (k.kind === "python" && Deno.build.os !== "windows") {
        k.child.kill("SIGINT");
      } else {
        this.restart(sessionId);
      }
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  restart(sessionId: string): { ok: boolean } {
    const k = this.#sessions.get(sessionId);
    if (!k) return { ok: true };
    k.closed = true;
    this.#sessions.delete(sessionId);
    for (const [, p] of k.pending) {
      clearTimeout(p.timer);
      p.reject(new Error("Kernel restarted"));
    }
    k.pending.clear();
    try {
      k.writer.releaseLock();
    } catch { /* ignore */ }
    try {
      k.child.kill();
    } catch { /* already exited */ }
    return { ok: true };
  }

  async listVariables(sessionId: string): Promise<JupyterVariable[]> {
    const k = this.#sessions.get(sessionId);
    if (!k || k.closed) return [];
    try {
      const msg = await this.#send(k, { op: "vars" }, 5_000);
      return Array.isArray(msg.variables)
        ? (msg.variables as JupyterVariable[])
        : [];
    } catch {
      return [];
    }
  }

  async complete(opts: {
    sessionId: string;
    language: string;
    kernelName?: string;
    code: string;
    cursor: number;
  }): Promise<JupyterCompletionResult> {
    const k = this.#sessions.get(opts.sessionId);
    if (!k || k.closed) {
      return { matches: [], replaceStart: opts.cursor };
    }
    try {
      const msg = await this.#send(
        k,
        { op: "complete", code: opts.code, cursor: opts.cursor },
        3_000,
      );
      return {
        matches: Array.isArray(msg.matches) ? (msg.matches as string[]) : [],
        replaceStart: typeof msg.replaceStart === "number"
          ? msg.replaceStart
          : opts.cursor,
      };
    } catch {
      return { matches: [], replaceStart: opts.cursor };
    }
  }

  stopAll(): void {
    for (const id of [...this.#sessions.keys()]) this.restart(id);
  }
}
