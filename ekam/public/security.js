'use strict';
// Two-step sign-in and changing the password. Loaded before app.js.
const left = n => n ? `You have ${n} backup code${n === 1 ? '' : 's'} left.` : 'You have no backup codes left.';
// One field takes both kinds of code. Backup codes are digits too, so the number keyboard on a phone is enough.
const codeInput = id => `<input id="${id}" class="code" inputmode="numeric" autocomplete="one-time-code" maxlength="14" required>`;
const codeField = id => me?.twofa?.on ? `<label for="${id}">Code from your authenticator app, or a backup code</label>${codeInput(id)}` : '';

// The second step of signing in. Email and password are sent again with the code, so the server keeps nothing between the steps.
function askCode(b, done) {
  $('#a').outerHTML = `<form id="a2"><h1>Enter your code</h1><p>Open your authenticator app and type the 6-digit code for Ekam.</p><label for="c2">6-digit code</label>${codeInput('c2')}<button class="gold" style="margin-top:20px">Sign in</button><p class="err" role="alert"></p><details><summary>I don't have my phone</summary><p>Type one of your backup codes in the same box. Each one works once.</p><p>No backup codes either? ${document.body.dataset.support ? `Write to <a href="mailto:${esc(document.body.dataset.support)}?subject=${encodeURIComponent('I lost my authenticator app')}">${esc(document.body.dataset.support)}</a>` : 'Write to the support team'} from the email address on your account. Never send your password or a code.</p></details><p><button type="button" class="quiet" id="back">Use another account</button></p></form>`;
  $('#back').onclick = () => route(); $('#c2').focus();
  submit('#a2', async () => { try { await api('signin', { ...b, code: $('#c2').value }); } catch (x) { $('#c2')?.select(); throw x; } await done(); });
}

const securityPages = {
  security() {
    if (!me) { go('/account'); return; }
    const on = me.twofa?.on, both = id => `<label for="${id}p">Your password</label><input id="${id}p" type="password" autocomplete="current-password" required>${codeField(id + 'c')}`, sent = id => ({ password: $(`#${id}p`).value, code: $(`#${id}c`)?.value });
    main.innerHTML = `<div class="wrap page"><p><a href="/account">Back to your account</a></p><h1>Password and two-step sign-in</h1><div class="two safe"><section id="tf"></section><section><h2>Change your password</h2><form id="pf" class="form"><input type="email" autocomplete="username" value="${esc(me.email)}" hidden>${both('p')}<label for="pn">New password</label><input id="pn" type="password" autocomplete="new-password" minlength="10" aria-describedby="ph" required><p class="soft" id="ph">At least 10 characters. Do not reuse a password from a bank or another exchange. Your other devices will be signed out.</p><button>Change password</button><p class="err" role="alert"></p></form></section></div></div>`;
    submit('#pf', async () => { await api('password', { ...sent('p'), next: $('#pn').value }); $('#pf').reset(); toast('Password changed. Your other devices are signed out.'); });
    const box = $('#tf'), mine = view;
    // Shown once. The server keeps only a scrambled form, so nobody can look them up later.
    const codes = (list, title) => {
      box.innerHTML = `<h2>${title}</h2><p>If you lose your phone, a backup code lets you sign in. Each one works once. <b>Save them now, because we cannot show them again.</b></p><ul class="codes">${list.map(c => `<li>${c}</li>`).join('')}</ul><p><button type="button" id="cc">Copy</button> <button type="button" id="cd">Download</button></p><form id="cs"><label class="tick"><input type="checkbox" required><span>I saved these codes somewhere safe, not only on my phone.</span></label><button class="gold" style="margin-top:14px">Done</button><p class="err" role="alert"></p></form>`;
      const text = `Ekam Exchange backup codes\nEach code works once. Keep them private.\n\n${list.join('\n')}\n`;
      $('#cc').onclick = async () => { try { await navigator.clipboard.writeText(text); toast('Copied. Paste them somewhere safe.'); } catch { toast('Could not copy. Write them down or use Download.'); } };
      $('#cd').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' })); a.download = 'ekam-backup-codes.txt'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
      submit('#cs', async () => { await loadMe(); route(); }); box.scrollIntoView({ block: 'nearest' });
    };
    if (on) {
      box.innerHTML = `<h2>Two-step sign-in <span class="tag good">On</span></h2><p>Signing in needs your password and a code from your authenticator app. ${left(me.twofa.left)}</p><details ${me.twofa.left < 3 ? 'open' : ''}><summary>Get new backup codes</summary><p>Your old codes stop working.</p><form id="nf" class="form">${both('n')}<button style="margin-top:14px">Get new codes</button><p class="err" role="alert"></p></form></details><details><summary>Move to a new phone</summary><p>Turn two-step sign-in off below, then set it up again with the new phone.</p></details><details><summary>Turn off</summary><p>${me.owner ? 'You will not be able to approve coins until you turn it on again.' : 'Your account will be protected by your password alone.'}</p><form id="of" class="form">${both('o')}<button style="margin-top:14px;background:#C0293F;color:#fff">Turn off two-step sign-in</button><p class="err" role="alert"></p></form></details>`;
      submit('#nf', async () => { const r = await api('2fa/codes', sent('n')); if (view === mine) codes(r.codes, 'Your new backup codes'); });
      submit('#of', async () => { await api('2fa/off', sent('o')); await loadMe(); if (view === mine) route(); toast('Two-step sign-in is off'); }); return;
    }
    box.innerHTML = `<h2>Two-step sign-in <span class="tag">Off</span></h2><p>After your password, you also type a 6-digit code from an app on your phone. Someone who learns your password still cannot get in.</p><p>It is free and works with Google Authenticator, Microsoft Authenticator and similar apps. Install one on your phone first.</p><form id="sf2" class="form">${both('s')}<button class="gold" style="margin-top:14px">Set it up</button><p class="err" role="alert"></p></form>`;
    submit('#sf2', async () => {
      const r = await api('2fa/start', sent('s')); if (view !== mine) return;
      box.innerHTML = `<h2>Set up your app</h2><ol class="setup"><li><b>Add Ekam to your authenticator app.</b><p>In the app, choose to add an account, then scan this picture.</p><svg class="qr" viewBox="-4 -4 ${r.qr.size + 8} ${r.qr.size + 8}" role="img" aria-label="QR code for your authenticator app" shape-rendering="crispEdges"><rect x="-4" y="-4" width="100%" height="100%" fill="#fff"/><path d="${esc(r.qr.path)}" fill="#000"/></svg><p>Is the app on this phone? <a href="${esc(r.uri)}">Open it with Ekam added</a>.</p><details><summary>I can't scan it</summary><p>Type this key into the app and choose "time based":</p><p class="key">${esc(r.secret.replace(/(.{4})(?=.)/g, '$1 '))}</p></details></li><li><b>Type the 6-digit code that the app shows.</b><form id="vf" class="form"><label for="vc">6-digit code</label>${codeInput('vc')}<button class="gold" style="margin-top:14px">Turn on</button><p class="err" role="alert"></p></form></li></ol>`;
      submit('#vf', async () => { let x; try { x = await api('2fa/on', { code: $('#vc').value }); } catch (e) { $('#vc')?.select(); throw e; } if (view !== mine) return; codes(x.codes, 'Two-step sign-in is on. Save your backup codes'); });
    });
  }
};
