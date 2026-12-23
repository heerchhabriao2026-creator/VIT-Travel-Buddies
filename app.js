import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, collection, addDoc, deleteDoc, doc, onSnapshot, query, orderBy, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// 1) Paste your own config from Firebase Console > Project settings > Your apps > Web app
const firebaseConfig = {
  apiKey: "AIzaSyBXd4vbEXplaaJxUcNXq6_W3mCK5kpegpA",
  authDomain: "vit-travel-buddies.firebaseapp.com",
  projectId: "vit-travel-buddies",
  appId: "1:254998823460:web:4e0769b503717cccceceb1"
};
// 2) Only emails ending in this domain may use the site (also enforced in firestore.rules)
const ALLOWED_DOMAIN = "vitstudent.ac.in";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const $ = s => document.querySelector(s);
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const norm = s => String(s || "").trim().toLowerCase();
const today = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
const fmt = d => { try { return new Date(d + "T00:00:00").toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" }); } catch (e) { return d; } };
const waLink = c => {
  const t = String(c || "").trim();
  if (!/^\+?[\d\s-]{10,15}$/.test(t)) return null;
  const d = t.replace(/\D/g, "");
  return "https://wa.me/" + (d.length === 10 ? "91" + d : d);
};

let user = null, trips = [], dir = "leaving", fdir = "", fkind = "", unsub = null, busy = false;
$("#date").min = today();

// ---------- Matching ----------
const wc = t => !!t.wantsCab;
const wb = t => t.wantsBuddy !== undefined ? !!t.wantsBuddy : !!t.place;   // older posts count as train/flight
const mins = t => { const [h, m] = String(t || "0:0").split(":"); return (+h) * 60 + (+m); };
const t12 = t => { const [h, m] = String(t).split(":").map(Number); return ((h % 12) || 12) + ":" + String(m).padStart(2, "0") + (h < 12 ? " am" : " pm"); };
const cabWord = t => t.dir === "leaving" ? "to " : "from ";

const STATIONS = [
  ["Chennai Airport (MAA)", ["airport", "maa", "chennai airport", "meenambakkam"]],
  ["Chennai Central", ["central", "mgr central", "mas", "puratchi thalaivar dr. mgr central"]],
  ["Chennai Egmore", ["egmore", "moore"]],
  ["Tambaram", ["tbm"]],
  ["Chengalpattu", ["chengalpet", "cgl"]],
  ["Guindy", []],
  ["Guduvanchery", ["urapakkam"]],
  ["CMBT Koyambedu", ["cmbt", "koyambedu"]]
];
const findStation = s => { const n = norm(s); return STATIONS.find(x => norm(x[0]) === n || x[1].includes(n)); };
const stationKey = s => { const f = findStation(s); return norm(f ? f[0] : s); };
const stationName = s => { const f = findStation(s); return f ? f[0] : String(s || "").trim(); };
// "12675 Kovai Express" -> "12675", "6E 5301" -> "6E5301"
const numKey = (mode, s) => {
  const x = String(s || ""); if (!x.trim()) return "";
  if (mode === "Flight") return x.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (mode === "Train") { const m = x.match(/\d{4,5}/); if (m) return m[0]; }
  return norm(x).replace(/[^a-z0-9]/g, "");
};
const stamp = t => Date.parse(t.date + "T" + (t.cabTime || "00:00")) / 60000;
const flexOf = t => +t.cabFlex || 60;
const flexLabel = f => f >= 1440 ? "any time that day" : f < 60 ? "within " + f + " min" : "within " + f / 60 + (f === 60 ? " hr" : " hrs");
const gap = d => d < 60 ? d + " min" : (Math.round(d / 6) / 10) + " hr";

// Returns the ways trip b matches trip a (empty = no match)
function reasons(a, b) {
  if (a.uid === b.uid || a.dir !== b.dir) return [];
  const r = [];
  // Cab: same place, times close enough for BOTH people, works across midnight
  if (wc(a) && wc(b) && a.cabPoint && b.cabPoint && a.cabTime && b.cabTime && stationKey(a.cabPoint) === stationKey(b.cabPoint)) {
    const lim = Math.min(flexOf(a), flexOf(b)), d = Math.abs(stamp(a) - stamp(b));
    if (lim >= 1440 ? a.date === b.date : d <= lim)
      r.push("Cab " + cabWord(b) + stationName(b.cabPoint) + " around " + t12(b.cabTime) + (a.date !== b.date ? ", " + fmt(b.date) : "") + (d ? " (" + gap(d) + " from yours)" : " (same time)"));
  }
  // Train / flight / bus
  if (a.date === b.date && wb(a) && wb(b) && a.mode === b.mode) {
    const na = numKey(a.mode, a.detail), nb = numKey(b.mode, b.detail);
    if (na && nb && na === nb) r.push("Same " + b.mode.toLowerCase() + ": " + b.detail);
    else if (!(na && nb) && a.place && norm(a.place) === norm(b.place) &&
             !(a.depTime && b.depTime && Math.abs(mins(a.depTime) - mins(b.depTime)) > 120))
      r.push("Also going " + (b.dir === "leaving" ? "to " : "from ") + b.place + " by " + b.mode.toLowerCase() + (b.depTime ? ", around " + t12(b.depTime) : ""));
  }
  return r;
}
const upcoming = () => trips.filter(t => t.date >= today());
const matchesFor = t => upcoming().map(o => ({ o, r: reasons(t, o) })).filter(x => x.r.length);

function contactBtn(t) {
  const wa = waLink(t.contact);
  return wa ? '<a class="wa" target="_blank" rel="noopener" href="' + esc(wa) + '">Message on WhatsApp</a>' : '<span class="hint">' + esc(t.contact) + "</span>";
}

// ---------- Auth ----------
$("#signin").onclick = async () => {
  $("#gateMsg").textContent = "";
  try {
    const p = new GoogleAuthProvider();
    p.setCustomParameters({ hd: ALLOWED_DOMAIN });
    await signInWithPopup(auth, p);
  } catch (e) { $("#gateMsg").textContent = "Sign-in failed. Please try again."; }
};
$("#signout").onclick = () => signOut(auth);

onAuthStateChanged(auth, u => {
  if (unsub) { unsub(); unsub = null; }
  if (u && !(u.email || "").toLowerCase().endsWith("@" + ALLOWED_DOMAIN)) {
    $("#gateMsg").textContent = "Please use your @" + ALLOWED_DOMAIN + " account.";
    signOut(auth);
    return;
  }
  user = u;
  $("#gate").hidden = !!u;
  $("#app").hidden = !u;
  $("#heroActions").hidden = !u;
  $("#userchip").hidden = !u;
  $("#fab").hidden = !u;
  if (!u) return;
  $("#who").textContent = u.displayName || u.email;
  if (!$("#name").value) $("#name").value = u.displayName || "";
  $("#status").textContent = "Loading trips…";
  unsub = onSnapshot(query(collection(db, "trips"), orderBy("date")), snap => {
    $("#status").textContent = "";
    trips = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    render(); renderMatches(); renderBoard(); preview();
  }, () => { $("#status").textContent = "Couldn’t load trips. Check your Firestore rules and config."; });
});

// ---------- Form behaviour ----------
function syncForm() {
  const lv = dir === "leaving";
  $("#cabLbl").textContent = lv ? "From VIT to the station or airport" : "From the station or airport to VIT";
  $("#cabPtLbl").textContent = lv ? "Drop point" : "Pickup point";
  $("#cabTimeLbl").textContent = lv ? "Time you leave VIT" : "Time you reach the station";
  $("#placeLbl").textContent = lv ? "Going to" : "Coming from";
  $("#cabSect").hidden = !$("#wantsCab").checked;
  $("#buddySect").hidden = !$("#wantsBuddy").checked;
}
function formTrip() {
  const v = id => $("#" + id).value.trim();
  return {
    uid: user ? user.uid : "", dir, date: v("date"),
    wantsCab: $("#wantsCab").checked, cabTime: v("cabTime"), cabFlex: +$("#cabFlex").value,
    cabPoint: $("#cabSel").value === "__other" ? stationName(v("cabPoint")) : $("#cabSel").value,
    wantsBuddy: $("#wantsBuddy").checked, place: v("place"), mode: $("#mode").value, detail: v("detail"), depTime: v("depTime")
  };
}
function preview() {
  const box = $("#preview"), t = formTrip();
  if (!user || !t.date || (!t.wantsCab && !t.wantsBuddy)) { box.hidden = true; return; }
  const m = matchesFor(t);
  box.hidden = false;
  box.className = "preview" + (m.length ? "" : " none");
  box.textContent = m.length
    ? m.length + " student" + (m.length > 1 ? "s" : "") + " already match this trip. Post it to see who they are."
    : "No matches yet. Post anyway, and anyone who matches later will show up on this page.";
}
$("#dirpick").onclick = e => {
  const b = e.target.closest("button"); if (!b) return;
  dir = b.dataset.d;
  [...$("#dirpick").children].forEach(x => x.classList.toggle("on", x === b));
  syncForm(); preview();
};
["wantsCab", "wantsBuddy"].forEach(id => $("#" + id).onchange = () => { syncForm(); preview(); });
["date", "cabPoint", "cabTime", "cabFlex", "place", "mode", "detail", "depTime"].forEach(id => $("#" + id).oninput = preview);
$("#fdir").onclick = e => {
  const b = e.target.closest("button"); if (!b) return;
  fdir = b.dataset.f;
  [...$("#fdir").children].forEach(x => x.classList.toggle("on", x === b));
  render();
};
$("#fkind").onclick = e => {
  const b = e.target.closest("button"); if (!b) return;
  fkind = b.dataset.k;
  [...$("#fkind").children].forEach(x => x.classList.toggle("on", x === b));
  render();
};
$("#q").oninput = render;
$("#fdate").oninput = render;
$("#cabSel").innerHTML = '<option value="">Choose a place</option>' + STATIONS.map(x => "<option>" + esc(x[0]) + "</option>").join("") + '<option value="__other">Somewhere else</option>';
$("#cabSel").onchange = () => { $("#cabPoint").hidden = $("#cabSel").value !== "__other"; preview(); };
syncForm();

// ---------- Rendering ----------
const I = p => '<svg viewBox="0 0 24 24" aria-hidden="true">' + p + "</svg>";
const ICON = {
  cab: I('<path d="M5 11l1.5-4.5A2 2 0 0 1 8.4 5h7.2a2 2 0 0 1 1.9 1.5L19 11"/><rect x="4" y="11" width="16" height="6" rx="1.5"/><path d="M7 17v2m10-2v2"/>'),
  train: I('<rect x="6" y="3" width="12" height="14" rx="3"/><path d="M6 11h12M9 21l2-4m4 4l-2-4"/>'),
  plane: I('<path d="M3 13l8-2 4-7 2 1-2 7 5 1v2l-6 .5-3 5-1.5-1 1.5-4.5L3 15z"/>'),
  bus: I('<rect x="4" y="4" width="16" height="13" rx="2"/><path d="M4 11h16M7 20v-3m10 3v-3"/>')
};
const modeIcon = m => m === "Flight" ? ICON.plane : m === "Bus" ? ICON.bus : ICON.train;
const hue = s => { let h = 0; for (const c of String(s || "?")) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
const av = n => '<span class="av" style="--h:' + hue(n) + '">' + esc((n || "?").trim().charAt(0).toUpperCase()) + "</span>";
const prep = t => t.dir === "leaving" ? "to " : "from ";
const stub = t => { const d = new Date(t.date + "T00:00:00"); const f = o => d.toLocaleDateString("en-IN", o);
  return '<div class="stub ' + t.dir + '"><span>' + f({ weekday: "short" }) + "</span><b>" + d.getDate() + "</b><span>" + f({ month: "short" }) + "</span></div>"; };

function toast(text) {
  const el = $("#toast"); el.textContent = text; el.classList.add("show");
  clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove("show"), 3200);
}

function renderBoard() {
  const c = {};
  upcoming().forEach(t => {
    const keys = new Set();
    if (wc(t) && t.cabPoint) keys.add(stationName(t.cabPoint));
    if (wb(t) && t.place) keys.add(t.place.trim());
    keys.forEach(k => { const n = norm(k); (c[n] = c[n] || { name: k, n: 0 }).n++; });
  });
  const rows = Object.values(c).sort((a, b) => b.n - a.n).slice(0, 6);
  $("#boardRows").innerHTML = rows.length
    ? rows.map(r => '<button type="button" data-q="' + esc(r.name) + '"><span><b>' + esc(r.name) + "</b><small>See who’s going</small></span>" +
        '<span class="cnt">' + r.n + "</span></button>").join("")
    : '<p class="boardempty">Nothing posted yet. Your trip could be the first one on this board.</p>';
}
$("#boardRows").onclick = e => {
  const b = e.target.closest("button[data-q]"); if (!b) return;
  $("#q").value = b.dataset.q; render();
  $("#list").scrollIntoView({ behavior: "smooth", block: "start" });
};

function renderMatches() {
  const mine = upcoming().filter(t => user && t.uid === user.uid);
  const groups = mine.map(t => ({ t, m: matchesFor(t) })).filter(g => g.m.length);
  $("#matchbox").hidden = !groups.length;
  $("#matches").innerHTML = groups.map(g =>
    '<div class="mg"><div class="mgt">For your trip ' + (g.t.dir === "leaving" ? "out" : "back") + " on " + esc(fmt(g.t.date)) + "</div>" +
    g.m.map(x => '<div class="mi"><div class="who">' + av(x.o.name) + "<div><b>" + esc(x.o.name || "Student") + "</b>" +
      x.r.map(r => '<div class="why">' + r + "</div>").join("") + "</div></div>" + contactBtn(x.o) + "</div>").join("") + "</div>").join("");
}

function render() {
  const q = norm($("#q").value), fd = $("#fdate").value;
  const rows = upcoming().filter(t =>
    (!fdir || t.dir === fdir) && (!fd || t.date === fd) &&
    (!fkind || (fkind === "cab" ? wc(t) : wb(t))) &&
    (!q || [t.place, t.name, t.cabPoint, t.detail].some(x => norm(x).includes(q))))
    .sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  $("#tripCount").textContent = rows.length + (rows.length === 1 ? " trip" : " trips");
  if (!rows.length) {
    $("#list").innerHTML = '<div class="empty"><b>No trips here yet</b>' + (q || fd || fdir || fkind ? "Try clearing a filter, or post your own trip." : "Post yours and others will find you.") + "</div>";
    return;
  }
  $("#list").innerHTML = rows.map(t => {
    const mine = user && t.uid === user.uid;
    const legs = [], dest = (wb(t) && t.place) || t.cabPoint || "";
    if (wc(t)) legs.push('<li class="cabl">' + ICON.cab + "<span>Cab " + prep(t) + esc(stationName(t.cabPoint)) + (t.cabTime ? " around " + esc(t12(t.cabTime)) + ", " + flexLabel(flexOf(t)) : "") + "</span></li>");
    if (wb(t) && t.place) legs.push("<li>" + modeIcon(t.mode) + "<span>" + esc(t.mode || "Train") + " " + prep(t) + esc(t.place) + (t.detail ? ", " + esc(t.detail) : "") + (t.depTime ? ", leaves " + esc(t12(t.depTime)) : "") + "</span></li>");
    const a = t.dir === "leaving" ? "VIT Chennai" : esc(dest), z = t.dir === "leaving" ? esc(dest) : "VIT Chennai";
    return '<article class="ticket"><div class="tmain"><div class="who">' + av(t.name) + "<div><b>" + esc(t.name || "Student") +
      (mine ? '<span class="you">you</span>' : "") + "</b><small>" + (t.dir === "leaving" ? "Leaving VIT" : "Returning to VIT") + "</small></div></div>" +
      '<div class="route"><span>' + a + "</span><i></i><span>" + z + "</span></div>" +
      '<ul class="legs">' + legs.join("") + "</ul>" + (t.note ? '<div class="tnote">“' + esc(t.note) + "”</div>" : "") +
      '<div class="tact">' + (mine ? '<button class="del" data-id="' + esc(t.id) + '">Remove this trip</button>' : contactBtn(t)) + "</div></div>" + stub(t) + "</article>";
  }).join("");
}

$("#list").onclick = async e => {
  const b = e.target.closest("button.del"); if (!b || busy) return;
  if (!confirm("Remove this trip?")) return;
  busy = true;
  b.closest(".ticket").classList.add("gone");
  try { await deleteDoc(doc(db, "trips", b.dataset.id)); toast("Trip removed"); }
  catch (err) { b.closest(".ticket").classList.remove("gone"); toast("Couldn’t remove that trip. Try again."); }
  busy = false;
};

// ---------- Post sheet ----------
const sheet = $("#sheet");
const openSheet = () => { $("#msg").textContent = ""; sheet.showModal(); };
$("#openPost").onclick = openSheet; $("#fab").onclick = openSheet;
$("#closeSheet").onclick = () => sheet.close();
sheet.addEventListener("click", e => { if (e.target === sheet) sheet.close(); });

// ---------- Posting ----------
$("#post").onclick = async () => {
  const msg = $("#msg"); msg.textContent = "";
  const v = id => $("#" + id).value.trim();
  const t = formTrip(), name = v("name"), contact = v("contact");
  if (!name || !contact || !t.date) { msg.textContent = "Add your name, WhatsApp number and travel date."; return; }
  if (t.date < today()) { msg.textContent = "Pick today or a future date."; return; }
  if (!t.wantsCab && !t.wantsBuddy) { msg.textContent = "Choose what you need: a cab, a travel buddy, or both."; return; }
  if (t.wantsCab && (!t.cabPoint || !t.cabTime)) { msg.textContent = "For a shared cab, add the station or airport and the time."; return; }
  if (t.wantsBuddy && !t.place) { msg.textContent = "For a travel buddy, add the city you’re going to."; return; }
  if (busy) return;
  busy = true; $("#post").disabled = true;
  try {
    await addDoc(collection(db, "trips"), { ...t, name, contact, note: v("note"), createdAt: serverTimestamp() });
    const n = matchesFor(t).length;
    ["cabPoint", "cabTime", "place", "detail", "depTime", "note"].forEach(id => $("#" + id).value = "");
    $("#cabSel").value = ""; $("#cabPoint").hidden = true;
    sheet.close();
    toast(n ? "Trip posted. " + n + " match" + (n > 1 ? "es" : "") + " found." : "Trip posted. We’ll show matches here as others post.");
    if (n) setTimeout(() => $("#matchbox").scrollIntoView({ behavior: "smooth", block: "start" }), 300);
  } catch (err) { msg.textContent = "Couldn’t post. Check your connection and try again."; }
  busy = false; $("#post").disabled = false;
};
