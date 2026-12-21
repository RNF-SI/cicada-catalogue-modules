'use strict';

(() => {
  const VALID_COLORS = new Set(['primary', 'salmon', 'terra-cotta', 'yellow']);
  const RE_ICON = /^fi-rr-[a-z0-9-]+$/;

  const state = {
    catalog: null,
    modules: [],
    categories: [],
    query: '',
    category: 'all',
    officialOnly: false,
    activeModule: null,
    activeInstallTab: 'cicada',
    selectedVersions: {},
  };

  const els = {
    heroCount: document.getElementById('hero-module-count'),
    heroUpdated: document.getElementById('hero-updated-at'),
    searchInput: document.getElementById('search-input'),
    searchClear: document.getElementById('search-clear'),
    officialOnly: document.getElementById('official-only'),
    categoryPills: document.getElementById('category-pills'),
    resultsSummary: document.getElementById('results-summary'),
    catalogState: document.getElementById('catalog-state'),
    modulesGrid: document.getElementById('modules-grid'),
    modalBackdrop: document.getElementById('module-modal-backdrop'),
    modalIcon: document.getElementById('modal-icon'),
    modalTitle: document.getElementById('modal-title'),
    modalSubtitle: document.getElementById('modal-subtitle'),
    modalBody: document.getElementById('modal-body'),
    modalClose: document.getElementById('modal-close'),
    toast: document.getElementById('toast'),
    footerYear: document.getElementById('footer-year'),
  };

  let toastTimer = null;
  let lastFocusedElement = null;

  function safeIcon(icon) {
    return typeof icon === 'string' && RE_ICON.test(icon) ? icon : 'fi-rr-box';
  }

  function safeColor(color) {
    return typeof color === 'string' && VALID_COLORS.has(color) ? color : 'primary';
  }

  function safeUrl(url) {
    if (typeof url !== 'string' || !url.trim()) return null;
    try {
      const parsed = new URL(url, window.location.href);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.href;
      }
    } catch {
      return null;
    }
    return null;
  }

  function formatBytes(bytes) {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '';
    if (bytes >= 1024 * 1024 * 1024) {
      return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} Go`;
    }
    if (bytes >= 1024 * 1024) {
      return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
    }
    return `${Math.round(bytes / 1024)} Ko`;
  }

  function formatDate(iso) {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('fr-FR', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
    }).format(date);
  }

  function createEl(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function createIcon(uiconClass) {
    const icon = document.createElement('i');
    icon.className = `fi ${safeIcon(uiconClass)}`;
    icon.setAttribute('aria-hidden', 'true');
    return icon;
  }

  function createTag(label, variant, iconClass) {
    const tag = createEl('span', `tag tag--${variant}`);
    if (iconClass) {
      tag.appendChild(createIcon(iconClass));
    }
    tag.appendChild(document.createTextNode(label));
    return tag;
  }

  function showToast(message) {
    if (!els.toast) return;
    els.toast.textContent = '';
    els.toast.appendChild(createIcon('fi-rr-check'));
    els.toast.appendChild(document.createTextNode(message));
    els.toast.classList.add('is-visible');
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      els.toast.classList.remove('is-visible');
    }, 2600);
  }

  async function copyToClipboard(text, message) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        document.body.removeChild(area);
      }
      showToast(message || 'Copié dans le presse-papiers');
    } catch {
      showToast('Impossible de copier automatiquement');
    }
  }

  function renderCategoryPills() {
    els.categoryPills.textContent = '';
    const usedIds = new Set(state.modules.map((m) => m.category));

    const allBtn = createEl('button', 'filter-pill', 'Toutes les catégories');
    allBtn.type = 'button';
    allBtn.dataset.category = 'all';
    if (state.category === 'all') allBtn.classList.add('is-active');
    allBtn.addEventListener('click', () => {
      state.category = 'all';
      renderCategoryPills();
      renderModules();
    });
    els.categoryPills.appendChild(allBtn);

    state.categories
      .filter((cat) => usedIds.has(cat.id))
      .forEach((cat) => {
        const btn = createEl('button', 'filter-pill', cat.label);
        btn.type = 'button';
        btn.dataset.category = cat.id;
        if (state.category === cat.id) btn.classList.add('is-active');
        btn.addEventListener('click', () => {
          state.category = cat.id;
          renderCategoryPills();
          renderModules();
        });
        els.categoryPills.appendChild(btn);
      });
  }

  function getFilteredModules() {
    const q = state.query.trim().toLowerCase();
    return state.modules.filter((mod) => {
      if (state.officialOnly && !mod.official) return false;
      if (state.category !== 'all' && mod.category !== state.category) return false;
      if (!q) return true;
      const haystack = [
        mod.name,
        mod.code,
        mod.description,
        mod.category_label,
        mod.maintainer,
        mod.image_ref,
        ...(mod.highlights || []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }

  function buildRuntimeTags(mod) {
    const runtime = mod.runtime || {};
    const tags = [];
    if (runtime.database === 'postgres') {
      tags.push(createTag('PostgreSQL / PostGIS', 'info', 'fi-rr-database'));
    }
    if (runtime.storage === 'volume') {
      tags.push(createTag('Volume persistant', 'warning', 'fi-rr-folder'));
    }
    if (runtime.requires_access) {
      const accessLabel =
        runtime.access_mode === 'resource' ? 'Accès par ressource' : 'Accès sur demande';
      tags.push(createTag(accessLabel, 'warning', 'fi-rr-lock'));
    }
    if (runtime.memory || runtime.cpus) {
      tags.push(
        createTag(`${runtime.memory || '512M'} · ${runtime.cpus || '1.0'} vCPU`, 'muted')
      );
    }
    return tags;
  }

  function buildCardAccordion(title, iconClass, contentNodes) {
    const details = createEl('details', 'card-accordion');
    const summary = createEl('summary', 'card-accordion__summary');

    const labelWrap = createEl('span', 'card-accordion__summary-label');
    labelWrap.appendChild(createIcon(iconClass));
    labelWrap.appendChild(document.createTextNode(title));
    summary.appendChild(labelWrap);

    const chevron = createIcon('fi-rr-angle-small-down');
    chevron.classList.add('card-accordion__chevron');
    summary.appendChild(chevron);
    details.appendChild(summary);

    const content = createEl('div', 'card-accordion__content');
    contentNodes.forEach((node) => content.appendChild(node));
    details.appendChild(content);
    return details;
  }

  function getModuleReleases(mod) {
    const rawList = Array.isArray(mod.releases) && mod.releases.length > 0 ? mod.releases : null;
    if (!rawList) {
      return [
        {
          version: mod.version,
          tag: mod.tag || `v${mod.version}`,
          published_at: mod.published_at || null,
          image_ref: mod.image_ref,
          release_url: mod.release_url || null,
          archive_name: (mod.archive && mod.archive.name) || `${mod.code}-${mod.version}.tar.gz`,
          archive_url: (mod.archive && mod.archive.url) || null,
          archive_sha256_url: (mod.archive && mod.archive.sha256_url) || null,
          archive_size_bytes:
            mod.archive && typeof mod.archive.size_bytes === 'number'
              ? mod.archive.size_bytes
              : null,
        },
      ];
    }
    return rawList.map((rel, idx) => {
      const ver = rel.version || mod.version;
      const isLatest = idx === 0;
      return {
        version: ver,
        tag: rel.tag || `v${ver}`,
        published_at: rel.published_at || (isLatest ? mod.published_at : null) || null,
        image_ref: rel.image_ref || mod.image_ref,
        release_url: rel.release_url || (isLatest ? mod.release_url : null) || null,
        archive_name:
          rel.archive_name ||
          (isLatest && mod.archive && mod.archive.name) ||
          `${mod.code}-${ver}.tar.gz`,
        archive_url: rel.archive_url || (isLatest && mod.archive && mod.archive.url) || null,
        archive_sha256_url:
          rel.archive_sha256_url ||
          (isLatest && mod.archive && mod.archive.sha256_url) ||
          null,
        archive_size_bytes:
          typeof rel.archive_size_bytes === 'number'
            ? rel.archive_size_bytes
            : isLatest && mod.archive && typeof mod.archive.size_bytes === 'number'
              ? mod.archive.size_bytes
              : null,
      };
    });
  }

  function getSelectedRelease(mod) {
    const releases = getModuleReleases(mod);
    const wanted = state.selectedVersions[mod.code];
    if (wanted) {
      const found = releases.find((r) => r.version === wanted);
      if (found) return found;
    }
    return releases[0];
  }

  function createVersionSelector(mod, idPrefix, onChange) {
    const releases = getModuleReleases(mod);
    const selected = getSelectedRelease(mod);

    const wrap = createEl('div', 'version-picker');
    const selectId = `${idPrefix}-${mod.code}`;
    const label = createEl('label', 'version-picker__label', 'Version');
    label.setAttribute('for', selectId);
    wrap.appendChild(label);

    const select = createEl('select', 'version-picker__select');
    select.id = selectId;
    select.setAttribute('aria-label', `Version de ${mod.name}`);

    releases.forEach((rel, idx) => {
      const opt = document.createElement('option');
      opt.value = rel.version;
      const parts = [`v${rel.version}`];
      if (idx === 0) parts.push('(dernière)');
      const sizeStr = formatBytes(rel.archive_size_bytes);
      if (sizeStr) parts.push(`· ${sizeStr}`);
      opt.textContent = parts.join(' ');
      if (rel.version === selected.version) {
        opt.selected = true;
      }
      select.appendChild(opt);
    });

    select.addEventListener('change', () => {
      state.selectedVersions[mod.code] = select.value;
      const nextRel = getSelectedRelease(mod);
      onChange(nextRel);
    });

    wrap.appendChild(select);
    return wrap;
  }

  function buildModuleCard(mod) {
    const card = createEl('article', 'module-card');
    const color = safeColor(mod.ui && mod.ui.color);
    const icon = safeIcon(mod.ui && mod.ui.icon);
    const releases = getModuleReleases(mod);
    let currentRel = getSelectedRelease(mod);

    // En-tête visuel compact de tuile CICADA
    const banner = createEl('div', `module-card__banner module-card__banner--${color}`);
    const iconBox = createEl('span', 'module-card__icon-box');
    iconBox.appendChild(createIcon(icon));
    banner.appendChild(iconBox);

    const badges = createEl('div', 'module-card__badges');
    if (mod.official) {
      badges.appendChild(createTag('Officiel', 'success', 'fi-rr-check'));
    } else {
      badges.appendChild(createTag('Communauté', 'neutral'));
    }
    const versionTag = createTag(`v${currentRel.version}`, 'info');
    badges.appendChild(versionTag);
    banner.appendChild(badges);
    card.appendChild(banner);

    // Corps condensé de la carte
    const body = createEl('div', 'module-card__body');

    const titleGroup = createEl('div', 'module-card__title-group');
    const titleRow = createEl('div', 'module-card__title-row');
    titleRow.appendChild(createEl('h3', 'module-card__title', mod.name));
    if (mod.category_label) {
      titleRow.appendChild(createTag(mod.category_label, 'neutral'));
    }
    titleGroup.appendChild(titleRow);

    const codeRow = createEl('div', 'module-card__code-row');
    codeRow.appendChild(createEl('code', 'module-card__code', mod.code));
    const metaSuffix = createEl('span', '');
    codeRow.appendChild(metaSuffix);
    titleGroup.appendChild(codeRow);
    body.appendChild(titleGroup);

    if (mod.description) {
      body.appendChild(createEl('p', 'module-card__description', mod.description));
    }

    // Accordéon 1 : Points clés & prérequis techniques
    const techNodes = [];
    if (Array.isArray(mod.highlights) && mod.highlights.length > 0) {
      const ul = createEl('ul', 'module-card__highlights');
      mod.highlights.slice(0, 3).forEach((point) => {
        const li = document.createElement('li');
        li.appendChild(createIcon('fi-rr-check'));
        li.appendChild(createEl('span', '', point));
        ul.appendChild(li);
      });
      techNodes.push(ul);
    }

    const runtimeTags = buildRuntimeTags(mod);
    if (runtimeTags.length > 0) {
      const specs = createEl('div', 'module-card__specs');
      runtimeTags.forEach((t) => specs.appendChild(t));
      techNodes.push(specs);
    }

    if (techNodes.length > 0) {
      body.appendChild(buildCardAccordion('Fonctionnalités & prérequis', 'fi-rr-list-check', techNodes));
    }

    // Accordéon 2 : Image GHCR & liens (SHA-256, code source)
    const ghcrNodes = [];
    const ghcrBox = createEl('div', 'ghcr-box');
    const ghcrWrap = createEl('div', 'ghcr-box__code-wrap');
    ghcrWrap.appendChild(createEl('span', 'ghcr-box__label', 'Image GHCR'));
    const ghcrRefEl = createEl('code', 'ghcr-box__ref', currentRel.image_ref);
    ghcrWrap.appendChild(ghcrRefEl);
    ghcrBox.appendChild(ghcrWrap);

    const copyBtn = createEl('button', 'btn btn--subtle btn--sm');
    copyBtn.type = 'button';
    copyBtn.appendChild(createIcon('fi-rr-copy'));
    copyBtn.appendChild(document.createTextNode('Copier'));
    copyBtn.addEventListener('click', () => {
      copyToClipboard(currentRel.image_ref, `Référence GHCR copiée : ${currentRel.image_ref}`);
    });
    ghcrBox.appendChild(copyBtn);
    ghcrNodes.push(ghcrBox);

    const links = createEl('div', 'module-card__links');
    ghcrNodes.push(links);

    body.appendChild(buildCardAccordion('Image GHCR & sources', 'fi-rr-box', ghcrNodes));
    card.appendChild(body);

    // Pied de carte condensé avec sélecteur de version (si plusieurs releases) + actions directes
    const footer = createEl('div', 'module-card__footer');
    const actions = createEl('div', 'module-card__actions');

    const syncCardForRelease = (rel) => {
      currentRel = rel;
      versionTag.textContent = `v${rel.version}`;

      const publishedDate = formatDate(rel.published_at);
      if (publishedDate) {
        metaSuffix.textContent = `· ${publishedDate}`;
        metaSuffix.hidden = false;
      } else if (mod.license) {
        metaSuffix.textContent = `· ${mod.license}`;
        metaSuffix.hidden = false;
      } else {
        metaSuffix.textContent = '';
        metaSuffix.hidden = true;
      }

      ghcrRefEl.textContent = rel.image_ref;

      links.textContent = '';
      const shaUrl = safeUrl(rel.archive_sha256_url);
      if (shaUrl) {
        const shaLink = createEl('a');
        shaLink.href = shaUrl;
        shaLink.target = '_blank';
        shaLink.rel = 'noopener noreferrer';
        shaLink.appendChild(createIcon('fi-rr-shield-check'));
        shaLink.appendChild(document.createTextNode('Empreinte SHA-256'));
        links.appendChild(shaLink);
      }

      const relUrl = safeUrl(rel.release_url);
      if (relUrl) {
        const relLink = createEl('a');
        relLink.href = relUrl;
        relLink.target = '_blank';
        relLink.rel = 'noopener noreferrer';
        relLink.appendChild(createIcon('fi-rr-document'));
        relLink.appendChild(document.createTextNode('Notes de version'));
        links.appendChild(relLink);
      }

      const repoUrl = safeUrl(mod.repository_url);
      if (repoUrl) {
        const repoLink = createEl('a');
        repoLink.href = repoUrl;
        repoLink.target = '_blank';
        repoLink.rel = 'noopener noreferrer';
        repoLink.appendChild(createIcon('fi-rr-code-branch'));
        repoLink.appendChild(document.createTextNode('Code source'));
        links.appendChild(repoLink);
      }
      links.hidden = links.childElementCount === 0;

      actions.textContent = '';
      const archiveUrl = safeUrl(rel.archive_url);
      if (archiveUrl) {
        const sizeText = formatBytes(rel.archive_size_bytes);
        const dlBtn = createEl('a', 'btn btn--primary btn--sm');
        dlBtn.href = archiveUrl;
        dlBtn.target = '_blank';
        dlBtn.rel = 'noopener noreferrer';
        dlBtn.appendChild(createIcon('fi-rr-download'));
        dlBtn.appendChild(
          document.createTextNode(sizeText ? `Télécharger (${sizeText})` : 'Télécharger .tar.gz')
        );
        actions.appendChild(dlBtn);
      }

      const detailsBtn = createEl('button', 'btn btn--stroked btn--sm');
      detailsBtn.type = 'button';
      detailsBtn.appendChild(createIcon('fi-rr-info'));
      detailsBtn.appendChild(document.createTextNode('Détails'));
      detailsBtn.addEventListener('click', () => openModal(mod));
      actions.appendChild(detailsBtn);
    };

    if (releases.length > 1) {
      footer.appendChild(createVersionSelector(mod, 'card-ver', syncCardForRelease));
    }
    footer.appendChild(actions);
    card.appendChild(footer);

    syncCardForRelease(currentRel);

    return card;
  }

  function renderModules() {
    const filtered = getFilteredModules();
    const total = state.modules.length;
    const countLabel =
      filtered.length === total
        ? `${total} module${total > 1 ? 's' : ''} disponible${total > 1 ? 's' : ''}`
        : `${filtered.length} module${filtered.length > 1 ? 's' : ''} sur ${total}`;
    els.resultsSummary.textContent = countLabel;

    els.modulesGrid.textContent = '';

    if (filtered.length === 0) {
      els.modulesGrid.hidden = true;
      els.catalogState.hidden = false;
      els.catalogState.textContent = '';
      els.catalogState.appendChild(createIcon('fi-rr-search'));
      els.catalogState.appendChild(createEl('h3', '', 'Aucun module ne correspond à votre recherche'));
      els.catalogState.appendChild(
        createEl('p', '', 'Essayez un autre mot-clé ou réinitialisez les filtres.')
      );
      const resetBtn = createEl('button', 'btn btn--stroked', 'Réinitialiser les filtres');
      resetBtn.type = 'button';
      resetBtn.addEventListener('click', () => {
        state.query = '';
        state.category = 'all';
        state.officialOnly = false;
        els.searchInput.value = '';
        els.searchClear.hidden = true;
        els.officialOnly.checked = false;
        renderCategoryPills();
        renderModules();
      });
      els.catalogState.appendChild(resetBtn);
      return;
    }

    els.catalogState.hidden = true;
    els.modulesGrid.hidden = false;
    filtered.forEach((mod) => {
      els.modulesGrid.appendChild(buildModuleCard(mod));
    });
  }

  function createCommandBlock(codeText, copyLabel) {
    const wrap = createEl('div', 'code-block');
    const pre = createEl('pre', '', codeText);
    wrap.appendChild(pre);

    const btn = createEl('button', 'code-block__copy');
    btn.type = 'button';
    btn.appendChild(createIcon('fi-rr-copy'));
    btn.appendChild(document.createTextNode('Copier'));
    btn.addEventListener('click', () => {
      copyToClipboard(codeText, copyLabel || 'Commande copiée');
    });
    wrap.appendChild(btn);
    return wrap;
  }

  function renderInstallTabContent(container, mod, tab, rel) {
    container.textContent = '';
    const activeRel = rel || getSelectedRelease(mod);
    const archiveName = activeRel.archive_name || `${mod.code}-${activeRel.version}.tar.gz`;

    if (tab === 'cicada') {
      container.appendChild(
        createEl(
          'p',
          '',
          'L’installation se fait directement depuis votre instance CICADA, sans copier-coller de référence :'
        )
      );
      const steps = createEl('ol', 'guide-card__steps');
      steps.style.marginBottom = '12px';
      [
        'Connectez-vous en super administrateur et ouvrez Administration › Modules.',
        `Repérez « ${mod.name} » dans le catalogue des modules et choisissez la version souhaitée (v${activeRel.version}).`,
        'Cliquez sur Télécharger : CICADA récupère l’image officielle et installe automatiquement le module.',
      ].forEach((step) => {
        steps.appendChild(createEl('li', '', step));
      });
      container.appendChild(steps);

      const note = createEl('p', '');
      note.style.color = 'var(--gray-dark)';
      note.style.fontSize = '13px';
      note.style.margin = '0';
      note.textContent = `Compatibilité minimale : CICADA v${mod.min_cicada_version || '0.1.0'} · Image officielle : ${activeRel.image_ref}`;
      container.appendChild(note);
      return;
    }

    if (tab === 'docker') {
      container.appendChild(
        createEl('p', '', 'Téléchargez l’image depuis GitHub Container Registry sur le serveur hébergeant CICADA :')
      );
      const cmds = [
        `# Version figée v${activeRel.version} (recommandé en production)`,
        `docker pull ${activeRel.image_ref}`,
        ``,
        `# Ou dernière version stable`,
        `docker pull ${mod.image_latest_ref}`,
      ].join('\n');
      container.appendChild(createCommandBlock(cmds, 'Commandes docker pull copiées'));
      return;
    }

    container.appendChild(
      createEl('p', '', `Pour un serveur sans accès direct à GHCR, importez l’archive de la version v${activeRel.version} téléchargée depuis la GitHub Release :`)
    );
    const offlineCmds = [
      `# 1. Vérifier l'intégrité (optionnel mais recommandé)`,
      `sha256sum -c ${archiveName}.sha256`,
      ``,
      `# 2. Charger l'image dans le démon Docker local`,
      `docker load -i ${archiveName}`,
      ``,
      `# 3. Dans CICADA : Administration › Modules › Image locale`,
    ].join('\n');
    container.appendChild(createCommandBlock(offlineCmds, 'Commandes hors-ligne copiées'));
  }

  function renderModalBody(mod) {
    els.modalBody.textContent = '';
    const releases = getModuleReleases(mod);
    const selectedRel = getSelectedRelease(mod);
    els.modalSubtitle.textContent = `${mod.repository} · v${selectedRel.version}`;

    // Description & badges
    const intro = createEl('div');
    const tagsRow = createEl('div', 'module-card__specs');
    tagsRow.style.marginBottom = '10px';
    if (mod.official) {
      tagsRow.appendChild(createTag('Officiel', 'success', 'fi-rr-check'));
    }
    if (mod.category_label) {
      tagsRow.appendChild(createTag(mod.category_label, 'neutral'));
    }
    tagsRow.appendChild(createTag(`v${selectedRel.version}`, 'info'));
    if (mod.license) {
      tagsRow.appendChild(createTag(mod.license, 'muted'));
    }
    intro.appendChild(tagsRow);

    if (mod.description) {
      const p = createEl('p', '', mod.description);
      p.style.margin = '0 0 12px';
      intro.appendChild(p);
    }

    // Sélecteur de version dans la modale si plusieurs releases existent
    if (releases.length > 1) {
      const pickerWrap = createEl('div', 'modal-version-bar');
      pickerWrap.appendChild(
        createVersionSelector(mod, 'modal-ver', () => {
          renderModalBody(mod);
          renderModules();
        })
      );
      intro.appendChild(pickerWrap);
    }

    // Boutons d'action principaux (synchronisés sur la version sélectionnée)
    const actionsRow = createEl('div', 'module-card__actions');
    const archiveUrl = safeUrl(selectedRel.archive_url);
    if (archiveUrl) {
      const sizeText = formatBytes(selectedRel.archive_size_bytes);
      const dl = createEl('a', 'btn btn--primary');
      dl.href = archiveUrl;
      dl.target = '_blank';
      dl.rel = 'noopener noreferrer';
      dl.appendChild(createIcon('fi-rr-download'));
      dl.appendChild(
        document.createTextNode(
          sizeText
            ? `Télécharger v${selectedRel.version} (.tar.gz, ${sizeText})`
            : `Télécharger v${selectedRel.version} (.tar.gz)`
        )
      );
      actionsRow.appendChild(dl);
    }
    const shaUrl = safeUrl(selectedRel.archive_sha256_url);
    if (shaUrl) {
      const sha = createEl('a', 'btn btn--stroked');
      sha.href = shaUrl;
      sha.target = '_blank';
      sha.rel = 'noopener noreferrer';
      sha.appendChild(createIcon('fi-rr-shield-check'));
      sha.appendChild(document.createTextNode('Fichier .sha256'));
      actionsRow.appendChild(sha);
    }
    const ghcrPkg = safeUrl(mod.ghcr_package_url);
    if (ghcrPkg) {
      const pkg = createEl('a', 'btn btn--subtle');
      pkg.href = ghcrPkg;
      pkg.target = '_blank';
      pkg.rel = 'noopener noreferrer';
      pkg.appendChild(createIcon('fi-rr-box'));
      pkg.appendChild(document.createTextNode('Package GHCR'));
      actionsRow.appendChild(pkg);
    }
    intro.appendChild(actionsRow);
    els.modalBody.appendChild(intro);

    // Section Installation (onglets)
    const installSection = createEl('section');
    installSection.appendChild(createEl('h3', 'modal__section-title', `Installer la version v${selectedRel.version}`));

    const tabsBar = createEl('div', 'install-tabs');
    tabsBar.setAttribute('role', 'tablist');
    const tabPanel = createEl('div');
    const tabs = [
      { id: 'cicada', label: 'Dans CICADA', icon: 'fi-rr-apps' },
      { id: 'docker', label: 'Docker pull (GHCR)', icon: 'fi-rr-globe' },
      { id: 'offline', label: 'Archive hors-ligne', icon: 'fi-rr-download' },
    ];

    const renderTabs = () => {
      tabsBar.textContent = '';
      tabs.forEach((tab) => {
        const btn = createEl('button', 'install-tab');
        btn.type = 'button';
        btn.setAttribute('role', 'tab');
        const active = state.activeInstallTab === tab.id;
        btn.setAttribute('aria-selected', String(active));
        if (active) btn.classList.add('is-active');
        btn.appendChild(createIcon(tab.icon));
        btn.appendChild(document.createTextNode(tab.label));
        btn.addEventListener('click', () => {
          state.activeInstallTab = tab.id;
          renderTabs();
          renderInstallTabContent(tabPanel, mod, tab.id, selectedRel);
        });
        tabsBar.appendChild(btn);
      });
    };

    renderTabs();
    renderInstallTabContent(tabPanel, mod, state.activeInstallTab, selectedRel);
    installSection.appendChild(tabsBar);
    installSection.appendChild(tabPanel);
    els.modalBody.appendChild(installSection);

    // Spécifications techniques OCI
    const runtime = mod.runtime || {};
    const specsSection = createEl('section');
    specsSection.appendChild(createEl('h3', 'modal__section-title', 'Spécifications OCI & sécurité'));

    const specsGrid = createEl('div', 'specs-grid');
    const specEntries = [
      ['Code technique', mod.code],
      ['Mainteneur', mod.maintainer || '—'],
      ['Port interne', String(runtime.port || 8080)],
      ['Base de données', runtime.database === 'postgres' ? 'PostgreSQL / PostGIS (schéma dédié)' : 'Aucune'],
      ['Stockage fichiers', runtime.storage === 'volume' ? 'Volume dédié (/module/data)' : 'Aucun'],
      [
        'Contrôle d’accès',
        runtime.requires_access
          ? runtime.access_mode === 'resource'
            ? 'Granulaire par ressource'
            : 'Global au module'
          : 'Ouvert à tous les utilisateurs',
      ],
      ['Ressources', `${runtime.memory || '512M'} RAM · ${runtime.cpus || '1.0'} vCPU`],
      ['CICADA minimal', `v${mod.min_cicada_version || '0.1.0'}`],
    ];

    specEntries.forEach(([label, value]) => {
      const item = createEl('div', 'spec-item');
      item.appendChild(createEl('span', 'spec-item__label', label));
      item.appendChild(createEl('span', 'spec-item__value', value));
      specsGrid.appendChild(item);
    });
    specsSection.appendChild(specsGrid);
    els.modalBody.appendChild(specsSection);

    // Historique des versions
    if (releases.length > 0) {
      const relSection = createEl('section');
      relSection.appendChild(createEl('h3', 'modal__section-title', 'Versions publiées'));
      const list = createEl('ul', 'releases-list');

      releases.forEach((rel, idx) => {
        const isSelected = rel.version === selectedRel.version;
        const li = createEl(
          'li',
          isSelected ? 'releases-list__item releases-list__item--selected' : 'releases-list__item'
        );
        const meta = createEl('div', 'releases-list__meta');
        meta.appendChild(createTag(rel.tag || `v${rel.version}`, idx === 0 ? 'success' : 'muted'));
        const dateStr = formatDate(rel.published_at);
        if (dateStr) {
          meta.appendChild(createEl('span', '', dateStr));
        }
        const sizeStr = formatBytes(rel.archive_size_bytes);
        if (sizeStr) {
          meta.appendChild(createEl('span', 'releases-list__size', `· ${sizeStr}`));
        }
        li.appendChild(meta);

        const relActions = createEl('div', 'releases-list__actions');
        if (releases.length > 1 && !isSelected) {
          const selectBtn = createEl('button', 'releases-list__select-btn', 'Sélectionner');
          selectBtn.type = 'button';
          selectBtn.addEventListener('click', () => {
            state.selectedVersions[mod.code] = rel.version;
            renderModalBody(mod);
            renderModules();
          });
          relActions.appendChild(selectBtn);
        }
        const copyRefBtn = createEl('button', 'releases-list__select-btn', 'Copier GHCR');
        copyRefBtn.type = 'button';
        copyRefBtn.addEventListener('click', () => {
          copyToClipboard(rel.image_ref, `Référence GHCR copiée : ${rel.image_ref}`);
        });
        relActions.appendChild(copyRefBtn);

        const relArchiveUrl = safeUrl(rel.archive_url);
        if (relArchiveUrl) {
          const a = createEl('a', '', '.tar.gz');
          a.href = relArchiveUrl;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          relActions.appendChild(a);
        }
        const relShaUrl = safeUrl(rel.archive_sha256_url);
        if (relShaUrl) {
          const a = createEl('a', '', '.sha256');
          a.href = relShaUrl;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          relActions.appendChild(a);
        }
        const relPageUrl = safeUrl(rel.release_url);
        if (relPageUrl) {
          const a = createEl('a', '', 'Notes');
          a.href = relPageUrl;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          relActions.appendChild(a);
        }
        li.appendChild(relActions);
        list.appendChild(li);
      });

      relSection.appendChild(list);
      els.modalBody.appendChild(relSection);
    }
  }

  function openModal(mod) {
    state.activeModule = mod;
    state.activeInstallTab = 'cicada';
    lastFocusedElement = document.activeElement;

    els.modalIcon.textContent = '';
    els.modalIcon.appendChild(createIcon(mod.ui && mod.ui.icon));
    els.modalTitle.textContent = mod.name;
    els.modalSubtitle.textContent = `${mod.repository} · v${mod.version}`;
    renderModalBody(mod);

    els.modalBackdrop.hidden = false;
    document.body.style.overflow = 'hidden';
    els.modalClose.focus();

    const url = new URL(window.location.href);
    url.searchParams.set('module', mod.code);
    window.history.replaceState({}, '', url);
  }

  function closeModal() {
    if (els.modalBackdrop.hidden) return;
    els.modalBackdrop.hidden = true;
    document.body.style.overflow = '';
    state.activeModule = null;

    const url = new URL(window.location.href);
    if (url.searchParams.has('module')) {
      url.searchParams.delete('module');
      window.history.replaceState({}, '', url);
    }

    if (lastFocusedElement && typeof lastFocusedElement.focus === 'function') {
      lastFocusedElement.focus();
    }
  }

  function renderError(message) {
    els.modulesGrid.hidden = true;
    els.catalogState.hidden = false;
    els.catalogState.textContent = '';
    const box = createEl('div', 'info-block info-block--error');
    const icon = createEl('div', 'info-block__icon');
    icon.appendChild(createIcon('fi-rr-cross-circle'));
    const content = createEl('div', 'info-block__content');
    content.appendChild(createEl('p', 'info-block__title', 'Impossible de charger le catalogue'));
    content.appendChild(createEl('p', 'info-block__text', message));
    box.appendChild(icon);
    box.appendChild(content);
    els.catalogState.appendChild(box);
  }

  async function init() {
    if (els.footerYear) {
      els.footerYear.textContent = String(new Date().getFullYear());
    }

    els.searchInput.addEventListener('input', () => {
      state.query = els.searchInput.value;
      els.searchClear.hidden = !state.query;
      renderModules();
    });

    els.searchClear.addEventListener('click', () => {
      state.query = '';
      els.searchInput.value = '';
      els.searchClear.hidden = true;
      els.searchInput.focus();
      renderModules();
    });

    els.officialOnly.addEventListener('change', () => {
      state.officialOnly = els.officialOnly.checked;
      renderModules();
    });

    els.modalClose.addEventListener('click', closeModal);
    els.modalBackdrop.addEventListener('click', (event) => {
      if (event.target === els.modalBackdrop) {
        closeModal();
      }
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        closeModal();
      }
    });

    try {
      const response = await fetch('./catalog.json', { cache: 'no-cache' });
      if (!response.ok) {
        throw new Error(`Statut HTTP ${response.status}`);
      }
      const data = await response.json();
      if (!data || !Array.isArray(data.modules)) {
        throw new Error('Format de catalog.json invalide.');
      }

      state.catalog = data;
      state.modules = data.modules;
      state.categories = Array.isArray(data.categories) ? data.categories : [];

      const countSpan = els.heroCount.querySelector('span');
      if (countSpan) {
        const n = state.modules.length;
        countSpan.textContent = `${n} module${n > 1 ? 's' : ''} référencé${n > 1 ? 's' : ''}`;
      }

      const updatedSpan = els.heroUpdated.querySelector('span');
      const updatedStr = formatDate(data.generated_at);
      if (updatedSpan && updatedStr) {
        updatedSpan.textContent = `Mis à jour le ${updatedStr}`;
      }

      renderCategoryPills();
      renderModules();

      const requestedCode = new URLSearchParams(window.location.search).get('module');
      if (requestedCode) {
        const target = state.modules.find((m) => m.code === requestedCode);
        if (target) openModal(target);
      }
    } catch (error) {
      renderError(
        `Le fichier catalog.json n'a pas pu être chargé (${error.message}). Si vous ouvrez index.html en local, servez le dossier site/ avec un serveur HTTP (ex. python3 -m http.server -d site 8090).`
      );
    }
  }

  init();
})();
