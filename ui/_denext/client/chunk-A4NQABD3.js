import{a as w,b as S}from"./chunk-HCFOX5M6.js";import{e as v}from"./chunk-2HF4OZF7.js";var G=`
let engine = null;
let pool = null;
let poolNote = null;
const dbs = new Map();
const num = (v) => (typeof v === "bigint" ? Number(v) : v);
async function load(urls) {
  engine ??= import(urls.moduleUrl).then((m) => m.default({
    locateFile: urls.wasmUrl ? () => urls.wasmUrl : undefined,
    print: () => {},
    printErr: () => {},
  }));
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
`;function m(t){if(t==="")return t;let e=globalThis.location?.href;return e?new URL(t,e).href:new URL(t).href}function H(){if(typeof Worker>"u")throw new Error("openSqlite: no Worker here (called during SSR?)");let t=new Blob([G],{type:"text/javascript"}),e=new Worker(URL.createObjectURL(t),{type:"module"}),n=new Map,r=0;return e.onmessage=o=>{let{id:s,ok:a,value:i,error:u}=o.data,d=n.get(s);d&&(n.delete(s),a?d.resolve(i):d.reject(new Error(u)))},e.onerror=o=>{o.preventDefault?.();let s=new Error(`openSqlite: the SQLite worker failed: ${o.message}`);for(let a of n.values())a.reject(s);n.clear()},{call(o,s){let a=r++;return new Promise((i,u)=>{n.set(a,{resolve:i,reject:u}),e.postMessage({id:a,op:o,...s})})},terminate(){e.terminate();let o=new Error("openSqlite: the SQLite worker was stopped");for(let s of n.values())s.reject(o);n.clear()}}}var z=null;function T(){return z??=H()}function C(t){let e=r=>typeof r=="boolean"?r?1:0:r instanceof ArrayBuffer?new Uint8Array(r):r;if(Array.isArray(t))return t.map(e);let n={};for(let[r,o]of Object.entries(t))n[r]=e(o);return n}async function I(t,e){let n=T(),r={moduleUrl:m(e.moduleUrl),wasmUrl:m(e.wasmUrl)},{backend:o}=await n.call("open",{name:t,urls:r}),s=!1,a=()=>{if(s)throw new Error(`openSqlite: database "${t}" is closed`)};return{backend:o,async exec(i){a(),await n.call("exec",{name:t,sql:i})},run(i,u){return a(),n.call("run",{name:t,sql:i,params:C(u)})},query(i,u){return a(),n.call("query",{name:t,sql:i,params:C(u)})},inTransaction(){return a(),n.call("inTransaction",{name:t})},async close(){s||(s=!0,await n.call("close",{name:t}))}}}async function $(t,e){await T().call("remove",{name:t,urls:{moduleUrl:m(e.moduleUrl),wasmUrl:m(e.wasmUrl)}})}var f=class extends Error{code;constructor(e,n){super(n),this.name="SqliteEncryptionError",this.code=e}};function g(t){let e=t;return[e.isSecretStored,e.setEncryptionSecret,e.checkEncryptionSecret].every(r=>typeof r=="function")&&typeof e.isDatabaseEncrypted=="function"?t:void 0}function W(){return v("CapacitorSQLite",["checkConnectionsConsistency","createConnection","open","isDBOpen","close","closeConnection","run","query","isTransactionActive","deleteDatabase"])}function Z(t,e){let n=t[e]==="["?"]":t[e],r=e+1;for(;r<t.length;){if(t[r]===n){if(n!=="]"&&t[r+1]===n){r+=2;continue}return r+1}r++}return t.length}function J(t,e){if(t.startsWith("--",e)){let n=t.indexOf(`
`,e);return n===-1?t.length:n+1}if(t.startsWith("/*",e)){let n=t.indexOf("*/",e+2);return n===-1?t.length:n+2}return-1}function N(t){let e=[],n="",r=0;for(;r<t.length;){let o=t[r],s=J(t,r);if(s===-1&&!(o==="'"||o==='"'||o==="`"||o==="[")){n+=o,r++;continue}n&&e.push({kind:"code",text:n}),n="";let i=s!==-1?s:Z(t,r);e.push({kind:s!==-1?"comment":"quoted",text:t.slice(r,i)}),r=i}return n&&e.push({kind:"code",text:n}),e}function X(t){return/^\s*create\s+(?:temp\s+|temporary\s+)?trigger\b/i.test(t)}function B(t){let e=new x;for(let n of N(t))if(n.kind==="code")for(let r of n.text.split(/(;|\bbegin\b|\bend\b|\bcase\b)/i))e.code(r);else e.text(n.kind==="comment"?" ":n.text);return e.finish()}var x=class{#n=[];#e="";#t=0;text(e){this.#e+=e}code(e){if(e===";"&&this.#t===0)return this.#r();let n=e.toLowerCase();(n==="begin"||n==="case")&&X(this.#e)?this.#t++:n==="end"&&this.#t>0&&this.#t--,this.#e+=e}finish(){return this.#r(),this.#n}#r(){this.#e.trim()&&this.#n.push(this.#e.trim()),this.#e=""}};function L(t){return/^\s*(?:select|pragma|with|values|explain)\b/i.test(t)?!0:N(t).some(e=>e.kind==="code"&&/\breturning\b/i.test(e.text))}function D(t,e){if(Array.isArray(e))return[...e];let n=e,r=[];for(let o of N(t))if(o.kind==="code")for(let s of o.text.matchAll(/[:@$][A-Za-z_][A-Za-z0-9_]*/g))r.includes(s[0])||r.push(s[0]);return r.map(o=>Object.hasOwn(n,o)?n[o]:null)}function M(t){return t.map(e=>typeof e=="boolean"?e?1:0:e instanceof Uint8Array?Array.from(e):e instanceof ArrayBuffer?Array.from(new Uint8Array(e)):e)}function ee(t){let e=t??[],n=null,r=0,o=e[0];o&&Array.isArray(o.ios_columns)&&(n=o.ios_columns.map(String),r=1);let s=[];for(let a of e.slice(r))n??=Object.keys(a),s.push(n.map(i=>{let u=a[i];return Array.isArray(u)?Uint8Array.from(u):u===void 0?null:u}));return{columns:n??[],rows:s}}function Q(t){return t.replace(/\.db$/i,"")}var U=null;function O(t){return String(t?.message??t)}function A(t,e){return/no encryption set in capacitor\.config|'no encryption'/i.test(O(e))?new f("ENCRYPTION_UNAVAILABLE",`openSqlite("${t}"): @capacitor-community/sqlite has encryption off; set plugins.CapacitorSQLite.iosIsEncryption and androidIsEncryption to true in capacitor.config.ts, then rebuild the app.`):e}function te(t){return/no available connection|connection to .* not available/i.test(O(t))}async function V(t,e,n){let r=Q(e),o={database:r,readonly:!1};U??=t.checkConnectionsConsistency({dbNames:[],openModes:[]}).catch(()=>{}),await U;let s=!1,a=!1,i=!1,u,d=async c=>{try{await t.createConnection({database:r,version:1,encrypted:c!=="no-encryption",mode:c,readonly:!1})}catch(l){if(!/already exists/i.test(O(l)))throw A(e,l)}(await t.isDBOpen(o)).result||await t.open(o)},h=async c=>{let l=g(t);if(!l)throw new f("ENCRYPTION_UNAVAILABLE",`openSqlite("${e}"): this @capacitor-community/sqlite has no encryption methods.`);try{if(!(await l.isSecretStored()).result)await l.setEncryptionSecret({passphrase:c});else if(!(await l.checkEncryptionSecret({passphrase:c})).result)throw new f("WRONG_KEY",`openSqlite("${e}"): @capacitor-community/sqlite keeps one passphrase for every database of the app, and this one is not it.`);let p=await l.isDatabaseEncrypted({database:r}).then(q=>q.result!==!0,()=>!1);await t.closeConnection(o).catch(()=>{}),await d(p?"encryption":"secret")}catch(p){throw p instanceof f?p:A(e,p)}s=!0,a=!1,u=c},b=async c=>{if(!s||u===void 0)throw new f("KEY_REQUIRED",`openSqlite("${e}"): only a database keyed on this page (encryptionKey, or PRAGMA key = '\u2026') can be rekeyed; nothing changed.`);if(c===u)return;let l=g(t)?.changeEncryptionSecret;if(typeof l!="function")throw new f("ENCRYPTION_UNAVAILABLE",`openSqlite("${e}"): this @capacitor-community/sqlite cannot change its passphrase (no changeEncryptionSecret); nothing changed.`);if((await t.isTransactionActive(o).catch(()=>({result:!1}))).result)throw new f("UNSUPPORTED",`openSqlite("${e}"): rekey inside a transaction; COMMIT or ROLLBACK first. Nothing changed.`);try{await l.call(g(t),{passphrase:c,oldpassphrase:u})}catch(p){throw A(e,p)}u=c,await t.closeConnection(o).catch(()=>{}),await d("secret")};if(n!==void 0)await h(n);else try{await d("no-encryption")}catch(c){let l=g(t);if(!(l&&await l.isDatabaseEncrypted({database:r}).then(q=>q.result===!0,()=>!1)))throw c;a=!0}let y=async c=>{if(a)throw new f("KEY_REQUIRED",`openSqlite("${e}"): the database is encrypted; run PRAGMA key = '\u2026' first (or open it with encryptionKey).`);try{return await c()}catch(l){if(i||!te(l))throw l;return await d(s?"secret":"no-encryption"),await c()}},P=(c,l)=>y(async()=>{let p=await t.run({...o,statement:c,values:M(l),transaction:!1,returnMode:"no"});return{changes:Math.max(0,p.changes?.changes??0),lastInsertRowId:Math.max(0,p.changes?.lastId??0)}}),k=(c,l)=>y(async()=>ee((await t.query({...o,statement:c,values:M(l)})).values));return{backend:"native",encrypt:h,rekey:b,async exec(c){for(let l of B(c))L(l)?await k(l,[]):await P(l,[])},async run(c,l){let p=D(c,l);return L(c)?(await k(c,p),{changes:0,lastInsertRowId:0}):await P(c,p)},query(c,l){return k(c,D(c,l))},async inTransaction(){return(await t.isTransactionActive(o)).result===!0},async close(){i=!0,await t.close(o).catch(()=>{}),await t.closeConnection(o)}}}async function Y(t){if(t?.web)return t.web;let{moduleUrl:e,wasmUrl:n}=await import("./sqlite-wasm-AOHPFYCX.js").catch(()=>({moduleUrl:null,wasmUrl:null}));if(e&&n)return{moduleUrl:e,wasmUrl:n};throw new Error("openSqlite: the web backing needs @sqlite.org/sqlite-wasm \u2014 install it in the app (`npm install @sqlite.org/sqlite-wasm`) and rebuild. The engine is emitted by the bundled esbuild pipeline (SPA and compat builds, and their bundled dev loop); elsewhere pass `web: { moduleUrl, wasmUrl }`.")}function K(t,e){if(typeof e!="string"||e===""||/[/\\]|^\.\.?$/.test(e))throw new TypeError(`${t}: "${String(e)}" is not a database name (no slashes)`)}var _="(?:\\w+|\"(?:[^\"]|\"\")*\"|'(?:[^']|'')*'|`(?:[^`]|``)*`|\\[[^\\]]*\\])",ne=new RegExp(`^\\s*pragma\\b\\s*(?:${_}\\s*\\.\\s*)?(${_})`,"i"),re=/^(?:hex|text)?(?:re)?key$/i;function se(t){let e=t[0];return e==="["?t.slice(1,-1):e==='"'||e==="'"||e==="`"?t.slice(1,-1).replaceAll(e+e,e):t}function E(t){let e=ne.exec(t);if(!e)return null;let n=se(e[1]);return re.test(n)?{name:n,end:e.index+e[0].length}:null}function oe(t){let e=/^\s*(?:=\s*|\(\s*)('(?:[^']|'')*'|"(?:[^"]|"")*")\s*\)?\s*$/.exec(t);if(!e)return;let n=e[1][0];return e[1].slice(1,-1).replaceAll(n+n,n)}function ae(t,e){if(!/pragma/i.test(e)||!/key/i.test(e))return null;let n=B(e),r=n.findIndex(i=>E(i)!==null);if(r===-1)return null;let o=E(n[r]),s=oe(n[r].slice(o.end)),a=o.name.toLowerCase();if(r!==0||a!=="key"&&a!=="rekey"||s===void 0)throw new f("UNSUPPORTED",`openSqlite("${t}"): only PRAGMA key = '<passphrase>' or PRAGMA rekey = '<passphrase>', as the first statement, is supported (not "${n[r].trim()}"); nothing ran.`);if(n.slice(1).some(i=>E(i)!==null))throw new f("UNSUPPORTED",`openSqlite("${t}"): one key pragma per call; nothing ran.`);return{pragma:a,passphrase:s,rest:n.slice(1)}}function R(t,e){let n=e.backend==="native"?"the Deno Desktop runtime's SQLite":"the web build's SQLite (@sqlite.org/sqlite-wasm)";return new f("ENCRYPTION_UNAVAILABLE",`openSqlite("${t}"): encryption needs SQLCipher, which ${n} does not have, so the database would stay unencrypted; nothing ran. Encrypted databases run in the iOS / Android app (\`denext mobile add sqlite\`).`)}function j(t,e){let n=async s=>{if(typeof s!="string"||s==="")throw new TypeError(`openSqlite("${t}"): rekey needs a non-empty passphrase`);if(!e.rekey)throw R(t,e);await e.rekey(s)},r=async s=>{let a=ae(t,s);if(!a)return null;if(a.pragma==="rekey")await n(a.passphrase);else if(e.encrypt)await e.encrypt(a.passphrase);else throw R(t,e);return a.rest},o=async(s,a)=>{let i=await r(s);return i===null?await e.query(s,a):i.length===0?{columns:[],rows:[]}:await e.query(i.join(";"),a)};return{name:t,backend:e.backend,async exec(s){let a=await r(s);if(a===null)return await e.exec(s);a.length>0&&await e.exec(a.join(`;
`))},async run(s,a=[]){let i=await r(s);return i===null?await e.run(s,a):i.length===0?{changes:0,lastInsertRowId:0}:await e.run(i.join(";"),a)},async query(s,a=[]){let{columns:i,rows:u}=await o(s,a);return u.map(d=>{let h={};return i.forEach((b,y)=>h[b]=d[y]),h})},queryRows:(s,a=[])=>o(s,a),inTransaction:()=>e.inTransaction(),rekey:n,close:()=>e.close()}}async function fe(t,e){K("openSqlite",t);let n=e?.encryptionKey;if(n!==void 0&&(typeof n!="string"||n===""))throw new TypeError("openSqlite: encryptionKey must be a non-empty string");let r=w()?void 0:W();if(n!==void 0&&!r)throw R(t,{backend:w()?"native":"opfs"});let o=w()&&await S("sqlite",a=>a.openDesktopSqlite(t),!0);if(o)return j(t,o.value);let s=r?await V(r,t,n):await I(t,await Y(e));return j(t,s)}async function de(t,e){if(K("deleteSqlite",t),w()&&await S("sqlite",s=>s.deleteDesktopSqlite(t),!0))return;let n=W();if(!n)return await $(t,await Y(e));let r={database:Q(t),readonly:!1},o=await V(n,t);await n.deleteDatabase(r),await o.close().catch(()=>{})}function he(){U=null}export{f as a,B as b,D as c,fe as d,de as e,he as f};
