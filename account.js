// Sign-in, joining a house, and the account / admin page. Buttons here only ask the database;
// it decides (Row Level Security), and a refusal is shown as a message.
import { h } from "./dom.js";
import { validLayout } from "./plan.js";
import { uploadOps, looksPrivate } from "./sync.js";
import * as R from "./remote.js";

const field = (label, attrs) => h("label", {}, h("span", {}, label), h("input", attrs));
const errLine = () => h("p", { class: "form-error", role: "alert", hidden: true });
function showErr(el, e) { el.textContent = e?.message || String(e); el.hidden = false; }

// A form whose submit runs an async action, with a busy button and an error line.
function asyncForm(title, fields, submitLabel, action, extra = []) {
  const err = errLine(), btn = h("button", { type: "submit", class: "primary" }, submitLabel);
  const form = h("form", { class: "form card" }, title ? h("h2", {}, title) : null, ...fields, err, h("div", { class: "actions" }, ...extra, h("span", { class: "spacer" }), btn));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!form.checkValidity()) return;
    err.hidden = true; btn.disabled = true;
    const v = Object.fromEntries(new FormData(form));
    try { await action(v); } catch (x) { showErr(err, x); } finally { btn.disabled = false; }
  });
  return form;
}

const meForm = (onDone, extra = []) => asyncForm("Sign in as you", [
  field("Email", { name: "email", type: "email", autocomplete: "username", required: true }),
  field("Password", { name: "password", type: "password", autocomplete: "current-password", required: true }),
], "Sign in", async (v) => { await R.meSignIn(v.email, v.password); onDone(); }, extra);

// ---------- screens before the app ----------
export function gate(status, { onDone, message }) {
  const wrap = h("div", { class: "gate" }, h("p", { class: "eyebrow" }, "Dorset HQ"));
  if (message) wrap.append(h("p", { class: "form-error" }, message));
  if (status === "out") {
    const house = asyncForm("Welcome home", [
      h("p", { class: "hint" }, "Enter the house password to see the house plan. To tick things off, you then sign in as yourself."),
      field("Your name (so the admin knows whose phone this is)", { name: "label", required: true, maxlength: 60, autocomplete: "nickname", value: R.deviceLabel() }),
      field("House password", { name: "password", type: "password", autocomplete: "current-password", required: true }),
    ], "Open the house", async (v) => { await R.houseSignIn(v.password, v.label); onDone(); });
    const toggle = h("button", { class: "link", onclick: () => { wrap.replaceChildren(wrap.firstChild, meForm(onDone, [h("button", { type: "button", onclick: () => wrap.replaceWith(gate(status, { onDone })) }, "Back")])); } }, "Housemate setting up? Sign in with your own account");
    wrap.append(house, toggle);
  } else if (status === "onboard") {
    wrap.append(
      h("h1", {}, "Nearly there"),
      h("p", { class: "hint" }, `Signed in as ${R.ctx.email}. Join your house with the invite code from the admin.`),
      asyncForm("Join with an invite code", [
        field("Invite code", { name: "code", required: true, autocomplete: "off", pattern: "[0-9a-fA-F]{24}", spellcheck: "false" }),
        field("Your name", { name: "name", required: true, maxlength: 60 }),
      ], "Join", async (v) => { await R.joinHousehold(v.code, v.name); onDone(); }),
      h("details", {}, h("summary", {}, "Setting up a new house instead?"),
        asyncForm(null, [
          field("House name", { name: "hname", required: true, maxlength: 80, value: "Dorset HQ" }),
          field("Your name", { name: "name", required: true, maxlength: 60 }),
        ], "Create the house", async (v) => { await R.createHousehold(v.hname, v.name); onDone(); })),
      h("button", { class: "link", onclick: async () => { await R.meSignOut(); onDone(); } }, "Sign out"));
  } else if (status === "pending") {
    wrap.append(
      h("h1", {}, "Waiting for approval"),
      h("p", { class: "hint" }, "You've asked to join. The house admin needs to approve you, then you'll see everything here."),
      h("div", { class: "row" }, h("button", { class: "primary", onclick: onDone }, "Check again"),
        h("button", { onclick: async () => { await R.meSignOut(); onDone(); } }, "Sign out")));
  }
  return wrap;
}

