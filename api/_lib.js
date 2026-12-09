const crypto = require("crypto");
const SEED = require("./_seed.json");
// accepts KV_REST_API_* / UPSTASH_REDIS_REST_* with or without a custom prefix (e.g. STORAGE_KV_REST_API_URL)
const find = re => { const k = Object.keys(process.env).find(k => re.test(k)); return k ? process.env[k] : undefined; };
const RURL = find(/(KV_REST_API_URL|UPSTASH_REDIS_REST_URL)$/);
const RTOK = find(/(KV_REST_API_TOKEN|UPSTASH_REDIS_REST_TOKEN)$/);
const PASS = process.env.ADMIN_PASSWORD, SECRET = process.env.SESSION_SECRET;
const missing = () => {
  const m = [];
  if (!PASS) m.push("ADMIN_PASSWORD");
  if (!SECRET) m.push("SESSION_SECRET"); else if (SECRET.length < 16) m.push("SESSION_SECRET (must be 16+ characters)");
  if (!RURL) m.push("Redis URL (KV_REST_API_URL)");
  if (!RTOK) m.push("Redis token (KV_REST_API_TOKEN)");
  return m;
};
const configured = () => !missing().length;

// Redis over Upstash REST (pipeline), no SDK needed
async function redis(cmds) {
  const r = await fetch(RURL + "/pipeline", { method: "POST", headers: { Authorization: "Bearer " + RTOK, "Content-Type": "application/json" }, body: JSON.stringify(cmds) });
  if (!r.ok) throw new Error("redis " + r.status);
  return (await r.json()).map(x => { if (x.error) throw new Error(x.error); return x.result; });
}

// stateless auth: HMAC-signed expiring cookie, constant-time compare
const sign = v => crypto.createHmac("sha256", SECRET || "x").update(v).digest("hex");
const hash = v => crypto.createHash("sha256").update(v).digest();
const eq = (a, b) => crypto.timingSafeEqual(hash(a), hash(b));
const token = () => { const e = String(Date.now() + 12 * 3600e3); return e + "." + sign(e); };
const sid = q => (q.headers.cookie || "").split(";").map(c => c.trim()).find(c => c.startsWith("sid="))?.slice(4);
const authed = q => { const t = sid(q); if (!t) return false; const [e, s] = t.split("."); return !!s && Number(e) > Date.now() && eq(s, sign(e)); };
const cookie = v => `sid=${v}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${v ? 43200 : 0}`;
const ip = q => String(q.headers["x-real-ip"] || (q.headers["x-forwarded-for"] || "").split(",")[0] || "unknown").replace(/[^\w.:-]/g, "").slice(0, 64);

const handler = (methods, fn) => async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!methods.includes(req.method)) return res.status(405).json({ error: "method not allowed" });
  if (!configured()) return res.status(500).json({ error: "Server not configured. Missing: " + missing().join(", ") + ". Set them in Vercel (Production), then redeploy." });
  try { await fn(req, res); } catch (e) { console.error(e); if (!res.headersSent) res.status(500).json({ error: "server error" }); }
};

// validation / sanitising
const T = (v, n) => String(v ?? "").slice(0, n);
const arr = (a, n) => (Array.isArray(a) ? a : []).slice(0, n);
const item = x => {
  if (typeof x === "string") { const [n, s] = x.split("|"); return { name: T(String(n).trim(), 40), sym: T(String(s || "").trim(), 2), note: "", entries: [] }; }
  x = x || {}; return { name: T(x.name, 40), sym: T(x.sym, 2), note: T(x.note, 200), entries: arr(x.entries, 8).map(e => ({ head: T(e && e.head, 120), meta: T(e && e.meta, 60), lines: arr(e && e.lines, 10).map(l => T(l, 300)) })) };
};
const kv = (a, n) => arr(a, n).map(x => ({ key: T(x && x.key, 20), value: T(x && x.value, 80) }));
function cleanContact(c) {
  c = c || {};
  const ok = (v, re) => { const t = String(v ?? "").trim().slice(0, 200); return re.test(t) ? t : ""; };
  return { email: ok(c.email, /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/), phone: ok(c.phone, /^\+?\d[\d\s()-]{5,24}$/),
    linkedin: ok(c.linkedin, /^https?:\/\/[^\s"'<>]+$/), github: ok(c.github, /^https?:\/\/[^\s"'<>]+$/), website: ok(c.website, /^https?:\/\/[^\s"'<>]+$/) };
}
function clean(b) {
  if (!b || typeof b !== "object") throw "invalid body";
  const s = b.settings || {};
  return {
    settings: { lead: T(s.lead, 400), openToWork: !!s.openToWork, openText: T(s.openText, 80), about: T(s.about, 1200), name: T(s.name, 60), phrases: arr(s.phrases, 8).map(x => T(x, 60)), contactLead: T(s.contactLead, 200), booksIntro: T(s.booksIntro, 300), footer: T(s.footer, 200), skillsTitle: T(s.skillsTitle, 80), skillsIntro: T(s.skillsIntro, 200) },
    projects: arr(b.projects, 30).map(p => ({ date: T(p.date, 40), title: T(p.title, 100), desc: T(p.desc, 500), result: T(p.result, 120), link: /^https?:\/\/[^\s"'<>]{1,200}$/.test(p.link || "") ? p.link : "", tags: arr(p.tags, 8).map(t => T(t, 30)) })),
    books: arr(b.books, 30).map(k => ({ type: ["nf", "sf", "f"].includes(k.type) ? k.type : "nf", title: T(k.title, 120), author: T(k.author, 80), line: T(k.line, 300),
      cover: /^(\/covers\/[\w.-]+|\/api\/img\?id=[a-f0-9]{16})$/.test(k.cover || "") ? k.cover : "" })),
    experience: arr(b.experience, 20).map(e => ({ role: T(e.role, 100), company: T(e.company, 100), dates: T(e.dates, 60), bullets: arr(e.bullets, 12).map(x => T(x, 300)) })),
    skills: arr(b.skills, 20).map(k => ({ category: T(k.category, 60), items: arr(k.items, 40).map(item) })),
    certs: arr(b.certs, 30).map(c => ({ date: T(c.date, 40), title: T(c.title, 120), issuer: T(c.issuer, 100) })),
    education: arr(b.education, 10).map(c => ({ date: T(c.date, 40), title: T(c.title, 120), issuer: T(c.issuer, 100) })),
    stats: arr(b.stats, 6).map(x => ({ value: T(x.value, 20), label: T(x.label, 60) })),
    terminal: kv(b.terminal, 12), roleYaml: kv(b.roleYaml, 10),
    contact: cleanContact(b.contact)
  };
}
async function read() {
  const [v] = await redis([["GET", "portfolio:content"]]);
  const c = v ? JSON.parse(v) : {};
  for (const k of Object.keys(SEED)) if (c[k] === undefined) c[k] = SEED[k];
  c.settings = { ...SEED.settings, ...(c.settings || {}) };
  return c;
}
module.exports = { PASS, configured, redis, eq, token, authed, cookie, ip, handler, clean, read };
