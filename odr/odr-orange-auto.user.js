// ==UserScript==
// @name         ODR Orange – remplissage auto depuis le contrat
// @namespace    odr-orange-auto
// @version      1.0
// @description  Glisse le contrat PDF sur un formulaire ODR Orange : les champs se remplissent tout seuls. Tout se passe dans le navigateur, rien n'est envoyé ailleurs.
// @match        https://formulaires.odr.orange.fr/*
// @require      https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js
// @require      https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js
// @grant        none
// @run-at       document-idle
// @downloadURL  https://raw.githubusercontent.com/Zedokf/tpjs/main/odr/odr-orange-auto.user.js
// @updateURL    https://raw.githubusercontent.com/Zedokf/tpjs/main/odr/odr-orange-auto.user.js
// ==/UserScript==

(function () {
  'use strict';

  // ---------- 1. Lecture du contrat PDF ----------

  // Regroupe les morceaux de texte du PDF en lignes ; les grands espaces deviennent " | "
  async function pdfToLines(arrayBuffer) {
    const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    const lines = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const tc = await page.getTextContent();
      const rows = new Map();
      for (const it of tc.items) {
        if (!it.str || !it.str.trim()) continue;
        const y = Math.round(it.transform[5] / 3) * 3;
        if (!rows.has(y)) rows.set(y, []);
        rows.get(y).push({ x: it.transform[4], w: it.width, s: it.str });
      }
      [...rows.keys()].sort((a, b) => b - a).forEach((y) => {
        const items = rows.get(y).sort((a, b) => a.x - b.x);
        let line = '', end = null;
        for (const it of items) {
          if (end !== null) line += (it.x - end > 25) ? ' | ' : (it.x - end > 1 ? ' ' : '');
          line += it.s;
          end = it.x + it.w;
        }
        lines.push(line.replace(/\s+/g, ' ').trim());
      });
    }
    return lines;
  }

  // Valeur à droite d'une étiquette (même ligne) ou sur la ligne suivante
  function valueAfter(lines, labelRe) {
    for (let i = 0; i < lines.length; i++) {
      const parts = lines[i].split(' | ');
      const idx = parts.findIndex((p) => labelRe.test(p));
      if (idx === -1) continue;
      if (parts[idx + 1]) return parts[idx + 1].trim();
      if (lines[i + 1]) return lines[i + 1].split(' | ')[0].trim();
    }
    return '';
  }

  function parseContract(lines) {
    const text = lines.join('\n');
    const r = { nom: '', prenom: '', voirie: '', cp: '', ville: '', fixe: '', email: '', offre: '', date: '', alertes: [] };

    // Ligne fixe
    const fixeRaw = valueAfter(lines, /^num[ée]ro de la ligne support$/i).replace(/[\s.]/g, '');
    if (/^0[1-59]\d{8}$/.test(fixeRaw)) r.fixe = fixeRaw;
    if (/nouveau num[ée]ro en 09/i.test(text))
      r.alertes.push("Le client a demandé un nouveau numéro en 09 : vérifie quel numéro fixe mettre (" + (r.fixe || 'aucun trouvé') + ' pris par défaut).');

    // Titulaire : "Mme Fabienne Ponzio" -> prénom = 1er mot, nom = le reste
    const tit = valueAfter(lines, /^titulaire du contrat$/i)
      .replace(/^(mme|mlle|melle|mr|m\.|m|monsieur|madame|mademoiselle)\s+/i, '').trim();
    if (tit) {
      const mots = tit.split(/\s+/);
      r.prenom = mots.shift();
      r.nom = mots.join(' ');
    }

    // Adresse : "chemin des Gonagues 13190 ALLAUCH"
    const adr = valueAfter(lines, /^adresse$/i) || valueAfter(lines, /^adresse d'installation$/i);
    const m = adr.match(/^(.*?)\s*(\d{5})\s+(.+)$/);
    if (m) { r.voirie = m[1].trim(); r.cp = m[2]; r.ville = m[3].trim(); }
    else r.voirie = adr;

    // Email (rarement sur le contrat)
    const em = text.match(/[\w.+-]+@[\w-]+\.[\w.-]+/);
    if (em && !/orange\.fr$|orange\.com$/i.test(em[0])) r.email = em[0];

    // Offre + date
    const iCp = lines.findIndex((l) => /conditions particuli[eè]res/i.test(l));
    if (iCp !== -1 && lines[iCp + 1]) r.offre = lines[iCp + 1].split(' | ')[0].trim();
    const d = text.match(/date de souscription\s*:\s*(\d{2}\/\d{2}\/\d{4})/i);
    if (d) r.date = d[1];
    return r;
  }

  // ---------- 2. Vérifs d'éligibilité à partir du texte du formulaire ----------

  const MOIS = { janvier: 1, février: 2, fevrier: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7, août: 8, aout: 8, septembre: 9, octobre: 10, novembre: 11, décembre: 12, decembre: 12 };
  const toDate = (j, mo, a) => new Date(+a, (MOIS[mo.toLowerCase()] || +mo) - 1, +j);

  function checkEligibility(r) {
    const page = document.body.innerText;
    const out = [];
    // Offres exclues : on regarde si un mot distinctif de l'offre est cité dans la partie "pas éligible"
    const excl = (page.match(/pas éligible[\s\S]*?(?=Offre valable|Conditions pour)/i) || [''])[0];
    const motsOffre = ['Lite', 'Cheat_Code', 'Coup de Pouce', 'Sosh'];
    for (const w of motsOffre) {
      if (r.offre.toLowerCase().includes(w.toLowerCase()) && excl.toLowerCase().includes(w.toLowerCase()))
        out.push('⛔ Offre « ' + r.offre + ' » : elle semble EXCLUE de cette ODR (« ' + w + ' » est dans la liste des offres non éligibles).');
    }
    // Période de souscription
    const p = page.match(/souscription réalisée entre le (\d{1,2}) (\S+) (\d{4}) et le (\d{1,2}) (\S+) (\d{4})/i);
    if (p && r.date) {
      const [j, mo, a] = r.date.split('/');
      const ds = new Date(+a, +mo - 1, +j), d1 = toDate(p[1], p[2], p[3]), d2 = toDate(p[4], p[5], p[6]);
      if (ds < d1 || ds > d2) out.push('⛔ Souscription le ' + r.date + ' : hors de la période de l\'offre (' + p[1] + ' ' + p[2] + ' ' + p[3] + ' → ' + p[4] + ' ' + p[5] + ' ' + p[6] + ').');
    }
    return out;
  }

  // ---------- 3. Remplissage du formulaire ----------

  function labelOf(input) {
    const l = input.id && document.querySelector('label[for="' + CSS.escape(input.id) + '"]');
    return ((l && l.innerText) || input.closest('label')?.innerText || input.placeholder || '').toLowerCase();
  }

  function setValue(input, value) {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new Event('blur', { bubbles: true }));
  }

  const RULES = [
    { key: 'emailConf', re: /confirmation.*(mail|messagerie)/ },
    { key: 'email', re: /(adresse de messagerie|adresse e-?mail|^\s*e-?mail)/ },
    { key: 'fixe', re: /t[ée]l[ée]phone fixe|num[ée]ro de (t[ée]l[ée]phone|ligne)/ },
    { key: 'prenom', re: /^\s*pr[ée]nom/ },
    { key: 'nom', re: /^\s*nom\b/ },
    { key: 'cp', re: /code postal/ },
    { key: 'ville', re: /^\s*ville|commune/ },
    { key: 'voirie', re: /voirie|^\s*adresse(?!.*mail)|n° et rue|rue/ },
  ];

  function findFields() {
    const map = {};
    document.querySelectorAll('input[type=text], input[type=email], input[type=tel], input:not([type])').forEach((inp) => {
      const lab = labelOf(inp);
      const rule = RULES.find((r) => r.re.test(lab));
      if (rule && !map[rule.key]) map[rule.key] = inp;
    });
    return map;
  }

  function fill(r) {
    const f = findFields();
    const vals = { ...r, emailConf: r.email };
    const manquants = [];
    for (const k of Object.keys(f)) {
      const inp = f[k];
      inp.style.outline = '';
      if (vals[k]) setValue(inp, vals[k]);
      else if (!inp.value) { inp.style.outline = '3px solid #e00'; manquants.push(k); }
    }
    // Email tapé à la main -> recopié dans la confirmation
    if (f.email && f.emailConf && !f.email.dataset.odrSync) {
      f.email.dataset.odrSync = '1';
      f.email.addEventListener('input', () => {
        setValue(f.emailConf, f.email.value);
        f.emailConf.style.outline = '';
        if (f.email.value) f.email.style.outline = '';
      });
    }
    if (f.email && !f.email.value) setTimeout(() => { f.email.scrollIntoView({ block: 'center' }); f.email.focus(); }, 400);
    return { fields: f, manquants };
  }

  // ---------- 4. Interface : zone de dépôt ----------

  const LIB = { nom: 'Nom', prenom: 'Prénom', voirie: 'Voirie', cp: 'Code postal', ville: 'Ville', fixe: 'Tél. fixe', email: 'Email', emailConf: 'Confirmation email' };

  function buildUI() {
    if (document.getElementById('odr-auto')) return;
    const box = document.createElement('div');
    box.id = 'odr-auto';
    box.innerHTML =
      '<div id="odr-drop">📄 Glisse le contrat PDF ici <small>(ou clique pour le choisir)</small></div>' +
      '<div id="odr-info"></div><input type="file" accept="application/pdf" id="odr-file" hidden>';
    const css = document.createElement('style');
    css.textContent =
      '#odr-auto{position:fixed;top:12px;right:12px;z-index:99999;width:340px;font:14px/1.4 Arial,sans-serif;background:#fff;border:2px solid #ff7900;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.25)}' +
      '#odr-drop{padding:18px;text-align:center;cursor:pointer;font-weight:bold;color:#000}' +
      '#odr-drop small{display:block;font-weight:normal;color:#666}' +
      '#odr-auto.over{background:#fff3e6}' +
      '#odr-info{padding:0 12px 12px}#odr-info:empty{display:none}' +
      '#odr-info .ok{color:#080}#odr-info .warn{color:#c00;font-weight:bold;margin:6px 0}' +
      '#odr-info table{width:100%;border-collapse:collapse;margin-top:6px}#odr-info td{padding:2px 4px;border-bottom:1px solid #eee}#odr-info td:first-child{color:#666;width:40%}' +
      '#odr-info button{margin-top:8px;padding:4px 8px;cursor:pointer}';
    document.head.appendChild(css);
    document.body.appendChild(box);

    const drop = box.querySelector('#odr-drop'), file = box.querySelector('#odr-file'), info = box.querySelector('#odr-info');
    drop.onclick = () => file.click();
    file.onchange = () => file.files[0] && handle(file.files[0]);
    ['dragenter', 'dragover'].forEach((e) => document.addEventListener(e, (ev) => { ev.preventDefault(); box.classList.add('over'); }));
    document.addEventListener('dragleave', (ev) => { if (!ev.relatedTarget) box.classList.remove('over'); });
    document.addEventListener('drop', (ev) => {
      ev.preventDefault(); box.classList.remove('over');
      const f = [...ev.dataTransfer.files].find((x) => /pdf$/i.test(x.type) || /\.pdf$/i.test(x.name));
      if (f) handle(f);
    });

    let current = null;
    async function handle(f) {
      info.innerHTML = 'Lecture du contrat…';
      try {
        const lines = await pdfToLines(await f.arrayBuffer());
        current = parseContract(lines);
        render();
      } catch (e) {
        info.innerHTML = '<div class="warn">Impossible de lire ce PDF : ' + e.message + '</div>';
      }
    }

    function render() {
      const r = current;
      const { manquants } = fill(r);
      const alertes = [...checkEligibility(r), ...r.alertes];
      const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
      info.innerHTML =
        alertes.map((a) => '<div class="warn">' + esc(a) + '</div>').join('') +
        '<table>' +
        '<tr><td>Offre</td><td>' + esc(r.offre) + '</td></tr>' +
        '<tr><td>Souscrit le</td><td>' + esc(r.date) + '</td></tr>' +
        ['prenom', 'nom', 'voirie', 'cp', 'ville', 'fixe'].map((k) => '<tr><td>' + LIB[k] + '</td><td>' + esc(r[k]) + '</td></tr>').join('') +
        '</table>' +
        (manquants.length
          ? '<div class="warn">À compléter à la main : ' + manquants.map((k) => LIB[k] || k).join(', ') + (manquants.includes('email') ? ' (la confirmation se recopie toute seule)' : '') + '</div>'
          : '<div class="ok">✔ Tout est rempli : vérifie puis clique sur « Envoyer ».</div>') +
        '<button id="odr-swap">⇄ Inverser nom / prénom</button>';
      info.querySelector('#odr-swap').onclick = () => { [r.nom, r.prenom] = [r.prenom, r.nom]; render(); };
    }
  }

  // Le formulaire est une appli React : on attend que les champs apparaissent
  const wait = setInterval(() => {
    if (document.querySelector('#defaultSubmitButton, form input')) { clearInterval(wait); buildUI(); }
  }, 300);

  // Exposé pour les tests
  window.__odrAuto = { pdfToLines, parseContract, fill, checkEligibility };
})();
