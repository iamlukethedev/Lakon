// The one script of a site, served as it stands. Every page reads and works as links and search without it;
// it updates in place, sends forms to the apis, and writes dates by the reader's clock.
const SOURCE = `(() => {
// A form's field hides the form's own member of the same name, so a form is asked through the prototypes.
const d = document, P = Element.prototype;
const $ = (s, r = d.body) => P.querySelector.call(r, s);
const $$ = (s, r = d.body) => [...P.querySelectorAll.call(r, s)];
const attr = (e, n) => P.getAttribute.call(e, n);
const busy = new WeakSet();
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const rel = new Intl.RelativeTimeFormat('en', {numeric:'auto'});
const units = [['year', 31536e6], ['month', 2628e6], ['week', 6048e5], ['day', 864e5], ['hour', 36e5], ['minute', 6e4]];
const times = () => $$('time[data-as]').forEach((t) => {
  const v = t.dateTime, as = t.dataset.as, day = v.length == 10, m = new Date(day ? v + 'T00:00' : v);
  if (as == 'ago') {
    const gap = m - (day ? new Date().setHours(0, 0, 0, 0) : Date.now());
    const u = units.find((u) => Math.abs(gap) >= u[1]);
    t.title = t.title || t.textContent;
    t.textContent = u ? rel.format(Math.round(gap / u[1]), u[0]) : day ? 'today' : 'just now';
  } else if (!day) t.textContent = m.toLocaleString('en-GB', as == 'time' ? {timeStyle:'short'} : {dateStyle:'medium', timeStyle:as == 'date' ? undefined : 'short'});
});

let seq = 0, at = location.pathname + location.search, timer, finger;
// Whether the last thing done was with a finger. In braces: a handler that answers false cancels the key.
onpointerdown = onkeydown = (e) => { finger = e.pointerType == 'touch'; };
const typable = 'form[data-send] [name]:not([type=hidden])';
const boxed = (e) => e.type == 'checkbox' || e.type == 'radio';
const slot = (e) => attr(e.form, 'data-send') + e.name + (e.type == 'radio' ? e.value : '');
const touched = (e) => boxed(e) ? e.checked != e.defaultChecked : e.options ? e.selectedIndex != Math.max(0, [...e.options].findIndex((o) => o.defaultSelected)) : e.value != e.defaultValue;
const show = async (url, how, still) => {
  const n = ++seq;
  let res, page;
  try {
    res = await fetch(url, {headers:{accept:'text/html'}});
    page = new DOMParser().parseFromString(await res.text(), 'text/html');
  } catch {}
  if (n != seq) return;
  const next = page && $('main', page.body);
  if (!next || !res.ok) return location.assign(url);
  $$('noscript', next).forEach((e) => e.remove());
  const swap = () => {
    const a = d.activeElement, id = a.id, href = a.getAttribute('href'), value = a.value, sel = [a.selectionStart, a.selectionEnd];
    const u = new URL(url, location);
    const typed = new Map(!how || u.pathname == location.pathname ? $$('main ' + typable).filter(touched).map((e) => [slot(e), boxed(e) ? e.checked : e.value]) : []);
    $$(typable, next).forEach((e) => typed.has(slot(e)) && (e[boxed(e) ? 'checked' : 'value'] = typed.get(slot(e))));
    // An unchanged aside is left where it is, with its scroll and whether it is open.
    const a1 = $('.aside'), a2 = $('.aside', next);
    const part = a1 && a2 && a1.innerHTML == a2.innerHTML ? '.body' : 'main';
    $(part).replaceWith($(part, page.body));
    d.title = page.title;
    if (how) history[how](null, '', url);
    at = u.pathname + u.search;
    times();
    const back = (id && d.getElementById(id)) || (href && $('main a[href="' + CSS.escape(href) + '"]'));
    // Not a menu chosen with a finger: an iPhone opens it again over the new page.
    if (!back || finger && back.options) return;
    back.focus({preventScroll:true});
    if (back.type == 'search') (back.value = value), back.setSelectionRange(...sel);
  };
  if (!d.startViewTransition || calm || still) return swap();
  let done = false;
  const once = () => done || ((done = true), swap());
  const moving = d.startViewTransition(once);
  // It refuses when the movement is skipped, and nobody else is listening.
  moving.ready.catch(() => {});
  // Frames may be slow in coming: then without the movement.
  const late = setTimeout(() => (moving.skipTransition(), once()), 100);
  await moving.updateCallbackDone;
  clearTimeout(late);
};

const searching = (form, how) => {
  const q = new URLSearchParams([...new FormData(form)].filter((e) => e[1] != '')).toString();
  return show(attr(form, 'action') + (q ? '?' + q : ''), how, true);
};

const send = async (from, form) => {
  const a = JSON.parse(attr(from, 'data-send'));
  if (busy.has(from) || (a.confirm && !confirm(a.confirm))) return;
  const body = {...a.body};
  if (form) for (const e of $$('[name]', form)) {
    if (!e.name || e.name == '_send' || (e.type == 'radio' && !e.checked)) continue;
    const kind = e.dataset.type, v = e.value;
    if (e.type == 'checkbox') body[e.name] = e.checked;
    else if (v != '') body[e.name] = kind == 'number' || kind == 'money' ? Number(v) : kind == 'bool' ? v == 'true' : kind == 'dateTime' && !isNaN(Date.parse(v)) ? new Date(v).toISOString() : v;
  }
  const scope = form || from.parentNode, said = $('.said', scope), n = $$('main .said').indexOf(said);
  const press = form ? $('[type=submit]', form) : from;
  busy.add(from);
  press.disabled = true;
  said.textContent = '';
  said.className = 'said';
  $$('.error', scope).forEach((e) => (e.textContent = ''));
  $$('[aria-invalid]', scope).forEach((e) => e.removeAttribute('aria-invalid'));
  let res, data = {};
  try {
    res = await fetch('/_api' + a.send, {method:a.method, headers:{'content-type':'application/json'}, body:JSON.stringify(body)});
    data = JSON.parse((await res.text()) || '{}');
  } catch {}
  busy.delete(from);
  press.disabled = false;
  if (!res || !res.ok) {
    let first;
    for (const [name, message] of Object.entries(data.fields || {})) {
      const box = $('[data-field="' + CSS.escape(name.split('.')[0]) + '"]', scope);
      if (!box) continue;
      $('.error', box).textContent = message;
      const input = $('input,select,textarea', box);
      input.setAttribute('aria-invalid', 'true');
      first = first || input;
    }
    said.className = 'said danger';
    said.textContent = first ? 'Check the form' : data.error || 'Not sent. Try again';
    if (first) first.focus();
    return;
  }
  if (a.go) return location.assign(a.go);
  const message = (a.toast || []).map((p) => (typeof p == 'string' ? p : data[p.from] ?? '')).join('');
  if (form) HTMLFormElement.prototype.reset.call(form);
  said.textContent = message;
  await show(location.pathname + location.search, '', true);
  const again = $$('main .said')[n];
  if (again) again.textContent = message;
};

addEventListener('click', (e) => {
  const t = P.closest.call(e.target, '[data-send]:not(form), .chips a');
  if (!t || e.button || e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  if (attr(t, 'data-send')) send(t);
  else show(attr(t, 'href'), 'pushState');
});
addEventListener('submit', (e) => {
  const f = e.target;
  if (attr(f, 'data-send')) e.preventDefault(), send(f, f);
  else if (P.matches.call(f, '[method=get]')) e.preventDefault(), clearTimeout(timer), searching(f, 'pushState');
});
addEventListener('input', (e) => {
  const f = e.target.form;
  if (!f || !P.matches.call(f, '[method=get]')) return;
  clearTimeout(timer);
  // A choice from a menu is made at once, and can be gone back from.
  if (e.target.type != 'search') return searching(f, 'pushState');
  timer = setTimeout(searching, 250, f, 'replaceState');
});
addEventListener('popstate', () => {
  if (location.pathname + location.search != at) show(location.href, '', false);
});
// Back may bring a page as it was left: its folded menus are shut.
onpageshow = (e) => e.persisted && $$('[class$=-toggle]').map((e) => e.checked = !1);
// A movement between pages that the browser skips is not an error.
onpageswap = onpagereveal = (e) => e.viewTransition?.ready.catch(() => {});
// The current link of a long aside is brought into its view, without moving the page.
$$('.aside [aria-current]').map((e) => (e.closest('.fold').scrollTop = (e.closest('li') || e).offsetTop - 99));
d.documentElement.classList.add('js');
times();
})();
`;

/**
 * Without its comments, indentation, the line ends and semicolons that nothing needs, the spaces round operators, after commas and round blocks, and the brackets round a lone name. No line of it starts inside a string, and
 * no string in it holds an operator with a space on each side or a comma with one after.
 */
export const CLIENT = SOURCE.replace(/^\s*\/\/.*\n/gm, '').replace(/^\s+/gm, '').replace(/;\n\}/g, '\n}').replace(/([{;,(])\n/g, '$1').replace(/ (=|==|!=|=>|&&|\|\||\?|:|\?\?) /g, '$1').replace(/, /g, ',').replace(/\((\w+)\)=>/g, '$1=>')
  .replace(/ (\+|-|<|>|>=|<=|\+=|-=) /g, '$1').replace(/\b(if|for) \(/g, '$1(').replace(/\) \{/g, '){');
