/* Gut Check pick groups (Brian 2026-12-13): name-only sign-in, picks saved to your account, groups with an
   invite code/link/QR, "Every game" or "Best N" a week, leaderboard with your group rank and overall rank,
  (Show mode was removed 2026-12-20: hosts use Big screen on the pick screen.) Accounts and standings live in Supabase (app/sb-config.js holds the
   PUBLIC project URL + publishable key; the database's row rules keep everything safe). Off until configured. */
(function () {
  const L = window.LineLab, CFG = window.GC_SB || {}, ON = !!(CFG.url && CFG.key);
  const E = s => L.esc(s), $ = s => document.querySelector(s), $$ = s => document.querySelectorAll(s);
  const LS = { get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null') } catch (e) { return null } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)) } catch (e) { } }, del(k) { try { localStorage.removeItem(k) } catch (e) { } } };
  const GR = window.GR = {
    sv: null, on: ON, sb: null, user: null, profile: LS.get('gc.gr.me'), groups: LS.get('gc.gr.groups') || [], overall: LS.get('gc.gr.overall'),
    screen: 'list', cur: null, tab: 'season', boards: {}, preview: null, code: '', err: '', busy: false, after: null, show: null,
  };
  const hasAcct = () => { try { return Object.keys(localStorage).some(k => k.indexOf('gc.sb.auth') === 0) } catch (e) { return false } };
  const lib = src => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src + '?v=' + (window.GC_BUILD || ''); s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s) });
  const msg = e => { const t = (e && (e.message || e.error_description)) || String(e || ''); return /fetch|network|load/i.test(t) ? 'No connection. Try again in a moment.' : t.replace(/^.*?ERROR:\s*/, '') };
  const X = () => window.GCX, rr = () => X().render(), toast = t => X().toast(t), nick = t => X().nick(t);
  const go = (scr, extra) => { Object.assign(GR, { screen: scr, err: '' }, extra || {}); X().view = 'groups'; rr(); scrollTo(0, 0) };
  const inviteUrl = code => location.origin + location.pathname.replace(/index\.html$/, '') + '?join=' + encodeURIComponent(code);
  const cw = () => L.D.current_week;
  const rec = r => `${r.w}–${r.l}${r.p ? '–' + r.p : ''}`;
  const needTxt = n => n ? `Your best ${n} picks a week count` : 'Every game counts';
  // playoffs = weeks 19-22; a win is worth more each round (a push is half)
  const RND = { 19: ['Wild Card', 1], 20: ['Divisional', 2], 21: ['Conference', 3], 22: ['Super Bowl', 5] };
  const wkName = w => RND[w] ? RND[w][0] : 'Week ' + w;
  const ph = w => w >= 19 ? 'playoffs' : 'season';
  const mk = id => (GR.groups.find(x => x.id === id) || {}).phase || 'season';
  const pts = r => { const v = +r.score || 0; return (Math.round(v * 2) / 2).toString() };
  const recP = (r, po) => rec(r) + (po ? ` · ${pts(r)} pt${+r.score === 1 ? '' : 's'}` : '');

  async function client() {
    if (GR.sb) return GR.sb;
    if (!window.supabase) await lib('supabase.js');
    GR.sb = window.supabase.createClient(CFG.url, CFG.key, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'gc.sb.auth', detectSessionInUrl: false, flowType: 'pkce' } });   // pkce: Google and reset links come back as ?code=
    return GR.sb;
  }
  async function session(create) {
    const sb = await client();
    if (!GR.user) { const { data } = await sb.auth.getSession(); if (data && data.session) GR.user = data.session.user; }
    if (!GR.user && create) { const { data, error } = await sb.auth.signInAnonymously(); if (error) throw error; GR.user = data.user; }
    return GR.user;
  }
  GR.real = () => !!(GR.user && !GR.user.is_anonymous);
  const acctEmail = () => (GR.user && (GR.user.email || (GR.user.user_metadata || {}).email)) || '';
  const viaGoogle = () => !!(GR.user && (GR.user.identities || []).some(i => i.provider === 'google'));
  const here = () => location.origin + location.pathname;
  async function rpc(fn, args) { const sb = await client(); const { data, error } = await sb.rpc(fn, args || {}); if (error) throw error; return data; }

  // ---------- my stuff ----------
  async function loadMe() {
    const sb = await client(); if (!await session(false)) return;
    const { data } = await sb.from('profiles').select('name').eq('id', GR.user.id).maybeSingle();
    GR.profile = data || null; LS.set('gc.gr.me', GR.profile);
    const [gs, ov] = await Promise.all([rpc('my_groups'), rpc('overall_rank')]);
    await loadSv().catch(() => { }); GR.groups = gs || []; GR.overall = (ov && ov[0]) || null; LS.set('gc.gr.groups', GR.groups); LS.set('gc.gr.overall', GR.overall);
  }
  GR.refresh = async function () { try { await loadMe(); if (X().view === 'home' || X().view === 'groups') rr() } catch (e) { console.warn('groups', e) } };

  // ---------- picks go to your account (live picks, after the reveal, before kickoff) ----------
  let sent = LS.get('gc.gr.sent') || {}, tmr = null, syncing = false;
  const noRk = () => Date.now() - (LS.get('gc.gr.nork') || 0) < 36e5;   // until setup.sql is re-run the server has no rk column: the star stands in for it; try again an hour later
  function pending() {
    const gut = L.store.gut(), out = [];
    Object.entries(gut.picks || {}).forEach(([id, v]) => {
      const g = L.D.byId[id]; if (!g || g.s !== L.D.season || v.mode !== 'live' || !L.isRev(gut, g, v) || L.started(g)) return;
      const sd = v.dec && v.dec !== 'pass' ? L.betSide(g, v) : null, bb = sd && v.bestB && v.bestB.side === sd && v.bestB.u ? v.bestB : null;   // best line you got: the server checks it against its copy
      const r = { game_id: id, m: v.qp ? null : v.m, dec: v.dec || null, star: v.rk ? v.rk <= GR.maxNeed(g.w) : !!v.star, rk: v.rk || null, gpt: bb ? bb.pt : null, gbk: bb ? bb.k : null, gu: bb ? bb.u : null };
      if (noRk()) delete r.rk; const sig = JSON.stringify(r);
      if (sent[id] !== sig) out.push([r, sig]);
    });
    return out;
  }
  async function syncPicks() {
    if (!ON || !GR.user || syncing) return; const rows = pending(); if (!rows.length) return; syncing = true;
    try {
      // until setup.sql is re-run the server has no best-line columns: then save the pick without them (graded on consensus there)
      const strip = r => { const { gpt, gbk, gu, ...o } = r; return o }, bare = () => Date.now() - (LS.get('gc.gr.nobest') || 0) < 864e5;   // try again a day later
      const sb = await client(), up = async list => sb.from('picks').upsert(list.map(x => ({ ...(bare() ? strip(x[0]) : x[0]), user_id: GR.user.id })), { onConflict: 'user_id,game_id', defaultToNull: false });
      let { error } = await up(rows);
      if (error && /\brk\b/.test(error.message || '')) { LS.set('gc.gr.nork', Date.now()); rows.forEach(x => { delete x[0].rk; x[1] = JSON.stringify(x[0]) }); ({ error } = await up(rows)); }
      if (error && /gpt|gbk|gu\b|column/i.test(error.message || '') && !bare()) { LS.set('gc.gr.nobest', Date.now()); ({ error } = await up(rows)); }
      if (error) { for (const x of rows) { const r = await up([x]); if (!r.error) sent[x[0].game_id] = x[1]; else console.warn('pick not saved', x[0].game_id, r.error.message) } }
      else rows.forEach(x => sent[x[0].game_id] = x[1]);
      LS.set('gc.gr.sent', sent);
    } catch (e) { console.warn('pick sync', e) }
    syncing = false;
  }
  // ---------- your whole app state follows your account (signed-in users) ----------
  let stTmr = null;
  async function pushState() {
    if (!ON || !GR.real()) return;
    try { const sb = await client(); const { error } = await sb.from('user_state').upsert({ user_id: GR.user.id, state: L.store.state, updated_at: new Date().toISOString() }, { onConflict: 'user_id' }); if (error) console.warn('state', error.message) } catch (e) { console.warn('state', e) }
  }
  const fresh = v => Math.max(v.ts || 0, v.rev || 0, v.lk || 0, v.sh || 0);
  function merge(local, remote) {
    const out = JSON.parse(JSON.stringify(local || {})), rg = (remote && remote.gut) || {};
    const lg = out.gut = out.gut || { picks: {}, submitted: {} }; lg.picks = lg.picks || {}; if (rg.picks) L.ouMigrate(rg);
    Object.entries(rg.picks || {}).forEach(([id, v]) => { const l = lg.picks[id]; if (!l || (v.sh && !l.sh) || (!(l.sh && !v.sh) && ((v.lk && !l.lk) || (!(l.lk && !v.lk) && fresh(v) > fresh(l))))) lg.picks[id] = v; else if (v.rk && (!l.rk || (L.D.byId[id] && L.started(L.D.byId[id])))) l.rk = v.rk });   // a spot frozen at kickoff on another device
    Object.entries(rg.ord || {}).forEach(([k, v]) => { const l = (lg.ord = lg.ord || {})[k]; if (!l || v.t > l.t) lg.ord[k] = v });   // the later order of the week's list wins
    ['submitted', 'locked', 'top', 'ou'].forEach(k => { if (rg[k]) lg[k] = { ...rg[k], ...(lg[k] || {}) } });
    // a pick shared on another device stays locked here, and the longer shared list is the later one (shared picks can't be dropped)
    Object.entries(rg.ou || {}).forEach(([id, v]) => { if (v && v.sh && !(lg.ou[id] || {}).sh) lg.ou[id] = v });
    Object.entries(rg.top || {}).forEach(([k, v]) => { if (v.length > (lg.top[k] || []).length) lg.top[k] = v });
    const byId = {}; [...((remote && remote.profiles) || []), ...(out.profiles || [])].forEach(p => byId[p.id] = p); out.profiles = Object.values(byId);
    if (!out.books && remote && remote.books) out.books = remote.books;
    return out;
  }
  async function pullState() {
    if (!ON || !GR.real()) return;
    const sb = await client(), { data, error } = await sb.from('user_state').select('state').eq('user_id', GR.user.id).maybeSingle(); if (error) throw error;
    if (data && data.state) { L.store.state = merge(L.store.state, data.state); L.store._ls() }
    pushState();
  }
  GR.queue = () => { if (!ON || !GR.user) return; clearTimeout(tmr); tmr = setTimeout(syncPicks, 1200); if (GR.real()) { clearTimeout(stTmr); stTmr = setTimeout(pushState, 2500) } };
  // after any sign-in: re-send this phone's picks to the new account, bring in its saved state, keep your board name
  async function afterSignIn() {
    sent = {}; LS.set('gc.gr.sent', sent);
    const localName = GR.profile && GR.profile.name;
    await pullState().catch(e => console.warn('pull', e));
    const sb = await client(), { data } = await sb.from('profiles').select('name').eq('id', GR.user.id).maybeSingle();
    if (!data) { const nm = localName || (GR.user.user_metadata && (GR.user.user_metadata.full_name || GR.user.user_metadata.name)) || ''; const clean = String(nm).trim().slice(0, 20); if (clean.length >= 2) await sb.from('profiles').upsert({ id: GR.user.id, name: clean }, { onConflict: 'id' }) }
    await loadMe(); await syncPicks(); GR.hdr();
  }

  // ---------- Best N: the top of your list on the Picks tab counts (Brian 2027-01-02, replaced stars) ----------
  // every "best N" your groups use that week, smallest first, with the groups' names
  GR.needs = w => { const m = {}; if (ON) GR.groups.forEach(g => { if (g.need && (g.kind !== 'playoffs' || w >= 19)) (m[g.need] = m[g.need] || []).push(g.name) }); return Object.keys(m).map(Number).sort((a, b) => a - b).map(n => ({ n, names: m[n] })) };
  GR.maxNeed = w => Math.max(0, ...GR.needs(w).map(x => x.n));

  // ---------- Home section ----------
  GR.homeBox = function () {
    if (!ON) return '';
    const ov = GR.overall, ovTxt = ov && ov.rank ? `#${ov.rank} of ${ov.ranked} overall` : '';
    if (!GR.groups.length) return `<fieldset class="sbox"><legend>Pick groups</legend>
      <button class="card2 wide" data-grgo="create"><span class="col"><span class="big" style="font-size:clamp(26px,8vw,32px)">Start a group</span><span class="k">Friends, a podcast, the office</span></span><span class="grplus" aria-hidden="true">＋</span></button>
      <button class="grb" data-grgo="list">Join with a code</button><button class="grb" data-grgo="create">Create a group</button></fieldset>`;
    const cards = GR.groups.slice(0, 2).map(g => {
      const po = g.phase === 'playoffs', ld = (g.leaders || []).map(x => `${x.rank}. ${E(x.name)} ${po ? pts(x) + ' pts' : rec(x)}`).join('<br>');
      return `<button class="card2 wide grcard" data-grid="${E(g.id)}"><span class="col"><span class="k">${po ? '🏆 ' : ''}${E(g.name)} · ${g.members} member${g.members === 1 ? '' : 's'}</span><span class="big">${g.my_rank ? '#' + g.my_rank : '—'}</span><span class="s">${recP(g, po)}${ovTxt && !po ? ' · ' + ovTxt : po ? ' · playoffs' : ''}</span></span><span class="grlead">${ld}<em>Leaderboard ›</em></span></button>`;
    }).join('');
    return `<fieldset class="sbox"><legend>Your groups</legend>${svNudge()}${cards}${GR.groups.length > 2 ? `<button class="grb wide" data-grgo="list">All ${GR.groups.length} groups ›</button>` : ''}
      <button class="grb" data-grgo="create">＋ New group</button><button class="grb" data-grgo="list">Join a group</button></fieldset>`;
  };
  GR.bindHome = function () {
    $$('[data-grgo]').forEach(b => b.onclick = () => go(b.dataset.grgo));
    $$('[data-grid]').forEach(b => b.onclick = () => openGroup(b.dataset.grid)); bindSv();
  };

  // ---------- Settings: Your account ----------
  GR.accountBox = function () {
    if (!ON) return '';
    if (GR.real()) {
      const nm = (GR.profile && GR.profile.name) || acctEmail().split('@')[0] || 'You';
      return `<fieldset class="gsec gracct"><legend>Your account</legend><section class="set">
      <div class="gracc"><span class="grav" style="position:relative;overflow:hidden">${photo() ? `<img src="${E(photo())}" alt="" referrerpolicy="no-referrer" onerror="this.remove()" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover">` : ''}${E(nm[0].toUpperCase())}</span><span><b>${E(nm)}</b><small>Signed in with ${viaGoogle() ? 'Google' : 'email'}${acctEmail() ? ' · ' + E(acctEmail()) : ''}</small></span></div>
      <p class="grok">✓ Picks and groups follow you to every device</p>
      ${GR.profile ? `<p class="grok">✓ Name on group boards: <b>${E(GR.profile.name)}</b> · <button class="grlink" data-grname2>Change</button></p>` : ''}
      <button class="grb wide" data-acout>${GR.outArm ? 'Tap again to sign out of this device' : 'Sign out'}</button></section></fieldset>`;
    }
    return `<fieldset class="gsec gracct"><legend>Your account</legend><section class="set">
      <p class="grnote">Your picks${GR.groups.length ? ' and groups' : ''} are saved on <b>this device only</b>. Sign in to keep them on every phone and computer.</p>
      <button class="grgoo wide" data-acgoogle><span class="g">G</span>Sign in with Google</button>
      <button class="gro wide" data-acemail>Use email and a password</button>
      <p class="grnote small" style="text-align:center">Everything you've done so far comes with you.</p></section></fieldset>`;
  };
  GR.bindAccount = function () {
    if (!ON) return;
    const g = $('[data-acgoogle]'); if (g) g.onclick = () => google(false);
    const em = $('[data-acemail]'); if (em) em.onclick = () => go('signin', { acMode: 'create', acBack: 'settings' });
    const nm = $('[data-grname2]'); if (nm) nm.onclick = () => { GR.after = { back: 'settings', btn: 'Save name' }; go('name') };
    const out = $('[data-acout]'); if (out) out.onclick = async () => {
      if (!GR.outArm) { GR.outArm = true; rr(); return } GR.outArm = false;
      try { const sb = await client(); await sb.auth.signOut() } catch (e) { }
      GR.user = null; GR.sv = null; GR.boards = {}; GR.profile = null; GR.groups = []; GR.overall = null; sent = {}; ['gc.gr.me', 'gc.gr.groups', 'gc.gr.overall', 'gc.gr.sent'].forEach(LS.del);
      toast('Signed out. Your picks stay on this device.'); rr(); GR.hdr();
    };
  };
  async function google(login, ret) {
    try {
      const sb = await client(); await session(false); LS.set('gc.gr.ret', ret || (X().view === 'groups' ? 'groups' : 'settings'));
      const opt = { provider: 'google', options: { redirectTo: here() } };
      const r = !login && GR.user && GR.user.is_anonymous ? await sb.auth.linkIdentity(opt) : await sb.auth.signInWithOAuth(opt);
      if (r.error) { if (!login && /manual linking|disabled/i.test(r.error.message)) return google(true, ret); throw r.error }
    } catch (e) { welOff(); go('signin', { err: msg(e), acBack: ret || (X().view === 'settings' ? 'settings' : GR.acBack || 'settings') }) }
  }
  function vSignin() {
    const mode = GR.acMode || 'create';
    return `${back('Back', GR.acBack || 'settings')}<h2 class="grh">Sign <span>in</span></h2><p class="grnote">Keep your picks, record and groups on every phone and computer.</p>
    <fieldset class="sbox gr1"><legend>Quickest</legend><button class="grgoo wide" data-acgoogle2><span class="g">G</span>Continue with Google</button>
      ${GR.offerLogin ? '<button class="gro wide" data-acgooglelogin>Sign in to that Google account instead</button>' : ''}</fieldset>
    <fieldset class="sbox gr1"><legend>${mode === 'create' ? 'Or make an account' : 'Or sign in with email'}</legend>
      <label class="grlab" for="acem">Email</label><input id="acem" class="grin" type="email" autocomplete="email" inputmode="email" value="${E(GR.acEmail || '')}" placeholder="you@example.com">
      <label class="grlab" for="acpw">Password <span style="font-weight:500">(6 or more characters)</span></label><input id="acpw" class="grin" type="password" autocomplete="${mode === 'create' ? 'new-password' : 'current-password'}" value="${E(GR.acPw || '')}">
      ${errP()}<button class="gry wide" data-acgo ${GR.busy ? 'disabled' : ''}>${mode === 'create' ? 'Create account' : 'Sign in'}</button>
      <button class="grlink" data-acmode style="align-self:center;min-height:44px">${mode === 'create' ? 'Already have an account? Sign in' : 'New here? Create an account'}</button>
      ${mode === 'login' ? '<button class="grlink" data-acforgot style="align-self:center;min-height:44px">Forgot password?</button>' : ''}
      <p class="grnote small">${mode === 'create' ? 'Already made an account? Tap "Sign in" above.' : 'Signing in switches this device to that account. Picks on this device come along.'}</p></fieldset>`;
  }
  // ---------- forgot password: email a reset link, then set a new password ----------
  function vForgot() {
    if (GR.fgSent) return `${back('Back', 'signin')}<h2 class="grh">Check your <span>email</span></h2>
    <fieldset class="sbox gr1"><legend>Reset link sent</legend><p class="grnote">If <b>${E(GR.acEmail || '')}</b> has a Gut Check account, a reset link is on its way from <b>gridiron.gut.check@gmail.com</b>. It can take a minute, so check spam too.</p>
      <p class="grnote">Open the link on <b>this phone</b>, in the same browser, so it can sign you in.</p>
      <button class="grb wide" data-fgagain>Send it again</button></fieldset>`;
    return `${back('Back', 'signin')}<h2 class="grh">Forgot <span>password</span></h2>
    <fieldset class="sbox gr1"><legend>Get a reset link</legend>
      <label class="grlab" for="fgem">Your account's email</label><input id="fgem" class="grin" type="email" autocomplete="email" inputmode="email" value="${E(GR.acEmail || '')}" placeholder="you@example.com">
      ${errP()}<button class="gry wide" data-fggo ${GR.busy ? 'disabled' : ''}>Email me a reset link</button>
      <p class="grnote small">Signed up with Google? You don't need a password. Use Continue with Google instead.</p></fieldset>`;
  }
  async function forgotGo() {
    const email = (GR.acEmail || '').trim(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Check the email address.');
    const sb = await client(), { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: here() + '?reset=1' });
    if (error) throw new Error(/rate|seconds/i.test(error.message) ? 'Please wait a minute before asking for another link.' : error.message);
    LS.set('gc.gr.ret', X().view === 'groups' && GR.acBack === 'home' ? 'home' : 'settings'); GR.fgSent = true;
  }
  function vNewpw() {
    return `<h2 class="grh">New <span>password</span></h2>
    <fieldset class="sbox gr1"><legend>Pick a new password</legend>
      <p class="grnote">You're signed in${acctEmail() ? ' as <b>' + E(acctEmail()) + '</b>' : ''}. Set a new password to finish.</p>
      <label class="grlab" for="nppw">New password <span style="font-weight:500">(6 or more characters)</span></label><input id="nppw" class="grin" type="password" autocomplete="new-password">
      ${errP()}<button class="gry wide" data-npgo ${GR.busy ? 'disabled' : ''}>Save new password</button></fieldset>`;
  }
  async function newpwGo() {
    const pw = GR.npPw || ''; GR.npPw = ''; if (pw.length < 6) throw new Error('Use a password with 6 or more characters.');
    const sb = await client(), { error } = await sb.auth.updateUser({ password: pw }); if (error) throw new Error(/different/i.test(error.message) ? 'Pick a password you haven\'t used before.' : error.message);
    toast('Password saved. You\'re signed in.'); const b = GR.npBack || 'settings'; GR.npBack = null; X().view = b === 'groups' ? 'groups' : b; if (b === 'groups') GR.screen = 'list'; rr(); scrollTo(0, 0);
  }
  async function emailGo() {
    const email = (GR.acEmail || '').trim(), pw = GR.acPw || '';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Check the email address.');
    if (pw.length < 6) throw new Error('Use a password with 6 or more characters.');
    const sb = await client(); await session(false);
    if ((GR.acMode || 'create') === 'create') {
      if (GR.user && GR.user.is_anonymous) { const { data, error } = await sb.auth.updateUser({ email, password: pw }); if (error) throw error; GR.user = data.user }
      else { const { data, error } = await sb.auth.signUp({ email, password: pw }); if (error) throw error; if (!data.session) throw new Error('Check your email to finish signing up.'); GR.user = data.user }
    } else {
      const { data, error } = await sb.auth.signInWithPassword({ email, password: pw }); if (error) throw new Error(/invalid/i.test(error.message) ? 'That email and password don\'t match.' : error.message); GR.user = data.user;
    }
    if (!GR.real()) throw new Error('Check your email to finish signing up.');
    GR.acPw = ''; await afterSignIn(); toast('Signed in'); const b = GR.acBack || 'settings'; GR.acBack = null;
    if (b === 'settings' || b === 'home') { X().view = b; rr(); scrollTo(0, 0) } else go(b);
  }

  // ---------- sign in first (Brian 2026-12-19, option A) + photo / Sign in button in the header ----------
  // is this phone signed in to a real (Google or email) account? read the saved session so there is no flash
  const realCached = () => { if (GR.user) return GR.real(); try { const k = Object.keys(localStorage).find(x => x.indexOf('gc.sb.auth') === 0 && !/code-verifier/.test(x)); const d = k && JSON.parse(localStorage.getItem(k)); const u = d && (d.user || (d.currentSession && d.currentSession.user)); return !!(u && !u.is_anonymous) } catch (e) { return false } };
  function welOff() { const w = document.getElementById('grwel'); if (w) w.remove(); document.documentElement.classList.remove('grwelon') }
  GR.welcome = function (again) {
    if (!ON || document.getElementById('grwel')) return;
    const d = document.createElement('div'); d.id = 'grwel'; d.className = 'grw'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-label', 'Sign in to Gut Check');
    d.innerHTML = `<img src="icon-192.png" alt="" class="grwic"><h1 class="grwh">Gut <span>Check</span></h1>
      <p class="grwp">Set your own line before you see Vegas. Sign in so your picks and groups are saved on every device.</p>
      <div class="grwb"><button class="grgoo wide" data-wgoogle><span class="g">G</span>Continue with Google</button><button class="gro wide" data-wemail>Use email and a password</button></div>
      <button class="grwskip" data-wskip>${again ? 'Not now' : 'Just looking? Try it without signing in'}</button><p class="grwsm">Without signing in, picks stay on this phone only.</p>`;
    document.body.appendChild(d); document.documentElement.classList.add('grwelon');
    d.querySelector('[data-wgoogle]').onclick = () => google(false, X().view === 'groups' ? 'groups' : 'home');
    d.querySelector('[data-wemail]').onclick = () => { const v = X().view; welOff(); go('signin', { acMode: 'create', acBack: v === 'settings' ? 'settings' : 'home' }) };
    d.querySelector('[data-wskip]').onclick = () => { LS.set('gc.gr.skip', Date.now()); welOff(); GR.hdr() };
  };
  const photo = () => { const m = (GR.user && GR.user.user_metadata) || {}; return m.avatar_url || m.picture || '' };
  GR.hdr = function () {
    if (!ON) return; const hr = document.querySelector('header .hr'); if (!hr) return;
    let b = document.getElementById('gracb'); if (!b) { b = document.createElement('button'); b.id = 'gracb'; b.onclick = acTap }
    const real = GR.user ? GR.real() : realCached();
    if (real) {
      const nm = (GR.profile && GR.profile.name) || acctEmail().split('@')[0] || '?', ph = photo();
      b.className = 'gracb av'; b.setAttribute('aria-label', 'Your account: ' + nm);
      b.innerHTML = ph ? `<img src="${E(ph)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()"><i>${E(nm[0].toUpperCase())}</i>` : `<i>${E(nm[0].toUpperCase())}</i>`;
    } else { b.className = 'gracb out'; b.setAttribute('aria-label', 'Sign in'); b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg><span>Sign in</span>' }
    hr.appendChild(b);
  };
  function acTap(ev) {
    ev.stopPropagation(); let m = document.getElementById('gracm'); if (m) { m.remove(); return }
    if (!(GR.user ? GR.real() : realCached())) { GR.welcome(true); return }
    const nm = (GR.profile && GR.profile.name) || acctEmail().split('@')[0] || 'You', ph = photo();
    m = document.createElement('div'); m.id = 'gracm'; m.className = 'grw';
    m.innerHTML = `<div class="gracc"><span class="grav">${ph ? `<img src="${E(ph)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}${E(nm[0].toUpperCase())}</span><span><b>${E(nm)}</b><small>Signed in with ${viaGoogle() ? 'Google' : 'email'}</small></span></div>
      <p class="grok">✓ Picks saved to your account</p><button class="grb wide" data-acset>Account settings</button>`;
    document.body.appendChild(m);
    m.onclick = e => e.stopPropagation();
    m.querySelector('[data-acset]').onclick = () => { m.remove(); X().view = 'settings'; rr(); scrollTo(0, 0) };
    setTimeout(() => document.addEventListener('click', function off() { const x = document.getElementById('gracm'); if (x) x.remove(); document.removeEventListener('click', off) }), 0);
  }

  // ---------- screens ----------
  const back = (t, to) => `<button class="grback" data-grback="${to}">‹ ${t}</button>`;
  const errP = () => GR.err ? `<p class="grerr" role="alert">${E(GR.err)}</p>` : '';
  function vList() {
    const me = GR.profile ? `<p class="grnote">Playing as <b>${E(GR.profile.name)}</b> · <button class="grlink" data-grname>Change name</button></p>` : '';
    const list = GR.groups.map(g => `<button class="grrow" data-grid="${E(g.id)}"><span><b>${E(g.name)}</b><small>${g.kind === 'playoffs' ? '🏆 Playoffs only · ' : ''}${g.members} member${g.members === 1 ? '' : 's'} · ${needTxt(g.need)}</small></span><span class="grrk">${g.my_rank ? '#' + g.my_rank : '—'}</span></button>`).join('');
    return `${back('Home', 'home')}
    ${GR.groups.length ? `<fieldset class="sbox gr1"><legend>Your groups</legend>${list}</fieldset>` : ''}
    <fieldset class="sbox gr1"><legend>Have a code?</legend>
      <div class="grjoin"><input id="grcode" class="grin" placeholder="ABC-123" maxlength="14" autocomplete="off" autocapitalize="characters" value="${E(GR.code)}"><button class="gry" data-grjoincode>Join</button></div>${errP()}</fieldset>
    <fieldset class="sbox gr1"><legend>Start your own</legend><button class="gry wide" data-grgo="create">＋ Create a group</button>
      <p class="grnote">Free to play. No money, just bragging rights.</p></fieldset>${me}
    ${GR.user ? '<p class="grnote small">Your account lives on this phone for now. Signing in with Google, coming soon, will keep it on every device.</p>' : ''}`;
  }
  function vName() {
    return `${back('Back', GR.after && GR.after.back || 'list')}<h2 class="grh">${GR.after && GR.after.title ? E(GR.after.title) : 'Your name on the board'}</h2>
    <fieldset class="sbox gr1"><legend>Your name on the board</legend>
      <label class="grlab" for="grnm">Pick a display name</label><input id="grnm" class="grin" maxlength="20" placeholder="LionsLarry" value="${E(GR.nameDraft != null ? GR.nameDraft : GR.profile ? GR.profile.name : '')}" autocomplete="nickname">
      <p class="grnote">Shown on group leaderboards. No real names needed.</p>${errP()}
      <button class="gry wide" data-grsavename ${GR.busy ? 'disabled' : ''}>${GR.after && GR.after.btn ? E(GR.after.btn) : 'Save'}</button></fieldset>`;
  }
  function vJoin() {
    const p = GR.preview;
    if (!p) return `${back('Home', 'home')}<p class="grnote">${GR.err ? E(GR.err) : 'Looking up the group…'}</p>`;
    if (p.none) return `${back('Home', 'home')}<fieldset class="sbox gr1"><legend>Hmm</legend><p class="grnote">No group has the code <b>${E(GR.code)}</b>. Check it with whoever sent it.</p><button class="grb wide" data-grgo="list">Enter a different code</button></fieldset>`;
    const hosts = (p.hosts || []).length ? `Hosted by ${E(p.hosts.slice(0, 3).join(' & '))} · ` : '';
    return `${back('Home', 'home')}<fieldset class="sbox gr1"><legend>You're invited</legend>
      <div class="card2 wide grinv"><span class="k">Pick group</span><span class="big">${E(p.name)}</span><span class="s">${p.kind === 'playoffs' ? '🏆 Playoff contest · ' : ''}${hosts}${p.members} member${p.members === 1 ? '' : 's'}</span></div>
      <ol class="grsteps"><li>Set your own line for each game, before you see Vegas</li><li>Pick a side against the real line</li><li>${E(needTxt(p.need))}. ${p.kind === 'playoffs' ? 'Wins are worth 1, 2, 3, then 5 points in the Super Bowl' : 'Climb the group leaderboard every week'}</li></ol>
      ${errP()}${p.open ? `<button class="gry wide" data-grjoin ${GR.busy ? 'disabled' : ''}>Join ${E(p.name)}</button>` : '<p class="grnote">This group isn\'t taking new members right now.</p>'}</fieldset>
      <p class="grnote">Free to play. No money, just bragging rights.</p>`;
  }
  function vCreate() {
    const n = GR.need || 5, mode = GR.needMode || 'all', kind = GR.kind || (cw() >= 19 ? 'playoffs' : 'season');
    return `${back('Back', 'list')}<h2 class="grh">Create a <span>group</span></h2>
    <fieldset class="sbox gr1"><legend>Name it</legend><input id="grgn" class="grin" maxlength="40" placeholder="The Podcast Crew" value="${E(GR.gname || '')}"></fieldset>
    <fieldset class="sbox gr1"><legend>Invite code</legend><input id="grgc" class="grin grcin" maxlength="12" placeholder="Blank = automatic" value="${E(GR.gcode || '')}" autocomplete="off" autocapitalize="characters" spellcheck="false">
      <p class="grnote">Optional. Make one that's easy to say on air, like LIONS313. 4 to 12 letters or numbers.</p></fieldset>
    <fieldset class="sbox gr1"><legend>Which games?</legend>
      ${cw() <= 18 ? `<button class="gropt${kind === 'season' ? ' on' : ''}" data-grkind="season"><b>Regular season</b><small>Week ${cw()} through Week 18. Gets its own Playoffs board too.</small></button>` : ''}
      <button class="gropt${kind === 'playoffs' ? ' on' : ''}" data-grkind="playoffs"><b>🏆 Playoffs only</b><small>Wild Card to the Super Bowl. Wins are worth 1, 2, 3, then 5 points. Comes with Survivor too.</small></button></fieldset>
    <fieldset class="sbox gr1"><legend>Which picks count?</legend>
      <button class="gropt${mode === 'all' ? ' on' : ''}" data-grmode="all"><b>Every game</b><small>Everyone picks every game. Most wins leads.</small></button>
      <button class="gropt${mode === 'best' ? ' on' : ''}" data-grmode="best"><b>Best ${n} a week</b><small>Only the top ${n} picks on everyone’s list count each week.</small></button>
      ${mode === 'best' ? `<div class="grstep"><button class="grb" data-grn="-1" aria-label="Fewer">−</button><span><b>${n}</b> picks a week</span><button class="grb" data-grn="1" aria-label="More">＋</button></div>` : ''}
      <p class="grnote">A push counts as half a win. You can change this later.</p></fieldset>
    ${svOn() && !svBegan() ? svChoice(GR.svNew || 2, 'data-grsvn') : ''}
    ${errP()}<button class="gry wide" data-grcreate ${GR.busy ? 'disabled' : ''}>Create group</button>`;
  }
  function vCreated() {
    const g = GR.groups.find(x => x.id === GR.cur) || {}, url = inviteUrl(g.code || '');
    return `<h2 class="grh">${E(g.name || 'Your group')} <span>is ready</span></h2>
    <fieldset class="sbox gr1"><legend>Your invite code</legend>
      <div class="card2 wide grcode"><span class="code"${(g.code || '').length > 7 ? ' style="font-size:clamp(30px,10vw,48px)"' : ''}>${E(g.code || '')}</span><span class="s">${E(url.replace(/^https?:\/\//, ''))}</span></div>
      <button class="gry wide" data-grshare="${E(g.code || '')}">⤴ Share invite link</button>
      <div class="gr2"><button class="grb" data-grcopy="${E(g.code || '')}">Copy code</button><button class="grb" data-grqr="${E(g.code || '')}">Show QR code</button></div>
      <p class="grnote">Anyone with the code can join. You're the host. Add more hosts in group settings.</p></fieldset>
    <button class="grb wide" data-grid="${E(g.id || '')}">Go to the leaderboard ›</button>`;
  }
  function vGroup() {
    const g = GR.groups.find(x => x.id === GR.cur); if (!g) return `${back('Groups', 'list')}<p class="grnote">Loading…</p>`;
    const poG = g.kind === 'playoffs', wkTab = !poG || cw() >= 19;
    let tab = GR.tab; if ((poG && tab === 'season') || (!wkTab && tab === 'week')) tab = 'playoffs';
    const key = tab === 'week' ? 'w' + cw() : tab === 'hosts' ? g.phase || 'season' : tab, po = key === 'playoffs' || (tab === 'week' && cw() >= 19);
    const b = GR.boards[g.id + ':' + key], ov = GR.overall;
    const me = b && b.find(r => r.is_me), host = b && me && me.is_host;
    let rows = b ? (tab === 'hosts' ? b.filter(r => r.is_host) : b) : null;
    const showRow = r => `<div class="grlb${r.is_me ? ' me' : ''}"><span class="glrk">${r.rank}</span><span class="glnm">${r.is_me ? 'You · ' : ''}${E(r.name)}${r.is_host ? '<i class="host">HOST</i>' : ''}${r.open ? `<small>${r.open} pick${r.open === 1 ? '' : 's'} still in play</small>` : ''}</span><span class="glrc">${rec(r)}</span><span class="glpc${po ? ' y' : ''}">${po ? pts(r) : r.w + r.l ? (100 * r.w / (r.w + r.l)).toFixed(0) + '%' : '—'}</span></div>`;
    let body = '';
    if (!rows) body = '<p class="grnote">Loading…</p>';
    else { if (rows.length > 25 && tab !== 'hosts') { const top = rows.slice(0, 20), mi = rows.findIndex(r => r.is_me); rows = mi >= 20 ? [...top, null, ...rows.slice(Math.max(20, mi - 1), mi + 2)] : top } body = rows.map(r => r ? showRow(r) : '<div class="grgap">⋯</div>').join('') || '<p class="grnote">No hosts yet.</p>'; }
    const ovTxt = ov ? (ov.rank ? `#${ov.rank} of ${ov.ranked} overall` : `${ov.need} more graded pick${ov.need === 1 ? '' : 's'} for an overall rank`) : '';
    return `${back('Groups', 'list')}<div class="grtop"><h2 class="grh">${E(g.name)}</h2><button class="shpill" data-grshare="${E(g.code)}" aria-label="Share invite">⤴ Invite</button></div>
    <p class="grnote">${poG ? '🏆 Playoffs only · ' : ''}${g.members} member${g.members === 1 ? '' : 's'} · code <b>${E(g.code)}</b> · ${needTxt(g.need)}</p>
    ${!GR.real() && Date.now() - (LS.get('gc.gr.nudge') || 0) > 7 * 864e5 ? '<div class="grnudge"><span aria-hidden="true">🔒</span><span><b>Keep your spot</b><small>Sign in so your picks and this group follow you to any device.</small></span><button class="gry" data-grsignin>Sign in</button><button class="grx" data-grnudgex aria-label="Hide for a week">✕</button></div>' : ''}
    ${svCard(g)}
    <div class="grme"><div><span class="k">Your rank</span><b>${g.my_rank ? '#' + g.my_rank : '—'}</b><small>${g.phase === 'playoffs' ? 'playoffs' : 'in this group'}</small></div><div><span class="k">Overall</span><b>${ov && ov.rank ? '#' + ov.rank : '—'}</b><small>${E(ovTxt || 'all Gut Check players')}</small></div><div><span class="k">${g.phase === 'playoffs' ? 'Points' : 'Record'}</span><b>${g.phase === 'playoffs' ? pts(g) : rec(g)}</b><small>${g.phase === 'playoffs' ? rec(g) + ' in the playoffs' : g.need ? 'best ' + g.need + ' a week' : 'since you joined'}</small></div></div>
    ${g.need ? `<p class="grnote">The top ${g.need} picks on your list each week count here. Put them in order on the Picks tab.</p>` : ''}
    <div class="grseg" role="tablist">${poG ? '' : `<button data-grtab="season" aria-selected="${tab === 'season'}">Season</button>`}<button data-grtab="playoffs" aria-selected="${tab === 'playoffs'}">Playoffs</button>${wkTab ? `<button data-grtab="week" aria-selected="${tab === 'week'}">${E(wkName(cw()))}</button>` : ''}<button data-grtab="hosts" aria-selected="${tab === 'hosts'}">Hosts</button></div>
    ${po ? `<div class="grrnd" aria-label="Points per win">${[19, 20, 21, 22].map(w => `<span class="${cw() === w ? 'on' : ''}">${RND[w][0]}<b>${RND[w][1]}</b></span>`).join('')}</div>` : ''}
    <fieldset class="sbox gr1"><legend>${key === 'playoffs' ? 'Playoff leaderboard' : tab === 'week' ? E(wkName(cw())) : key === 'season' && cw() >= 19 ? 'Final season standings' : 'Leaderboard'}</legend><div class="grlb hd"><span class="glrk"></span><span class="glnm">Player</span><span class="glrc">Record</span><span class="glpc">${po ? 'Pts' : 'Win'}</span></div>${body}</fieldset>
    <p class="grnote">${po ? `${cw() < 19 ? 'Starts with the Wild Card round after Week 18, and everyone starts 0–0. ' : ''}Ranked by points: a win is worth 1, 2, 3, then 5 in the Super Bowl, and a push is half.` : `Ranked by wins against the Vegas line (a push is half).${!poG && cw() <= 18 ? ' Counts through Week 18. The playoffs get their own board.' : ''}`} Everyone's picks stay hidden until kickoff.</p>${errP()}
    ${g.is_owner ? '<button class="grb wide" data-grgo="admin">Group settings</button>' : '<button class="grb wide" data-grleave>Leave group</button>'}`;
  }
  function vAdmin() {
    const g = GR.groups.find(x => x.id === GR.cur); if (!g) return vList();
    const b = GR.boards[g.id + ':' + mk(g.id)] || [], mode = g.need ? 'best' : 'all', n = g.need || 5, lock = !!g.need_lock;
    const mem = b.map(r => `<div class="grmem"><span>${E(r.name)}${r.is_me ? ' (you)' : ''}</span><button class="grchip${r.is_host ? ' on' : ''}" data-grhost="${E(r.user_id)}" aria-pressed="${r.is_host}">${r.is_host ? '🎙 Host' : 'Make host'}</button>${r.is_me ? '' : `<button class="grchip x" data-grkick="${E(r.user_id)}" aria-label="Remove ${E(r.name)}">${GR.kick === r.user_id ? 'Tap to remove' : '✕'}</button>`}</div>`).join('');
    return `${back(g.name, 'group')}<h2 class="grh">Group <span>settings</span></h2>
    <fieldset class="sbox gr1"><legend>Name</legend><div class="grjoin"><input id="grrn" class="grin" maxlength="40" value="${E(g.name)}"><button class="gry" data-grrename>Save</button></div></fieldset>
    <fieldset class="sbox gr1"><legend>Which picks count?</legend>
      <button class="gropt${mode === 'all' ? ' on' : ''}" data-grset="0" aria-pressed="${mode === 'all'}" ${lock ? 'disabled' : ''}><b>Every game</b></button>
      <button class="gropt${mode === 'best' ? ' on' : ''}" data-grset="${n}" aria-pressed="${mode === 'best'}" ${lock ? 'disabled' : ''}><b>Best ${n} a week</b></button>
      ${mode === 'best' && !lock ? `<div class="grstep"><button class="grb" data-grset="${Math.max(1, n - 1)}" aria-label="Fewer">−</button><span><b>${n}</b> picks a week</span><button class="grb" data-grset="${Math.min(16, n + 1)}" aria-label="More">＋</button></div>` : ''}
      ${g.need_lock === undefined ? '' : `<p class="grnote">${lock ? '🔒 Locked because this group’s games have started. Changing it now would move results people already have.' : 'You can change this until the group’s first game kicks off.'}</p>`}</fieldset>
    ${g.sv_max && svOn() ? svChoice(g.sv_max, 'data-grsvm', svBegan()) : ''}
    <fieldset class="sbox gr1"><legend>Joining</legend><button class="gropt${g.open ? ' on' : ''}" data-gropen="${g.open ? 0 : 1}"><b>${g.open ? 'Open: anyone with the code can join' : 'Closed: no new members'}</b><small>Tap to ${g.open ? 'close' : 'open'} it</small></button></fieldset>
    <fieldset class="sbox gr1"><legend>Members and hosts</legend><p class="grnote">Hosts get the HOST tag on the leaderboard.</p>${mem}</fieldset>${errP()}
    <button class="grb wide danger" data-grdel>${GR.delArm ? 'Tap again to delete this group for everyone' : 'Delete group'}</button>`;
  }
  // ---------- Survivor (Brian 2027-01-02): one winner a round, never the same team twice. The owner picks single or double elimination.
  // Each group is its own contest, so picks are kept per group: GR.sv = { groupId: { week: team } }. Rules and scoring live in survivor_pick / group_survivor (setup.sql).
  const SVN = { 19: 6, 20: 4, 21: 2, 22: 1 }, SVR = { 19: 'Wild Card round', 20: 'Divisional round', 21: 'Conference championships', 22: 'Super Bowl' };
  const svOn = () => !GR.svOff && cw() >= 17;
  const tcs = t => { const c = L.TEAMC[t] || ['#444', '#888', '#fff']; return `--a:${c[0]};--b:${c[1]};--c:${c[2]}` };
  const won = (g, t) => (t === g.h ? g.m : -g.m) > 0;
  const shut = g => g.m != null || L.started(g);
  // the round in play: the last one with matchups, or the next one once that is all final (wait = no matchups yet)
  function svRound() {
    let w = 0; for (const k of [19, 20, 21, 22]) if (L.weekGames(k).length) w = k;
    if (!w) return { w: 19, wait: true, gs: [] };
    const gs = L.weekGames(w).slice().sort((a, b) => ((a.d || '') + (a.t || '')).localeCompare((b.d || '') + (b.t || '')));
    if (w < 22 && gs.length >= SVN[w] && gs.every(g => g.m != null)) return { w: w + 1, wait: true, gs: [] };
    return { w, wait: false, gs, over: gs.length >= SVN[w] && gs.every(shut), final: w === 22 && gs[0].m != null };
  }
  const svMax = id => (GR.groups.find(x => x.id === id) || {}).sv_max || 2;
  const svOf = id => (GR.sv || {})[id] || {};
  // my own entry in one group from my saved picks and the scores in the app (same rules as the server)
  function svMine(id) {
    const mine = svOf(id), out = { picks: {}, losses: 0, out: null };
    for (const w of [19, 20, 21, 22]) {
      const gs = L.weekGames(w), t = mine[w], g = t && gs.find(x => x.h === t || x.a === t); let res = null;
      if (out.out) break;
      if (t) res = g && g.m != null ? (won(g, t) ? 1 : 0) : null; else if (gs.length >= SVN[w] && gs.every(shut)) res = 0;
      if (t || res != null) out.picks[w] = { team: t || null, res };
      if (res === 0 && ++out.losses >= svMax(id)) out.out = w;
    }
    return out;
  }
  async function loadSv() {
    if (!svOn() || !GR.user) return;
    const sb = await client(), { data, error } = await sb.from('survivor_picks').select('group_id,week,team').eq('user_id', GR.user.id).eq('season', L.D.season);
    if (error) { if (/survivor_picks|group_id|PGRST205|42P01|42703/.test((error.code || '') + (error.message || ''))) GR.svOff = true; return }   // setup.sql not re-run yet: Survivor stays hidden
    const sv = {}; (data || []).forEach(r => (sv[r.group_id] = sv[r.group_id] || {})[r.week] = r.team); GR.sv = sv;
  }
  const loadSvBoard = async id => { await loadSv(); if (svOn()) GR.boards[id + ':sv'] = await rpc('group_survivor', { p_group: id }).catch(e => { if (e && e.code === 'PGRST202') GR.svOff = true; else throw e; return null }) };
  function openSv(id) {
    go('surv', { cur: id });
    loadSvBoard(id).catch(e => { GR.err = msg(e) }).then(() => { if (X().view === 'groups') rr() });
  }
  const names = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
  // could picking this team in the conference round leave you with nobody in the Super Bowl? It can if the other
  // conference's winner might also be a team you've used. Returns the teams that would do it.
  function svTrap(t, gs, mine) {
    const g = gs.find(x => x.h === t || x.a === t), o = gs.find(x => x !== g), used = Object.entries(mine).filter(e => +e[0] < 21).map(e => e[1]);
    return o ? [o.h, o.a].filter(x => used.includes(x) && (o.m == null || won(o, x))) : [];
  }
  const svChip = (p, open) => !p || (!p.team && p.res == null) ? `<span class="svc em">${p && p.in ? '<i aria-label="Picked, hidden until kickoff">🔒</i>' : open ? '?' : '–'}</span>` : !p.team ? '<span class="svc no">No pick</span>' : `<span class="svc${p.res === 0 ? ' no' : ''}" style="${tcs(p.team)}">${E(p.team)}${p.res === 1 ? ' ✓' : p.res === 0 ? ' ✕' : ''}</span>`;
  const lossTxt = (r, one) => r.out_week ? '<span class="svo">Out</span>' : one ? '<span class="svp">Alive</span>' : r.losses ? '<span class="svl">1 loss</span>' : '<span class="svp">No losses</span>';
  function svCard(g) {
    if (!svOn() || !GR.sv) return '';
    const mine = svOf(g.id), b = GR.boards[g.id + ':sv'], R = svRound(), me = svMine(g.id), late = b && !b.some(r => r.is_me), win = b && b.length && b[0].done ? b.filter(r => r.rank === 1) : null, t = mine[R.w]; let sub, hot = false;
    if (b && !b.length) return '';   // a group started after entry closed has no Survivor
    if (win) sub = `${names(win.map(r => r.is_me ? 'You' : E(r.name)))} won it`;
    else if (late) sub = 'Entry has closed. See who\'s still alive';
    else if (me.out) sub = "You're out. See who's still alive";
    else if (R.wait) sub = R.w === 19 ? 'Starts Wild Card weekend' : `${SVR[R.w]}: matchups coming soon`;
    else if (t) sub = `${RND[R.w][0]} pick: ${E(nick(t))}`;
    else if (R.over) sub = 'No pick this round';
    else if (R.w === 22 && R.gs[0] && usedBoth(R, mine)) sub = "You've used both Super Bowl teams";
    else { sub = `${RND[R.w][0]}: make your pick`; hot = true }
    return `<button class="svcard${hot ? ' hot' : ''}" data-grsv="${E(g.id)}"><span><b>Survivor</b><small>${sub}</small></span>${b && !R.wait || b && R.w > 19 ? `<em>${b.filter(r => !r.out_week).length} of ${b.length}<small>alive</small></em>` : ''}<i aria-hidden="true">›</i></button>`;
  }
  const usedBoth = (R, mine) => { const u = Object.entries(mine).filter(e => +e[0] < 22).map(e => e[1]), g = R.gs[0]; return !!g && u.includes(g.h) && u.includes(g.a) };
  // single or double elimination, in Create group and Group settings, until the first playoff kickoff
  const svBegan = () => [19, 20, 21, 22].some(w => L.weekGames(w).some(shut));
  function svChoice(now, attr, lock) {
    const o = (n, t, d) => `<button class="gropt${now === n ? ' on' : ''}" ${attr}="${n}" aria-pressed="${now === n}" ${lock ? 'disabled' : ''}><b>${t}</b><small>${d}</small></button>`;
    return `<fieldset class="sbox gr1"><legend>Playoff Survivor</legend>${o(2, 'Double elimination', 'Your second loss knocks you out. People can still join after the Wild Card round, starting with one loss.')}${o(1, 'Single elimination', "One loss and you're out. Nobody can join once the Wild Card round is over.")}<p class="grnote">${lock ? 'Locked because the playoffs have started.' : 'You can change this until the first playoff game kicks off.'}</p></fieldset>`;
  }
  function vSurv() {
    const g = GR.groups.find(x => x.id === GR.cur); if (!g) return vList();
    if (!GR.sv) { if (!GR.svTry && !GR.svOff) { GR.svTry = true; setTimeout(() => openSv(g.id)) } return `${back(E(g.name), 'group')}<h2 class="grh">Survivor</h2>${errP() || `<p class="grnote">${GR.svOff ? 'Survivor is coming soon.' : 'Loading…'}</p>`}` }   // opened straight from a reload
    const b = GR.boards[g.id + ':sv'], R = svRound(), me = svMine(g.id), mine = svOf(g.id), late = b && !b.some(r => r.is_me), t = mine[R.w], pg = t && R.gs.find(x => x.h === t || x.a === t), locked = !!(pg && shut(pg)), both = R.w === 22 && usedBoth(R, mine);
    const win = b && b.length && b[0].done ? b.filter(r => r.rank === 1) : null;
    const usedIn = x => { const e = Object.entries(mine).find(e => e[1] === x && +e[0] !== R.w); return e ? RND[e[0]][0] : '' };
    const one = svMax(g.id) === 1, began = svBegan();
    const lossWarn = one ? "That's a loss, and you'd be out." : me.losses ? "You already have a loss, so you'd be out." : "That's a loss, but you'd still be alive.";
    const btn = (x, gm) => {
      const u = usedIn(x), on = t === x, off = u || shut(gm) || locked || GR.busy, trap = R.w === 21 && !u && !on && !off && svTrap(x, R.gs, mine).length;
      const sub = on ? '✓ Your pick' : u ? 'Used: ' + u : gm.m != null ? (won(gm, x) ? 'Won' : 'Lost') : trap ? '⚠ Super Bowl risk' : '';
      return `<button class="svt${on ? ' on' : ''}${u ? ' used' : !on && (shut(gm) || locked) ? ' dim' : ''}" style="${tcs(x)}" data-svg="${E(gm.id)}" data-svt="${E(x)}" aria-pressed="${on}" ${off ? 'disabled' : ''}><b>${E(nick(x))}</b>${sub ? `<small>${sub}</small>` : ''}</button>`;
    };
    const when = gm => gm.m != null ? 'Final' : L.started(gm) ? 'Started' : E(L.kick(gm));
    const strip = `<div class="svs">${[19, 20, 21, 22].map(w => `<div class="${w === R.w && !me.out ? 'on' : ''}">${RND[w][0]}${svChip(me.picks[w], w === R.w && !R.wait && !me.out)}</div>`).join('')}</div>`;
    let box = '';
    if (win) box = `<div class="svn"><b>🏆 ${names(win.map(r => r.is_me ? 'You' : E(r.name)))} won Survivor</b></div>`;
    else if (late) box = `<div class="svn"><b>Entry has closed</b>New players could join through the ${one ? 'Wild Card' : 'Divisional'} round. You can still follow along here, and your picks against the spread count.</div>`;
    else if (me.out) box = `<div class="svn"><b>You're out</b>${one ? 'One loss knocks you out in this group.' : 'That was your second loss.'} Your picks against the spread still count, and they're worth more every round.</div>`;
    else if (R.wait) box = `<div class="svn"><b>${R.w === 19 ? 'Starts Wild Card weekend' : 'You made it to the ' + SVR[R.w]}</b>${R.w === 19 ? 'Come back after Week 18, when the matchups are set, and pick your first team.' : 'You can pick once the matchups are posted here.'}</div>`;
    else {
      let note = '';
      if (both) note = `<div class="svn warn"><b>No team left</b>You've already used the ${E(nick(R.gs[0].a))} and the ${E(nick(R.gs[0].h))}, so the Super Bowl counts as a loss. ${one ? "That knocks you out." : me.losses ? "It's your second, so you're out." : "It's only your first, so you're still alive."}</div>`;
      else if (t) {
        let more = R.w < 21 ? `You can't use them again, even in the Super Bowl.` : ''; const tr = R.w === 21 ? svTrap(t, R.gs, mine) : [];
        if (R.w === 21) more = tr.length ? `<strong>Careful:</strong> if the ${E(nick(t))} and the ${E(nick(tr[0]))} both win, you'll have no team left for the Super Bowl, and that ${one || me.losses ? 'would knock you out' : 'counts as a loss'}.` : `You'll have a team for the Super Bowl no matter who wins.`;
        note = `<div class="svn${tr.length ? ' warn' : ''}"><b>${E(nick(t))}: ${locked ? 'locked in' : 'your pick'}</b>${more}${locked ? '' : ' You can change your pick until they kick off.'}</div>`;
      } else if (R.over) note = `<div class="svn warn"><b>No pick this round</b>Every game has started, so this round counts as a loss${one ? " and you're out" : ''}.</div>`;
      else if (R.w === 21 && R.gs.some(x => [x.h, x.a].some(y => !usedIn(y) && svTrap(y, R.gs, mine).length))) note = `<div class="svn warn"><b>Think ahead to the Super Bowl</b>A team marked ⚠ could leave you with nobody to pick there. ${lossWarn}</div>`;
      else if (R.w === 19) note = `<div class="svn"><b>Think ahead</b>Once you use a team, you can't pick them again.</div>`;
      const games = `<fieldset class="sbox gr1"><legend>${R.w === 22 ? 'Super Bowl' : 'Pick one winner'}</legend>${R.gs.map(gm => `<div class="svg"><span>${when(gm)}</span>${btn(gm.a, gm)}${btn(gm.h, gm)}</div>`).join('')}</fieldset>`;
      box = (t || both ? '' : note) + games + (t || both ? note : '');
    }
    const row = r => { const by = {}; (r.picks || []).forEach(p => by[p.w] = p); return `<div class="svr${r.is_me ? ' me' : ''}${r.out_week ? ' out' : ''}"><span class="svnm">${r.is_me ? 'You · ' : ''}${E(r.name)}${r.is_host ? '<i class="host">HOST</i>' : ''}</span>${win && r.rank === 1 ? '<span class="svw">🏆 Winner</span>' : lossTxt(r, one)}<span class="cs">${[19, 20, 21, 22].map(w => svChip(by[w])).join('')}</span></div>` };
    let rows = b || []; if (rows.length > 60) { const i = rows.findIndex(r => r.is_me); rows = [...rows.slice(0, 50), ...(i >= 50 ? [rows[i]] : [])] }
    const alive = (b || []).filter(r => !r.out_week).length, legend = !b ? 'Who\'s alive' : R.w === 19 && R.wait ? `${b.length} playing` : `${alive} of ${b.length} alive`;
    return `${back(E(g.name), 'group')}<h2 class="grh">Survivor</h2>${late ? '' : strip}${errP()}${box}
    <fieldset class="sbox gr1"><legend>${legend}</legend>${b ? rows.map(row).join('') : '<p class="grnote">Loading…</p>'}</fieldset>
    <fieldset class="sbox gr1"><legend>How it works</legend><ul class="svh"><li>Pick one team to win each round. Just the winner, no spread.</li><li>You can't use the same team twice.</li><li>${one ? "Single elimination: one loss and you're out." : 'Double elimination: your first loss is forgiven, and your second knocks you out.'}</li><li>No pick counts as a loss. So does a Super Bowl where you've used both teams.</li><li>${one ? 'Nobody new can join after the Wild Card round.' : 'Join after the Wild Card round and you start with one loss. Nobody new can join after the Divisional round.'}</li><li>Last one standing wins. If several people make it, or the last ones go out together, ${one ? '' : 'fewest losses wins, then '}most points in the playoff spread contest${one ? ' wins' : ''}.</li></ul><p class="grnote">Each group is its own contest, so you can pick different teams in each one. A pick locks when that game kicks off, and then the whole group can see it.</p>${g.is_owner && g.sv_max && !began ? '<button class="grb wide" data-grgo="admin">Change to ' + (one ? 'double' : 'single') + ' elimination</button>' : ''}</fieldset>`;
  }
  // Home: a reminder while this round's pick is still open
  function svNudge() {
    if (!svOn() || !GR.sv || !GR.groups.length) return '';
    const R = svRound(); if (R.wait || R.over) return '';
    const todo = GR.groups.filter(g => { const m = svOf(g.id); return !m[R.w] && !svMine(g.id).out && !(R.w === 22 && usedBoth(R, m)) }); if (!todo.length) return '';
    return `<button class="svcard hot" data-grsv="${E(todo[0].id)}"><span><b>Survivor</b><small>${RND[R.w][0]}: make your pick${GR.groups.length > 1 ? (todo.length > 1 ? ` in ${todo.length} groups` : ' in ' + E(todo[0].name)) : ''}</small></span><i aria-hidden="true">›</i></button>`;
  }
  const bindSv = () => $$('[data-grsv]').forEach(b => b.onclick = () => openSv(b.dataset.grsv));

  GR.view = function () {
    if (!ON) return '<p class="note">Pick groups are coming soon.</p>';
    const s = GR.screen;
    return `<div class="grw">${s === 'name' ? vName() : s === 'join' ? vJoin() : s === 'create' ? vCreate() : s === 'created' ? vCreated() : s === 'group' ? vGroup() : s === 'surv' ? vSurv() : s === 'admin' ? vAdmin() : s === 'signin' ? vSignin() : s === 'forgot' ? vForgot() : s === 'newpw' ? vNewpw() : vList()}</div>`;
  };

  // ---------- actions ----------
  async function needName(after) {
    await session(true);
    if (!GR.profile) { const sb = await client(); const { data } = await sb.from('profiles').select('name').eq('id', GR.user.id).maybeSingle(); GR.profile = data || null; LS.set('gc.gr.me', GR.profile) }
    if (GR.profile) return true; GR.after = after; go('name'); return false;
  }
  async function busy(fn) { if (GR.busy) return; GR.busy = true; GR.err = ''; rr(); try { await fn() } catch (e) { GR.err = msg(e) } GR.busy = false; rr() }
  async function doJoin(code) {
    if (!await needName({ title: 'Join ' + (GR.preview && GR.preview.name || 'the group'), btn: 'Join group', back: 'join', then: () => doJoin(code) })) return;
    const id = await rpc('join_group', { p_code: code }); await loadMe(); syncPicks(); openGroup(id);
  }
  async function doCreate() {
    const name = (GR.gname || '').trim(); if (name.length < 2) throw new Error('Give your group a name.');
    if (!await needName({ title: 'Create ' + name, btn: 'Create group', back: 'create', then: () => busy(doCreate) })) return;
    const kind = GR.kind || (cw() >= 19 ? 'playoffs' : 'season'), need = GR.needMode === 'best' ? (GR.need || 5) : null;
    const code = (GR.gcode || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
    if (code && (code.length < 4 || code.length > 12)) throw new Error('Codes need 4 to 12 letters or numbers.');
    if (code && !/[A-Z]/.test(code)) throw new Error('Put at least one letter in your code.');
    const g = code ? await rpc('create_group', { p_name: name, p_need: need, p_kind: kind, p_code: code }).catch(e => { if (/function|schema cache/i.test(msg(e))) throw new Error('Custom codes aren\'t switched on yet. Leave the code blank for now.'); throw e })
      : await rpc('create_group', { p_name: name, p_need: need, p_kind: kind }).catch(e => { if (kind === 'playoffs') throw new Error('Playoff groups open soon.'); return rpc('create_group', { p_name: name, p_need: need }) });
    if (GR.svNew === 1) { const { error } = await (await client()).from('groups').update({ sv_max: 1 }).eq('id', g.id); if (error) toast("Single elimination didn't save. Set it in Group settings.") }
    await loadMe(); syncPicks(); GR.gname = ''; GR.gcode = ''; GR.kind = null; GR.svNew = null; go('created', { cur: g.id });
  }
  async function loadBoard(id, key) {
    const wk = key[0] === 'w' ? +key.slice(1) : null;
    // older database (before the playoff update) has no p_phase: fall back so groups keep working
    const rows = await rpc('group_board', { p_group: id, p_week: wk, p_phase: wk ? ph(wk) : key }).catch(e => key === 'playoffs' ? [] : rpc('group_board', { p_group: id, p_week: wk })); GR.boards[id + ':' + key] = rows || [];
  }
  function openGroup(id) {
    const g = GR.groups.find(x => x.id === id) || {};
    go('group', { cur: id, tab: GR.cur === id ? GR.tab : mk(id), kick: null, delArm: false });
    (async () => { try { await Promise.all([g.kind === 'playoffs' ? null : loadBoard(id, 'season'), loadBoard(id, 'playoffs'), g.kind === 'playoffs' && cw() < 19 ? null : loadBoard(id, 'w' + cw()), loadSvBoard(id), loadMe()]) } catch (e) { GR.err = msg(e) } if (X().view === 'groups') rr() })();
  }
  async function updGroup(patch) {
    const sb = await client(), { error } = await sb.from('groups').update(patch).eq('id', GR.cur); if (error) throw error; await loadMe();
  }
  async function share(code) {
    const g = GR.groups.find(x => x.code === code) || {}, url = inviteUrl(code), text = `Join ${g.name || 'my group'} on Gut Check: set your own line before you see Vegas, then make your picks. Code ${code}`;
    try { if (navigator.share) { await navigator.share({ title: 'Gut Check', text, url }); return } } catch (e) { if (e && e.name === 'AbortError') return }
    copy(text + ' ' + url, 'Invite link copied');
  }
  function copy(t, done) { (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => toast(done || 'Copied')).catch(() => toast(t)) }
  async function qrSvg(text, cell) { if (!window.qrcode) await lib('qrcode.js'); const q = window.qrcode(0, 'M'); q.addData(text); q.make(); return q.createSvgTag({ cellSize: cell || 6, margin: 2, scalable: true }) }
  async function showQr(code) {
    const svg = await qrSvg(inviteUrl(code)), o = document.createElement('div'); o.className = 'grqr'; o.setAttribute('role', 'dialog');
    o.innerHTML = `<div><div class="q">${svg}</div><b>Scan to join</b><span>Code <em>${E(code)}</em></span><button class="gry wide">Done</button></div>`;
    o.onclick = e => { if (e.target === o || e.target.tagName === 'BUTTON') o.remove() }; document.body.appendChild(o);
  }

  GR.bind = function () {
    if (!ON) return;
    const ae = $('#acem'); if (ae) ae.oninput = () => GR.acEmail = ae.value; const ap = $('#acpw'); if (ap) { ap.oninput = () => GR.acPw = ap.value; ap.onkeydown = e => { if (e.key === 'Enter') { GR.acPw = ap.value; busy(emailGo) } } }
    const ag = $('[data-acgo]'); if (ag) ag.onclick = () => { GR.acEmail = ae.value; GR.acPw = ap.value; busy(emailGo) };
    const af = $('[data-acforgot]'); if (af) af.onclick = () => { GR.acEmail = ae.value; go('forgot', { fgSent: false }) };
    const fe = $('#fgem'); if (fe) { fe.oninput = () => GR.acEmail = fe.value; fe.onkeydown = e => { if (e.key === 'Enter') { GR.acEmail = fe.value; busy(forgotGo) } } }
    const fg = $('[data-fggo]'); if (fg) fg.onclick = () => { GR.acEmail = fe.value; busy(forgotGo) };
    const fa = $('[data-fgagain]'); if (fa) fa.onclick = () => { GR.fgSent = false; rr() };
    const npi = $('#nppw'), np = $('[data-npgo]'); if (np) np.onclick = () => { GR.npPw = npi.value; busy(newpwGo) }; if (npi) npi.onkeydown = e => { if (e.key === 'Enter') { GR.npPw = npi.value; busy(newpwGo) } };
    const am = $('[data-acmode]'); if (am) am.onclick = () => { GR.acMode = (GR.acMode || 'create') === 'create' ? 'login' : 'create'; GR.err = ''; rr() };
    const g2 = $('[data-acgoogle2]'); if (g2) g2.onclick = () => google(false);
    const gl = $('[data-acgooglelogin]'); if (gl) gl.onclick = () => { GR.offerLogin = false; google(true) };
    const nb = $('[data-grsignin]'); if (nb) nb.onclick = () => go('signin', { acMode: 'create', acBack: 'group' });
    const nx = $('[data-grnudgex]'); if (nx) nx.onclick = () => { LS.set('gc.gr.nudge', Date.now()); rr() };
    $$('[data-grback]').forEach(b => b.onclick = () => { const t = b.dataset.grback; if (t === 'home' || t === 'settings') { X().view = t; rr(); scrollTo(0, 0) } else if (t === 'group') openGroup(GR.cur); else if (t === 'join') go('join'); else go(t) });
    $$('[data-grgo]').forEach(b => b.onclick = () => go(b.dataset.grgo, { kick: null, delArm: false }));
    $$('[data-grid]').forEach(b => b.onclick = () => openGroup(b.dataset.grid)); bindSv();
    $$('[data-svt]').forEach(b => b.onclick = () => { const id = GR.cur; if (b.getAttribute('aria-pressed') === 'true') return; busy(async () => { await rpc('survivor_pick', { p_group: id, p_game: b.dataset.svg, p_team: b.dataset.svt }); await loadSvBoard(id); toast(nick(b.dataset.svt) + ' picked') }) });
    const nm = $('[data-grname]'); if (nm) nm.onclick = () => { GR.after = { back: 'list', btn: 'Save name' }; go('name') };
    const ni = $('#grnm'); if (ni) ni.oninput = () => GR.nameDraft = ni.value;
    const sn = $('[data-grsavename]'); if (sn) sn.onclick = () => { const name = ($('#grnm').value || '').trim().replace(/\s+/g, ' '); busy(async () => {
      if (name.length < 2) throw new Error('Use at least 2 letters.');
      await session(true); const sb = await client(), { error } = await sb.from('profiles').upsert({ id: GR.user.id, name }, { onConflict: 'id' }); if (error) throw error;
      GR.profile = { name }; GR.nameDraft = null; LS.set('gc.gr.me', GR.profile); const a = GR.after; GR.after = null; syncPicks();
      if (a && a.then) { GR.busy = false; await a.then() } else { await loadMe(); if (a && a.back === 'settings') { X().view = 'settings'; rr(); scrollTo(0, 0) } else go('list') }
    }) };
    const ci = $('#grcode'); if (ci) { ci.oninput = () => { const v = ci.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 14); if (v !== ci.value) ci.value = v; GR.code = v }; ci.onkeydown = e => { if (e.key === 'Enter') $('[data-grjoincode]').click() } }
    const jc = $('[data-grjoincode]'); if (jc) jc.onclick = () => { let c = (GR.code || '').replace(/[^A-Z0-9]/gi, '').toUpperCase(); if (c.length < 4) { GR.err = 'Type the whole code, like ABC-123.'; rr(); return } if (/^[A-Z]{3}\d{3}$/.test(c)) c = c.slice(0, 3) + '-' + c.slice(3); openInvite(c) };
    const jn = $('[data-grjoin]'); if (jn) jn.onclick = () => busy(() => doJoin(GR.code));
    const gn = $('#grgn'); if (gn) gn.oninput = () => GR.gname = gn.value;
    const gc = $('#grgc'); if (gc) gc.oninput = () => { const v = gc.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12); if (v !== gc.value) gc.value = v; GR.gcode = v };
    $$('[data-grmode]').forEach(b => b.onclick = () => { GR.needMode = b.dataset.grmode; rr() });
    $$('[data-grn]').forEach(b => b.onclick = () => { GR.need = Math.max(1, Math.min(16, (GR.need || 5) + +b.dataset.grn)); rr() });
    const cr = $('[data-grcreate]'); if (cr) cr.onclick = () => busy(doCreate);
    $$('[data-grshare]').forEach(b => b.onclick = () => share(b.dataset.grshare));
    $$('[data-grcopy]').forEach(b => b.onclick = () => copy(b.dataset.grcopy, 'Code copied'));
    $$('[data-grqr]').forEach(b => b.onclick = () => showQr(b.dataset.grqr));
    $$('[data-grtab]').forEach(b => b.onclick = () => { GR.tab = b.dataset.grtab; rr() });
    $$('[data-grkind]').forEach(b => b.onclick = () => { GR.gname = ($('#grgn') || {}).value || GR.gname; GR.kind = b.dataset.grkind; rr() });
    const lv = $('[data-grleave]'); if (lv) lv.onclick = () => { if (!GR.leaveArm) { GR.leaveArm = true; lv.textContent = 'Tap again to leave'; return } busy(async () => { const sb = await client(); const { error } = await sb.from('group_members').delete().eq('group_id', GR.cur).eq('user_id', GR.user.id); if (error) throw error; GR.leaveArm = false; await loadMe(); go('list') }) };
    const rn = $('[data-grrename]'); if (rn) rn.onclick = () => { const n = $('#grrn').value.trim(); busy(async () => { if (n.length < 2) throw new Error('Give your group a name.'); await updGroup({ name: n }); toast('Saved') }) };
    $$('[data-grset]').forEach(b => b.onclick = () => busy(async () => { const n = +b.dataset.grset; await updGroup({ need: n || null }); toast('Saved') }));
    $$('[data-grsvn]').forEach(b => b.onclick = () => { GR.gname = ($('#grgn') || {}).value || GR.gname; GR.svNew = +b.dataset.grsvn; rr() });
    $$('[data-grsvm]').forEach(b => b.onclick = () => { if (b.getAttribute('aria-pressed') !== 'true') busy(async () => { await updGroup({ sv_max: +b.dataset.grsvm }); await loadSvBoard(GR.cur); toast('Saved') }) });
    $$('[data-gropen]').forEach(b => b.onclick = () => busy(async () => { await updGroup({ open: b.dataset.gropen === '1' }) }));
    $$('[data-grhost]').forEach(b => b.onclick = () => busy(async () => { const sb = await client(), r = (GR.boards[GR.cur + ':' + mk(GR.cur)] || []).find(x => x.user_id === b.dataset.grhost); const { error } = await sb.from('group_members').update({ is_host: !(r && r.is_host) }).eq('group_id', GR.cur).eq('user_id', b.dataset.grhost); if (error) throw error; await loadBoard(GR.cur, mk(GR.cur)) }));
    $$('[data-grkick]').forEach(b => b.onclick = () => { const u = b.dataset.grkick; if (GR.kick !== u) { GR.kick = u; rr(); return } busy(async () => { const sb = await client(); const { error } = await sb.from('group_members').delete().eq('group_id', GR.cur).eq('user_id', u); if (error) throw error; GR.kick = null; await Promise.all([loadBoard(GR.cur, mk(GR.cur)), loadMe()]) }) });
    const dl = $('[data-grdel]'); if (dl) dl.onclick = () => { if (!GR.delArm) { GR.delArm = true; rr(); return } busy(async () => { const sb = await client(); const { error } = await sb.from('groups').delete().eq('id', GR.cur); if (error) throw error; GR.delArm = false; await loadMe(); go('list') }) };
  };

  function openInvite(code) {
    GR.code = code.toUpperCase(); GR.preview = null; go('join');
    rpc('group_preview', { p_code: GR.code }).then(d => { GR.preview = (d && d[0]) || { none: true }; if (X().view === 'groups') rr() }).catch(e => { GR.err = msg(e); if (X().view === 'groups') rr() });
  }


  // ---------- styles ----------
  const css = `
.gracct .set{display:flex;flex-direction:column;gap:10px}
.gracc{display:flex;align-items:center;gap:12px;background:#1a211d;border-radius:14px;padding:12px}.gracc b{display:block;font:800 20px "Archivo Narrow",sans-serif}.gracc small{color:var(--mute);font-size:13px;overflow-wrap:anywhere}
.grav{width:44px;height:44px;border-radius:50%;background:#ffd60a;color:#111;display:flex;align-items:center;justify-content:center;font:800 20px "Archivo Narrow",sans-serif;flex:none}
.grok{margin:0;font-size:15px}.grok::first-letter{color:#ffd60a}
.grgoo{display:flex;align-items:center;justify-content:center;gap:10px;min-height:52px;border-radius:14px;border:0;background:#fff;color:#1f1f1f;font:800 19px "Archivo Narrow",sans-serif}
.grgoo .g{width:26px;height:26px;border-radius:50%;border:2px solid #555;display:inline-flex;align-items:center;justify-content:center;font:700 14px Archivo,sans-serif;color:#444}
.gro{min-height:52px;border-radius:14px;border:2px solid #ffd60a;background:transparent;color:#ffd60a;font:800 19px "Archivo Narrow",sans-serif}
.grnudge{display:flex;align-items:center;gap:10px;background:#1f2a24;border:2px solid #ffd60a;border-radius:16px;padding:10px 8px 10px 12px}.grnudge>span:first-child{font-size:24px}
.grnudge b{display:block;font:800 18px "Archivo Narrow",sans-serif}.grnudge small{display:block;color:var(--mute);font-size:13px;line-height:1.3}.grnudge>span:nth-child(2){flex:1}
.grnudge .gry{min-height:44px;font-size:17px;padding:0 12px}.grx{background:none;border:0;color:var(--mute);min-width:36px;min-height:44px;font-size:16px}
.grw{display:flex;flex-direction:column;gap:12px;max-width:560px;margin:0 auto;padding-bottom:20px}
.grw .sbox.gr1{display:flex;flex-direction:column;gap:10px;margin:6px 0 0;padding:6px 12px 14px;border:2.5px solid #ffd60a;border-radius:20px;min-width:0}
.grw .sbox.gr1>legend{padding:0 10px;margin:0 auto;font:800 clamp(22px,6.5vw,26px)/1 "Archivo Narrow",sans-serif;color:#ffd60a;text-transform:uppercase;letter-spacing:.02em;text-align:center}
.grback{align-self:flex-start;background:none;border:0;color:var(--mute);font:600 16px Archivo,sans-serif;padding:8px 0;min-height:44px}
.grh{font:800 clamp(28px,8.5vw,34px)/1.05 "Archivo Narrow",sans-serif;margin:0}.grh span{color:#ffd60a}
.grnote{color:var(--mute);font-size:14px;line-height:1.45;margin:0}.grnote.small{font-size:12px}.grnote b{color:var(--ink)}
.grerr{color:#ff8f8f;font-weight:700;margin:0}
.grin{width:100%;min-height:52px;border-radius:14px;background:#151c18;border:2px solid #3a463f;color:var(--ink);font:600 19px Archivo,sans-serif;padding:0 14px}
.grin:focus{outline:none;border-color:#ffd60a}
#grcode,.grcin{letter-spacing:.12em;text-transform:uppercase}.grcin::placeholder{letter-spacing:0;text-transform:none}
.grlab{font:600 13px Archivo,sans-serif;color:var(--mute)}
.gry,.grb{min-height:52px;border-radius:14px;font:800 19px "Archivo Narrow",sans-serif;border:0;padding:0 16px;color:var(--ink)}
.gry{background:#ffd60a;color:#111}.gry:disabled{opacity:.5}
.grb{background:#2b322f}.grb.danger{background:transparent;border:1px solid #ff8f8f;color:#ff8f8f}
.wide{width:100%}
.grjoin{display:flex;gap:10px}.grjoin .gry{flex:none;width:96px}
.gr2{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.sbox>.grb{min-height:48px;font-size:17px}.sbox>.grb.wide{grid-column:1/-1}
.grplus{margin-left:auto;font:800 44px/1 Archivo,sans-serif;color:#ffd60a}
.grcard .col{min-width:0;flex:1}.grcard .grlead{margin-left:auto;flex:none;max-width:48%;text-align:right;font:600 13px/1.5 Archivo,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-shadow:0 1px 2px rgba(0,0,0,.6)}
.grcard .grlead em{display:block;font-style:normal;color:#ffd60a}
.grrow{display:flex;align-items:center;gap:10px;width:100%;text-align:left;background:#1a211d;border:0;border-radius:14px;padding:12px 14px;color:var(--ink);font:inherit;min-height:60px}
.grrow b{font:800 19px "Archivo Narrow",sans-serif;display:block}.grrow small{color:var(--mute);font-size:13px}
.grrk{margin-left:auto;font:800 26px "Archivo Narrow",sans-serif;color:#ffd60a}
.grlink{background:none;border:0;color:#ffd60a;font:inherit;text-decoration:underline;padding:0}
.grw .card2.grinv{min-height:0;text-align:center;align-items:center;flex-direction:column;gap:6px}.grinv .big{font-size:clamp(32px,10vw,42px);line-height:1.05}
.grsteps{margin:0;padding-left:22px;line-height:1.5}.grsteps li::marker{color:#ffd60a;font-weight:800}
.gropt{display:flex;flex-direction:column;gap:3px;text-align:left;width:100%;background:#1a211d;border:2px solid #3a463f;border-radius:14px;padding:12px 14px;color:var(--ink);font:inherit}
.gropt b{font:800 19px "Archivo Narrow",sans-serif}.gropt small{color:var(--mute);font-size:13px}
.gropt.on{border-color:#ffd60a;background:rgba(255,214,10,.1)}.gropt.on b::before{content:"✓ ";color:#ffd60a}
.grstep{display:flex;align-items:center;justify-content:center;gap:16px}.grstep .grb{width:56px;font-size:24px}.grstep span{font-size:17px}.grstep b{font:800 28px "Archivo Narrow",sans-serif;color:#ffd60a}
.grw .card2.grcode{min-height:0;align-items:center;flex-direction:column;gap:8px}.grcode .code{white-space:nowrap;font:800 clamp(48px,15vw,64px)/1 "Archivo Narrow",sans-serif;letter-spacing:.08em;color:#ffd60a;text-shadow:0 2px 0 rgba(0,0,0,.4)}
.grtop{display:flex;align-items:center;gap:10px}.grtop .shpill{flex:none}
.grme{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.grme>div{background:repeating-linear-gradient(90deg,#1c4f24 0 48px,#235c2b 48px 96px);border:3px solid #0f5222;border-radius:16px;padding:10px;display:flex;flex-direction:column;gap:2px;min-width:0}
.grme .k{font:800 11px Archivo,sans-serif;letter-spacing:.1em;text-transform:uppercase;color:#ffd60a}
.grme b{font:800 clamp(24px,7.5vw,30px)/1.05 "Archivo Narrow",sans-serif;text-shadow:0 2px 0 rgba(0,0,0,.4)}.grme small{font-size:12px;line-height:1.25;opacity:.95}
.grseg{display:flex;background:#1a211d;border-radius:12px;padding:4px}
.grseg button{flex:1;min-height:44px;border:0;background:none;border-radius:9px;padding:0 3px;font:800 16px "Archivo Narrow",sans-serif;color:var(--mute)}
.grseg button[aria-selected=true]{background:#ffd60a;color:#111}
#grwel{position:fixed;inset:0;z-index:10000;background:#0b120d;display:flex;flex-direction:column;align-items:center;padding:max(28px,env(safe-area-inset-top)) 20px max(18px,env(safe-area-inset-bottom));overflow:auto}
html.grwelon,html.grwelon body{overflow:hidden}
#grwel .grwic{width:96px;height:96px;border-radius:22px;margin:18px 0 10px}
#grwel .grwh{font:800 40px "Archivo Narrow",sans-serif;color:#fff;margin:0}#grwel .grwh span{color:#ffd60a}
#grwel .grwp{text-align:center;color:#c9d1d9;font:500 17px/1.4 Archivo,sans-serif;margin:10px 8px 0;max-width:420px}
#grwel .grwb{width:100%;max-width:420px;margin-top:28px;display:flex;flex-direction:column;gap:12px}
#grwel .grwskip{margin-top:auto;background:none;border:0;color:#a7b0bd;font:600 16px Archivo,sans-serif;padding:16px;min-height:48px;text-decoration:underline}
#grwel .grwsm{text-align:center;color:#7d8794;font:500 13px Archivo,sans-serif;margin:0 0 6px}
.gracb{flex:none;margin-left:auto;height:44px;border-radius:22px;display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0}
.gracb.av{width:44px;border:0;background:linear-gradient(135deg,#4f8cff,#7a4dff);box-shadow:0 0 0 2px #ffd60a,0 3px 10px rgba(0,0,0,.4);overflow:hidden;position:relative}
.gracb.av i{font:800 21px "Archivo Narrow",sans-serif;color:#fff;font-style:normal}
.gracb.av img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.gracb.out{border:2px solid #ffd60a;background:transparent;color:#ffd60a;gap:5px;padding:0 11px 0 8px;font:800 17px "Archivo Narrow",sans-serif}
.gracb.out svg{width:22px;height:22px}
#shpill~.gracb{margin-left:10px}.gracb{order:9}
@media (max-width:480px){.hr:has(#shpill) .gracb.out{width:44px;padding:0}.hr:has(#shpill) .gracb.out span{display:none}}
#gracm{position:fixed;top:64px;right:12px;z-index:9000;width:260px;background:#1a211d;border:2px solid #ffd60a;border-radius:16px;padding:14px;box-shadow:0 10px 30px rgba(0,0,0,.6)}
#gracm .grav{position:relative;overflow:hidden}#gracm .grav img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.grrnd{display:flex;gap:6px;margin:10px 0 0}.grrnd span{flex:1;text-align:center;border-radius:10px;background:#1a211d;padding:6px 0;font:700 13px "Archivo Narrow",sans-serif;color:var(--mute)}.grrnd b{display:block;font-size:18px;color:var(--ink)}.grrnd span.on{outline:2px solid #ffd60a}.glpc.y{color:#ffd60a;font-weight:800}
.grlb{display:flex;align-items:center;gap:8px;padding:10px 4px;border-bottom:1px solid var(--rule)}
.grlb.hd{font:700 11px Archivo,sans-serif;letter-spacing:.1em;text-transform:uppercase;color:var(--mute);padding-top:0}
.grlb .glrk{width:28px;text-align:center;font:800 20px "Archivo Narrow",sans-serif;color:var(--mute)}
.grlb .glnm{flex:1;min-width:0;font:600 16px Archivo,sans-serif;overflow-wrap:anywhere}.grlb .glnm small{display:block;color:var(--mute);font-size:12px;font-weight:500}
.grlb .glrc{font:800 19px "Archivo Narrow",sans-serif;white-space:nowrap}.grlb .glpc{width:44px;text-align:right;color:var(--mute);font-weight:600;font-size:14px}
.grlb.hd .glrc,.grlb.hd .glnm{font:inherit}
.grlb.me{background:rgba(255,214,10,.12);border-radius:12px;outline:2px solid #ffd60a;border-bottom:0}.grlb.me .glrk{color:#ffd60a}
.grgap{text-align:center;color:var(--mute)}
.host{font:700 10px Archivo,sans-serif;font-style:normal;letter-spacing:.08em;background:#e0443a;color:#fff;border-radius:4px;padding:2px 5px;margin-left:6px;vertical-align:2px}
.grmem{display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid var(--rule)}.grmem span{flex:1;min-width:0}
.grchip{min-height:40px;border-radius:20px;border:1px solid var(--rule);background:#1a211d;color:var(--ink);font:700 14px Archivo,sans-serif;padding:0 12px}
.grchip.on{background:#ffd60a;color:#111;border-color:#ffd60a}.grchip.x{color:#ff8f8f}
.grqr{position:fixed;inset:0;z-index:200;background:rgba(0,0,0,.8);display:flex;align-items:center;justify-content:center;padding:20px}
.grqr>div{background:#0b120d;border:2.5px solid #ffd60a;border-radius:22px;padding:20px;display:flex;flex-direction:column;align-items:center;gap:10px;width:min(360px,100%)}
.grqr .q{background:#fff;border-radius:12px;padding:8px;width:100%}.grqr svg{display:block;width:100%;height:auto}.grqr b{font:800 26px "Archivo Narrow",sans-serif}.grqr em{font-style:normal;color:#ffd60a;font-weight:800}
`;
  const stSv = `
.svcard{display:flex;align-items:center;gap:12px;width:100%;min-height:68px;text-align:left;border:3px solid #0f5222;border-radius:16px;padding:10px 14px;background:repeating-linear-gradient(90deg,#1c4f24 0 48px,#235c2b 48px 96px);color:#fff;font:600 14px/1.3 Archivo,sans-serif}.home fieldset.sbox>.svcard{grid-column:1/-1}
.svcard.hot{border-color:#ffd60a}.svcard>span{flex:1;min-width:0}.svcard b{display:block;font:800 24px/1.1 "Archivo Narrow",sans-serif;text-shadow:0 2px 0 rgba(0,0,0,.4)}.svcard small{font-size:14px}.svcard em{font:800 18px/1.1 "Archivo Narrow",sans-serif;text-align:right;white-space:nowrap}.svcard em small{display:block;font:600 12px Archivo,sans-serif}.svcard>i{font:800 28px "Archivo Narrow",sans-serif;color:#ffd60a}
.svs{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}.svs>div{border-radius:12px;background:#1a211d;border:2px solid transparent;padding:7px 3px 8px;text-align:center;font:700 13px "Archivo Narrow",sans-serif;color:#a7b0bd;display:flex;flex-direction:column;align-items:center;gap:5px}.svs>div.on{border-color:#ffd60a;color:#ffd60a}
.svc{display:inline-flex;align-items:center;justify-content:center;min-width:52px;height:26px;border-radius:7px;font:700 14px "Archivo Narrow",sans-serif;padding:0 6px;background:var(--a);color:var(--c);box-shadow:inset 0 0 0 2px var(--b);white-space:nowrap}.svc i{font-style:normal;font-size:12px}
.svc.no{background:#1a211d;color:#ff8f8f;box-shadow:inset 0 0 0 1.5px #ff8f8f}.svc.em{background:#1a211d;color:#a7b0bd;box-shadow:inset 0 0 0 1.5px #56625b}
.svg{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:6px 8px;margin:2px 0 6px}.svg>span{grid-column:1/-1;font:600 13px Archivo,sans-serif;color:var(--mute);padding-left:2px}
.svt{min-height:66px;border-radius:13px;background:var(--a);color:var(--c);border:3px solid transparent;box-shadow:inset 0 -5px 0 var(--b);font:700 21px/1.05 "Archivo Narrow",sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;padding:4px 4px 8px}.svt small{font:700 12px Archivo,sans-serif}.svt:disabled{opacity:1}.svt.dim{opacity:.45}
.svt.on{border-color:#ffd60a;box-shadow:inset 0 -5px 0 var(--b),0 0 0 3px rgba(255,214,10,.35)}.svt.used{background:#1a211d;color:#a7b0bd;box-shadow:none;border:2px dashed #56625b}.svt.used b{text-decoration:line-through}
.svn{background:rgba(255,214,10,.1);border:2px solid #ffd60a;border-radius:14px;padding:11px 14px;font-size:15px;line-height:1.4}.svn>b{font:800 20px/1.2 "Archivo Narrow",sans-serif;display:block;margin-bottom:2px}.svn.warn>b{color:#ff8f8f}.svn.warn{border-color:#ff8f8f;background:rgba(255,143,143,.1)}
.svr{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px 8px;align-items:center;padding:10px 8px;border-bottom:1px solid var(--rule)}.svr .svnm{text-align:left;font:600 16px Archivo,sans-serif;overflow-wrap:anywhere}.svr>span:nth-child(2){font:800 18px "Archivo Narrow",sans-serif}.svr .cs{grid-column:1/-1;display:flex;gap:5px}.svr.me{background:rgba(255,214,10,.12);border-radius:12px;outline:2px solid #ffd60a;border-bottom:0}.svr.out .svnm{color:var(--mute)}.svr.out .cs{opacity:.6}
.svp{color:var(--win)}.svl{color:var(--ytx,#ffd60a)}.svo{color:var(--loss)}.svw{color:var(--ytx,#ffd60a)}.svh{margin:0;padding-left:20px;font-size:15px;line-height:1.45}.svh li{margin-bottom:4px}
`;
  const st = document.createElement('style'); st.textContent = css + stSv; document.head.appendChild(st);

  // ---------- start ----------
  if (!ON) return;
  const _sy = L.store.synced.bind(L.store); L.store.synced = () => _sy() || GR.real();
  const _save = L.store.save.bind(L.store); L.store.save = function () { const r = _save.apply(this, arguments); GR.queue(); return r };
  function whenReady(fn) { if (L.store && L.store._ready && L.D) fn(); else setTimeout(() => whenReady(fn), 250) }
  whenReady(async () => {
    let code = null; try { code = localStorage.getItem('gc.join'); localStorage.removeItem('gc.join') } catch (e) { }
    try { const u = new URL(location.href); if (u.searchParams.get('join')) { code = code || u.searchParams.get('join'); u.searchParams.delete('join'); history.replaceState(null, '', u.pathname + (u.search || '') + u.hash) } } catch (e) { }
    let ret = null; try { ret = localStorage.getItem('gc.oauth'); localStorage.removeItem('gc.oauth') } catch (e) { }
    try { const u = new URL(location.href); if (u.searchParams.get('code') || u.searchParams.get('error')) { ret = ret || (u.search + '|' + u.hash); ['code', 'error', 'error_code', 'error_description', 'state'].forEach(k => u.searchParams.delete(k)); history.replaceState(null, '', u.pathname + (u.search || '')) } else if (/error=|access_token=/.test(location.hash)) { ret = ret || ('|' + location.hash); history.replaceState(null, '', u.pathname + u.search) } } catch (e) { }
    if (ret) {
      const [q, h] = ret.split('|'), P = new URLSearchParams(q || ''), H = new URLSearchParams((h || '').replace(/^#/, '')), back = LS.get('gc.gr.ret') || 'settings'; LS.del('gc.gr.ret');
      const ec = P.get('error_code') || H.get('error_code'), ed = P.get('error_description') || H.get('error_description');
      try {
        const reset = P.get('reset') || H.get('type') === 'recovery', dest = back === 'groups' || back === 'home' ? back : 'settings';
        if (P.get('code') || H.get('access_token')) {
          const sb = await client();
          const { data, error } = P.get('code') ? await sb.auth.exchangeCodeForSession(P.get('code')) : await sb.auth.setSession({ access_token: H.get('access_token'), refresh_token: H.get('refresh_token') });
          if (error) throw (reset ? new Error('That reset link didn\'t work here. Open it on the phone and browser where you asked for it, or send a new one.') : error);
          GR.user = data.user; await afterSignIn();
          if (reset) { GR.npBack = dest; go('newpw') } else { toast('Signed in with Google'); X().view = dest; rr() }
        }
        else if ((ec || ed) && reset) throw new Error('That reset link has expired or was already used. Send a new one.');
        else if (ec || ed) { GR.offerLogin = /already/i.test((ec || '') + (ed || '')); throw new Error(GR.offerLogin ? 'That Google account already has its own Gut Check account.' : (ed || 'Google sign-in didn\'t finish.').replace(/\+/g, ' ')) }
      } catch (e) { const m = msg(e); go(/reset link/.test(m) ? 'forgot' : 'signin', { acBack: back === 'home' ? 'home' : 'settings', fgSent: false, acMode: /reset link/.test(m) ? 'login' : GR.acMode, err: m }) }
    }
    if (code) openInvite(code);
    GR.hdr(); setTimeout(GR.hdr, 1500);   // after the Share pill is added, keep the account button last
    if (!ret && !code && !realCached() && !LS.get('gc.gr.skip') && !/[?&]nowel/.test(location.search)) GR.welcome(false);
    if (hasAcct()) { try { await session(false); if (GR.real()) { welOff(); await pullState().catch(e => console.warn('pull', e)) } await loadMe(); syncPicks(); GR.hdr(); if (X().view === 'home' || (X().view === 'groups' && GR.screen !== 'join')) rr() } catch (e) { console.warn('groups start', e) } }
  });
})();
