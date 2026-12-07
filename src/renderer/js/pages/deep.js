'use strict';

(function () {
  const { esc, call, toast, loading, busy, fmtBytes, fmtDate } = window.U;
  const I = window.Icons;

  let alive = false;
  let currentRoot = null; // la page peut être quittée puis rouverte pendant une analyse

  const SEVERITY_LABEL = { critical: 'Critique', warning: 'Attention', info: 'Conseil' };
  const SEVERITY_ICON = { critical: I.critical, warning: I.alert, info: I.info };
  const ORDER = { critical: 0, warning: 1, info: 2 };
  const sec = (ms) => (typeof ms === 'number' ? `${Math.round(ms / 1000)} s` : '–');

  function findingsHtml(list, emptyText) {
    const items = [...(list || [])].sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
    if (!items.length) return `<div class="card empty compact">${I.check}<div>${esc(emptyText)}</div></div>`;
    return items
      .map(
        (i) => `
        <div class="issue ${esc(i.severity)}">
          <div class="icon">${SEVERITY_ICON[i.severity] || I.info}</div>
          <div class="body"><strong>${esc(i.title)}</strong><p>${esc(i.detail)}</p></div>
          <span class="badge ${esc(i.severity)}">${esc(SEVERITY_LABEL[i.severity] || '')}</span>
        </div>`,
      )
      .join('');
  }

  function errorHtml(err) {
    return `<div class="card empty compact">${I.alert}<div>${esc(err)}</div></div>`;
  }

  function bootHtml(b) {
    if (!b) return loading('Lecture des démarrages mesurés par Windows…');
    if (b.error) return errorHtml(b.error);
    if (!b.supported) return errorHtml("L'analyse du démarrage n'est disponible que sous Windows.");
    const recent = (b.boots || []).slice(0, 10).reverse();
    const max = Math.max(1, ...recent.map((x) => x.totalMs));
    const bars = recent.length
      ? `<div class="boot-bars" aria-label="Durée des 10 derniers démarrages">${recent
          .map((x) => `<div class="boot-bar" title="${esc(fmtDate(x.at))} : ${esc(sec(x.totalMs))}"><span style="height:${Math.max(4, Math.round((x.totalMs / max) * 100))}%"></span><small>${esc(sec(x.totalMs))}</small></div>`)
          .join('')}</div>`
      : '';
    const culprits = (b.culprits || []).length
      ? `<div class="list" style="margin-top:12px">${b.culprits
          .slice(0, 8)
          .map(
            (c) => `
          <div class="list-item">
            <div class="grow"><div class="title">${esc(c.name)} <span class="badge">${esc(c.kind)}</span></div>
            <div class="desc">${esc(c.count)} démarrage(s) ralenti(s) en 30 jours${c.file && c.file !== c.name ? ` · <span class="mono">${esc(c.file)}</span>` : ''}</div></div>
            <div class="size">+${esc(sec(c.avgDelayMs))}</div>
          </div>`,
          )
          .join('')}</div>`
      : '';
    return `
      <div class="grid grid-3" style="margin-bottom:12px">
        <div class="card stat"><div class="label">${I.clock} Dernier démarrage</div><div class="value">${esc(sec(b.stats?.lastMs))}</div></div>
        <div class="card stat"><div class="label">${I.clock} Temps habituel (médiane)</div><div class="value">${esc(sec(b.stats?.medianMs))}</div></div>
        <div class="card stat"><div class="label">${I.bolt} Meilleur récent</div><div class="value">${esc(sec(b.stats?.bestMs))}</div></div>
      </div>
      ${bars}
      ${findingsHtml(b.findings, 'Démarrage rapide, aucun coupable notable.')}
      ${culprits}
      ${b.fastStartup === 1 ? '<p class="faint small">Démarrage rapide actif : seul « Redémarrer » produit une nouvelle mesure.</p>' : ''}`;
  }

  function hardwareHtml(h, throttle) {
    if (!h) return loading('Lecture du matériel…');
    if (h.error) return errorHtml(h.error);
    if (!h.supported) return errorHtml("L'analyse du matériel n'est disponible que sous Windows.");
    const f = h.facts || {};
    const mem = f.memory || [];
    const memText = mem.length
      ? mem.map((m) => `${fmtBytes(m.capacity)} à ${m.configured || '?'} MHz${m.speed && m.speed !== m.configured ? ` (prévue ${m.speed})` : ''}`).join(' · ')
      : 'inconnue';
    const disks = (f.disks || [])
      .map((d) => `${esc(d.name || `Disque ${d.id}`)} — ${esc(d.media || '?')}${d.bus ? ` ${esc(d.bus)}` : ''}${d.system ? ' (Windows)' : ''}${typeof d.wear === 'number' ? `, usure ${esc(d.wear)} %` : ''}${typeof d.temperature === 'number' && d.temperature > 0 ? `, ${esc(d.temperature)} °C` : ''}`)
      .join('<br>');
    let t = '';
    if (throttle?.running) t = `<div class="loading small"><span class="spinner"></span>Test en cours : tous les cœurs sont chargés pendant 5 secondes…</div>`;
    else if (throttle?.error) t = errorHtml(throttle.error);
    else if (throttle?.result) {
      const r = throttle.result;
      const txt = {
        ok: `Aucun bridage : ${r.perfPct} % de la vitesse nominale sous charge${r.effectiveMHz ? ` (≈ ${r.effectiveMHz} MHz)` : ''}.`,
        bride: `Bridé : ${r.perfPct} % seulement sous charge.`,
        batterie: `Sur batterie : ${r.perfPct} % sous charge.`,
        'non-concluant': `Test non concluant : la charge n'a atteint que ${r.loadPct} %. Fermez les programmes lourds et recommencez.`,
        inconnu: 'Windows n\'a pas fourni de mesure de fréquence.',
      }[r.verdict];
      t = `<p class="${r.verdict === 'ok' ? 'ok-text' : 'muted'}">${esc(txt || '')}</p>${r.finding ? findingsHtml([r.finding], '') : ''}`;
    }
    return `
      <dl class="kv card" style="margin-bottom:12px">
        <dt>Processeur</dt><dd>${esc(f.cpu?.name || 'inconnu')}${f.cpu?.cores ? ` · ${esc(f.cpu.cores)} cœurs / ${esc(f.cpu.threads)} threads` : ''}</dd>
        <dt>Mémoire</dt><dd>${esc(memText)}${f.memorySlots ? ` · ${esc(mem.length)} barrette(s) sur ${esc(f.memorySlots)} emplacement(s)` : ''}</dd>
        <dt>Disques</dt><dd>${disks || 'inconnus'}</dd>
        <dt>Carte graphique</dt><dd>${esc((f.gpus || []).map((g) => g.name).join(' · ') || 'inconnue')}</dd>
      </dl>
      ${findingsHtml(h.findings, 'Aucun goulot matériel détecté.')}
      <div class="row" style="margin-top:12px;flex-wrap:wrap">
        <button class="btn" id="throttle-btn" ${throttle?.running ? 'disabled' : ''}>${I.cpu} Tester le bridage du processeur (5 s)</button>
        <span class="faint small">Charge le processeur quelques secondes et mesure sa vitesse réelle. Ne modifie rien.</span>
      </div>
      <div id="throttle-result" style="margin-top:8px">${t}</div>`;
  }

  function healthHtml(h) {
    if (!h) return loading('Lecture des journaux Windows…');
    if (h.error) return errorHtml(h.error);
    if (!h.supported) return errorHtml("L'analyse de santé n'est disponible que sous Windows.");
    const f = h.facts || {};
    const tasks = f.tasks || [];
    const services = f.services || [];
    const list = (items, render) => (items.length ? `<div class="list">${items.map(render).join('')}</div>` : '<p class="faint small">Aucun.</p>');
    return `
      ${findingsHtml(h.findings, `Aucun plantage, écran bleu ni erreur matérielle en ${f.days || 14} jours.`)}
      <details class="card details">
        <summary>Tâches planifiées lancées au démarrage ou à l'ouverture de session (${esc(tasks.length)})</summary>
        ${list(tasks, (t) => `<div class="list-item"><div class="grow"><div class="title">${esc(t.name)} ${t.onBoot ? '<span class="badge">Au démarrage</span>' : '<span class="badge">À l\'ouverture de session</span>'}</div><div class="meta mono ellipsis selectable" title="${esc(t.exe || '')}">${esc(t.exe || '')}</div></div></div>`)}
        <p class="faint small">Pour en désactiver une : Planificateur de tâches > ${esc('Bibliothèque')} > clic droit sur la tâche > Désactiver.</p>
      </details>
      <details class="card details">
        <summary>Services d'autres éditeurs en démarrage automatique (${esc(services.length)})</summary>
        ${list(services, (s) => `<div class="list-item"><div class="grow"><div class="title">${esc(s.display || s.name)} <span class="badge ${s.state === 'Running' ? 'ok' : ''}">${s.state === 'Running' ? 'En cours' : esc(s.state)}</span></div><div class="meta mono ellipsis selectable" title="${esc(s.path)}">${esc(s.path)}</div></div></div>`)}
      </details>`;
  }

  function render() {
    if (!alive || !currentRoot) return;
    const s = window.__deepState;
    currentRoot.querySelector('#deep-boot').innerHTML = s.started ? bootHtml(s.boot) : '';
    currentRoot.querySelector('#deep-hardware').innerHTML = s.started ? hardwareHtml(s.hardware, s.throttle) : '';
    currentRoot.querySelector('#deep-health').innerHTML = s.started ? healthHtml(s.health) : '';
    currentRoot.querySelectorAll('.deep-section').forEach((el) => {
      el.hidden = !s.started;
    });
    currentRoot.querySelector('#deep-intro').hidden = s.started;
    // Après un aller-retour sur une autre page, le bouton reste bloqué tant que l'analyse tourne.
    const run = currentRoot.querySelector('#deep-run');
    if (run && !run.querySelector('.spinner')) run.disabled = Boolean(s.running);
    const btn = currentRoot.querySelector('#throttle-btn');
    if (btn) btn.addEventListener('click', runThrottle);
  }

  async function part(key, fn) {
    const s = window.__deepState;
    try {
      s[key] = await call(fn);
    } catch (err) {
      s[key] = { error: err.message };
    }
    render();
  }

  async function runAll(button) {
    const s = window.__deepState;
    if (s.running) return;
    const restore = busy(button, 'Analyse…');
    Object.assign(s, { started: true, running: true, boot: null, hardware: null, health: null, throttle: null });
    render();
    await Promise.all([part('boot', window.api.deep.boot), part('hardware', window.api.deep.hardware), part('health', window.api.deep.health)]);
    s.running = false;
    s.at = Date.now();
    restore();
    render();
  }

  async function runThrottle() {
    const s = window.__deepState;
    if (s.throttle?.running) return;
    s.throttle = { running: true };
    render();
    try {
      s.throttle = { result: await call(window.api.deep.throttle) };
    } catch (err) {
      s.throttle = { error: err.message };
      toast(err.message, 'error');
    }
    render();
  }

  window.__deepState = window.__deepState || { started: false };

  window.Pages = window.Pages || {};
  window.Pages.deep = {
    title: 'Analyse approfondie',
    mount(root) {
      alive = true;
      currentRoot = root;
      root.innerHTML = `
        <div class="page-header">
          <div><h1>Analyse approfondie</h1><p>Ce qui ralentit vraiment votre PC, mesuré par Windows lui-même. Lecture seule : rien n'est modifié.</p></div>
          <div class="page-actions"><button class="btn btn-primary" id="deep-run">${I.radar} Lancer l'analyse approfondie</button></div>
        </div>
        <div class="card empty" id="deep-intro">${I.search}<div>Démarrage, matériel, santé du système : l'analyse prend 20 à 60 secondes.<br>Lancez OptiPC en administrateur pour des résultats complets.</div></div>
        <section class="deep-section" hidden><h2 class="section-title">${I.clock} Démarrage</h2><div id="deep-boot"></div></section>
        <section class="deep-section" hidden><h2 class="section-title">${I.cpu} Matériel</h2><div id="deep-hardware"></div></section>
        <section class="deep-section" hidden><h2 class="section-title">${I.shield} Santé et démarrage caché</h2><div id="deep-health"></div></section>`;
      root.querySelector('#deep-run').addEventListener('click', (e) => runAll(e.currentTarget));
      render();
    },
    unmount() {
      alive = false;
      currentRoot = null;
    },
  };
})();
