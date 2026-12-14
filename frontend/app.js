const $ = (s) => document.querySelector(s);
let JOB = null;
let RESULT = null;
let MANUAL_ROWS = [];
let HISTORY = [];

// Basic credentials stay in the browser. Only legacy token-only deployments prompt here.
let tokenLogin = false;
let ACCESS_TOKEN = "";
const _fetch = window.fetch.bind(window);
window.fetch = async (url, opts = {}) => {
  const api = tokenLogin && typeof url === "string" && url.startsWith("/api/") &&
    new URL(url, location.href).origin === location.origin;
  const send = () => _fetch(url, api && ACCESS_TOKEN ? {
    ...opts, headers: { ...opts.headers, "X-Access-Token": ACCESS_TOKEN }, redirect: "error"
  } : opts);
  let res;
  try {
    res = await send();
    if (api && res.status === 401 && !res.headers.get("WWW-Authenticate")) {
      const token = prompt("Enter the API access token:")?.trim();
      if (token) {
        ACCESS_TOKEN = token;
        res = await send();
        if (res.ok) sessionStorage.setItem("edxso_token", ACCESS_TOKEN);
      }
      if (res.status === 401) {
        ACCESS_TOKEN = "";
        sessionStorage.removeItem("edxso_token");
      }
    }
  } catch (err) {
    notify("Connection failed. Check your network and try again.");
    throw err;
  }
  return res;
};
// downloads go through fetch so the token stays in a header
document.addEventListener("click", async (e) => {
  const a = e.target.closest("a[href^='/api/']");
  if (!a || !tokenLogin) return;
  e.preventDefault();
  const res = await window.fetch(a.getAttribute("href"));
  if (!res.ok) return notify("Download failed");
  const cd = res.headers.get("content-disposition") || "";
  const name = (cd.match(/filename="?([^";]+)"?/) || [])[1] || "download";
  const link = document.createElement("a");
  link.href = URL.createObjectURL(await res.blob());
  link.download = name;
  link.click();
});

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let CONFIG = {};
let notificationTimer;
function notify(message) {
  const el = $("#notice");
  el.querySelector("span").textContent = Array.isArray(message) ? message.map(x => x.msg).join(" · ") : message;
  el.classList.remove("hidden");
  clearTimeout(notificationTimer);
  notificationTimer = setTimeout(() => el.classList.add("hidden"), 8000);
}
$("#notice button").onclick = () => $("#notice").classList.add("hidden");

function preference(key, value) {
  try {
    if (value === undefined) return localStorage.getItem("edxso_" + key);
    localStorage.setItem("edxso_" + key, value);
  } catch { /* Storage can be disabled by the browser. */ }
}

const root = document.documentElement;
function setTheme(dark) {
  root.dataset.theme = dark ? "dark" : "light";
  $("#theme-toggle").setAttribute("aria-pressed", String(dark));
  $("#theme-toggle").title = dark ? "Switch to light theme" : "Switch to dark theme";
}
setTheme(true);
$("#theme-toggle").onclick = () => {
  setTheme(root.dataset.theme !== "dark");
  preference("theme", root.dataset.theme);
};
function setCollapsed(collapsed) {
  root.classList.toggle("collapsed", collapsed);
  const btn = $("#sidebar-toggle");
  btn.setAttribute("aria-expanded", String(!collapsed));
  btn.title = collapsed ? "Expand sidebar" : "Collapse sidebar";
  btn.setAttribute("aria-label", btn.title);
}
setCollapsed(preference("collapsed") === "true");
$("#sidebar-toggle").onclick = () => {
  setCollapsed(!root.classList.contains("collapsed"));
  preference("collapsed", String(root.classList.contains("collapsed")));
};
document.querySelectorAll("aside a").forEach(a => {
  a.title = a.textContent.trim();
  a.setAttribute("aria-label", a.title);
});
const drawer = $("#profile-drawer");
const exportsMenu = $("#export-menu");
$("#close-drawer").onclick = () => drawer.close();
drawer.addEventListener("close", () => {
  if (!drawer.open) $("#drawer-body").replaceChildren();
});
document.addEventListener("click", e => {
  if (!e.target.closest("#export-menu summary")) exportsMenu.open = false;
  if (e.target === drawer && e.clientX < drawer.getBoundingClientRect().left) drawer.close();
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && exportsMenu.open) {
    exportsMenu.open = false;
    exportsMenu.querySelector("summary").focus();
  }
});

const nav = [...document.querySelectorAll("nav a")];
const views = nav.map(a => $(a.hash));
const available = (v, suffix = "") => Number.isFinite(v) ? v.toLocaleString("en-US", {maximumFractionDigits: 6}) + suffix : "—";
const cost = v => Number.isFinite(v) ? "$" + available(v) : "—";
const safeUrl = value => /^https?:\/\//i.test(value || "") ? esc(value) : "#";
const synthetic = r => r.is_test_data || r.data_source === "test_dataset";