// ---------- settings: your account, and the admin page ----------
const fmtDate = (s) => new Date(s).toLocaleDateString("en-AU", { day: "numeric", month: "short" });
const fmtWhen = (s) => new Date(s).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export function accountSection({ state, toast, reboot, reload }) {
  const c = R.ctx;
  const sec = h("section", { class: "account" }, h("h3", {}, "Account"));
  if (c.readOnly) {
    sec.append(h("p", { class: "hint" }, `This phone is using the house login${R.deviceLabel() ? ` (${R.deviceLabel()})` : ""}: you can look, not change. Sign in as yourself to tick things off and edit your room.`),
      meForm(reboot),
      h("button", { class: "link", onclick: async () => { await R.signOutAll(); reboot(); } }, "Sign this phone out of the house"));
    return [sec];
  }
  sec.append(h("p", { class: "hint" }, `Signed in as ${c.email}${c.role !== "member" ? ` · ${c.role}` : ""} · ${c.householdName}`),
    asyncForm(null, [field("Your name", { name: "name", required: true, maxlength: 60, value: c.displayName })], "Save name",
      async (v) => { await R.setMyName(v.name); c.displayName = v.name.trim(); toast("Name saved"); }),
    h("div", { class: "row" },
      h("button", { onclick: async () => { await R.meSignOut(); reboot(); } }, R.hasHouseSession() ? "Sign out (back to house view)" : "Sign out")));
  const out = [sec];
  if (R.isAdmin()) out.push(adminPanel({ state, toast, reload }));
  return out;
}

