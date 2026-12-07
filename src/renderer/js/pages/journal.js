'use strict';

(function () {
  const { esc, call, toast, loading, busy, fmtDate, fmtNum, confirmDialog } = window.U;
  const I = window.Icons;

  let alive = false;

  const sec = (ms) => (typeof ms === 'number' ? `${Math.round(ms / 1000)} s` : '–');

  /** Affiche un écart en %, en vert s'il va dans le bon sens. */
  function delta(pct, higherIsBetter) {
    if (typeof pct !== 'number' || pct === 0) return '';
    const good = higherIsBetter ? pct > 0 : pct < 0;
    return ` <span class="delta ${good ? 'good' : 'bad'}">${pct > 0 ? '+' : ''}${esc(pct)} %</span>`;
  }

  function verdictHtml(c) {
    const range = typeof c.beforeMs === 'number' && typeof c.afterMs === 'number' ? ` (${sec(c.beforeMs)} → ${sec(c.afterMs)})` : '';
    const confidence = c.reliable ? '' : c.samples ? ` · à confirmer (${c.samples.before} démarrage(s) avant, ${c.samples.after} après)` : '';
    switch (c.verdict) {
      case 'gain': return `<span class="badge ok verdict">Démarrage ${esc(c.deltaPct)} %</span><span class="faint small">${esc(range + confidence)}</span>`;
      case 'perte': return `<span class="badge critical verdict">Démarrage +${esc(c.deltaPct)} %</span><span class="faint small">${esc(range + confidence)}</span>`;
      case 'neutre': return `<span class="badge verdict">Sans effet mesurable</span><span class="faint small">${esc(range + confidence)}</span>`;
      default: return '<span class="badge verdict">En attente</span><span class="faint small">Redémarrez le PC (« Redémarrer », pas « Arrêter ») pour mesurer l\'effet.</span>';
    }
  }

  function render(root, data) {
    const box = root.querySelector('#journal-content');
    const measures = [...data.measures].reverse();
    const table = measures.length
      ? `<div class="table-wrap"><table>
          <thead><tr><th>Date</th><th>Processeur</th><th>Écriture disque</th><th>Dernier démarrage</th><th>Mémoire libre</th></tr></thead>
          <tbody>${measures
            .map(
              (m) => `<tr>
                <td>${esc(fmtDate(m.at))}${m.label ? `<div class="faint small">${esc(m.label)}</div>` : ''}</td>
                <td>${esc(fmtNum(m.values.cpuMBs))} Mo/s${delta(m.delta?.cpuMBs, true)}</td>
                <td>${m.values.diskMBs == null ? '–' : `${esc(fmtNum(m.values.diskMBs))} Mo/s`}${delta(m.delta?.diskMBs, true)}</td>
                <td>${esc(sec(m.values.lastBootMs))}${delta(m.delta?.lastBootMs, false)}</td>
                <td>${esc(fmtNum(m.values.freeMemMB))} Mo</td>
              </tr>`,
            )
            .join('')}</tbody></table></div>
          <p class="faint small">Les écarts sont calculés par rapport à la première mesure (référence). Plus haut = mieux pour le processeur et le disque ; plus bas = mieux pour le démarrage.</p>`
      : `<div class="card empty compact">${I.clock}<div>Aucune mesure pour l'instant. Cliquez sur « Mesurer maintenant » pour enregistrer la référence.</div></div>`;

    const changes = [...data.changes].reverse();
    const changeList = changes.length
      ? `<div class="list">${changes
          .map((c, i) => {
            const canRevert = c.action === 'tweaks:apply' && !c.reverted && c.reliable && (c.verdict === 'neutre' || c.verdict === 'perte');
            return `<div class="list-item">
              <div class="grow">
                <div class="title">${esc(c.label || c.action)}${c.reverted ? ' <span class="badge">Annulé depuis</span>' : ''}${c.grouped ? ' <span class="badge" title="Fait sans redémarrage entre eux : leur effet est mesuré ensemble">Mesuré avec d\'autres changements</span>' : ''}</div>
                <div class="desc">${esc(fmtDate(c.at))}</div>
                <div class="row" style="gap:8px;margin-top:4px;flex-wrap:wrap">${verdictHtml(c)}</div>
              </div>
              ${canRevert ? `<button class="btn btn-sm" data-write data-revert="${esc(c.id)}" data-i="${i}">${I.restore} Annuler ce réglage</button>` : ''}
            </div>`;
          })
          .join('')}</div>`
      : `<div class="card empty compact">${I.info}<div>Aucun changement fait par OptiPC pour l'instant.</div></div>`;

    box.innerHTML = `
      <h2 class="section-title">${I.clock} Mesures</h2>
      ${table}
      <h2 class="section-title">${I.tweaks} Changements et effet sur le démarrage</h2>
      ${data.bootsKnown === 0 ? '<p class="faint small">Windows n\'a encore fourni aucun temps de démarrage (droits administrateur requis, ou aucun redémarrage complet récent).</p>' : ''}
      ${changeList}`;

    box.querySelectorAll('[data-revert]').forEach((b) =>
      b.addEventListener('click', async () => {
        const ok = await confirmDialog({ title: 'Annuler ce réglage ?', message: 'Ce réglage n\'a pas amélioré le démarrage. OptiPC remet la valeur d\'origine sauvegardée.', confirmLabel: 'Annuler le réglage' });
        if (!ok) return;
        const restore = busy(b, 'Annulation…');
        try {
          await call(window.api.tweaks.revert, b.dataset.revert);
          toast('Réglage annulé : valeur d\'origine remise.', 'success');
          if (alive) load(root);
        } catch (err) {
          restore();
          toast(err.message, 'error');
        }
      }),
    );
  }

  async function load(root) {
    root.querySelector('#journal-content').innerHTML = loading('Lecture du journal…');
    try {
      const data = await call(window.api.journal.get);
      if (alive) render(root, data);
    } catch (err) {
      if (alive) root.querySelector('#journal-content').innerHTML = `<div class="card empty compact">${I.alert}<div>${esc(err.message)}</div></div>`;
    }
  }

  window.Pages = window.Pages || {};
  window.Pages.journal = {
    title: 'Journal',
    mount(root) {
      alive = true;
      root.innerHTML = `
        <div class="page-header">
          <div><h1>Journal des mesures</h1><p>Chaque optimisation est mesurée : vous voyez le gain réel, pas une promesse.</p></div>
          <div class="page-actions"><button class="btn btn-primary" id="measure-btn" data-write>${I.play} Mesurer maintenant</button></div>
        </div>
        <div class="banner info">${I.info}<div><strong>Mode d'emploi.</strong> 1. Mesurez une première fois (référence). 2. Appliquez des optimisations. 3. Redémarrez au moins 3 fois avec « Redémarrer ». 4. Mesurez à nouveau : OptiPC compare. La mesure dure environ 10 secondes : elle écrit un fichier de test temporaire, aussitôt supprimé (indisponible en lecture seule).</div></div>
        <div id="journal-content"></div>`;
      root.querySelector('#measure-btn').addEventListener('click', async (e) => {
        const restore = busy(e.currentTarget, 'Mesure…');
        try {
          await call(window.api.journal.measure);
          toast('Mesure enregistrée.', 'success');
          if (alive) await load(root);
        } catch (err) {
          toast(err.message, 'error');
        } finally {
          restore();
        }
      });
      load(root);
    },
    unmount() {
      alive = false;
    },
  };
})();
