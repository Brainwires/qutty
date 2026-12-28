import{a as S,b as E}from"./chunk-ROBT7GBI.js";import{e as v}from"./chunk-CWD234LW.js";var H=`
let engine = null;
let pool = null;
let poolNote = null;
const dbs = new Map();
const num = (v) => (typeof v === "bigint" ? Number(v) : v);
async function load(urls) {
  if (!engine) {
    const loading = import(urls.moduleUrl).then((m) => m.default({
      locateFile: urls.wasmUrl ? () => urls.wasmUrl : undefined,
      print: () => {},
      printErr: () => {},
    })).catch((err) => {
      if (engine === loading) engine = null;
      throw err;
    });
    engine = loading;
  }
  return await engine;
}
async function sahPool(sqlite3) {
  pool ??= (typeof sqlite3.installOpfsSAHPoolVfs === "function"
    ? sqlite3.installOpfsSAHPoolVfs({ name: "denext-sqlite", directory: ".denext-sqlite" })
    : Promise.reject(new Error("this engine build has no opfs-sahpool VFS")))
    .catch((err) => { poolNote = String(err && err.message || err); return null; });
  return await pool;
}
function entry(name) {
  const e = dbs.get(name);
  if (!e) throw new Error("database " + JSON.stringify(name) + " is not open");
  return e;
}
function bind(params) {
  if (params == null) return undefined;
  if (Array.isArray(params)) return params.length ? params : undefined;
  return Object.keys(params).length ? params : undefined;
}
async function open(msg) {
  if (dbs.has(msg.name)) return { backend: dbs.get(msg.name).backend, note: poolNote };
  const sqlite3 = await load(msg.urls);
  const p = await sahPool(sqlite3);
  let db;
  let backend;
  if (p) {
    if (p.getFileCount() + 2 > p.getCapacity()) await p.addCapacity(2);
    db = new p.OpfsSAHPoolDb("/" + msg.name);
    backend = "opfs";
  } else {
    db = new sqlite3.oo1.DB(":memory:", "c");
    backend = "memory";
  }
  dbs.set(msg.name, { db, backend, sqlite3 });
  return { backend, note: poolNote };
}
const ops = {
  open,
  exec(msg) { entry(msg.name).db.exec(msg.sql); return null; },
  run(msg) {
    const { db, sqlite3 } = entry(msg.name);
    db.exec({ sql: msg.sql, bind: bind(msg.params) });
    return {
      changes: db.changes(),
      lastInsertRowId: num(sqlite3.capi.sqlite3_last_insert_rowid(db.pointer)),
    };
  },
  query(msg) {
    const { db } = entry(msg.name);
    const rows = [];
    const columns = [];
    db.exec({ sql: msg.sql, bind: bind(msg.params), rowMode: "array", resultRows: rows, columnNames: columns });
    return { columns, rows: rows.map((row) => row.map(num)) };
  },
  inTransaction(msg) {
    const { db, sqlite3 } = entry(msg.name);
    return sqlite3.capi.sqlite3_get_autocommit(db.pointer) === 0;
  },
  close(msg) {
    const e = dbs.get(msg.name);
    if (e) { e.db.close(); dbs.delete(msg.name); }
    return null;
  },
  async remove(msg) {
    ops.close(msg);
    const sqlite3 = await load(msg.urls);
    const p = await sahPool(sqlite3);
    if (p) { p.unlink("/" + msg.name); p.unlink("/" + msg.name + "-journal"); }
    return null;
  },
};
self.onmessage = async (event) => {
  const msg = event.data;
  try {
    const value = await ops[msg.op](msg);
    self.postMessage({ id: msg.id, ok: true, value });
  } catch (err) {
    self.postMessage({ id: msg.id, ok: false, error: String(err && err.message || err) });
  }
};
`;function q(t){if(t==="")return t;let e=globalThis.location?.href;return e?new URL(t,e).href:new URL(t).href}function z(t){if(typeof Worker>"u")throw new Error("openSqlite: no Worker here (called during SSR?)");let e=new Blob([H],{type:"text/javascript"}),n=URL.createObjectURL(e),r=()=>{if(n===null)return;let u=n;n=null,URL.revokeObjectURL?.(u)},o;try{o=new Worker(n,{type:"module"})}catch(u){throw r(),u}let s=new Map,i=0,a=null,p={call(u,f){if(a)return Promise.reject(a);let w=i++;return new Promise((y,g)=>{s.set(w,{resolve:y,reject:g}),o.postMessage({id:w,op:u,...f})})},terminate(){r();let u=new Error("openSqlite: the SQLite worker was stopped");a??=u,o.terminate();for(let f of s.values())f.reject(u);s.clear()}};return o.onmessage=u=>{r();let{id:f,ok:w,value:y,error:g}=u.data,m=s.get(f);m&&(s.delete(f),w?m.resolve(y):m.reject(new Error(g)))},o.onerror=u=>{u.preventDefault?.(),r();let f=new Error(`openSqlite: the SQLite worker failed: ${u.message}`);a??=f,o.terminate?.();for(let w of s.values())w.reject(f);s.clear(),t(p)},p}var b={kind:"idle"};function L(){if(b.kind==="running")return b.client;let t=z(e=>{b.kind==="running"&&b.client===e&&(b={kind:"idle"})});return b={kind:"running",client:t},t}function T(t){let e=r=>typeof r=="boolean"?r?1:0:r instanceof ArrayBuffer?new Uint8Array(r):r;if(Array.isArray(t))return t.map(e);let n={};for(let[r,o]of Object.entries(t))n[r]=e(o);return n}async function $(t,e){let n=L(),r={moduleUrl:q(e.moduleUrl),wasmUrl:q(e.wasmUrl)},{backend:o}=await n.call("open",{name:t,urls:r}),s=!1,i=()=>{if(s)throw new Error(`openSqlite: database "${t}" is closed`)};return{backend:o,async exec(a){i(),await n.call("exec",{name:t,sql:a})},run(a,p){return i(),n.call("run",{name:t,sql:a,params:T(p)})},query(a,p){return i(),n.call("query",{name:t,sql:a,params:T(p)})},inTransaction(){return i(),n.call("inTransaction",{name:t})},async close(){s||(s=!0,await n.call("close",{name:t}))}}}async function I(t,e){await L().call("remove",{name:t,urls:{moduleUrl:q(e.moduleUrl),wasmUrl:q(e.wasmUrl)}})}var h=class extends Error{code;constructor(e,n){super(n),this.name="SqliteEncryptionError",this.code=e}};function A(t){let e=t;return[e.isSecretStored,e.setEncryptionSecret,e.checkEncryptionSecret].every(r=>typeof r=="function")&&typeof e.isDatabaseEncrypted=="function"?t:void 0}function B(){return v("CapacitorSQLite",["checkConnectionsConsistency","createConnection","open","isDBOpen","close","closeConnection","run","query","isTransactionActive","deleteDatabase"])}function Z(t,e){let n=t[e]==="["?"]":t[e],r=e+1;for(;r<t.length;){if(t[r]===n){if(n!=="]"&&t[r+1]===n){r+=2;continue}return r+1}r++}return t.length}function J(t,e){if(t.startsWith("--",e)){let n=t.indexOf(`
`,e);return n===-1?t.length:n+1}if(t.startsWith("/*",e)){let n=t.indexOf("*/",e+2);return n===-1?t.length:n+2}return-1}function P(t){let e=[],n="",r=0;for(;r<t.length;){let o=t[r],s=J(t,r);if(s===-1&&!(o==="'"||o==='"'||o==="`"||o==="[")){n+=o,r++;continue}n&&e.push({kind:"code",text:n}),n="";let a=s!==-1?s:Z(t,r);e.push({kind:s!==-1?"comment":"quoted",text:t.slice(r,a)}),r=a}return n&&e.push({kind:"code",text:n}),e}function X(t){return/^\s*create\s+(?:temp\s+|temporary\s+)?trigger\b/i.test(t)}function Q(t){let e=new R;for(let n of P(t))if(n.kind==="code")for(let r of n.text.split(/(;|\bbegin\b|\bend\b|\bcase\b)/i))e.code(r);else e.text(n.kind==="comment"?" ":n.text);return e.finish()}var R=class{#n=[];#e="";#t=0;text(e){this.#e+=e}code(e){if(e===";"&&this.#t===0)return this.#r();let n=e.toLowerCase();(n==="begin"||n==="case")&&X(this.#e)?this.#t++:n==="end"&&this.#t>0&&this.#t--,this.#e+=e}finish(){return this.#r(),this.#n}#r(){this.#e.trim()&&this.#n.push(this.#e.trim()),this.#e=""}};function D(t){return/^\s*(?:select|pragma|with|values|explain)\b/i.test(t)?!0:P(t).some(e=>e.kind==="code"&&/\breturning\b/i.test(e.text))}function M(t,e){if(Array.isArray(e))return[...e];let n=e,r=[];for(let o of P(t))if(o.kind==="code")for(let s of o.text.matchAll(/[:@$][A-Za-z_][A-Za-z0-9_]*/g))r.includes(s[0])||r.push(s[0]);return r.map(o=>Object.hasOwn(n,o)?n[o]:null)}function _(t){return t.map(e=>typeof e=="boolean"?e?1:0:e instanceof Uint8Array?Array.from(e):e instanceof ArrayBuffer?Array.from(new Uint8Array(e)):e)}function ee(t){let e=t??[],n=null,r=0,o=e[0];o&&Array.isArray(o.ios_columns)&&(n=o.ios_columns.map(String),r=1);let s=[];for(let i of e.slice(r))n??=Object.keys(i),s.push(n.map(a=>{let p=i[a];return Array.isArray(p)?Uint8Array.from(p):p===void 0?null:p}));return{columns:n??[],rows:s}}function V(t){return t.replace(/\.db$/i,"")}var N=null;function C(t){return String(t?.message??t)}function x(t,e){return/no encryption set in capacitor\.config|'no encryption'/i.test(C(e))?new h("ENCRYPTION_UNAVAILABLE",`openSqlite("${t}"): @capacitor-community/sqlite has encryption off; set plugins.CapacitorSQLite.iosIsEncryption and androidIsEncryption to true in capacitor.config.ts, then rebuild the app.`):e}function te(t){return/no available connection|connection to .* not available/i.test(C(t))}async function Y(t,e,n){let r=V(e),o={database:r,readonly:!1};N??=t.checkConnectionsConsistency({dbNames:[],openModes:[]}).catch(()=>{}),await N;let s={kind:"plain"},i=()=>s.kind==="closed",a=()=>{if(i())throw new Error(`openSqlite: database "${e}" is closed`)},p=()=>{if(a(),s.kind==="locked")throw new h("KEY_REQUIRED",`openSqlite("${e}"): the database is encrypted; run PRAGMA key = '\u2026' first (or open it with encryptionKey).`)},u=async c=>{try{await t.createConnection({database:r,version:1,encrypted:c!=="no-encryption",mode:c,readonly:!1})}catch(l){if(!/already exists/i.test(C(l)))throw x(e,l)}(await t.isDBOpen(o)).result||await t.open(o)},f=async c=>{a();let l=A(t);if(!l)throw new h("ENCRYPTION_UNAVAILABLE",`openSqlite("${e}"): this @capacitor-community/sqlite has no encryption methods.`);try{if(!(await l.isSecretStored()).result)await l.setEncryptionSecret({passphrase:c});else if(!(await l.checkEncryptionSecret({passphrase:c})).result)throw new h("WRONG_KEY",`openSqlite("${e}"): @capacitor-community/sqlite keeps one passphrase for every database of the app, and this one is not it.`);let d=await l.isDatabaseEncrypted({database:r}).then(k=>k.result!==!0,()=>!1);await t.closeConnection(o).catch(()=>{}),await u(d?"encryption":"secret")}catch(d){throw d instanceof h?d:x(e,d)}a(),s={kind:"encrypted",key:c}},w=async c=>{if(p(),s.kind!=="encrypted")throw new h("KEY_REQUIRED",`openSqlite("${e}"): only a database keyed on this page (encryptionKey, or PRAGMA key = '\u2026') can be rekeyed; nothing changed.`);let l=s.key;if(c===l)return;let d=A(t)?.changeEncryptionSecret;if(typeof d!="function")throw new h("ENCRYPTION_UNAVAILABLE",`openSqlite("${e}"): this @capacitor-community/sqlite cannot change its passphrase (no changeEncryptionSecret); nothing changed.`);if((await t.isTransactionActive(o).catch(()=>({result:!1}))).result)throw new h("UNSUPPORTED",`openSqlite("${e}"): rekey inside a transaction; COMMIT or ROLLBACK first. Nothing changed.`);try{await d.call(A(t),{passphrase:c,oldpassphrase:l})}catch(k){throw x(e,k)}i()||(s={kind:"encrypted",key:c},await t.closeConnection(o).catch(()=>{}),await u("secret"))};if(n!==void 0)await f(n);else try{await u("no-encryption")}catch(c){let l=A(t);if(!(l&&await l.isDatabaseEncrypted({database:r}).then(k=>k.result===!0,()=>!1)))throw c;s={kind:"locked"}}let y=async c=>{p();try{return await c()}catch(l){if(s.kind==="closed"||!te(l))throw l;return await u(s.kind==="encrypted"?"secret":"no-encryption"),await c()}},g=(c,l)=>y(async()=>{let d=await t.run({...o,statement:c,values:_(l),transaction:!1,returnMode:"no"});return{changes:Math.max(0,d.changes?.changes??0),lastInsertRowId:Math.max(0,d.changes?.lastId??0)}}),m=(c,l)=>y(async()=>ee((await t.query({...o,statement:c,values:_(l)})).values));return{backend:"native",encrypt:f,rekey:w,async exec(c){let l=Q(c);if(l.length===0){p();return}for(let d of l)D(d)?await m(d,[]):await g(d,[])},async run(c,l){let d=M(c,l);return D(c)?(await m(c,d),{changes:0,lastInsertRowId:0}):await g(c,d)},query(c,l){return m(c,M(c,l))},inTransaction(){return y(async()=>(await t.isTransactionActive(o)).result===!0)},async close(){if(s.kind==="closed")return;let c=s.kind==="locked";s={kind:"closed"},await t.close(o).catch(()=>{}),c?await t.closeConnection(o).catch(()=>{}):await t.closeConnection(o)}}}async function K(t){if(t?.web)return t.web;let{moduleUrl:e,wasmUrl:n}=await import("./sqlite-wasm-Q5ZLLHC5.js").catch(()=>({moduleUrl:null,wasmUrl:null}));if(e&&n)return{moduleUrl:e,wasmUrl:n};throw new Error("openSqlite: the web backing needs @sqlite.org/sqlite-wasm \u2014 install it in the app (`npm install @sqlite.org/sqlite-wasm`) and rebuild. The engine is emitted by the bundled esbuild pipeline (SPA and compat builds, and their bundled dev loop); elsewhere pass `web: { moduleUrl, wasmUrl }`.")}function F(t,e){if(typeof e!="string"||e===""||/[/\\]|^\.\.?$/.test(e))throw new TypeError(`${t}: "${String(e)}" is not a database name (no slashes)`)}var j="(?:\\w+|\"(?:[^\"]|\"\")*\"|'(?:[^']|'')*'|`(?:[^`]|``)*`|\\[[^\\]]*\\])",ne=new RegExp(`^\\s*pragma\\b\\s*(?:${j}\\s*\\.\\s*)?(${j})`,"i"),re=/^(?:hex|text)?(?:re)?key$/i;function se(t){let e=t[0];return e==="["?t.slice(1,-1):e==='"'||e==="'"||e==="`"?t.slice(1,-1).replaceAll(e+e,e):t}function U(t){let e=ne.exec(t);if(!e)return null;let n=se(e[1]);return re.test(n)?{name:n,end:e.index+e[0].length}:null}function oe(t){let e=/^\s*(?:=\s*|\(\s*)('(?:[^']|'')*'|"(?:[^"]|"")*")\s*\)?\s*$/.exec(t);if(!e)return;let n=e[1][0];return e[1].slice(1,-1).replaceAll(n+n,n)}function ie(t,e){if(!/pragma/i.test(e)||!/key/i.test(e))return null;let n=Q(e),r=n.findIndex(a=>U(a)!==null);if(r===-1)return null;let o=U(n[r]),s=oe(n[r].slice(o.end)),i=o.name.toLowerCase();if(r!==0||i!=="key"&&i!=="rekey"||s===void 0)throw new h("UNSUPPORTED",`openSqlite("${t}"): only PRAGMA key = '<passphrase>' or PRAGMA rekey = '<passphrase>', as the first statement, is supported (not "${n[r].trim()}"); nothing ran.`);if(n.slice(1).some(a=>U(a)!==null))throw new h("UNSUPPORTED",`openSqlite("${t}"): one key pragma per call; nothing ran.`);return{pragma:i,passphrase:s,rest:n.slice(1)}}function O(t,e){let n=e.backend==="native"?"the Deno Desktop runtime's SQLite":"the web build's SQLite (@sqlite.org/sqlite-wasm)";return new h("ENCRYPTION_UNAVAILABLE",`openSqlite("${t}"): encryption needs SQLCipher, which ${n} does not have, so the database would stay unencrypted; nothing ran. Encrypted databases run in the iOS / Android app (\`denext mobile add sqlite\`).`)}function W(t,e){let n=async s=>{if(typeof s!="string"||s==="")throw new TypeError(`openSqlite("${t}"): rekey needs a non-empty passphrase`);if(!e.rekey)throw O(t,e);await e.rekey(s)},r=async s=>{let i=ie(t,s);if(!i)return null;if(i.pragma==="rekey")await n(i.passphrase);else if(e.encrypt)await e.encrypt(i.passphrase);else throw O(t,e);return i.rest},o=async(s,i)=>{let a=await r(s);return a===null?await e.query(s,i):a.length===0?{columns:[],rows:[]}:await e.query(a.join(";"),i)};return{name:t,backend:e.backend,async exec(s){let i=await r(s);if(i===null)return await e.exec(s);i.length>0&&await e.exec(i.join(`;
`))},async run(s,i=[]){let a=await r(s);return a===null?await e.run(s,i):a.length===0?{changes:0,lastInsertRowId:0}:await e.run(a.join(";"),i)},async query(s,i=[]){let{columns:a,rows:p}=await o(s,i);return p.map(u=>{let f={};return a.forEach((w,y)=>f[w]=u[y]),f})},queryRows:(s,i=[])=>o(s,i),inTransaction:()=>e.inTransaction(),rekey:n,close:()=>e.close()}}async function pe(t,e){F("openSqlite",t);let n=e?.encryptionKey;if(n!==void 0&&(typeof n!="string"||n===""))throw new TypeError("openSqlite: encryptionKey must be a non-empty string");let r=S()?void 0:B();if(n!==void 0&&!r)throw O(t,{backend:S()?"native":"opfs"});let o=S()&&await E("sqlite",i=>i.openDesktopSqlite(t),!0);if(o)return W(t,o.value);let s=r?await Y(r,t,n):await $(t,await K(e));return W(t,s)}async function fe(t,e){if(F("deleteSqlite",t),S()&&await E("sqlite",s=>s.deleteDesktopSqlite(t),!0))return;let n=B();if(!n)return await I(t,await K(e));let r={database:V(t),readonly:!1},o=await Y(n,t);await n.deleteDatabase(r),await o.close().catch(()=>{})}function he(){N=null}export{h as a,Q as b,M as c,pe as d,fe as e,he as f};