function showPage() {
  if (drawer.open) drawer.close();
  exportsMenu.open = false;
  const link = nav.find(a => a.hash === location.hash) || nav[0];
  const page = $(link.hash);
  nav.forEach(a => a === link ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
  $("#page-title").textContent = link.textContent;
  const needsRun = $("#results").contains(page);
  const noQuality = page.id === "trust-card" && RESULT && !RESULT.trust?.quality;
  $("#empty-view").classList.toggle("hidden", !needsRun || (!!RESULT && !noQuality));
  $("#empty-view h2").textContent = noQuality ? "No audit data for this run" : JOB ? "Discovery in progress" : "No run selected";
  $("#empty-view p").textContent = JOB ? "Follow the pipeline in Discovery." :
    noQuality ? "Select another saved run to inspect its quality gates." :
    "Open a saved run or start with the synthetic dataset to explore " + link.textContent.toLowerCase() + ".";
  $("#results").classList.toggle("hidden", !needsRun || !RESULT || !!noQuality);
  views.forEach(el => el.classList.toggle("hidden", el !== page));
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", showPage);
document.querySelectorAll('a[href^="#"]').forEach(link => link.addEventListener("click", e => {
  if (link.hash === location.hash) {
    e.preventDefault();
    showPage();
  }
}));

function drawStages(job, result) {
  const stages = job?.stages || CONFIG.stages || [];
  const timings = result?.trust?.stage_timings_sec;
  const gates = result?.trust?.quality?.gates || [];
  $("#signal-caption").textContent = result ? "Completed" : job?.error || job?.log?.at(-1)?.message || job?.status || "Idle";
  $("#stages").innerHTML = stages.map((stage,i) => {
    const checks = gates.filter(g => g.stage === stage);
    let state = "Idle";
    if (result) state = checks.some(g => g.status === "fail") ? "Gate failed" :
      checks.some(g => g.status === "warn") ? "Warning" : "Completed";
    else if (job) state = i < job.stage ? "Completed" : i === job.stage ?
      (job.status === "error" ? "Failed" : "Running") : job.status === "error" ? "Not run" : "Pending";
    const elapsed = Number.isFinite(timings?.[stage]) ? " · " + available(timings[stage], "s") : "";
    return `<li data-state="${state}"><b>${state === "Completed" ? "✓" : i + 1}</b><strong>${esc(stage)}</strong><span>${state}${elapsed}</span></li>`;
  }).join("");
}

function renderCharts(r) {
  $("#analytics").classList.toggle("hidden", !r);
  if (!r) return;
  const empty = message => `<p class="chart-empty">${esc(message)}</p>`;
  const bars = (entries, suffix = "") => {
    const max = Math.max(0, ...entries.map(([, value]) => value));
    return entries.map(([label, value]) => `<div class="chart-row" title="${esc(label)} · ${available(value, suffix)}">
      <span>${esc(label)}</span><i><b style="width:${max ? value / max * 100 : 0}%"></b></i>
      <strong>${available(value, suffix)}</strong></div>`).join("");
  };
  const scores = r.commenters.map(c => c.relevance_score).filter(v => Number.isFinite(v) && v >= 0 && v <= 100);
  const bins = [0, 0, 0, 0, 0];
  const personas = new Map();
  for (const score of scores) bins[Math.min(4, Math.floor(score / 20))]++;
  for (const c of r.commenters) {
    const name = c.persona || "Unassigned";
    personas.set(name, (personas.get(name) || 0) + 1);
  }
  $("#distribution").innerHTML = scores.length ? bins.map((n, i) => {
    const label = i === 4 ? "80–100" : `${i * 20}–<${i * 20 + 20}`;
    return `<div title="${label} points · ${n} profiles"><strong>${n}</strong>
      <i style="height:${n / Math.max(...bins) * 70}%"></i><span>${esc(label)}</span></div>`;
  }).join("") : empty("No scored profiles in this run.");
  $("#personas").innerHTML = personas.size ? bars([...personas].sort((a,b) => b[1]-a[1])) : empty("No profiles to group.");
  const timings = r.trust?.stage_timings_sec || {};
  const times = CONFIG.stages.map(stage => [stage, timings[stage]]).filter(([,v]) => Number.isFinite(v));
  $("#timings").innerHTML = times.length ? bars(times, "s") : empty("Stage timings unavailable.");
  const gates = r.trust?.quality?.gates || [];
  const colors = {pass:"var(--green)", warn:"#e5a039", fail:"#e55a69", skip:"var(--muted)"};
  let offset = 0, rings = "", legend = "";
  for (const [status,color] of Object.entries(colors)) {
    const count = gates.filter(g => g.status === status).length;
    if (count) {
      rings += `<circle cx="60" cy="60" r="49" stroke="${color}" pathLength="${gates.length}"
        stroke-dasharray="${count} ${gates.length}" stroke-dashoffset="${-offset}"/>`;
      offset += count;
    }
    legend += `<div><i style="background:${color}"></i>${status}<strong>${count}</strong></div>`;
  }
  $("#gate-chart").innerHTML = gates.length ? `<div class="ring"><svg viewBox="0 0 120 120" aria-hidden="true">${rings}</svg>
    <strong>${gates.length}</strong>checks</div><div class="legend">${legend}</div>` : empty("No checks recorded.");
}

function overview(r) {
  renderCharts(r);
  const quality = r?.trust?.quality;
  const stats = [r?.posts.length, r?.commenters.length,
    quality?.counts?.pass != null && quality.gates?.length ? `${quality.counts.pass} / ${quality.gates.length}` : "—",
    available(r?.trust?.stage_timings_sec?.total, "s"), cost(r?.trust?.usage?.estimated_cost_usd)];
  stats.forEach((v,i) => $("#summary-" + i).textContent = v ?? "—");
  $("#run-note").textContent = r ? r.phrase : JOB ? "Waiting for results" : "Run a discovery or open a saved run to view metrics.";
  $("#result-links").classList.toggle("hidden", !r);
  const methods = r?.methods || {};
  const match = /^(ollama|gemini):(.+?)(?: \(\d+\/\d+ classified\))?$/i.exec(methods.llm || "");
  const provider = match?.[1]?.toLowerCase() || (r ? "" : CONFIG.ai_provider || (CONFIG.gemini ? "gemini" : ""));
  const fields = pairs => pairs.map(([label,value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value || "—")}</dd></div>`).join("");
  $("#model-info").innerHTML = fields([
    [r ? "Run provider" : "AI provider", provider === "ollama" ? "Ollama" : provider === "gemini" ? "Gemini" :
      methods.llm?.startsWith("disabled") ? "LLM disabled" : r ? "Unavailable" : "Shown after run"],
    ["Model", match?.[2] || (r ? "" : CONFIG.ai_model)],
    ["Embeddings", methods.embeddings || (r ? "" : CONFIG.embedding_method)],
  ]);
  const m = methods.ollama_metrics;
  const seconds = ns => Number.isFinite(ns) ? available(ns / 1e9, "s") : "—";
  $("#ollama-info").classList.toggle("hidden", provider !== "ollama" && !m);
  $("#ollama-info").innerHTML = fields([
    ["Prompt tokens", available(m?.prompt_tokens)], ["Generated tokens", available(m?.generated_tokens)],
    ["Model load", seconds(m?.load_duration_ns)], ["Inference", seconds(m?.inference_duration_ns)],
    ["Ollama total", seconds(m?.total_duration_ns)]
  ]);
}

async function init() {
  showPage();
  const response = await fetch("/api/config");
  if (!response.ok) throw Error("Configuration unavailable. Reload to retry.");
  const cfg = CONFIG = await response.json();
  tokenLogin = cfg.auth_required && !cfg.basic_auth_enabled;
  if (tokenLogin) ACCESS_TOKEN = sessionStorage.getItem("edxso_token") || "";
  $("#status-pills").innerHTML = `<span>Apify <b>${cfg.apify ? "Configured" : "Off"}</b></span>
    <span>Gemini Vision <b>${cfg.gemini && cfg.ai_provider !== "ollama" ? "Enabled" : "Off"}</b></span>` +
    (cfg.basic_auth_enabled ? "<span>Browser login enabled</span>" : tokenLogin ? "<span>API token required</span>" : "");
  const vision = cfg.gemini === true && cfg.ai_provider !== "ollama";
  document.querySelectorAll('[data-panel="screenshot"] input, [data-panel="screenshot"] select, #ss-extract-btn, [data-tab="screenshot"]').forEach(el => el.disabled = !vision);
  if (!vision) {
    $("#vision-note").textContent = "Screenshot extraction requires Gemini Vision, which is unavailable in Ollama mode or without a Gemini key. Upload a CSV or paste rows instead.";
    $("#vision-note").classList.remove("hidden");
    $('[data-tab="csv"]').click();
  }
  const labels = {apify:"Apify search", urls:"Post URLs via Apify", test:"Synthetic dataset", upload:"Upload CSV or JSON"};
  $("#mode").innerHTML = Object.entries(cfg.modes)
    .map(([k, v]) => `<option value="${esc(k)}" ${k === "test" ? "selected" : ""}>${esc(labels[k] || v)}</option>`).join("");
  $("#mode").value = "test";
  $("#mode").addEventListener("change", toggleMode);
  toggleMode();
  drawStages();
  overview();
  $("#run-btn").disabled = false;
  try {
    await loadHistory();
  } catch {
    $("#history-select").options[0].text = "Saved runs unavailable";
    notify("Could not load saved runs. Reload to retry.");
  }
  await loadBenchmark();
}

async function loadHistory() {
  const response = await fetch("/api/history");
  if (!response.ok) throw Error("Saved runs unavailable. Reload to retry.");
  HISTORY = await response.json();
  const sel = $("#history-select");
  sel.innerHTML = `<option value="">Select a run (${HISTORY.length})</option>` +
    HISTORY.map((h) => {
      const tag = synthetic(h) ? "Synthetic" : h.data_source;
      const ver = h.has_verification ? " · verified" : "";
      const q = h.quality ? ` · ${h.quality.toUpperCase()}` : "";
      return `<option value="${esc(h.run_id)}">${esc(h.run_id)} · “${esc(h.phrase)}” (${esc(tag)}, ${h.commenters_count}${esc(q)}${ver})</option>`;
    }).join("");
  const latestBtn = $("#load-latest-btn");
  if (RESULT) sel.value = RESULT.run_id;
  if (HISTORY.length) {
    latestBtn.classList.remove("hidden");
  }
}

async function openHistoryRun(runId) {
  if (!runId || JOB || $(".deck-history").hasAttribute("aria-busy")) return;
  const header = $(".deck-history");
  header.setAttribute("aria-busy", "true");
  let data;
  try {
    const response = await fetch(`/api/history/${encodeURIComponent(runId)}`);
    if (!response.ok) throw Error("Could not load this saved run.");
    data = await response.json();
  } catch {
    $("#history-select").value = RESULT?.run_id || "";
    return notify("Could not load this saved run. Try again.");
  } finally {
    header.removeAttribute("aria-busy");
  }
  if (JOB) return;
  $("#progress-card").classList.add("hidden");
  $("#history-select").value = runId;
  render(data.result);
  if (data.integrity) showIntegrity(data.integrity);
  if (data.verification) {
    renderVerification(data.verification);
  } else {
    $("#verify-result").classList.add("hidden");
  }
}

$("#history-select").addEventListener("change", (e) => openHistoryRun(e.target.value));
$("#load-latest-btn").addEventListener("click", () => {
  if (HISTORY.length) openHistoryRun(HISTORY[0].run_id);
});

function toggleMode() {
  const m = $("#mode").value;
  $("#charge-note").textContent = m === "test" ? "Synthetic posts and profiles. Configured AI services may incur charges." :
    m === "upload" ? "Only upload data you are authorised to process." : "This source uses Apify. Provider charges may apply.";
  $("#mode-note").textContent = m === "test" ? "Synthetic data" : m === "upload" ? "User upload" : "Apify data";
  $("#mode-note").classList.toggle("test", m === "test");
  $("#urls-box").classList.toggle("hidden", m !== "urls");
  $("#upload-box").classList.toggle("hidden", m !== "upload");
}

$("#run-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (JOB || $("#run-btn").disabled) return;
  const mode = $("#mode").value;
  if (!mode) return notify("Choose a data source.");
  $("#run-btn").disabled = true;
  $("#run-btn").setAttribute("aria-busy", "true");
  try {
    const phrase = $("#phrase").value;
    let res;
    if (mode === "upload") {
      const f = $("#upload-file").files[0];
      if (!f) return notify("Choose a JSON/CSV file");
      const fd = new FormData();
      fd.append("phrase", phrase);
      fd.append("file", f);
      res = await fetch("/api/runs/upload", { method: "POST", body: fd });
    } else {
      const body = { phrase, mode, n_posts: +$("#n-posts").value || 5 };
      if (mode === "urls") body.post_urls = $("#post-urls").value.split(/\s+/).filter(Boolean);
      res = await fetch("/api/runs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    }
    const data = await res.json();
    if (!res.ok) return notify(data.detail || "Failed to start run");
    startPolling(data.job_id);
  } catch {
    notify("Could not confirm job submission. Check saved runs before retrying.");
  } finally {
    $("#run-btn").disabled = !!JOB;
    $("#run-btn").removeAttribute("aria-busy");
  }
});

let clock;
function stopClock() {
  clearInterval(clock);
  $("#elapsed").classList.add("hidden");
  $("#run-btn").classList.remove("running");
}
function startPolling(jobId) {
  stopClock();
  const started = performance.now();
  const tick = () => {
    const seconds = Math.floor((performance.now() - started) / 1000);
    $("#elapsed").textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2,"0")} elapsed`;
  };
  tick();
  clock = setInterval(tick, 1000);
  $("#elapsed").classList.remove("hidden");
  $("#run-btn").classList.add("running");
  $("#log-count").textContent = "";
  $("#progress-card").open = false;
  JOB = jobId;
  RESULT = null;
  $("#banner").replaceChildren();
  $("#verify-result").classList.add("hidden");
  $("#history-select").value = "";
  $("#run-btn").disabled = $("#history-select").disabled = $("#load-latest-btn").disabled = true;
  $("#progress-card").classList.remove("hidden");
  $("#log").textContent = "";
  location.hash = "discover";
  showPage();
  overview();
  drawStages();
  $("#signal-caption").textContent = "Waiting for job status";
  poll(jobId);
}

async function poll(id) {
  if (JOB !== id) return;
  try {
    const res = await fetch(`/api/runs/${encodeURIComponent(id)}`);
    if (!res.ok) throw Error("Could not retrieve job status. Check saved runs.");
    const j = await res.json();
    if (JOB !== id) return;
    $("#log-count").textContent = "· " + j.log.length;
    const log = $("#log");
    const follow = log.scrollHeight - log.clientHeight - log.scrollTop < 20;
    $("#log").textContent = j.log.map(l => `[${l.stage}] ${l.message}`).join("\n") + (j.error ? `\nERROR: ${j.error}` : "");
    if (follow) log.scrollTop = log.scrollHeight;
    drawStages(j, j.result);
    if (j.status === "running") return setTimeout(() => poll(id), 1000);
    stopClock();
    JOB = null;
    if (j.status === "done") {
      render(j.result);
      $("#verify-result").classList.add("hidden");
      try {
        await loadHistory();
      } catch {
        notify("Discovery completed, but saved runs could not be refreshed.");
      }
    } else {
      overview();
      $("#progress-card").open = true;
      notify(j.error || "Discovery stopped. See the execution log.");
    }
  } catch (err) {
    JOB = null;
    stopClock();
    drawStages();
    notify(err.message);
    $("#signal-caption").textContent = err.message;
    overview(RESULT);
  }
  $("#run-btn").disabled = $("#history-select").disabled = $("#load-latest-btn").disabled = false;
}

function render(r) {
  RESULT = r;
  $("#results").classList.remove("hidden");
  const warn = (r.warnings || []).map((w) => `<div class="warn">WARN · ${esc(w)}</div>`).join("");
  const replayTag = r.trust?.replayed_from ? " · Replay of " + esc(r.trust.replayed_from) : "";
  const source = synthetic(r) ? "Synthetic data · Fictional profiles and posts" : "Data source · " + esc(r.data_source);
  $("#banner").innerHTML = `<div class="${synthetic(r) ? "test" : "real"}">${source} · ${esc(r.phrase)} · ${esc(r.run_id)}${replayTag}</div>` + warn;

  $("#posts-stat").textContent = `${r.posts.length} posts · ${available(r.total_comments)} comments · ${r.commenters.length} unique commenters`;

  const count = (pid) => r.commenters.filter((c) => c.commented_on_post_ids.includes(pid)).length;
  $("#posts-table tbody").innerHTML = r.posts
    .map((p, i) => `<tr>
      <td><span class="post-chip">P${i + 1}</span></td>
      <td><a class="person-link" href="${safeUrl(p.url)}" target="_blank" rel="noopener noreferrer">${esc(p.post_id)}</a></td>
      <td>${p.author_profile_url ? `<a href="${safeUrl(p.author_profile_url)}" target="_blank" rel="noopener noreferrer">${esc(p.author_name)}</a>` : esc(p.author_name)}</td>
      <td class="mono-status">${esc((p.posted_at || "").slice(0, 10))}</td>
      <td class="snip">${esc(p.snippet)}</td>
      <td class="num rank-num">${count(p.post_id)}</td>
    </tr>`)
    .join("") || '<tr><td colspan="6">No posts returned for this run.</td></tr>';

  renderPeople();
  $("#methods").textContent = JSON.stringify({
    phrase: r.phrase, source: r.data_source, posts: r.posts.length,
    comments: r.total_comments, unique_commenters: r.commenters.length, ...r.methods
  }, null, 2);

  document.querySelectorAll("#results .downloads a").forEach((a) => {
    a.href = `/api/history/${encodeURIComponent(r.run_id)}/download/${a.dataset.kind}`;
  });
  populatePostSelectors(r.posts);
  renderManualTable();
  renderTrust(r);
  overview(r);
  drawStages(null, r);
  showPage();
}

let sortKey = "rank", direction = 1;
const headers = [...document.querySelectorAll("#people-table th[data-sort]")];
headers.forEach(th => {
  const key = th.dataset.sort;
  const label = th.textContent;
  th.innerHTML = `<button type="button" title="Sort by ${esc(label)}">${esc(label)}</button>`;
  th.querySelector("button").onclick = () => {
    direction = sortKey === key ? -direction : ["relevance_score", "posts"].includes(key) ? -1 : 1;
    sortKey = key;
    renderPeople();
  };
  for (const d of [1,-1]) $("#mobile-sort").add(new Option(label + (d === 1 ? " ↑" : " ↓"), key + ":" + d));
});
$("#mobile-sort").onchange = e => {
  const [key, order] = e.target.value.split(":");
  sortKey = key;
  direction = Number(order);
  renderPeople();
};
function postLinks(c) {
  return c.commented_on_post_ids.map((pid,k) => {
    const i = RESULT.posts.findIndex(p => p.post_id === pid);
    const label = i < 0 ? esc(pid) : "P" + (i+1);
    const url = safeUrl(c.commented_on_post_urls?.[k] || RESULT.posts[i]?.url);
    return url === "#" ? label : `<a class="post-chip" href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  }).join(" ") || "—";
}

function renderPeople() {
  if (!RESULT) return;
  const people = RESULT.commenters;
  $("#ranked-section .table-wrap").scrollTop = 0;
  const q = $("#filter").value.trim().toLowerCase();
  const band = $("#score-filter").value;
  const value = c => sortKey === "posts" ? c.commented_on_post_ids.length : c[sortKey] ?? "";
  const matches = people.map((c,index) => ({c,index}))
    .filter(({c}) => !q || JSON.stringify(c).toLowerCase().includes(q))
    .filter(({c}) => !$("#review-only").checked || c.needs_review)
    .filter(({c}) => !band || band === (c.relevance_score >= 70 ? "high" : c.relevance_score >= 40 ? "medium" : "low"))
    .sort((a,b) => {
      const left = value(a.c), right = value(b.c);
      const diff = typeof left === "number" ? left - right : left.localeCompare(right, undefined, {sensitivity:"base"});
      return direction * diff || a.index - b.index;
    });
  headers.forEach(th => th.setAttribute("aria-sort", th.dataset.sort !== sortKey ? "none" : direction === 1 ? "ascending" : "descending"));
  $("#mobile-sort").value = sortKey + ":" + direction;
  $("#match-count").textContent = matches.length + " of " + people.length;
  $("#people-table tbody").innerHTML = matches.map(({c,index}) => {
    const score = c.relevance_score;
    const meta = [c.organisation, c.location].filter(Boolean).join(" · ");
    return `<tr data-index="${index}" class="${c.needs_review ? "review-row" : ""}">
      <td class="rank-num">${esc(c.rank)}</td>
      <td><strong class="score-readout ${score >= 70 ? "hi" : score >= 40 ? "mid" : "lo"}">${available(score)}</strong>
        <meter min="0" max="100" value="${Number(score)}" aria-label="Relevance out of 100"></meter></td>
      <td><button class="profile-name" aria-haspopup="dialog">${esc(c.name)}</button>
        <div class="sub compact" title="${esc(c.headline)}">${esc(c.headline || "—")}</div>${trustBadges(c)}</td>
      <td><div class="compact">${esc(c.current_role || "—")}</div><div class="sub compact" title="${esc(meta)}">${esc(meta)}</div></td>
      <td><span class="compact" title="${esc(c.persona)}">${esc(c.persona || "—")}</span></td>
      <td>${postLinks(c)}</td>
      <td><button class="square" aria-label="Details for ${esc(c.name)}" aria-haspopup="dialog" title="View scores and evidence">→</button></td>
    </tr>`;
  }).join("") || `<tr><td colspan="7">${people.length ? "No matches. Reset the filters or try another search." : "No profiles were returned for this run."}</td></tr>`;
}

$("#people-table tbody").onclick = e => {
  const tr = e.target.closest("tr[data-index]");
  if (!tr || e.target.closest("a")) return;
  const c = RESULT.commenters[Number(tr.dataset.index)];
  const fields = [["Role", c.current_role], ["Organisation", c.organisation], ["Location", c.location], ["Persona", c.persona]];
  const scores = [["LLM", c.llm_score],["Embeddings", c.embedding_score],["Rules", c.rule_score]];
  const list = values => (values || []).map(v => `<li>${esc(v)}</li>`).join("");
  $("#drawer-body").innerHTML = `
    <div class="eyebrow">${synthetic(RESULT) ? "Synthetic profile" : esc(RESULT.data_source)} · Rank ${esc(c.rank)}</div>
    <h2 id="drawer-name">${esc(c.name)}</h2><p>${esc(c.headline)}</p>
    ${safeUrl(c.profile_url) !== "#" ? `<a href="${safeUrl(c.profile_url)}" target="_blank" rel="noopener noreferrer">Open profile ↗</a>` : ""}
    <h3>Relevance · ${available(c.relevance_score)} / 100</h3>
    <dl>${scores.map(([k,v]) => `<div><dt>${k}</dt><dd>${Number.isFinite(v) ? available(Math.round(v*100)) : "—"}</dd></div>`).join("")}</dl>
    <h3>Explanation</h3><p>${esc(c.explanation || "No explanation recorded.")}</p>
    <dl class="identity">${fields.map(([k,v]) => `<div><dt>${k}</dt><dd>${esc(v || "—")}</dd></div>`).join("")}</dl>
    <h3>School indicators</h3>${(c.indicators || []).map(v => `<span class="tag">${esc(v)}</span>`).join("") || "None recorded"}
    <h3>Source posts</h3>${postLinks(c)}
    ${c.comments?.length ? `<details><summary>Comments (${c.comments.length})</summary><ul>${list(c.comments)}</ul></details>` : ""}
    <h3>Review</h3>${trustBadges(c) || "No flags recorded"}
    <ul>${list(c.review_reasons)}${list(c.flags)}</ul>
    ${c.dropped_claims?.length ? `<details><summary>Rejected claims</summary><ul>${list(c.dropped_claims)}</ul></details>` : ""}`;
  drawer.showModal();
  drawer.scrollTop = 0;
};
$("#score-filter").addEventListener("change", renderPeople);
$("#filter").addEventListener("input", renderPeople);
$("#review-only").addEventListener("change", renderPeople);
$("#clear-filters").onclick = () => {
  $("#filter").value = $("#score-filter").value = "";
  $("#review-only").checked = false;
  renderPeople();
};

function trustBadges(c) {
  const out = [];
  if ((c.flags || []).some((f) => f.startsWith("prompt_injection"))) out.push(`<span class="flag danger" title="${esc(c.flags.join(", "))}">INJECTION</span>`);
  if ((c.dropped_claims || []).length) out.push(`<span class="flag warnf" title="${esc(c.dropped_claims.join("\n"))}">${c.dropped_claims.length} DROPPED</span>`);
  if (c.needs_review) out.push(`<span class="flag review" title="${esc((c.review_reasons || []).join("\n"))}">REVIEW</span>`);
  return out.length ? `<div class="mt-xs">${out.join("")}</div>` : "";
}

function renderTrust(r) {
  const t = r.trust || {};
  const q = t.quality;
  if (!q) {
    $("#trust-card").classList.add("hidden");
    return;
  }
  $("#trust-card").classList.remove("hidden");
  $("#quality-badge").className = `badge ${q.overall}`;
  $("#quality-badge").textContent = `QUALITY: ${q.overall.toUpperCase()} · ${q.counts.pass} PASS · ${q.counts.warn} WARN · ${q.counts.fail} FAIL`;
  $("#audit-link").href = `/api/history/${encodeURIComponent(r.run_id)}/download/audit`;

  const g = t.guardrails || {}, p = t.privacy || {}, u = t.usage || {};
  const w = (r.methods || {}).weights || {};
  if (w.llm != null) $("#rw-llm").value = w.llm;
  if (w.embeddings != null) $("#rw-emb").value = w.embeddings;
  if (w.rules != null) $("#rw-rul").value = w.rules;

  $("#trust-metrics").innerHTML = [
    [g.screened ?? "—", "Profiles Screened", false],
    [g.injection_flagged ?? "—", "Injection Blocked", (g.injection_flagged ?? 0) > 0],
    [g.ungrounded_claims_dropped ?? "—", "Claims removed", (g.ungrounded_claims_dropped ?? 0) > 0],
    [g.needs_review ?? "—", "Human Review Queue", false],
    [p.pii_redacted ? (p.pii_redacted.emails || 0) + (p.pii_redacted.phones || 0) : "—", "PII Redacted", false],
    [cost(u.estimated_cost_usd), "Est. Run Cost", true],
  ].map(([v, l, hi]) => `<div class="metric"><div class="metric-val ${hi ? "accent" : ""}">${esc(v)}</div><div class="sub">${esc(l)}</div></div>`).join("");

  $("#gates-table tbody").innerHTML = q.gates.map((x) => `<tr>
    <td class="mono-status">${esc(x.id)}</td>
    <td>${esc(x.stage)}</td>
    <td>${esc(x.name)}</td>
    <td><span class="status ${esc(x.status)}">${esc(x.status.toUpperCase())}</span></td>
    <td class="snip">${esc(x.detail)}</td>
  </tr>`).join("");

  const li = (items) => items.map((s) => `<li>${s}</li>`).join("");
  $("#guardrail-list").innerHTML = li([
    `Prompt-injection screening on third-party text → flagged profiles skip LLM, capped at ${esc(g.injection_score_cap)}`,
    `Untrusted text fenced in <code>&lt;untrusted_profile&gt;</code> blocks, sanitised &amp; length-capped`,
    `Model claims are checked against profile text`,
    `LLM vs embedding disagreement ≥ ${esc(g.disagreement_threshold)} → human review`,
    g.injection_people?.length ? `Flagged: ${esc(g.injection_people.join(", "))}` : "Flagged profiles: " + esc(g.injection_flagged ?? "—"),
  ]);
  $("#privacy-list").innerHTML = li([
    `Emails redacted: ${esc((p.pii_redacted || {}).emails ?? "—")} · phones redacted: ${esc((p.pii_redacted || {}).phones ?? "—")}`,
    `Opt-out suppression list: ${esc(p.suppression_list_size ?? "—")} entries · ${esc(p.suppressed_commenters ?? "—")} suppressed`,
    `Post authors excluded by default: ${esc(p.post_authors_excluded ?? "—")}`,
    `Configured retention: ${esc(p.retention_days ?? "–")} days`,
    `Person removal endpoint: <code>DELETE /api/privacy/person</code> (re-seals manifest)`,
  ]);
  const calls = u.gemini_calls ? Object.entries(u.gemini_calls).map(([k, v]) => `${k}: ${v}`).join(", ") || "none" : "—";
  const tm = t.stage_timings_sec || {};
  $("#usage-list").innerHTML = li([
    `Apify actor runs: ${esc(u.apify_actor_runs ?? "—")} / cap ${esc((u.caps || {}).apify_runs ?? "–")}`,
    `Apify items: ${esc(u.apify_items ?? "—")} / cap ${esc((u.caps || {}).apify_items ?? "–")}`,
    `Gemini calls: ${esc(u.gemini_calls_total ?? "—")} / cap ${esc((u.caps || {}).gemini_calls ?? "–")} (${esc(calls)})`,
    `Estimated cost: ${cost(u.estimated_cost_usd)}`,
    `Total pipeline time: ${available(tm.total, "s")}`,
  ]);
  $("#integrity-result").classList.add("hidden");
}

function showIntegrity(res) {
  const el = $("#integrity-result");
  el.classList.remove("hidden");
  const files = Object.entries(res.files || {}).map(([f, s]) => `${f}: ${s}`).join(" · ");
  const label = res.status === "intact"
    ? "SHA-256 INTEGRITY VERIFIED — ALL EXPORTED FILES MATCH THE SEALED AUDIT MANIFEST."
    : res.status === "no_manifest"
      ? "NO AUDIT MANIFEST — LEGACY RUN CREATED BEFORE TRUST LAYER."
      : "INTEGRITY CHECK FAILED — EXPORTED FILES WERE MODIFIED AFTER SEALING.";
  el.textContent = `${label} ${files}`;
  el.className = `integrity-banner ${res.status === "intact" ? "ok-text" : res.status === "tampered" ? "bad-text" : ""}`;
}

$("#integrity-btn").addEventListener("click", async () => {
  if (!RESULT) return;
  const response = await fetch(`/api/history/${encodeURIComponent(RESULT.run_id)}/integrity`);
  if (!response.ok) return notify("Unable to verify this run. Please retry.");
  showIntegrity(await response.json());
});

$("#replay-btn").addEventListener("click", async () => {
  if (!RESULT) return;
  const body = {
    source_run_id: RESULT.run_id,
    w_llm: +$("#rw-llm").value,
    w_embed: +$("#rw-emb").value,
    w_rules: +$("#rw-rul").value,
  };
  const res = await fetch("/api/runs/replay", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) return notify(data.detail || "Replay failed");
  startPolling(data.job_id);
  window.scrollTo({ top: 0, behavior: "smooth" });
});

// ==================== MANUAL VERIFICATION & SCREENSHOT EXTRACTION ====================

function populatePostSelectors(posts) {
  const opts = posts.map((p, i) => `<option value="${esc(p.url)}">P${i + 1} · ${esc(p.author_name || p.post_id)}</option>`).join("") +
    `<option value="">Custom URL…</option>`;
  ["#ss-post-select", "#paste-post-select"].forEach((id) => {
    const el = $(id);
    el.innerHTML = opts;
    const urlInput = id === "#ss-post-select" ? $("#ss-post-url") : $("#paste-post-url");
    urlInput.value = posts[0]?.url || "";
    el.onchange = () => { if (el.value) urlInput.value = el.value; };
  });
}

document.querySelectorAll("#manual-tabs .tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#manual-tabs .tab").forEach((b) => b.classList.toggle("active", b === btn));
    document.querySelectorAll("#manual-verify-card .tab-panel").forEach((p) => {
      p.classList.toggle("hidden", p.dataset.panel !== btn.dataset.tab);
    });
  });
});

function postLabel(url) {
  if (!RESULT) return url;
  const idx = RESULT.posts.findIndex((p) => p.url === url || (url && url.includes(p.post_id)));
  return idx >= 0 ? `P${idx + 1}` : (url || "").slice(0, 32);
}

function renderManualTable() {
  $("#manual-count").textContent = String(MANUAL_ROWS.length);
  const tbody = $("#manual-table tbody");
  if (!MANUAL_ROWS.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="sub">No manual rows added yet. Upload a screenshot, upload a CSV, or paste names above.</td></tr>`;
    return;
  }
  tbody.innerHTML = MANUAL_ROWS.map((r, i) => `<tr>
    <td><span class="post-chip" title="${esc(r.post_url)}">${esc(postLabel(r.post_url))}</span></td>
    <td><input data-i="${i}" data-k="commenter_name" value="${esc(r.commenter_name)}" /></td>
    <td><input data-i="${i}" data-k="commenter_headline" value="${esc(r.commenter_headline)}" placeholder="Headline" /></td>
    <td><input data-i="${i}" data-k="commenter_profile_url" value="${esc(r.commenter_profile_url)}" placeholder="Optional" /></td>
    <td><input data-i="${i}" data-k="comment_text" value="${esc(r.comment_text)}" placeholder="Optional" /></td>
    <td><button type="button" class="icon-btn" data-del="${i}" title="Remove">✕</button></td>
  </tr>`).join("");

  tbody.querySelectorAll("input").forEach((inp) => {
    inp.addEventListener("input", () => {
      MANUAL_ROWS[+inp.dataset.i][inp.dataset.k] = inp.value;
    });
  });
  tbody.querySelectorAll("button[data-del]").forEach((btn) => {
    btn.addEventListener("click", () => {
      MANUAL_ROWS.splice(+btn.dataset.del, 1);
      renderManualTable();
    });
  });
}

$("#ss-extract-btn").addEventListener("click", async () => {
  if ($("#ss-extract-btn").disabled) return;
  const postUrl = ($("#ss-post-url").value || $("#ss-post-select").value || "").trim();
  const files = $("#ss-files").files;
  if (!postUrl) return notify("Choose a post or enter its LinkedIn URL.");
  if (!files || !files.length) return notify("Select one or more LinkedIn comment screenshots.");
  const fd = new FormData();
  fd.append("post_url", postUrl);
  for (const f of files) fd.append("files", f);
  $("#ss-extract-btn").disabled = true;
  $("#ss-status").textContent = "Reading screenshot(s) with Gemini Vision…";
  try {
    const res = await fetch("/api/manual/extract-screenshot", { method: "POST", body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Extraction failed");
    MANUAL_ROWS.push(...(data.rows || []));
    renderManualTable();
    $("#ss-status").textContent = `Extracted ${data.rows.length} commenter(s). Review below, then click Verify.`;
    $("#ss-files").value = "";
  } catch (err) {
    notify(err.message);
    $("#ss-status").textContent = `Error: ${err.message}`;
  } finally {
    $("#ss-extract-btn").disabled = false;
  }
});

$("#verify-csv-btn").addEventListener("click", async () => {
  if (!RESULT) return notify("Run or load a pipeline result first.");
  const f = $("#verify-csv-file").files[0];
  if (!f) return notify("Choose a CSV file first.");
  const fd = new FormData();
  fd.append("run_id", RESULT.run_id);
  fd.append("file", f);
  $("#verify-csv-btn").disabled = true;
  $("#csv-status").textContent = "Verifying…";
  try {
    const res = await fetch("/api/verify/csv", { method: "POST", body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Verification failed");
    MANUAL_ROWS = data.rows || [];
    renderManualTable();
    renderVerification(data.report);
    $("#csv-status").textContent = `Verified ${MANUAL_ROWS.length} rows.`;
    loadHistory();
  } catch (err) {
    notify(err.message);
    $("#csv-status").textContent = `Error: ${err.message}`;
  } finally {
    $("#verify-csv-btn").disabled = false;
  }
});

$("#paste-add-btn").addEventListener("click", () => {
  const postUrl = ($("#paste-post-url").value || $("#paste-post-select").value || "").trim();
  if (!postUrl) return notify("Choose a post or paste its LinkedIn URL.");
  const lines = $("#paste-lines").value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return notify("Paste at least one commenter line.");
  for (const line of lines) {
    const [name = "", headline = "", profileUrl = "", comment = ""] = line.split("|").map((x) => x.trim());
    if (!name) continue;
    MANUAL_ROWS.push({
      post_url: postUrl,
      commenter_name: name,
      commenter_headline: headline,
      commenter_profile_url: profileUrl,
      comment_text: comment,
    });
  }
  $("#paste-lines").value = "";
  renderManualTable();
});

$("#add-empty-row-btn").addEventListener("click", () => {
  const postUrl = ($("#paste-post-url").value || $("#paste-post-select").value || RESULT?.posts?.[0]?.url || "").trim();
  MANUAL_ROWS.push({ post_url: postUrl, commenter_name: "", commenter_headline: "", commenter_profile_url: "", comment_text: "" });
  renderManualTable();
});

$("#clear-manual-btn").addEventListener("click", () => {
  MANUAL_ROWS = [];
  renderManualTable();
});

$("#export-manual-csv-btn").addEventListener("click", () => {
  if (!MANUAL_ROWS.length) return notify("No manual rows to export.");
  const cols = ["post_url", "commenter_name", "commenter_profile_url", "commenter_headline", "comment_text"];
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const csv = [cols.join(","), ...MANUAL_ROWS.map((r) => cols.map((c) => q(r[c])).join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `manual_commenters_${RESULT?.run_id || "export"}.csv`;
  a.click();
});

$("#run-verify-btn").addEventListener("click", async () => {
  if (!RESULT) return notify("Load or run a pipeline result first.");
  const valid = MANUAL_ROWS.filter((r) => r.post_url && r.commenter_name);
  if (!valid.length) return notify("Add at least one manual commenter row first.");
  $("#run-verify-btn").disabled = true;
  $("#verify-status").textContent = "Comparing against pipeline…";
  try {
    const res = await fetch("/api/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ run_id: RESULT.run_id, rows: valid }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Verification failed");
    renderVerification(data.report);
    $("#verify-status").textContent = "Saved verification_report.md to outputs/" + RESULT.run_id + "/";
    loadHistory();
  } catch (err) {
    notify(err.message);
    $("#verify-status").textContent = `Error: ${err.message}`;
  } finally {
    $("#run-verify-btn").disabled = false;
  }
});

$("#run-manual-ai-btn").addEventListener("click", async () => {
  const valid = MANUAL_ROWS.filter((r) => r.post_url && r.commenter_name);
  if (!valid.length) return notify("Add at least one manual commenter row first.");
  const missingHeadlines = valid.filter((r) => !r.commenter_headline).length;
  if (missingHeadlines === valid.length && !confirm("None of your rows have headlines, so the AI will have little context to rank on. Continue anyway?")) {
    return;
  }
  const res = await fetch("/api/runs/manual-rows", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phrase: $("#phrase").value || RESULT?.phrase || "K12 B2B Sales", rows: valid }),
  });
  const data = await res.json();
  if (!res.ok) return notify(data.detail || "Failed to start manual AI run");
  startPolling(data.job_id);
  window.scrollTo({ top: 0, behavior: "smooth" });
});

function renderVerification(rep) {
  $("#verify-result").classList.remove("hidden");
  const pct = (v) => (v == null ? "–" : `${Math.round(v * 100)}%`);
  const s = rep.summary;
  $("#verify-summary").innerHTML = [
    [s.posts_checked, "Posts Checked", false],
    [s.manual_total, "Manual Total", false],
    [s.pipeline_total, "Pipeline Total", false],
    [s.matched_total, "Matched", false],
    [pct(s.recall), "Recall", true],
    [pct(s.precision), "Precision", true],
  ].map(([v, l, hi]) => `<div class="metric"><div class="metric-val ${hi ? "accent" : ""}">${esc(v)}</div><div class="sub">${esc(l)}</div></div>`).join("");

  const rows = rep.posts.filter((p) => p.checked);
  $("#verify-table tbody").innerHTML = rows.map((p) => {
    const diffs = [];
    if (p.missing_from_pipeline?.length) diffs.push(`Missing: ${p.missing_from_pipeline.join(", ")}`);
    if (p.extra_in_pipeline?.length) diffs.push(`Extra: ${p.extra_in_pipeline.join(", ")}`);
    return `<tr>
      <td><a class="post-chip" href="${safeUrl(p.post_url)}" target="_blank" rel="noopener noreferrer">${esc(postLabel(p.post_url) || p.post_id)}</a></td>
      <td class="mono-status">${p.manual}</td>
      <td class="mono-status">${p.pipeline}</td>
      <td class="mono-status">${p.matched}</td>
      <td><strong class="accent">${pct(p.recall)}</strong></td>
      <td><strong>${pct(p.precision)}</strong></td>
      <td class="snip">${esc(diffs.join(" · ") || "Exact match")}</td>
    </tr>`;
  }).join("");
  document.querySelectorAll("#verify-downloads a").forEach((a) => {
    a.href = `/api/history/${encodeURIComponent(rep.run_id)}/download/${a.dataset.kind}`;
  });
}

// ==================== BENCHMARK & ABLATION ====================

async function loadBenchmark() {
  try {
    const data = await (await fetch("/api/evaluation/latest")).json();
    if (data.exists && data.report) renderBenchmark(data.report);
    else $("#eval-status").textContent = "Run the benchmark to compare scoring methods.";
  } catch { $("#eval-status").textContent = "Saved benchmark unavailable."; }
}

$("#run-eval-btn").addEventListener("click", async () => {
  $("#run-eval-btn").disabled = true;
  $("#eval-status").textContent = "Running synthetic benchmark…";
  try {
    const res = await fetch("/api/evaluation/run", { method: "POST" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Benchmark failed");
    renderBenchmark(data.report);
    $("#eval-status").textContent = "Benchmark complete · saved to outputs/benchmark_report.md";
  } catch (err) {
    notify(err.message);
    $("#eval-status").textContent = `Error: ${err.message}`;
  } finally {
    $("#run-eval-btn").disabled = false;
  }
});

function renderBenchmark(rep) {
  $("#eval-body").classList.remove("hidden");
  $("#eval-dl-md").classList.remove("hidden");
  $("#eval-dl-json").classList.remove("hidden");
  const prod = rep.ablations.find((a) => a.name.includes("production"));
  const it = rep.injection_test || {};
  $("#eval-summary").innerHTML = [
    [rep.total_profiles, "Graded Profiles", false],
    [prod ? prod.metrics.ndcg_10.toFixed(3) : "–", "Hybrid NDCG@10", true],
    [prod ? `${Math.round(prod.metrics.p_at_10 * 100)}%` : "–", "Hybrid Precision@10", true],
    [prod ? prod.metrics.spearman.toFixed(3) : "–", "Spearman ρ", false],
    [it.caught == null ? "—" : it.caught && it.kept_out_of_top10 ? `BLOCKED #${it.rank}` : "FAIL", "Injection Stress Test", true],
  ].map(([v, l, hi]) => `<div class="metric"><div class="metric-val ${hi ? "accent" : ""}">${esc(v)}</div><div class="sub">${esc(l)}</div></div>`).join("");

  $("#eval-table tbody").innerHTML = rep.ablations.map((a) => {
    const m = a.metrics;
    const isProd = a.name.includes("production");
    return `<tr class="${isProd ? "highlight-row" : ""}">
      <td><strong>${esc(a.name)}</strong></td>
      <td class="mono-status">${m.ndcg_5.toFixed(3)}</td>
      <td class="mono-status">${m.ndcg_10.toFixed(3)}</td>
      <td class="mono-status">${Math.round(m.p_at_5 * 100)}%</td>
      <td class="mono-status ${isProd ? "accent" : ""}">${Math.round(m.p_at_10 * 100)}%</td>
      <td class="mono-status">${Math.round(m.recall_10 * 100)}%</td>
      <td class="mono-status">${m.map.toFixed(3)}</td>
      <td class="mono-status">${m.spearman.toFixed(3)}</td>
      <td class="mono-status">${a.top10_false_positives}</td>
    </tr>`;
  }).join("");
}

init().catch(err => { notify(err.message); $("#signal-caption").textContent = err.message; });