function adminPanel({ state, toast, reload }) {
  const box = h("div", { class: "admin" }, h("p", { class: "hint" }, "Loading the admin page…"));
  const lv = state.plan.levels[0];
  const roomName = (aid) => lv.rooms.find((r) => r.areaId === aid)?.label ?? state.areas.find((a) => a.id === aid)?.name ?? "Room";

  async function draw() {
    let ms, inv, devs, people, hh;
    try {
      [ms, inv, devs, people, hh] = await Promise.all([R.members(), R.invites(), R.devices(), R.roomPeople(), R.houseInfo()]);
    } catch (e) { box.replaceChildren(h("p", { class: "form-error" }, `Couldn't load the admin page: ${e.message}`)); return; }
    const who = (uid) => { const m = ms.find((x) => x.user_id === uid); return (m?.display_name || "Unnamed housemate") + (uid === R.ctx.userId ? " (you)" : ""); };
    const act = (fn, ok) => async () => { try { await fn(); if (ok) toast(ok); } catch (e) { toast(e.message || "That didn't work"); } draw(); };
    const isOwner = R.ctx.role === "owner";

    // People
    const pending = ms.filter((m) => m.status === "pending"), active = ms.filter((m) => m.status === "active");
    const peopleSec = h("section", {}, h("h3", {}, "People"),
      pending.length ? h("ul", { class: "list" }, pending.map((m) => h("li", { class: "card person" },
        h("div", {}, h("b", {}, who(m.user_id)), h("p", { class: "meta" }, `Asked to join ${fmtDate(m.joined_at)}`)),
        h("div", { class: "row" },
          h("button", { class: "primary", onclick: act(() => R.approve(m.user_id), "Approved") }, "Approve"),
          h("button", { onclick: () => { if (confirm("Turn down this request?")) act(() => R.removeMember(m.user_id), "Turned down")(); } }, "Turn down"))))) : null,
      h("ul", { class: "list" }, active.map((m) => h("li", { class: "card person" },
        h("div", {}, h("b", {}, who(m.user_id)), h("p", { class: "meta" }, m.role === "member" ? "Housemate" : m.role === "owner" ? "Owner" : "Admin")),
        m.user_id === R.ctx.userId || m.role === "owner" ? null : h("div", { class: "row" },
          isOwner ? h("button", { onclick: act(() => R.setRole(m.user_id, m.role === "admin" ? "member" : "admin"), "Updated") }, m.role === "admin" ? "Remove admin" : "Make admin") : null,
          m.role === "member" || isOwner ? h("button", { class: "danger", onclick: () => { if (confirm(`Remove ${who(m.user_id)} from the house?`)) act(() => R.removeMember(m.user_id), "Removed")(); } }, "Remove") : null)))));

    // Invite codes
    const now = Date.now();
    const open = inv.filter((i) => !i.used_at && new Date(i.expires_at) > now);
    const codeSec = h("section", {}, h("h3", {}, "Invite codes"),
      h("p", { class: "hint" }, "Each code works once, for 7 days. The person makes their account, then types the code; you approve them here."),
      h("button", { class: "primary", onclick: act(async () => { const code = await R.createInvite(7); try { await navigator.clipboard.writeText(code); } catch {} }, "New code made and copied") }, "+ New invite code"),
      open.length ? h("ul", { class: "list" }, open.map((i) => h("li", { class: "card person" },
        h("div", {}, h("code", {}, i.code), h("p", { class: "meta" }, `Until ${fmtDate(i.expires_at)}`)),
        h("div", { class: "row" },
          h("button", { onclick: async () => { try { await navigator.clipboard.writeText(i.code); toast("Copied"); } catch { toast("Couldn't copy"); } } }, "Copy"),
          h("button", { onclick: act(() => R.deleteInvite(i.code), "Deleted") }, "Delete"))))) : null);

    // House login and phones
    const live = devs.filter((d) => !d.revoked_at), gone = devs.filter((d) => d.revoked_at);
    const houseSec = h("section", {}, h("h3", {}, "House login"),
      hh[0]?.house_user_id
        ? h("p", { class: "hint" }, "The house password lets a phone look at the house plan and shared chores. Phones using it right now:")
        : h("div", {}, h("p", { class: "hint" }, "Not connected yet. Make the house account in Supabase first, then connect it here."),
          h("button", { class: "primary", onclick: act(() => R.setHouseAccount(), "House login connected") }, "Connect the house login")),
      live.length ? h("ul", { class: "list" }, live.map((d) => h("li", { class: "card person" },
        h("div", {}, h("b", {}, d.label), h("p", { class: "meta" }, `Last opened ${fmtWhen(d.last_seen)}`)),
        h("button", { class: "danger", onclick: () => { if (confirm(`Sign ${d.label}'s phone out?`)) act(() => R.revokeDevice(d.session_id), "Signed out")(); } }, "Kick off")))) : hh[0]?.house_user_id ? h("p", { class: "empty" }, "No phones yet.") : null,
      live.length ? h("button", { class: "danger", onclick: () => { if (confirm("Sign every phone out of the house login? Do this after changing the house password.")) act(() => R.revokeAllDevices(), "All phones signed out")(); } }, "Kick everyone off") : null,
      gone.length ? h("details", {}, h("summary", {}, `Signed out (${gone.length})`), h("ul", { class: "list" }, gone.map((d) => h("li", { class: "card person" },
        h("div", {}, h("b", {}, d.label), h("p", { class: "meta" }, `Signed out ${fmtWhen(d.revoked_at)}`)),
        h("button", { onclick: act(() => R.forgetDevice(d.session_id)) }, "Forget"))))) : null);

    // Private rooms
    const privateRooms = lv.rooms.filter((r) => r.locked || state.areas.find((a) => a.id === r.areaId)?.access === "private");
    const sharedRooms = lv.rooms.filter((r) => !privateRooms.includes(r));
    const roomsSec = h("section", {}, h("h3", {}, "Private rooms"),
      h("p", { class: "hint" }, "Only the people in a private room can see inside it. You can put the first person in an empty room; after that, people inside add others."),
      h("ul", { class: "list" }, privateRooms.map((r) => {
        const inside = people.filter((p) => p.area_id === r.areaId);
        const meIn = inside.some((p) => p.user_id === R.ctx.userId);
        const sel = h("select", { "aria-label": `Add someone to ${roomName(r.areaId)}` }, active.filter((m) => !inside.some((p) => p.user_id === m.user_id)).map((m) => h("option", { value: m.user_id }, who(m.user_id))));
        return h("li", { class: "card person col" },
          h("div", {}, h("b", {}, roomName(r.areaId)), h("p", { class: "meta" }, inside.length ? inside.map((p) => who(p.user_id)).join(", ") : "Nobody yet")),
          (meIn || !inside.length) && sel.options.length ? h("div", { class: "row" }, sel, h("button", { onclick: act(() => R.addToRoom(r.areaId, sel.value), "Added") }, "Add")) : null,
          meIn ? h("div", { class: "row" },
            h("button", { onclick: () => { if (confirm(`Make ${roomName(r.areaId)} shared? Everyone in the house will see inside.`)) act(async () => { await R.setAccess(r.areaId, "house"); await reload(); }, "Now shared")(); } }, "Make shared"),
            h("button", { class: "danger", onclick: () => { if (confirm(inside.length === 1 ? "You're the only one in this room: leaving clears its furniture and chores. Leave?" : "Leave this room?")) act(async () => { await R.leaveRoom(r.areaId); await reload(); }, "Left the room")(); } }, "Leave")) : null);
      })),
      sharedRooms.length ? h("details", {}, h("summary", {}, "Make a shared room private"), h("ul", { class: "list" }, sharedRooms.map((r) => h("li", { class: "card person" },
        h("b", {}, roomName(r.areaId)),
        h("button", { onclick: () => { if (confirm(`Make ${roomName(r.areaId)} private? Only people you put in it will see inside.`)) act(async () => { await R.setAccess(r.areaId, "private"); await reload(); }, "Now private")(); } }, "Make private"))))) : null);

    box.replaceChildren(peopleSec, codeSec, houseSec, roomsSec, planSection({ state, toast, reload }));
  }
  draw();
  return box;
}

