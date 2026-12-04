/* The Couch Guide — app logic.
   Data: Supabase table `shows` (see supabase/schema.sql). Episode info: TVmaze public API, fetched in the browser. */
(() => {
  "use strict";

  // ---------- constants ----------
  const STATUSES = [
    { id: "watching", label: "Watching" },
    { id: "waiting", label: "Waiting", long: "Waiting for new episodes" },
    { id: "upnext", label: "Want to watch" },
    { id: "comfort", label: "Go-tos", long: "Go-to (rewatch anytime)" },
    { id: "finished", label: "Finished" },
  ];
  const RATINGS = [
    { id: "dislike", icon: "👎", label: "Didn't like it", group: "Didn't like" },
    { id: "like", icon: "👍", label: "Liked it", group: "Liked" },
    { id: "love", icon: "♥", label: "Loved it", group: "Loved" },
  ];
  const FILTERS = [
    { id: "all", label: "All" }, ...STATUSES.map(s => ({ id: s.id, label: s.label })),
    { id: "movies", label: "Movies" }, { id: "love", label: "♥ Loved" }, { id: "like", label: "👍 Liked" }, { id: "dislike", label: "👎 Didn't like" },
  ];
  const DAYS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
  const TV_TTL = 6 * 3600 * 1000;
  const TVMAZE = "https://api.tvmaze.com";

  // ---------- tiny DOM helpers ----------
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const button = (cls, text, onClick, label) => { const b = el("button", cls, text); b.type = "button"; if (onClick) b.onclick = onClick; if (label) b.setAttribute("aria-label", label); return b; };
  const safeUrl = (u) => (typeof u === "string" && /^https?:\/\//i.test(u)) ? u.replace(/^http:/i, "https:") : null;
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
  };

  // ---------- state ----------
  const cfg = window.COUCH_CONFIG || {};
  let sb = null, session = null, member = false;
  let shows = [];
  const tv = {};                 // tvmaze_id -> processed episode data
  let view = store.get("couch.view") || "tonight";
  let filter = store.get("couch.filter") || "all";
  let groupBy = store.get("couch.group") || "none";
  let find = "";
  const openEditors = new Set(), confirmDelete = new Set(), viewSeason = {};
  let addType = "series", picked = null, searchCtl = null, searchTimer = null;
  let channel = null;

  // ---------- dates ----------
  const pad = (n) => String(n).padStart(2, "0");
  const todayISO = () => { const d = new Date(); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
  const asDate = (iso) => new Date(iso + "T12:00:00");
  const daysUntil = (iso) => Math.round((asDate(iso) - asDate(todayISO())) / 86400000);
  function fmtDate(iso) {
    if (!iso) return "";
    const d = asDate(iso); if (isNaN(d)) return iso;
    const n = daysUntil(iso);
    if (n === 0) return "today"; if (n === 1) return "tomorrow"; if (n === -1) return "yesterday";
    if (n > 1 && n < 7) return d.toLocaleDateString(undefined, { weekday: "long" });
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: d.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined });
  }
  const code = (s, e) => "S" + s + " E" + e;
  const num = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
  const isMovie = (s) => s.type === "movie";
  function slug(name, year) {
    const base = String(name).toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").slice(0, 60) || "show";
    return year ? base + "-" + String(year).replace(/\D/g, "").slice(0, 4) : base;
  }
  function hue(str) { let h = 0; for (const c of String(str)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360; }

  // ---------- TVmaze ----------
  function processTv(d) {
    const now = Date.now(), today = todayISO();
    const seasons = {}, eps = {};
    for (const e of (d._embedded && d._embedded.episodes) || []) {
      if (e.season == null || e.number == null) continue;
      const k = e.season;
      seasons[k] = seasons[k] || { s: k, total: 0, aired: 0 };
      seasons[k].total = Math.max(seasons[k].total, e.number);
      const aired = e.airstamp ? Date.parse(e.airstamp) <= now : (e.airdate && e.airdate <= today);
      if (aired) seasons[k].aired = Math.max(seasons[k].aired, e.number);
      eps[k + "-" + e.number] = { n: e.name || "", d: e.airdate || "" };
    }
    const ep = (e) => e ? { s: e.season, e: e.number, name: e.name || "", date: e.airdate || "" } : null;
    const emb = d._embedded || {};
    return {
      status: d.status || "", network: (d.webChannel && d.webChannel.name) || (d.network && d.network.name) || "",
      image: (d.image && (d.image.medium || d.image.original)) || null, site: d.officialSite || null,
      seasons: Object.values(seasons).sort((a, b) => a.s - b.s), eps,
      next: ep(emb.nextepisode), latest: ep(emb.previousepisode), at: now,
    };
  }
  async function loadTv(id, force) {
    if (!id) return;
    const cached = store.get("tv:" + id);
    if (cached && !force && Date.now() - cached.at < TV_TTL) { tv[id] = cached; return; }
    if (cached) tv[id] = cached;               // show stale data while refreshing
    try {
      const r = await fetch(TVMAZE + "/shows/" + id + "?embed[]=episodes&embed[]=nextepisode&embed[]=previousepisode");
      if (!r.ok) throw new Error(r.status);
      const data = processTv(await r.json());
      tv[id] = data; store.set("tv:" + id, data);
    } catch (e) { /* keep whatever we had */ }
  }
  async function loadAllTv(force) {
    const ids = [...new Set(shows.filter(s => !isMovie(s) && s.tvmaze_id).map(s => s.tvmaze_id))];
    for (const id of ids) { const c = store.get("tv:" + id); if (c) tv[id] = c; }
    render();
    let i = 0;
    const worker = async () => { while (i < ids.length) { const id = ids[i++]; await loadTv(id, force); } };
    await Promise.all([worker(), worker(), worker()]);
    render();
    const ats = Object.values(tv).map(t => t.at).filter(Boolean);
    if (ats.length) $("foot").textContent = "Episode info from TVmaze · updated " + new Date(Math.min(...ats)).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }

  // ---------- episode math ----------
  function info(s) {
    const ws = num(s.watched_s, 1), we = num(s.watched_e, 0);
    const t = s.tvmaze_id ? tv[s.tvmaze_id] : null;
    const out = { ws, we, t, seasons: t && t.seasons.length ? t.seasons : null, behind: null, next: null, seen: null, totalAired: null };
    if (isMovie(s)) return out;
    if (!out.seasons) { out.next = { s: ws, e: we + 1 }; return out; }
    let behind = 0, total = 0, seen = 0;
    for (const x of out.seasons) {
      total += x.aired;
      if (x.s < ws) seen += x.aired;
      else if (x.s === ws) { seen += Math.min(we, x.aired); behind += Math.max(0, x.aired - we); }
      else behind += x.aired;
    }
    Object.assign(out, { behind, totalAired: total, seen });
    const cur = out.seasons.find(x => x.s === ws);
    if (cur && we < cur.total) out.next = { s: ws, e: we + 1 };
    else { const k = out.seasons.find(x => x.s > ws && x.total > 0); out.next = k ? { s: k.s, e: 1 } : null; }
    if (out.next) {
      const meta = t.eps[out.next.s + "-" + out.next.e];
      out.next.name = meta ? meta.n : ""; out.next.date = meta ? meta.d : "";
      const sx = out.seasons.find(x => x.s === out.next.s);
      out.next.aired = !!(sx && out.next.e <= sx.aired);
    }
    return out;
  }
  function upcoming(s) {
    if (isMovie(s)) return s.release_date && daysUntil(s.release_date) >= 0 && s.status !== "finished" ? { date: s.release_date, what: "In theaters / streaming" } : null;
    const t = s.tvmaze_id && tv[s.tvmaze_id]; const n = t && t.next;
    if (n && n.date && daysUntil(n.date) >= 0) return { date: n.date, what: n.e === 1 ? "Season " + n.s + " premiere" : "New episode " + code(n.s, n.e), ep: n };
    return null;
  }
  function airDay(s) {
    const t = !isMovie(s) && s.tvmaze_id && tv[s.tvmaze_id]; if (!t) return null;
    if (t.next && t.next.date) return asDate(t.next.date).getDay();
    if (t.latest && t.latest.date && daysUntil(t.latest.date) > -10) return asDate(t.latest.date).getDay();
    return null;
  }
  const ratingOf = (s) => RATINGS.some(r => r.id === s.rating) ? s.rating : null;

  // ---------- writes ----------
  function note(msg) { const n = $("notice"); n.textContent = msg || ""; n.hidden = !msg; }
  let toastTimer = null;
  function toast(text, undo) {
    $("toastText").textContent = text; $("toast").hidden = false;
    $("toastUndo").hidden = !undo;
    $("toastUndo").onclick = () => { $("toast").hidden = true; clearTimeout(toastTimer); undo && undo(); };
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { $("toast").hidden = true; }, 6000);
  }
  async function save(id, patch, undoText) {
    const row = shows.find(s => s.id === id); if (!row) return false;
    const prev = {}; for (const k of Object.keys(patch)) prev[k] = row[k] === undefined ? null : row[k];
    Object.assign(row, patch); render();
    const { error } = await sb.from("shows").update(patch).eq("id", id);
    if (error) {
      Object.assign(row, prev); render();
      note("That didn't save (" + (error.message || "connection problem") + "). Try again.");
      return false;
    }
    note("");
    if (undoText) toast(undoText, () => save(id, prev));
    return true;
  }
  function markWatched(s, target, label) {
    delete viewSeason[s.id];
    const patch = { watched_s: target.s, watched_e: target.e };
    if (s.status === "upnext") patch.status = "watching";
    save(s.id, patch, label || ("Marked " + code(target.s, target.e) + " of " + s.name + " watched"));
  }

  // ---------- rendering: shared bits ----------
  function posterEl(s, mini) {
    const t = s.tvmaze_id && tv[s.tvmaze_id];
    const src = safeUrl(s.poster_url) || safeUrl(t && t.image);
    if (src) { const i = el("img", mini ? "mini" : "poster"); i.src = src; i.alt = ""; i.loading = "lazy"; i.decoding = "async"; return i; }
    const d = el("div", "tile" + (mini ? " mini" : "")); const h = hue(s.name);
    d.style.background = "linear-gradient(160deg, hsl(" + h + " 55% 42%), hsl(" + ((h + 40) % 360) + " 60% 24%))";
    if (isMovie(s) && !mini) d.append(el("b", "film", "FILM"));
    d.append(el("span", null, s.name)); d.setAttribute("aria-hidden", "true");
    return d;
  }
  function ratingEl(s) {
    const cur = ratingOf(s);
    const wrap = el("div", "rate"); wrap.setAttribute("role", "group"); wrap.setAttribute("aria-label", "Rate " + s.name);
    for (const r of RATINGS) {
      const b = button(r.id, r.icon, () => save(s.id, { rating: cur === r.id ? null : r.id }), r.label + (cur === r.id ? ". Tap to clear" : ""));
      b.setAttribute("aria-pressed", String(cur === r.id)); b.title = r.label;
      wrap.append(b);
    }
    return wrap;
  }
  function whereChip(s) {
    if (!s.where_to_watch) return null;
    const site = safeUrl(s.official_site) || safeUrl(s.tvmaze_id && tv[s.tvmaze_id] && tv[s.tvmaze_id].site);
    if (site) { const a = el("a", "chip where", s.where_to_watch); a.href = site; a.target = "_blank"; a.rel = "noopener"; a.setAttribute("aria-label", "Open " + s.name + " on " + s.where_to_watch); return a; }
    return el("span", "chip where", s.where_to_watch);
  }
  function chipsFor(s) {
    const c = el("div", "chips");
    const w = whereChip(s); if (w) c.append(w);
    const t = s.tvmaze_id && tv[s.tvmaze_id];
    if (t && t.network && (!s.where_to_watch || !s.where_to_watch.toLowerCase().includes(t.network.toLowerCase()))) c.append(el("span", "chip", "Aired on " + t.network));
    const d = airDay(s); if (d != null && t && t.next) c.append(el("span", "chip", "New eps " + DAYS[d]));
    if (isMovie(s)) c.append(el("span", "chip", "Movie"));
    if (s.year) c.append(el("span", "chip mono", String(s.year)));
    return c;
  }
  function legend() {
    const l = el("div", "legend"); l.setAttribute("aria-hidden", "true");
    for (const [bg, txt] of [["background:var(--ink)", "Watched"], ["background:var(--accent)", "Up next"], ["border:1.5px solid var(--accent)", "Out, not seen"], ["border:1.5px dashed var(--line)", "Not out yet"]]) {
      const s = el("span"); const i = el("i"); i.setAttribute("style", bg); s.append(i, txt); l.append(s);
    }
    return l;
  }

  function episodeGrid(s, i) {
    if (!i.seasons) return null;
    const box = el("div", "eps");
    const shown = viewSeason[s.id] || (i.next ? i.next.s : i.ws);
    const cur = i.seasons.find(x => x.s === shown) || i.seasons[i.seasons.length - 1];
    const head = el("div", "eps-head");
    const at = el("div");
    if (i.we === 0 && i.ws === 1) at.append("Not started");
    else { at.append("Watched through "); at.append(el("span", "mono", code(i.ws, i.we))); }
    if (i.totalAired) at.append(" · " + i.seen + " of " + i.totalAired);
    head.append(at);
    if (i.seasons.length > 1) {
      const ss = el("div", "seasons");
      for (const x of i.seasons) {
        const done = x.s < i.ws || (x.s === i.ws && i.we >= x.total && x.total > 0);
        const part = x.s === i.ws && !done && i.we > 0;
        const b = button("sbtn" + (done ? " full" : part ? " part" : ""), "S" + x.s, () => { viewSeason[s.id] = x.s; render(); }, "Show season " + x.s);
        b.setAttribute("aria-pressed", String(x.s === cur.s));
        ss.append(b);
      }
      head.append(ss);
    }
    box.append(head);
    const g = el("div", "grid");
    for (let n = 1; n <= cur.total; n++) {
      let cls = "future", label = "not out yet";
      if (cur.s < i.ws || (cur.s === i.ws && n <= i.we)) { cls = "seen"; label = "watched"; }
      else if (i.next && i.next.s === cur.s && i.next.e === n && n <= cur.aired) { cls = "next"; label = "up next"; }
      else if (n <= cur.aired) { cls = "aired"; label = "out, not watched"; }
      const meta = i.t.eps[cur.s + "-" + n];
      const b = button("ep " + cls, String(n), () => {
        let target = { s: cur.s, e: n };
        if (cur.s === i.ws && n === i.we) {   // tapping the last-watched square steps back one
          if (n > 1) target = { s: cur.s, e: n - 1 };
          else { const prevS = i.seasons.filter(x => x.s < cur.s).pop(); target = prevS ? { s: prevS.s, e: prevS.total } : { s: 1, e: 0 }; }
          return markWatched(s, target, "Unmarked " + code(cur.s, n) + " of " + s.name);
        }
        markWatched(s, target);
      }, code(cur.s, n) + (meta && meta.n ? " " + meta.n : "") + ", " + label + ". Tap to mark watched through here");
      b.title = code(cur.s, n) + (meta && meta.n ? " · " + meta.n : "") + (meta && meta.d ? " · " + fmtDate(meta.d) : "");
      g.append(b);
    }
    if (!cur.total) g.append(el("span", "hint", "No episodes listed for season " + cur.s + " yet."));
    box.append(g);
    return box;
  }

  function card(s) {
    const i = info(s);
    const c = el("article", "card"); c.append(posterEl(s));
    const b = el("div", "body"); c.append(b);
    const tr = el("div", "title-row"); tr.append(el("h3", null, s.name), ratingEl(s)); b.append(tr);
    const chips = chipsFor(s); if (chips.children.length) b.append(chips);

    const st = el("div", "state"); const t = i.t; const up = upcoming(s);
    if (isMovie(s)) {
      if (s.status === "finished") st.append(el("span", "pill done", "Watched"));
      else if (up) st.append(el("span", "pill wait", "Out " + fmtDate(up.date)));
      else st.append(el("span", "pill new", "Ready to watch"));
    } else if (s.status === "comfort") st.append(el("span", "pill wait", "Go-to rewatch"));
    else if (i.behind > 0) st.append(el("span", "pill new", i.behind + " to watch"));
    else if (up) {
      st.append(el("span", "pill caught", "Caught up"));
      const same = up.ep && i.next && up.ep.s === i.next.s && up.ep.e === i.next.e;
      if (!same) st.append(el("span", null, up.what + " " + fmtDate(up.date)));
    }
    else if (t && t.status === "Ended") st.append(el("span", "pill done", "Series over"));
    else if (t) st.append(el("span", "pill wait", "Caught up · next season TBA"));
    else if (s.tvmaze_id) st.append(el("span", "hint", "Loading episodes…"));
    b.append(st);

    if (!isMovie(s) && i.next && i.next.name && s.status !== "finished") {
      const u = el("div", "upnext"); u.append("Up next: ", el("span", "mono", code(i.next.s, i.next.e)), el("span", "t", " · " + i.next.name + (!i.next.aired && i.next.date ? " · " + fmtDate(i.next.date) : "")));
      b.append(u);
    }
    if (!isMovie(s)) { const g = episodeGrid(s, i); if (g) b.append(g); }

    const a = el("div", "actions");
    if (!isMovie(s) && i.next && s.status !== "finished" && (i.next.aired || !i.seasons)) {
      const w = button("watched", null, () => markWatched(s, i.next)); w.append("✓ Watched ", el("span", "mono", code(i.next.s, i.next.e))); a.append(w);
    }
    if (isMovie(s) && s.status !== "finished" && !up) a.append(button("watched", "✓ We watched it", () => save(s.id, { status: "finished" }, "Marked " + s.name + " watched")));
    if (!isMovie(s) && i.behind === 0 && t && t.status === "Ended" && !["finished", "comfort"].includes(s.status)) a.append(button("btn small", "Mark finished", () => save(s.id, { status: "finished" }, s.name + " moved to Finished")));
    a.append(button("link", openEditors.has(s.id) ? "Close" : "Edit", () => { openEditors.has(s.id) ? openEditors.delete(s.id) : openEditors.add(s.id); confirmDelete.delete(s.id); render(); }));
    b.append(a);
    if (s.updated_by_email && s.updated_at) b.append(el("div", "who", "Last update by " + s.updated_by_email.split("@")[0] + " · " + new Date(s.updated_at).toLocaleDateString(undefined, { month: "short", day: "numeric" })));
    if (openEditors.has(s.id)) b.append(editor(s, i));
    return c;
  }

  function field(label, type, id, value, cls) {
    const wrap = el("div", "field" + (cls ? " " + cls : "")); const l = el("label", null, label); l.htmlFor = id;
    const input = el("input"); input.type = type; input.id = id; input.value = value == null ? "" : value;
    if (type === "number") input.min = label === "Season" ? "1" : "0";
    wrap.append(l, input); return { wrap, input };
  }
  function editor(s, i) {
    const box = el("div", "edit"); const p = "e_" + s.id.replace(/[^\w-]/g, "");
    const r1 = el("div", "row");
    const fW = field("Where to watch", "text", p + "_w", s.where_to_watch);
    let fS, fE, fR;
    if (isMovie(s)) { fR = field("Release date", "date", p + "_r", s.release_date, "narrow-wide"); r1.append(fW.wrap, fR.wrap); }
    else { fS = field("Season", "number", p + "_s", i.ws, "narrow"); fE = field("Last ep seen", "number", p + "_e", i.we, "narrow"); r1.append(fS.wrap, fE.wrap, fW.wrap); }
    box.append(r1);
    const selWrap = el("div", "field"); const lab = el("label", null, "List"); lab.htmlFor = p + "_st";
    const sel = el("select"); sel.id = p + "_st";
    for (const t of STATUSES) { const o = el("option", null, t.long || t.label); o.value = t.id; if (s.status === t.id) o.selected = true; sel.append(o); }
    selWrap.append(lab, sel); box.append(selWrap);
    const r3 = el("div", "row");
    r3.append(button("btn primary small", "Save changes", async () => {
      const patch = { where_to_watch: fW.input.value.trim().slice(0, 60) || null, status: sel.value };
      if (isMovie(s)) patch.release_date = fR.input.value || null;
      else { patch.watched_s = Math.max(1, num(fS.input.value, 1)); patch.watched_e = Math.max(0, num(fE.input.value, 0)); }
      if (await save(s.id, patch, "Saved changes to " + s.name)) { openEditors.delete(s.id); delete viewSeason[s.id]; render(); }
    }));
    if (confirmDelete.has(s.id)) {
      r3.append(button("btn small danger", "Yes, remove " + s.name, () => removeShow(s)), button("btn ghost small", "Keep it", () => { confirmDelete.delete(s.id); render(); }));
    } else r3.append(button("link danger", "Remove", () => { confirmDelete.add(s.id); render(); }));
    box.append(r3);
    return box;
  }
  async function removeShow(s) {
    const copy = { ...s }; delete copy.updated_at; delete copy.updated_by_email;
    shows = shows.filter(x => x.id !== s.id); openEditors.delete(s.id); confirmDelete.delete(s.id); render();
    const { error } = await sb.from("shows").delete().eq("id", s.id);
    if (error) { shows.push(s); render(); note("Couldn't remove it. Try again."); return; }
    toast("Removed " + s.name, async () => {
      const { error: e2 } = await sb.from("shows").insert(copy);
      if (!e2) { shows.push(copy); render(); } else note("Couldn't put it back: " + e2.message);
    });
  }

  // ---------- views ----------
  function readyStrip() {
    const box = el("section", "ready"); box.setAttribute("aria-label", "Ready to watch");
    box.append(el("h2", null, "Ready to watch"));
    const rows = shows.filter(s => !isMovie(s) && ["watching", "upnext"].includes(s.status)).map(s => ({ s, i: info(s) }))
      .filter(x => x.i.behind > 0 && x.i.next && x.i.next.aired).sort((a, b) => a.i.behind - b.i.behind || a.s.name.localeCompare(b.s.name));
    for (const { s, i } of rows) {
      const r = el("div", "ready-row");
      r.append(posterEl(s, true));
      const mid = el("div"); mid.append(el("b", null, s.name));
      const sub = el("div", "sub"); sub.append(el("span", "mono", code(i.next.s, i.next.e)), (i.next.name ? " · " + i.next.name : "") + (i.behind > 1 ? " · " + i.behind + " waiting" : ""));
      mid.append(sub); r.append(mid);
      r.append(button("tick", "✓", () => markWatched(s, i.next), "Mark " + s.name + " " + code(i.next.s, i.next.e) + " watched"));
      box.append(r);
    }
    const week = shows.filter(s => { const u = upcoming(s); return u && daysUntil(u.date) <= 7 && s.status !== "finished"; })
      .sort((a, b) => upcoming(a).date.localeCompare(upcoming(b).date));
    for (const s of week) {
      const u = upcoming(s); const r = el("div", "ready-row"); r.append(posterEl(s, true));
      const mid = el("div"); mid.append(el("b", null, s.name));
      const sub = el("div", "sub"); sub.append(u.what + " · ", el("span", "mono", fmtDate(u.date))); mid.append(sub); r.append(mid, el("span"));
      box.append(r);
    }
    if (!rows.length && !week.length) box.append(el("p", "none", shows.length ? "All caught up. Nothing new arrives this week." : "Add your first show and new episodes will show up here."));
    return box;
  }
  function sectionHead(text, n) { const h = el("h2", "section-h", text); if (n != null) h.append(el("span", "mono", String(n))); return h; }
  function byProgress(a, b) { return (info(b).behind || 0) - (info(a).behind || 0) || a.name.localeCompare(b.name); }

  function renderTonight(v) {
    v.append(readyStrip());
    const watching = shows.filter(s => s.status === "watching").sort(byProgress);
    const gotos = shows.filter(s => s.status === "comfort").sort(byProgress);
    if (watching.length || gotos.length) v.append(legend());
    if (watching.length) { v.append(sectionHead("Watching", watching.length)); watching.forEach(s => v.append(card(s))); }
    if (gotos.length) { v.append(sectionHead("Go-tos", gotos.length)); gotos.forEach(s => v.append(card(s))); }
    if (!shows.length) v.append(emptyPanel("Your couch is empty", "Tap + Add to put the first show on it.", true));
    else if (!watching.length && !gotos.length) v.append(emptyPanel("Nothing on the go", "Shows you're watching land here. Find one in Our library and set its list to Watching."));
  }
  function inSoon(s) { return s.status !== "finished" && (upcoming(s) || (!isMovie(s) && s.status === "waiting" && !(s.tvmaze_id && tv[s.tvmaze_id] && tv[s.tvmaze_id].status === "Ended"))); }
  function renderSoon(v) {
    const list = shows.filter(inSoon).sort((a, b) => { const ua = upcoming(a), ub = upcoming(b); if (ua && ub) return ua.date.localeCompare(ub.date); if (ua) return -1; if (ub) return 1; return a.name.localeCompare(b.name); });
    if (!list.length) { v.append(emptyPanel("Nothing on the calendar", "New episodes, premieres you're waiting on, and upcoming movies land here with their dates.")); return; }
    for (const s of list) v.append(soonCard(s));
  }
  function gcalLink(title, iso) {
    const d0 = iso.replace(/-/g, ""); const n = asDate(iso); n.setDate(n.getDate() + 1);
    const d1 = n.getFullYear() + pad(n.getMonth() + 1) + pad(n.getDate());
    return "https://calendar.google.com/calendar/render?action=TEMPLATE&text=" + encodeURIComponent(title) + "&dates=" + d0 + "/" + d1 + "&details=" + encodeURIComponent("From The Couch Guide");
  }
  function soonCard(s) {
    const u = upcoming(s); const c = el("article", "soon");
    const cal = el("div", "cal" + (u ? "" : " tba"));
    if (u) { const d = asDate(u.date); cal.append(el("div", "m", d.toLocaleDateString(undefined, { month: "short" })), el("div", "d", String(d.getDate())), el("div", "w", d.toLocaleDateString(undefined, { weekday: "short" }))); }
    else cal.append(el("div", "m", "Date"), el("div", "d", "TBA"));
    c.append(cal);
    const b = el("div", "body");
    const tr = el("div", "title-row"); tr.append(el("h3", null, s.name), ratingEl(s)); b.append(tr);
    const sub = el("div", "sub");
    if (u) {
      sub.append(el("b", null, u.what));
      if (u.ep && u.ep.name && u.ep.e !== 1) sub.append(" · “" + u.ep.name + "”");
      if (s.where_to_watch) sub.append(" · " + s.where_to_watch);
      b.append(sub);
      const n = daysUntil(u.date); b.append(el("div", "countdown", n === 0 ? "Today" : n === 1 ? "Tomorrow" : "In " + n + " days"));
    } else {
      const t = s.tvmaze_id && tv[s.tvmaze_id]; const lastS = t && t.latest ? t.latest.s : null;
      sub.append(el("b", null, lastS ? "Season " + (lastS + 1) : "Next season"), " · no premiere date announced yet" + (s.where_to_watch ? " · " + s.where_to_watch : ""));
      b.append(sub);
    }
    const a = el("div", "actions");
    const r = button("btn small" + (s.remind ? " on" : ""), s.remind ? "🔔 Reminder on" : "🔔 Remind us", () => save(s.id, { remind: !s.remind }));
    r.setAttribute("aria-pressed", String(!!s.remind)); a.append(r);
    if (u) { const g = el("a", "btn small ghost", "Add to Google Calendar"); g.href = gcalLink(s.name + " · " + u.what, u.date); g.target = "_blank"; g.rel = "noopener"; a.append(g); }
    b.append(a);
    if (s.remind) b.append(el("p", "hint", u ? "It'll be at the top of Tonight the week it arrives." : "When a date is announced it appears here and on Tonight."));
    c.append(b);
    return c;
  }
  function matchesFilter(s) {
    if (find && !s.name.toLowerCase().includes(find.toLowerCase())) return false;
    if (filter === "all") return true;
    if (filter === "movies") return isMovie(s);
    if (RATINGS.some(r => r.id === filter)) return ratingOf(s) === filter;
    return s.status === filter;
  }
  function groupKey(s) {
    if (groupBy === "where") return s.where_to_watch || "Not set";
    if (groupBy === "type") return isMovie(s) ? "Movies" : "Series";
    if (groupBy === "day") { const d = airDay(s); return d == null ? "No set day" : DAYS[d]; }
    if (groupBy === "rating") { const r = RATINGS.find(x => x.id === ratingOf(s)); return r ? r.group : "Not rated yet"; }
    return "";
  }
  function groupOrder(k) {
    if (groupBy === "day") { const i = DAYS.indexOf(k); return i < 0 ? 99 : (i - new Date().getDay() + 7) % 7; }
    if (groupBy === "rating") { const i = ["Loved", "Liked", "Didn't like", "Not rated yet"].indexOf(k); return i < 0 ? 9 : i; }
    return k === "Not set" ? 99 : 0;
  }
  function renderLibrary(v) {
    const list = shows.filter(matchesFilter).sort(byProgress);
    if (!list.length) { v.append(emptyPanel(find ? "No match for “" + find + "”" : "Nothing here yet", "Try another filter, or add a title with + Add.")); return; }
    v.append(legend());
    if (groupBy === "none") { list.forEach(s => v.append(card(s))); return; }
    const groups = new Map();
    for (const s of list) { const k = groupKey(s); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(s); }
    [...groups.keys()].sort((a, b) => groupOrder(a) - groupOrder(b) || a.localeCompare(b)).forEach(k => {
      v.append(sectionHead(k, groups.get(k).length)); groups.get(k).forEach(s => v.append(card(s)));
    });
  }
  function emptyPanel(title, text, withAdd) {
    const e = el("div", "panel empty"); e.append(el("h3", null, title), el("p", null, text));
    if (withAdd) e.append(button("btn primary", "+ Add your first show", openAdd));
    return e;
  }
  function renderFilters() {
    const f = $("filters"); f.replaceChildren();
    for (const x of FILTERS) {
      const b = button("fchip", x.label, () => { filter = x.id; store.set("couch.filter", filter); render(); });
      b.setAttribute("aria-pressed", String(filter === x.id)); f.append(b);
    }
  }
  function render() {
    if (!member) return;
    document.querySelectorAll(".tab").forEach(t => t.setAttribute("aria-selected", String(t.dataset.view === view)));
    $("soonCount").textContent = String(shows.filter(inSoon).length);
    $("libCount").textContent = String(shows.length);
    $("libraryTools").hidden = view !== "library";
    if (view === "library") { renderFilters(); $("groupBy").value = groupBy; }
    const v = $("view"); v.replaceChildren();
    if (view === "soon") renderSoon(v); else if (view === "library") renderLibrary(v); else renderTonight(v);
  }

  // ---------- add ----------
  for (const s of STATUSES) { const o = el("option", null, s.long || s.label); o.value = s.id; $("addStatus").append(o); }
  function setType(t) {
    addType = t; picked = null;
    $("typeSeries").setAttribute("aria-pressed", String(t === "series")); $("typeMovie").setAttribute("aria-pressed", String(t === "movie"));
    document.querySelectorAll("#addPanel [data-for]").forEach(n => { n.hidden = n.dataset.for !== t; });
    $("addForm").hidden = t === "series"; $("picked").replaceChildren(); $("addMsg").textContent = "";
    if (t === "movie") $("movieName").focus(); else $("search").focus();
  }
  function openAdd() { $("addPanel").hidden = false; setType(addType); window.scrollTo({ top: 0, behavior: "smooth" }); }
  $("addBtn").onclick = () => { $("addPanel").hidden ? openAdd() : ($("addPanel").hidden = true); };
  $("cancelAdd").onclick = () => { $("addPanel").hidden = true; };
  $("typeSeries").onclick = () => setType("series");
  $("typeMovie").onclick = () => setType("movie");
  $("search").addEventListener("input", () => {
    clearTimeout(searchTimer);
    const q = $("search").value.trim();
    if (q.length < 2) { $("results").replaceChildren(); return; }
    searchTimer = setTimeout(() => runSearch(q), 350);
  });
  async function runSearch(q) {
    if (searchCtl) searchCtl.abort(); searchCtl = new AbortController();
    const list = $("results");
    try {
      const r = await fetch(TVMAZE + "/search/shows?q=" + encodeURIComponent(q), { signal: searchCtl.signal });
      const hits = (await r.json()).slice(0, 8);
      list.replaceChildren();
      if (!hits.length) { list.append(el("li", "hint", "No shows found. Check the spelling.")); return; }
      for (const h of hits) {
        const s = h.show; const li = el("li");
        const b = button(null, null, () => pick(s));
        const img = safeUrl(s.image && s.image.medium);
        if (img) { const i = el("img"); i.src = img; i.alt = ""; i.loading = "lazy"; b.append(i); } else b.append(el("div", "noimg"));
        const t = el("div"); t.append(el("b", null, s.name));
        const net = (s.webChannel && s.webChannel.name) || (s.network && s.network.name) || "";
        t.append(el("span", null, [s.premiered ? s.premiered.slice(0, 4) : "", net, s.status === "Ended" ? "ended" : ""].filter(Boolean).join(" · ")));
        b.append(t); li.append(b); list.append(li);
      }
    } catch (e) { if (e.name !== "AbortError") { list.replaceChildren(el("li", "hint", "Search isn't working right now. Try again in a moment.")); } }
  }
  function pick(s) {
    picked = s; $("results").replaceChildren(); $("search").value = "";
    const p = $("picked"); p.replaceChildren();
    const img = safeUrl(s.image && s.image.medium); if (img) { const i = el("img"); i.src = img; i.alt = ""; p.append(i); }
    const t = el("div"); t.append(el("b", null, s.name), el("div", "hint", [s.premiered ? s.premiered.slice(0, 4) : "", s.status === "Ended" ? "Ended" : "Still running"].filter(Boolean).join(" · ")));
    p.append(t);
    $("addWhere").value = (s.webChannel && s.webChannel.name) || (s.network && s.network.name) || "";
    $("addStatus").value = "watching"; $("addS").value = "1"; $("addE").value = "0";
    $("addForm").hidden = false; $("addMsg").textContent = "";
  }
  $("saveAdd").onclick = async () => {
    let row;
    if (addType === "series") {
      if (!picked) { $("addMsg").textContent = "Search for a show and pick it first."; return; }
      const year = picked.premiered ? Number(picked.premiered.slice(0, 4)) : null;
      row = { id: slug(picked.name, year), type: "series", name: picked.name, year, tvmaze_id: picked.id,
        poster_url: safeUrl(picked.image && picked.image.medium), official_site: safeUrl(picked.officialSite),
        watched_s: Math.max(1, num($("addS").value, 1)), watched_e: Math.max(0, num($("addE").value, 0)) };
    } else {
      const name = $("movieName").value.trim();
      if (!name) { $("addMsg").textContent = "Give the movie a title."; return; }
      const year = $("movieYear").value.replace(/\D/g, "").slice(0, 4);
      row = { id: slug(name, year), type: "movie", name: name.slice(0, 80), year: year ? Number(year) : null, release_date: $("addRelease").value || null };
    }
    row.where_to_watch = $("addWhere").value.trim().slice(0, 60) || null;
    row.status = $("addStatus").value;
    if (shows.some(s => s.id === row.id)) { $("addMsg").textContent = "That's already on your list."; return; }
    $("saveAdd").disabled = true;
    const { data, error } = await sb.from("shows").insert(row).select().single();
    $("saveAdd").disabled = false;
    if (error) { $("addMsg").textContent = error.code === "23505" ? "That's already on your list." : "That didn't save: " + error.message; return; }
    if (!shows.some(s => s.id === data.id)) shows.push(data);
    $("addPanel").hidden = true; picked = null; for (const f of ["movieName", "movieYear", "addRelease", "addWhere"]) $(f).value = "";
    view = data.status === "watching" || data.status === "comfort" ? "tonight" : "library"; filter = "all"; store.set("couch.view", view);
    toast("Added " + data.name, null);
    if (data.tvmaze_id) { await loadTv(data.tvmaze_id, true); }
    render();
  };

  // ---------- tabs & library tools ----------
  document.querySelectorAll(".tab").forEach(t => t.onclick = () => { view = t.dataset.view; store.set("couch.view", view); render(); window.scrollTo({ top: 0 }); });
  $("groupBy").onchange = () => { groupBy = $("groupBy").value; store.set("couch.group", groupBy); render(); };
  $("find").addEventListener("input", () => { find = $("find").value.trim(); render(); });

  // ---------- data ----------
  async function loadShows() {
    const { data, error } = await sb.from("shows").select("*");
    if (error) { note("Couldn't load your shows: " + error.message); return false; }
    shows = data || []; note(""); return true;
  }
  function subscribe() {
    if (channel) return;
    channel = sb.channel("shows-feed")
      .on("postgres_changes", { event: "*", schema: "public", table: "shows" }, (p) => {
        if (p.eventType === "DELETE") shows = shows.filter(s => s.id !== (p.old && p.old.id));
        else if (p.new && p.new.id) {
          const i = shows.findIndex(s => s.id === p.new.id);
          if (i >= 0) shows[i] = p.new; else shows.push(p.new);
          if (p.new.tvmaze_id && !tv[p.new.tvmaze_id]) loadTv(p.new.tvmaze_id).then(render);
        }
        render();
      })
      .subscribe();
  }
  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState === "visible" && member) { if (await loadShows()) { render(); loadAllTv(false); } }
  });

  // ---------- auth ----------
  function showOnly(id) {
    for (const x of ["signin", "notMember", "setupNeeded", "app"]) $(x).hidden = x !== id;
    $("addBtn").hidden = id !== "app"; $("signOutBtn").hidden = !(id === "app" || id === "notMember");
    if (id !== "app") $("addPanel").hidden = true;
  }
  async function enter(sess) {
    session = sess;
    if (!session) { member = false; showOnly("signin"); return; }
    const { data, error } = await sb.rpc("is_member");
    if (error) { showOnly("notMember"); $("notMemberText").textContent = "Couldn't check the household list (" + error.message + "). If the database setup hasn't been run yet, run it in Supabase's SQL Editor."; return; }
    member = !!data;
    if (!member) { showOnly("notMember"); $("notMemberText").textContent = "You're signed in as " + (session.user.email || "this account") + ", which isn't on this Couch Guide's household list. Ask whoever set it up to add this address."; return; }
    showOnly("app");
    if (await loadShows()) { render(); subscribe(); loadAllTv(false); }
  }
  let pendingEmail = "";
  $("emailForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    pendingEmail = $("email").value.trim();
    $("sendBtn").disabled = true; $("signinMsg").textContent = "Sending…";
    const { error } = await sb.auth.signInWithOtp({ email: pendingEmail, options: { emailRedirectTo: location.origin + location.pathname } });
    $("sendBtn").disabled = false;
    if (error) { $("signinMsg").textContent = /rate|security purposes/i.test(error.message) ? "Too many emails in a short time. Wait a few minutes and try again." : "Couldn't send: " + error.message; return; }
    $("emailForm").hidden = true; $("codeForm").hidden = false; $("code").focus();
    $("signinMsg").textContent = "Check " + pendingEmail + ". Type the 6-digit code here, or tap the link in the email on this device.";
  });
  $("codeForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("verifyBtn").disabled = true;
    const { error } = await sb.auth.verifyOtp({ email: pendingEmail, token: $("code").value.replace(/\s/g, ""), type: "email" });
    $("verifyBtn").disabled = false;
    if (error) $("signinMsg").textContent = "That code didn't work (" + error.message + "). Check it, or send a new one.";
  });
  $("backBtn").onclick = () => { $("codeForm").hidden = true; $("emailForm").hidden = false; $("signinMsg").textContent = ""; };
  $("signOutBtn").onclick = async () => { await sb.auth.signOut(); if (channel) { sb.removeChannel(channel); channel = null; } shows = []; enter(null); };

  // ---------- boot ----------
  if (!cfg.supabaseUrl || !cfg.supabaseKey || !window.supabase) { showOnly("setupNeeded"); return; }
  sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  let entered = null;
  sb.auth.onAuthStateChange((event, sess) => {
    const uid = sess ? sess.user.id : null;
    if (uid === entered && event !== "SIGNED_OUT") return;   // token refreshes etc.
    entered = uid;
    setTimeout(() => enter(sess), 0);                          // don't call Supabase inside the callback
  });
})();