// Put the rooms from a layout file onto the house plan. Housemates' names never live in the code:
// the admin ticks which rooms are private and which are theirs.
function planSection({ state, toast, reload }) {
  const file = h("input", { type: "file", accept: "application/json,.json", hidden: true, onchange: async (e) => {
    const f = e.target.files[0]; e.target.value = "";
    if (!f) return;
    let layout;
    try { layout = JSON.parse(await f.text()); } catch { return toast("That file isn't a layout file."); }
    if (!validLayout(layout)) return toast("That file isn't a valid layout file.");
    uploadDialog(layout, { state, toast, reload });
  } });
  return h("section", {}, h("h3", {}, "House plan"),
    h("p", { class: "hint" }, "Load your layout file once to put the house on everyone's phones. Rooms already on the plan get their outline updated; nothing else changes."),
    h("button", { onclick: () => file.click() }, "Upload layout file"), file);
}

function uploadDialog(layout, { state, toast, reload }) {
  const dlg = document.querySelector("#dlg");
  const existing = state.plan.levels[0].rooms.map((r) => ({ area_id: r.areaId, label: r.label ?? state.areas.find((a) => a.id === r.areaId)?.name }));
  const known = new Set(existing.map((s) => s.label));
  const rows = layout.rooms.filter((r) => !known.has(r.name)).map((r) => {
    const priv = h("input", { type: "checkbox", checked: looksPrivate(r.name) });
    const mine = h("input", { type: "checkbox" });
    return { name: r.name, priv, mine, el: h("div", { class: "pickrow" }, h("span", {}, r.name),
      h("label", {}, priv, " Private"), h("label", {}, mine, " Mine")) };
  });
  const err = errLine(), go = h("button", { type: "submit", class: "primary" }, "Upload");
  const form = h("form", { class: "form" },
    h("h2", {}, `Upload ${layout.rooms.length} rooms`),
    rows.length ? h("p", { class: "hint" }, "Tick the private rooms (bedrooms, bathrooms) and the ones that are yours. Others' rooms start empty and locked; their people fill them in.") : h("p", { class: "hint" }, "Every room is already on the plan: their outlines will be updated."),
    ...rows.map((r) => r.el), err,
    h("div", { class: "actions" }, h("span", { class: "spacer" }), h("button", { type: "button", onclick: () => dlg.close() }, "Cancel"), go));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    go.disabled = true; err.hidden = true;
    const choices = { private: new Set(rows.filter((r) => r.priv.checked).map((r) => r.name)), mine: new Set(rows.filter((r) => r.mine.checked).map((r) => r.name)) };
    try {
      await R.run(uploadOps(layout, choices, { hid: R.ctx.hid, me: R.ctx.userId, existing }));
      dlg.close(); await reload(); toast("House plan uploaded");
    } catch (x) { showErr(err, x); go.disabled = false; }
  });
  dlg.replaceChildren(form);
  dlg.showModal();
}
