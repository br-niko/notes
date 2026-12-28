/**
 * E-Ink Notes (Scrapbook Companion)
 * High-contrast, zero-animation note taker with bidirectional GitHub Gist sync.
 */

(function () {
  'use strict';

  // --- STORAGE KEYS ---
  const STORAGE_KEY = 'eink_notes_data';
  const CONFIG_KEY = 'eink_notes_config';
  const DELETED_KEY = 'eink_notes_deleted';

  function getDeletedNotes() {
    try {
      return JSON.parse(localStorage.getItem(DELETED_KEY) || '{}');
    } catch (e) {
      return {};
    }
  }

  function saveDeletedNotes(deleted) {
    try {
      localStorage.setItem(DELETED_KEY, JSON.stringify(deleted));
    } catch (e) {
      console.warn('Erro ao salvar notas apagadas localmente:', e);
    }
  }

  function safeNoteFilename(title) {
    const base = (title || 'note')
      .replace(/[^a-zA-Z0-9_\u00C0-\u017F-]/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80);
    return (base || 'note') + '.md';
  }

  function markNoteDeleted(id, title) {
    const deleted = getDeletedNotes();
    deleted[id] = {
      deleted_at: Date.now(),
      filename: safeNoteFilename(title),
    };
    saveDeletedNotes(deleted);
  }


  // --- STATE ---
  let state = {
    notes: [],
    selectedId: null,
    actionNoteId: null,
    pendingDeleteId: null,
    currentView: 'list', // 'list' | 'detail'
    filterTag: null,
    searchQuery: '',
    viewMode: 'reading', // 'reading' | 'edit'
    isSyncing: false,
    syncQueued: false,
    syncError: null,
    lastSyncTime: null,
  };

  let autoSyncTimer = null;
  let cooldownTimer = null;
  let hasPendingLocalChanges = false;
  const PASSIVE_SYNC_COOLDOWN_MS = 60 * 1000;
  const EDIT_SYNC_COOLDOWN_MS = 10 * 1000;
  const EDIT_DEBOUNCE_MS = 4000;
  const LONG_PRESS_MS = 500;
  const LONG_PRESS_MOVE_THRESHOLD = 10;
  let lastLongPressTime = 0;

  // --- DOM ELEMENTS ---
  const dom = {
    appTitle: document.getElementById('app-title'),
    syncStatus: document.getElementById('sync-status'),
    btnBackToList: document.getElementById('btn-back-to-list'),
    btnNewNote: document.getElementById('btn-new-note'),
    listHeaderActions: document.getElementById('list-header-actions'),
    detailHeaderActions: document.getElementById('detail-header-actions'),
    listStickyControls: document.getElementById('list-sticky-controls'),
    btnToggleSearch: document.getElementById('btn-toggle-search'),
    btnSync: document.getElementById('btn-sync'),
    btnSettings: document.getElementById('btn-settings'),
    searchRow: document.getElementById('search-row'),
    searchInput: document.getElementById('search-input'),
    btnClearSearch: document.getElementById('btn-clear-search'),
    viewList: document.getElementById('view-list'),
    viewDetail: document.getElementById('view-detail'),
    tagsBar: document.getElementById('tags-bar'),
    notesList: document.getElementById('notes-list'),
    btnModeRead: document.getElementById('btn-mode-read'),
    btnModeEdit: document.getElementById('btn-mode-edit'),
    btnPinNote: document.getElementById('btn-pin-note'),
    btnDeleteNote: document.getElementById('btn-delete-note'),
    formatToolbar: document.getElementById('format-toolbar'),
    noteTagsRow: document.getElementById('note-tags-row'),
    readingPane: document.getElementById('reading-pane'),
    editPane: document.getElementById('edit-pane'),
    noteTextarea: document.getElementById('note-textarea'),
    noteStats: document.getElementById('note-stats'),
    noteDate: document.getElementById('note-date'),
    // Settings modal
    modalSettings: document.getElementById('modal-settings'),
    btnCloseSettings: document.getElementById('btn-close-settings'),
    inputGithubToken: document.getElementById('input-github-token'),
    inputGistId: document.getElementById('input-gist-id'),
    settingsStatusMsg: document.getElementById('settings-status-msg'),
    btnSaveSettings: document.getElementById('btn-save-settings'),
    btnSyncNow: document.getElementById('btn-sync-now'),
    btnExportBackup: document.getElementById('btn-export-backup'),
    inputImportBackup: document.getElementById('input-import-backup'),
    // Delete modal
    modalDelete: document.getElementById('modal-delete'),
    deleteModalMsg: document.getElementById('delete-modal-msg'),
    btnCloseDelete: document.getElementById('btn-close-delete'),
    btnCancelDelete: document.getElementById('btn-cancel-delete'),
    btnConfirmDelete: document.getElementById('btn-confirm-delete'),
  };

  // --- CONFIG HELPERS ---
  function getConfig() {
    try {
      return JSON.parse(localStorage.getItem(CONFIG_KEY) || '{}');
    } catch (e) {
      return {};
    }
  }

  function setConfig(cfg) {
    const current = getConfig();
    const updated = Object.assign({}, current, cfg);
    localStorage.setItem(CONFIG_KEY, JSON.stringify(updated));
  }

  // --- TAG UTILITIES ---
  function cleanTag(tag) {
    return (tag || '').replace(/^#+/, '').trim();
  }

  function extractTags(markdown) {
    if (!markdown) return [];
    // Remove blocos de código (```...```) e código inline (`...`)
    // Remove também tags HTML (<...>) para evitar que atributos como style="color: #ed1651;" sejam lidos como tags
    const withoutCode = markdown
      .replace(/```[\s\S]*?(?:```|$)/g, "")
      .replace(/`[^`\n]*`/g, "")
      .replace(/<[^>]*>/g, "");

    const regex = /(?:^|\s)#([a-zA-Z0-9_\u00C0-\u017F-]+)/g;
    const tags = new Set();
    let m;
    while ((m = regex.exec(withoutCode)) !== null) {
      const tag = m[1].toLowerCase();
      // Ignora apenas dígitos (ex: #123)
      if (/^\d+$/.test(tag)) continue;
      // Ignora códigos de cores hexadecimais (ex: #fff, #ffffff, #231f20, #ed1651)
      if (/^[0-9a-f]{3}$/i.test(tag) || /^[0-9a-f]{6}$/i.test(tag) || /^[0-9a-f]{8}$/i.test(tag)) continue;
      tags.add(tag); // Salva sem o '#'
    }
    return Array.from(tags);
  }

  function extractFirstHeadingOrTitle(markdown, fallback) {
    if (!markdown) return fallback || 'Nova Nota';
    const lines = markdown.split('\n');
    for (const l of lines) {
      const trimmed = l.trim();
      if (/^#{1,6}\s+/.test(trimmed)) {
        const title = trimmed.replace(/^#+\s*/, '').trim();
        if (title) return title;
      }
    }
    for (const l of lines) {
      const trimmed = l.trim();
      const withoutTags = trimmed.replace(/(?:^|\s)#[a-zA-Z0-9_\u00C0-\u017F-]+/g, '').trim();
      if (withoutTags && !withoutTags.startsWith('![') && !withoutTags.startsWith('<img')) {
        return withoutTags.slice(0, 60);
      }
    }
    return fallback || 'Nova Nota';
  }

  function renderMarkdown(markdown) {
    if (!markdown) return '<p style="color: #888888; font-style: italic;">Nota vazia. Clique em Editar para escrever...</p>';

    let taskIdx = 0;
    const lines = markdown.split('\n');
    let inList = false;
    let inCode = false;
    let codeBuffer = [];
    const out = [];

    for (let i = 0; i < lines.length; i++) {
      let line = lines[i];

      // Code blocks
      if (line.trim().startsWith('```')) {
        if (inCode) {
          out.push('<pre><code>' + escapeHtml(codeBuffer.join('\n')) + '</code></pre>');
          codeBuffer = [];
          inCode = false;
        } else {
          if (inList) { out.push('</ul>'); inList = false; }
          inCode = true;
        }
        continue;
      }

      if (inCode) {
        codeBuffer.push(line);
        continue;
      }

      // Checklists: - [ ] or - [x]
      const taskMatch = line.match(/^(\s*)-\s*\[([ xX])\]\s*(.*)$/);
      if (taskMatch) {
        if (!inList) { out.push('<ul>'); inList = true; }
        const isChecked = taskMatch[2].toLowerCase() === 'x';
        const taskText = parseInlineMarkdown(taskMatch[3]);
        const curIdx = taskIdx++;
        out.push(
          `<li class="task-item ${isChecked ? 'checked' : ''}">` +
            `<input type="checkbox" class="task-checkbox" data-task-idx="${curIdx}" ${isChecked ? 'checked' : ''}>` +
            `<span>${taskText}</span>` +
          `</li>`
        );
        continue;
      }

      // Bullet lists: - or *
      const listMatch = line.match(/^(\s*)[-*]\s+(.*)$/);
      if (listMatch) {
        if (!inList) { out.push('<ul>'); inList = true; }
        out.push(`<li>${parseInlineMarkdown(listMatch[2])}</li>`);
        continue;
      }

      // Close list if line is not a list item
      if (inList) {
        out.push('</ul>');
        inList = false;
      }

      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }

      // Headings
      if (trimmed.startsWith('### ')) {
        out.push(`<h3>${parseInlineMarkdown(trimmed.slice(4))}</h3>`);
      } else if (trimmed.startsWith('## ')) {
        out.push(`<h2>${parseInlineMarkdown(trimmed.slice(3))}</h2>`);
      } else if (trimmed.startsWith('# ')) {
        out.push(`<h1>${parseInlineMarkdown(trimmed.slice(2))}</h1>`);
      } else if (trimmed.startsWith('> ')) {
        out.push(`<blockquote>${parseInlineMarkdown(trimmed.slice(2))}</blockquote>`);
      } else if (trimmed === '---' || trimmed === '***') {
        out.push('<hr>');
      } else {
        out.push(`<p>${parseInlineMarkdown(line)}</p>`);
      }
    }

    if (inList) out.push('</ul>');
    if (inCode) out.push('<pre><code>' + escapeHtml(codeBuffer.join('\n')) + '</code></pre>');

    return out.join('\n');
  }

  function parseInlineMarkdown(text) {
    if (!text) return '';
    let t = escapeHtml(text);

    // Images: ![alt](url)
    t = t.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img src="$2" alt="$1">');

    // Links: [text](url)
    t = t.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');

    // Bold: **text** or __text__
    t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

    // Italic: *text* or _text_
    t = t.replace(/\*([^*]+)\*/g, '<em>$1</em>');

    // Inline code: `code` (guarda em placeholder para tags internas nao virarem spans)
    const codeSnippets = [];
    t = t.replace(/`([^`]+)`/g, (match, codeContent) => {
      codeSnippets.push(codeContent);
      return `___INLINE_CODE_${codeSnippets.length - 1}___`;
    });

    // Hashtags: #tag -> mostra apenas o texto da tag, sem o '#' (ignora hex colors e apenas numeros)
    t = t.replace(/(?:^|\s)#([a-zA-Z0-9_\u00C0-\u017F-]+)/g, (match, tagText) => {
      const lower = tagText.toLowerCase();
      if (/^\d+$/.test(lower) || /^[0-9a-f]{3}$/i.test(lower) || /^[0-9a-f]{6}$/i.test(lower) || /^[0-9a-f]{8}$/i.test(lower)) {
        return match;
      }
      return ` <span class="note-card-tag">${escapeHtml(tagText)}</span>`;
    });

    // Restaura inline code
    t = t.replace(/___INLINE_CODE_(\d+)___/g, (match, idx) => {
      return `<code>${codeSnippets[parseInt(idx, 10)]}</code>`;
    });

    return t;
  }

  function escapeHtml(str) {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toggleTaskInMarkdown(markdown, targetIdx) {
    const lines = markdown.split('\n');
    let curIdx = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const match = line.match(/^(\s*-\s*\[)([ xX])(\]\s*.*)$/);
      if (match) {
        if (curIdx === targetIdx) {
          const isChecked = match[2].toLowerCase() === 'x';
          lines[i] = match[1] + (isChecked ? ' ' : 'x') + match[3];
          break;
        }
        curIdx++;
      }
    }
    return lines.join('\n');
  }

  // --- STORAGE / REPOSITORY ---
  function loadNotes() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw !== null) {
        state.notes = JSON.parse(raw);
        const deleted = getDeletedNotes();
        if (Array.isArray(state.notes)) {
          state.notes = state.notes.filter(note => {
            const item = deleted[note.id];
            if (item) {
              const noteTime = new Date(note.updated_at || note.created_at || 0).getTime();
              if ((item.deleted_at || 0) >= noteTime) {
                return false;
              }
            }
            note.tags = extractTags(note.body || note.content || "");
            return true;
          });
        }
      } else {
        createInitialNote();
      }
    } catch (e) {
      console.warn('Erro ao carregar notas:', e);
      state.notes = [];
    }
  }

  function saveNotes(triggerSync = true) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.notes));
    } catch (e) {
      console.error('Falha ao salvar notas no localStorage:', e);
    }

    if (triggerSync) {
      scheduleAutoSync();
    }
  }

  function createInitialNote() {
    const now = new Date().toISOString();
    const note = {
      id: 'note-' + Date.now(),
      title: 'Nova Nota',
      body: '',
      tags: [],
      pinned: false,
      created_at: now,
      updated_at: now,
    };
    state.notes = [note];
    state.selectedId = null; // Nunca abre automaticamente
    state.currentView = 'list';
    saveNotes(false);
  }

  function createNewNote() {
    const now = new Date().toISOString();
    const note = {
      id: 'note-' + Date.now() + '-' + Math.random().toString(36).substring(2, 6),
      title: 'Nova Nota',
      body: '',
      tags: [],
      pinned: false,
      created_at: now,
      updated_at: now,
    };
    state.notes.unshift(note);
    state.selectedId = note.id;
    state.viewMode = 'edit';
    saveNotes(true);
    renderTagsBar();
    renderNotesList();
    showDetailView();
    setTimeout(() => {
      dom.noteTextarea.focus();
    }, 50);
  }

  function openDeleteModal(noteId) {
    const targetId = typeof noteId === 'string' ? noteId : state.selectedId;
    if (!targetId) return;
    const note = state.notes.find(n => n.id === targetId);
    if (!note) return;
    state.pendingDeleteId = targetId;
    const title = note.title ? note.title : 'esta nota';
    if (dom.deleteModalMsg) {
      dom.deleteModalMsg.textContent = `Deseja realmente excluir a nota "${title}"?`;
    }
    if (dom.modalDelete) {
      dom.modalDelete.classList.remove('hidden');
    }
  }

  function closeDeleteModal() {
    state.pendingDeleteId = null;
    if (dom.modalDelete) {
      dom.modalDelete.classList.add('hidden');
    }
    if (state.actionNoteId) {
      setCardAction(null);
    }
  }

  function confirmDeleteNote() {
    const idToDelete = state.pendingDeleteId || state.selectedId;
    if (!idToDelete) return;
    if (autoSyncTimer) {
      clearTimeout(autoSyncTimer);
      autoSyncTimer = null;
    }
    if (cooldownTimer) {
      clearTimeout(cooldownTimer);
      cooldownTimer = null;
    }
    const note = state.notes.find(n => n.id === idToDelete);
    markNoteDeleted(idToDelete, note ? note.title : '');
    state.notes = state.notes.filter(n => n.id !== idToDelete);
    const deletedSelected = state.selectedId === idToDelete;
    if (deletedSelected) {
      state.selectedId = null;
    }
    state.actionNoteId = null;
    state.pendingDeleteId = null;
    closeDeleteModal();
    saveNotes(false);
    renderTagsBar();
    renderNotesList();
    if (deletedSelected || state.currentView === 'detail') {
      showListView();
    }
    // Sincroniza imediatamente com o Gist para persistir a exclusao remota
    hasPendingLocalChanges = true;
    syncWithGitHub(false);
  }

  function togglePinCurrentNote() {
    if (!state.selectedId) return;
    const note = state.notes.find(n => n.id === state.selectedId);
    if (!note) return;
    note.pinned = !note.pinned;
    note.updated_at = new Date().toISOString();
    saveNotes(true);
    render();
  }

  function formatSyncTime(d = new Date()) {
    const pad = n => String(n).padStart(2, "0");
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  let lastSyncTimeMs = 0;

  async function checkGitHubResponse(res, actionName) {
    if (res.ok) return;

    if (res.status === 403) {
      const resetHeader = res.headers.get("x-ratelimit-reset");
      if (resetHeader) {
        const resetDate = new Date(parseInt(resetHeader, 10) * 1000);
        const pad = n => String(n).padStart(2, "0");
        const resetHour = `${pad(resetDate.getHours())}:${pad(resetDate.getMinutes())}`;
        const minsLeft = Math.max(1, Math.ceil((resetDate.getTime() - Date.now()) / 60000));
        throw new Error(`Limite de requisições do GitHub atingido (Rate Limit). O GitHub liberará novamente às ${resetHour} (em ~${minsLeft} min).`);
      }
    }

    const errData = await res.json().catch(() => ({}));
    let msg = errData.message || res.statusText || "Erro desconhecido";
    if (Array.isArray(errData.errors) && errData.errors.length > 0) {
      const details = errData.errors
        .map(e => `${e.field || ''} ${e.code || ''} ${e.message || ''}`.trim())
        .filter(Boolean)
        .join('; ');
      if (details) msg += ` - ${details}`;
    }
    throw new Error(`${actionName} (${res.status}: ${msg})`);
  }

  async function readGistFileContent(file, token) {
    if (!file) return null;
    if (file.truncated && file.raw_url) {
      const res = await fetch(file.raw_url, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      await checkGitHubResponse(res, 'Erro ao baixar arquivo completo do Gist');
      return await res.text();
    }
    return typeof file.content === 'string' ? file.content : null;
  }

  function triggerDirtySync() {
    const cfg = getConfig();
    if (!cfg.githubToken || !cfg.githubToken.trim()) return;
    if (state.isSyncing) {
      state.syncQueued = true;
      return;
    }
    const elapsed = Date.now() - lastSyncTimeMs;
    if (elapsed < EDIT_SYNC_COOLDOWN_MS) {
      const waitMs = Math.max(500, EDIT_SYNC_COOLDOWN_MS - elapsed);
      if (cooldownTimer) clearTimeout(cooldownTimer);
      cooldownTimer = setTimeout(() => {
        cooldownTimer = null;
        if (hasPendingLocalChanges) {
          triggerDirtySync();
        }
      }, waitMs);
      return;
    }
    syncWithGitHub(false);
  }

  function throttledSync(showFeedback = false) {
    if (showFeedback) {
      syncWithGitHub(true);
      return;
    }
    if (hasPendingLocalChanges) {
      triggerDirtySync();
      return;
    }
    const now = Date.now();
    if (state.isSyncing || now - lastSyncTimeMs < PASSIVE_SYNC_COOLDOWN_MS) {
      return;
    }
    syncWithGitHub(false);
  }

  // --- GITHUB SYNC (COMPATÍVEL COM MAILSPRING SCRAPBOOK) ---
  async function syncWithGitHub(showFeedback = false) {
    const cfg = getConfig();
    const token = cfg.githubToken ? cfg.githubToken.trim() : null;

    if (!token) {
      updateSyncStatus('local');
      if (showFeedback) {
        showSettingsStatus('Token do GitHub não configurado. Adicione-o acima.', 'error');
      }
      return;
    }

    if (state.isSyncing) {
      state.syncQueued = true;
      if (showFeedback) showSettingsStatus('Sincronização já em andamento...', '');
      return;
    }

    if (cooldownTimer) {
      clearTimeout(cooldownTimer);
      cooldownTimer = null;
    }

    state.isSyncing = true;
    state.syncError = null;
    lastSyncTimeMs = Date.now();
    updateSyncStatus('sincronizando...');
    if (showFeedback) showSettingsStatus('Conectando ao GitHub...', '');

    let hitRateLimit = false;

    try {
      let gistId = cfg.gistId ? cfg.gistId.trim() : null;

      // 1. Localiza ou cria o Gist "Mailspring Scrapbook Notes Vault"
      if (!gistId) {
        const listRes = await fetch('https://api.github.com/gists', {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
          },
        });
        await checkGitHubResponse(listRes, 'Erro ao listar Gists');
        const gists = await listRes.json();
        const found = gists.find(
          g => g.description === 'Mailspring Scrapbook Notes Vault' ||
               (g.files && g.files['mailspring-notes.json'])
        );
        if (found) {
          gistId = found.id;
          setConfig({ gistId });
          dom.inputGistId.value = gistId;
        }
      }

      // 2. Se já existe, baixa e faz o merge bidirecional
      let mergedNotes = mergeNotes(state.notes, [], getDeletedNotes());
      let gistData = null;
      const remoteFileKeys = new Set();
      let deleted = getDeletedNotes();

      if (gistId) {
        const getRes = await fetch(`https://api.github.com/gists/${gistId}`, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
          },
        });

        await checkGitHubResponse(getRes, 'Erro ao consultar Gist');
        gistData = await getRes.json();
        if (gistData.files) {
          Object.keys(gistData.files).forEach(k => remoteFileKeys.add(k));
        }

        // 2a. Sincroniza registro compartilhado de exclusões (scrapbook-notes-deleted.json)
        deleted = getDeletedNotes();
        const deletedContent = await readGistFileContent(
          gistData.files && gistData.files['scrapbook-notes-deleted.json'],
          token
        );
        if (deletedContent) {
          try {
            const remoteDeleted = JSON.parse(deletedContent);
            if (remoteDeleted && typeof remoteDeleted === 'object') {
              for (const id in remoteDeleted) {
                const rItem = remoteDeleted[id];
                const lItem = deleted[id];
                if (!lItem || (rItem.deleted_at || 0) > (lItem.deleted_at || 0)) {
                  deleted[id] = rItem;
                }
              }
            }
          } catch (e) {
            console.warn('Erro ao decodificar scrapbook-notes-deleted.json remoto:', e);
          }
        }

        // Limpa registros de exclusão com mais de 60 dias para manter o JSON compacto
        const SIXTY_DAYS = 60 * 24 * 60 * 60 * 1000;
        const now = Date.now();
        for (const id in deleted) {
          if (now - (deleted[id].deleted_at || 0) > SIXTY_DAYS) {
            delete deleted[id];
          }
        }
        saveDeletedNotes(deleted);

        // 2b. Mescla notas locais e remotas
        const notesContent = await readGistFileContent(
          gistData.files && gistData.files['mailspring-notes.json'],
          token
        );
        if (notesContent) {
          try {
            const remoteNotes = JSON.parse(notesContent);
            if (Array.isArray(remoteNotes)) {
              mergedNotes = mergeNotes(state.notes, remoteNotes, deleted);
            } else {
              mergedNotes = mergeNotes(state.notes, [], deleted);
            }
          } catch (err) {
            console.warn('Erro ao decodificar JSON remoto:', err);
            mergedNotes = mergeNotes(state.notes, [], deleted);
          }
        } else {
          mergedNotes = mergeNotes(state.notes, [], deleted);
        }
      }

      // Alteracoes ate aqui ja estao no payload; novas edicoes durante o PATCH reativam a flag
      hasPendingLocalChanges = false;

      // 3. Monta o payload de envio (mailspring-notes.json + scrapbook-notes-deleted.json + .md para notas ativas)
      const filesPayload = {
        'mailspring-notes.json': {
          content: JSON.stringify(mergedNotes, null, 2),
        },
        'scrapbook-notes-deleted.json': {
          content: JSON.stringify(deleted, null, 2),
        },
      };

      const activeFilenames = new Set();
      for (const note of mergedNotes.slice(0, 30)) {
        const text = (note.body || note.content || '').trim();
        // O GitHub Gists rejeita com 422 se um arquivo tiver conteudo vazio
        if (text) {
          const safeTitle = safeNoteFilename(note.title);
          activeFilenames.add(safeTitle);
          filesPayload[safeTitle] = {
            content: text,
          };
        }
      }

      // Remove do Gist arquivos .md de notas deletadas (apenas se existirem no Gist remoto para evitar erro 422)
      for (const id in deleted) {
        const item = deleted[id];
        if (
          item &&
          item.filename &&
          item.filename !== 'mailspring-notes.json' &&
          item.filename !== 'scrapbook-notes-deleted.json' &&
          remoteFileKeys.has(item.filename) &&
          !activeFilenames.has(item.filename)
        ) {
          filesPayload[item.filename] = null;
        }
      }

      // 4. Envia para o GitHub
      if (gistId) {
        const updateRes = await fetch(`https://api.github.com/gists/${gistId}`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            description: 'Mailspring Scrapbook Notes Vault',
            files: filesPayload,
          }),
        });

        await checkGitHubResponse(updateRes, 'Erro ao atualizar Gist');
      } else {
        const createRes = await fetch('https://api.github.com/gists', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            description: 'Mailspring Scrapbook Notes Vault',
            public: false,
            files: filesPayload,
          }),
        });

        await checkGitHubResponse(createRes, 'Erro ao criar Gist');
        const created = await createRes.json();
        gistId = created.id;
        setConfig({ gistId });
        dom.inputGistId.value = gistId;
      }

      // Re-mescla com estado local atual e deleted para preservar edicoes/criacoes/exclusoes durante o envio
      const latestDeleted = getDeletedNotes();
      state.notes = mergeNotes(state.notes, mergedNotes, latestDeleted);

      // NUNCA seleciona automaticamente uma nota se o usuário estiver na lista!
      if (state.selectedId && !state.notes.some(n => n.id === state.selectedId)) {
        state.selectedId = null;
        state.currentView = 'list';
      }
      saveNotes(false);

      state.lastSyncTime = formatSyncTime();
      lastSyncTimeMs = Date.now();
      updateSyncStatus(`sync: ${state.lastSyncTime}`, true);
      if (showFeedback) {
        showSettingsStatus('Notas sincronizadas com sucesso com o GitHub!', 'success');
      }
      render();
      if (state.currentView === 'detail' && state.selectedId) {
        if (dom.viewDetail.classList.contains('hidden')) {
          showDetailView();
        }
      } else {
        showListView();
      }
    } catch (err) {
      console.error('Falha de sincronização:', err);
      state.syncError = err.message || 'Erro de conexão';
      hitRateLimit = /rate limit/i.test(state.syncError);
      if (hitRateLimit) {
        updateSyncStatus('limite github');
      } else {
        updateSyncStatus('erro no sync');
      }
      if (dom.syncStatus) {
        dom.syncStatus.title = state.syncError;
      }
      if (showFeedback) {
        showSettingsStatus(`Falha: ${state.syncError}`, 'error');
      }
    } finally {
      state.isSyncing = false;
      if (!hitRateLimit && (state.syncQueued || hasPendingLocalChanges)) {
        state.syncQueued = false;
        setTimeout(() => triggerDirtySync(), 300);
      } else {
        state.syncQueued = false;
      }
    }
  }

  // Merge bidirecional baseado no timestamp mais recente de cada nota e respeitando deletedNotes
  function mergeNotes(localNotes, remoteNotes, deletedNotes = null) {
    const deleted = deletedNotes || getDeletedNotes();
    const map = new Map();

    const isDeleted = (id, timeMs) => {
      const item = deleted[id];
      if (!item) return false;
      return (item.deleted_at || 0) >= timeMs;
    };

    for (const n of localNotes) {
      const nTime = new Date(n.updated_at || n.created_at || 0).getTime();
      if (!isDeleted(n.id, nTime)) {
        map.set(n.id, n);
      }
    }

    for (const r of remoteNotes) {
      const rTime = new Date(r.updated_at || r.created_at || 0).getTime();
      if (isDeleted(r.id, rTime)) {
        continue;
      }

      r.tags = extractTags(r.body || r.content || "");
      if (!map.has(r.id)) {
        map.set(r.id, r);
      } else {
        const l = map.get(r.id);
        const lTime = new Date(l.updated_at || l.created_at || 0).getTime();
        if (rTime > lTime) {
          map.set(r.id, r);
        }
      }
    }

    const list = Array.from(map.values());
    list.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return new Date(b.updated_at || b.created_at).getTime() - new Date(a.updated_at || a.created_at).getTime();
    });
    return list;
  }

  function scheduleAutoSync() {
    hasPendingLocalChanges = true;
    const cfg = getConfig();
    if (!cfg.githubToken) return;

    if (autoSyncTimer) clearTimeout(autoSyncTimer);
    autoSyncTimer = setTimeout(() => {
      autoSyncTimer = null;
      triggerDirtySync();
    }, EDIT_DEBOUNCE_MS);
  }

  function updateSyncStatus(text, isSynced = false) {
    if (!dom.syncStatus) return;
    dom.syncStatus.textContent = text;
    dom.syncStatus.className = 'meta-sync ' + (isSynced ? 'synced' : (text.toLowerCase().includes('sincronizando') ? 'syncing' : ''));
  }

  function showSettingsStatus(msg, type) {
    dom.settingsStatusMsg.textContent = msg;
    dom.settingsStatusMsg.className = 'status-msg ' + (type || '');
    dom.settingsStatusMsg.style.display = msg ? 'block' : 'none';
  }

  // --- FORMAT TOOLBAR ---
  function insertLinkSnippet() {
    const ta = dom.noteTextarea;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const val = ta.value;
    const selected = val.slice(start, end).trim();
    let replacement = '';
    let selStart = 0;
    let selEnd = 0;

    if (selected) {
      if (/^https?:\/\//i.test(selected)) {
        replacement = `[link](${selected})`;
        selStart = start + 1;
        selEnd = start + 5;
      } else {
        replacement = `[${selected}](https://)`;
        selStart = start + replacement.length - 8;
        selEnd = start + replacement.length - 1;
      }
    } else {
      replacement = '[link](https://)';
      selStart = start + 1;
      selEnd = start + 5;
    }

    ta.value = val.slice(0, start) + replacement + val.slice(end);
    ta.focus();
    ta.selectionStart = selStart;
    ta.selectionEnd = selEnd;
    onBodyChange();
  }

  function insertFormatSnippet(prefix, suffix, placeholder) {
    const textarea = dom.noteTextarea;
    if (!textarea) return;

    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const val = textarea.value;
    const selected = val.slice(start, end) || placeholder || '';
    const replacement = prefix + selected + suffix;

    textarea.value = val.slice(0, start) + replacement + val.slice(end);
    textarea.focus();
    textarea.selectionStart = start + prefix.length;
    textarea.selectionEnd = start + prefix.length + selected.length;

    onBodyChange();
  }

  // --- RENDERING ---
  function render() {
    renderTagsBar();
    renderNotesList();
    if (state.currentView === 'detail' && state.selectedId) {
      renderNoteDetail();
    }
  }

  function renderTagsBar() {
    const allTags = new Set();
    for (const n of state.notes) {
      for (const t of (n.tags || [])) {
        const clean = cleanTag(t).toLowerCase();
        if (clean) allTags.add(clean);
      }
    }

    if (allTags.size === 0) {
      dom.tagsBar.style.display = 'none';
      return;
    }

    dom.tagsBar.style.display = 'flex';
    dom.tagsBar.innerHTML = '';

    // "Todas" chip
    const allChip = document.createElement('span');
    allChip.className = 'tag-chip ' + (state.filterTag === null ? 'active' : '');
    allChip.textContent = 'Todas';
    allChip.onclick = () => {
      state.filterTag = null;
      render();
      window.scrollTo(0, 0);
    };
    dom.tagsBar.appendChild(allChip);

    const sorted = Array.from(allTags).sort();
    for (const tag of sorted) {
      const chip = document.createElement('span');
      chip.className = 'tag-chip ' + (state.filterTag === tag ? 'active' : '');
      chip.textContent = tag; // Mostra apenas o texto, sem o '#'
      chip.onclick = () => {
        state.filterTag = state.filterTag === tag ? null : tag;
        render();
        window.scrollTo(0, 0);
      };
      dom.tagsBar.appendChild(chip);
    }
  }

  function setCardAction(noteId) {
    state.actionNoteId = noteId || null;
    if (!dom.notesList) return;
    const cards = dom.notesList.querySelectorAll('.note-card');
    for (const c of cards) {
      const isTarget = Boolean(state.actionNoteId) && c.dataset.noteId === state.actionNoteId;
      c.classList.toggle('note-card-actions-open', isTarget);
      const delBtn = c.querySelector('.note-card-delete-btn');
      if (delBtn) {
        delBtn.classList.toggle('hidden', !isTarget);
      }
    }
  }

  function renderNotesList() {
    const container = dom.notesList;
    container.innerHTML = '';

    let list = [...state.notes];

    // Filter by tag
    if (state.filterTag) {
      const target = state.filterTag.toLowerCase();
      list = list.filter(n =>
        (n.tags || []).some(t => cleanTag(t).toLowerCase() === target)
      );
    }

    // Filter by search query
    if (state.searchQuery) {
      const q = cleanTag(state.searchQuery).toLowerCase();
      list = list.filter(n =>
        (n.title || '').toLowerCase().includes(q) ||
        (n.body || '').toLowerCase().includes(q) ||
        (n.tags || []).some(t => cleanTag(t).toLowerCase().includes(q))
      );
    }

    // Sort: pinned first, then updated_at descending
    list.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return new Date(b.updated_at || b.created_at).getTime() - new Date(a.updated_at || a.created_at).getTime();
    });

    if (list.length === 0) {
      container.innerHTML = '<div class="notes-empty">Nenhuma nota encontrada.</div>';
      return;
    }

    for (const note of list) {
      const isActionOpen = note.id === state.actionNoteId;
      const card = document.createElement('div');
      card.className = 'note-card' + (note.id === state.selectedId ? ' active' : '') + (isActionOpen ? ' note-card-actions-open' : '');
      card.dataset.noteId = note.id;

      const dateStr = formatDate(note.updated_at || note.created_at);
      const snippet = (note.body || '').trim().replace(/^#+\s*/g, '').slice(0, 120);

      const validTags = (note.tags || []).map(t => cleanTag(t)).filter(Boolean);
      card.innerHTML = `
        <div class="note-card-content">
          <div class="note-card-header">
            <div class="note-card-title">
              ${note.pinned ? '<span class="note-card-pin">PIN</span>' : ''}
              <span>${escapeHtml(note.title || 'Nova Nota')}</span>
            </div>
            <span class="note-card-date">${dateStr}</span>
          </div>
          ${validTags.length > 0 ? `
            <div class="note-card-tags">
              ${validTags.map(t => `<span class="note-card-tag">${escapeHtml(t)}</span>`).join('')}
            </div>
          ` : ''}
        </div>
        <button type="button" class="btn btn-icon note-card-delete-btn${isActionOpen ? '' : ' hidden'}" title="Excluir nota" aria-label="Excluir nota">
          <svg class="icon-svg" viewBox="0 0 24 24"><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6"/></svg>
        </button>
      `;

      let longPressTimer = null;
      let startX = 0;
      let startY = 0;
      let suppressClick = false;

      const cancelLongPress = () => {
        if (longPressTimer) {
          clearTimeout(longPressTimer);
          longPressTimer = null;
        }
      };

      const startLongPress = (x, y) => {
        cancelLongPress();
        startX = x;
        startY = y;
        suppressClick = false;
        longPressTimer = setTimeout(() => {
          longPressTimer = null;
          suppressClick = true;
          lastLongPressTime = Date.now();
          setCardAction(note.id);
        }, LONG_PRESS_MS);
      };

      const moveLongPress = (x, y) => {
        if (!longPressTimer) return;
        if (Math.abs(x - startX) > LONG_PRESS_MOVE_THRESHOLD || Math.abs(y - startY) > LONG_PRESS_MOVE_THRESHOLD) {
          cancelLongPress();
        }
      };

      if ('PointerEvent' in window) {
        card.addEventListener('pointerdown', (e) => {
          if (e.pointerType === 'mouse' && e.button !== 0) return;
          if (e.target.closest('.note-card-delete-btn')) return;
          startLongPress(e.clientX, e.clientY);
        });
        card.addEventListener('pointermove', (e) => {
          moveLongPress(e.clientX, e.clientY);
        });
        card.addEventListener('pointerup', cancelLongPress);
        card.addEventListener('pointercancel', cancelLongPress);
        card.addEventListener('pointerleave', (e) => {
          if (e.pointerType === 'mouse') cancelLongPress();
        });
      } else {
        card.addEventListener('touchstart', (e) => {
          if (e.target.closest('.note-card-delete-btn') || e.touches.length !== 1) return;
          startLongPress(e.touches[0].clientX, e.touches[0].clientY);
        }, { passive: true });
        card.addEventListener('touchmove', (e) => {
          if (e.touches.length === 1) {
            moveLongPress(e.touches[0].clientX, e.touches[0].clientY);
          }
        }, { passive: true });
        card.addEventListener('touchend', cancelLongPress);
        card.addEventListener('touchcancel', cancelLongPress);
        card.addEventListener('mousedown', (e) => {
          if (e.button !== 0 || e.target.closest('.note-card-delete-btn')) return;
          startLongPress(e.clientX, e.clientY);
        });
        card.addEventListener('mousemove', (e) => {
          moveLongPress(e.clientX, e.clientY);
        });
        card.addEventListener('mouseup', cancelLongPress);
        card.addEventListener('mouseleave', cancelLongPress);
      }

      card.addEventListener('contextmenu', (e) => e.preventDefault());

      card.onclick = () => {
        if (suppressClick) {
          suppressClick = false;
          return;
        }
        if (state.actionNoteId === note.id) {
          setCardAction(null);
          return;
        }
        if (state.actionNoteId) {
          setCardAction(null);
        }
        state.selectedId = note.id;
        state.viewMode = 'reading';
        showDetailView();
      };

      const deleteBtn = card.querySelector('.note-card-delete-btn');
      if (deleteBtn) {
        const stopProp = (e) => e.stopPropagation();
        deleteBtn.addEventListener('pointerdown', stopProp);
        deleteBtn.addEventListener('touchstart', stopProp, { passive: true });
        deleteBtn.addEventListener('mousedown', stopProp);
        deleteBtn.onclick = (e) => {
          e.stopPropagation();
          openDeleteModal(note.id);
        };
      }

      container.appendChild(card);
    }
  }

  function renderNoteDetail() {
    const note = state.notes.find(n => n.id === state.selectedId);

    if (!note || state.currentView !== 'detail') {
      dom.viewDetail.classList.add('hidden');
      if (dom.detailHeaderActions) dom.detailHeaderActions.classList.add('hidden');
      return;
    }

    dom.viewDetail.classList.remove('hidden');

    // Pin button active state
    dom.btnPinNote.style.background = note.pinned ? '#000000' : '';
    dom.btnPinNote.style.color = note.pinned ? '#ffffff' : '';

    // Mode buttons
    dom.btnModeRead.className = 'btn btn-sm ' + (state.viewMode === 'reading' ? 'active' : '');
    dom.btnModeEdit.className = 'btn btn-sm ' + (state.viewMode === 'edit' ? 'active' : '');

    const noteContent = note.body || note.content || '';

    // Format toolbar
    if (state.viewMode === 'edit') {
      dom.formatToolbar.classList.remove('hidden');
      dom.readingPane.classList.add('hidden');
      dom.editPane.classList.remove('hidden');
      if (document.activeElement !== dom.noteTextarea || dom.noteTextarea.value !== noteContent) {
        if (document.activeElement !== dom.noteTextarea) {
          dom.noteTextarea.value = noteContent;
        }
      }
    } else {
      dom.formatToolbar.classList.add('hidden');
      dom.readingPane.classList.remove('hidden');
      dom.editPane.classList.add('hidden');
      dom.readingPane.innerHTML = renderMarkdown(noteContent);
    }

    // Tags - exibidas sem o caractere '#'
    if (note.tags && note.tags.length > 0) {
      dom.noteTagsRow.innerHTML = note.tags.map(t => `<span class="note-card-tag">${escapeHtml(cleanTag(t))}</span>`).join('');
    } else {
      dom.noteTagsRow.innerHTML = '';
    }

    // Stats
    const words = (note.body || '').trim().split(/\s+/).filter(Boolean).length;
    const chars = (note.body || '').length;
    dom.noteStats.textContent = `${words} palavras · ${chars} caracteres`;
    dom.noteDate.textContent = `Atualizado: ${formatDate(note.updated_at || note.created_at)}`;
  }

  function formatDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return d.toLocaleDateString([], { day: '2-digit', month: 'short' });
  }

  // --- AUTO-CLOSE PARÊNTESES E COLCHETES ---
  const AUTO_CLOSE_PAIRS = {
    '(': ')',
    '[': ']',
  };
  const AUTO_CLOSE_CLOSERS = new Set(Object.values(AUTO_CLOSE_PAIRS));

  function handleTextareaKeydown(e) {
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    const ta = dom.noteTextarea;
    if (!ta) return;

    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const val = ta.value;

    // Auto-fechar "(" -> "()" e "[" -> "[]"
    if (AUTO_CLOSE_PAIRS[e.key]) {
      e.preventDefault();
      const closeChar = AUTO_CLOSE_PAIRS[e.key];
      const selected = val.slice(start, end);
      ta.value = val.slice(0, start) + e.key + selected + closeChar + val.slice(end);
      if (selected.length > 0) {
        ta.selectionStart = start + 1;
        ta.selectionEnd = end + 1;
      } else {
        ta.selectionStart = ta.selectionEnd = start + 1;
      }
      onBodyChange();
      return;
    }

    // Pular sobre ")" ou "]" já existente logo à frente do cursor
    if (AUTO_CLOSE_CLOSERS.has(e.key) && start === end && val[start] === e.key) {
      e.preventDefault();
      ta.selectionStart = ta.selectionEnd = start + 1;
      return;
    }

    // Backspace entre "()" ou "[]" vazios remove o par inteiro
    if (e.key === 'Backspace' && start === end && start > 0) {
      const prevChar = val[start - 1];
      const nextChar = val[start];
      if (AUTO_CLOSE_PAIRS[prevChar] === nextChar) {
        e.preventDefault();
        ta.value = val.slice(0, start - 1) + val.slice(start + 1);
        ta.selectionStart = ta.selectionEnd = start - 1;
        onBodyChange();
      }
    }
  }

  // --- EVENT HANDLERS ---
  function onBodyChange(e) {
    // Fallback para teclados virtuais (Android / E-Ink) onde keydown retorna "Unidentified"
    if (e && e.inputType && e.inputType !== 'insertFromPaste' && e.inputType !== 'historyUndo' && e.inputType !== 'historyRedo') {
      const inserted = e.data;
      const ta = dom.noteTextarea;
      if (ta && inserted && inserted.length === 1 && AUTO_CLOSE_PAIRS[inserted]) {
        const pos = ta.selectionStart;
        if (pos === ta.selectionEnd && pos >= 1 && ta.value[pos - 1] === inserted) {
          const closeChar = AUTO_CLOSE_PAIRS[inserted];
          ta.value = ta.value.slice(0, pos) + closeChar + ta.value.slice(pos);
          ta.selectionStart = ta.selectionEnd = pos;
        }
      }
    }

    const note = state.notes.find(n => n.id === state.selectedId);
    if (!note) return;
    note.body = dom.noteTextarea.value;
    note.tags = extractTags(note.body);
    note.updated_at = new Date().toISOString();

    // Auto-update title from first line
    note.title = extractFirstHeadingOrTitle(note.body, 'Nova Nota');

    saveNotes(true);
    renderTagsBar();
    renderNotesList();

    const words = note.body.trim().split(/\s+/).filter(Boolean).length;
    dom.noteStats.textContent = `${words} palavras · ${note.body.length} caracteres`;
  }

  function showListView() {
    state.currentView = 'list';
    dom.viewList.classList.remove('hidden');
    dom.viewDetail.classList.add('hidden');
    dom.btnBackToList.classList.add('hidden');
    dom.btnNewNote.classList.remove('hidden');
    if (dom.listHeaderActions) dom.listHeaderActions.classList.remove('hidden');
    if (dom.detailHeaderActions) dom.detailHeaderActions.classList.add('hidden');
    if (dom.listStickyControls) dom.listStickyControls.classList.remove('hidden');
    if (dom.appTitle) dom.appTitle.textContent = 'notas';
  }

  function showDetailView() {
    setCardAction(null);
    state.currentView = 'detail';
    dom.viewList.classList.add('hidden');
    dom.viewDetail.classList.remove('hidden');
    dom.btnBackToList.classList.remove('hidden');
    dom.btnNewNote.classList.add('hidden');
    if (dom.listHeaderActions) dom.listHeaderActions.classList.add('hidden');
    if (dom.detailHeaderActions) dom.detailHeaderActions.classList.remove('hidden');
    if (dom.listStickyControls) dom.listStickyControls.classList.add('hidden');
    if (dom.appTitle) dom.appTitle.textContent = 'notas';
    renderNoteDetail();
    if (dom.readingPane) dom.readingPane.scrollTop = 0;
    window.scrollTo(0, 0);
  }

  // --- INITIALIZATION ---
  function init() {
    loadNotes();

    const cfg = getConfig();
    if (cfg.githubToken) {
      dom.inputGithubToken.value = cfg.githubToken;
    }
    if (cfg.gistId) {
      dom.inputGistId.value = cfg.gistId;
    }

    // Attach Header Events
    dom.btnNewNote.onclick = createNewNote;
    dom.btnBackToList.onclick = () => {
      showListView();
      state.selectedId = null;
      render();
    };

    dom.btnToggleSearch.onclick = () => {
      dom.searchRow.classList.toggle('hidden');
      if (!dom.searchRow.classList.contains('hidden')) {
        dom.searchInput.focus();
      }
    };

    dom.searchInput.oninput = (e) => {
      state.searchQuery = e.target.value.trim();
      renderNotesList();
    };

    dom.btnClearSearch.onclick = () => {
      dom.searchInput.value = '';
      state.searchQuery = '';
      renderNotesList();
    };

    dom.btnSync.onclick = () => {
      syncWithGitHub(true);
    };
    if (dom.syncStatus) {
      dom.syncStatus.style.cursor = 'pointer';
      dom.syncStatus.onclick = () => {
        if (state.syncError) {
          alert(`Detalhes do erro de sincronização:\n${state.syncError}`);
        } else {
          syncWithGitHub(true);
        }
      };
    }

    dom.btnSettings.onclick = () => {
      dom.modalSettings.classList.remove('hidden');
      showSettingsStatus('', '');
    };

    dom.btnCloseSettings.onclick = () => {
      dom.modalSettings.classList.add('hidden');
    };

    dom.btnSaveSettings.onclick = async () => {
      const token = dom.inputGithubToken.value.trim();
      const gistId = dom.inputGistId.value.trim();
      setConfig({ githubToken: token, gistId: gistId });
      showSettingsStatus('Salvando e conectando ao GitHub...', '');
      await syncWithGitHub(true);
    };

    dom.btnSyncNow.onclick = async () => {
      await syncWithGitHub(true);
    };

    // Backup Export & Import
    dom.btnExportBackup.onclick = () => {
      const blob = new Blob([JSON.stringify(state.notes, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `notes-backup-${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(url);
    };

    dom.inputImportBackup.onchange = (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const imported = JSON.parse(reader.result);
          if (Array.isArray(imported)) {
            state.notes = imported;
            state.selectedId = null;
            state.currentView = 'list';
            saveNotes(true);
            render();
            showListView();
            showSettingsStatus('Backup restaurado com sucesso!', 'success');
          } else {
            showSettingsStatus('Formato de backup inválido.', 'error');
          }
        } catch (err) {
          showSettingsStatus('Erro ao ler arquivo JSON.', 'error');
        }
      };
      reader.readAsText(file);
    };

    // Detail events
    dom.noteTextarea.onkeydown = handleTextareaKeydown;
    dom.noteTextarea.oninput = onBodyChange;
    dom.btnDeleteNote.onclick = () => openDeleteModal(state.selectedId);
    if (dom.btnCloseDelete) dom.btnCloseDelete.onclick = closeDeleteModal;
    if (dom.btnCancelDelete) dom.btnCancelDelete.onclick = closeDeleteModal;
    if (dom.btnConfirmDelete) dom.btnConfirmDelete.onclick = confirmDeleteNote;
    if (dom.modalDelete) {
      dom.modalDelete.onclick = (e) => {
        if (e.target === dom.modalDelete) closeDeleteModal();
      };
    }

    document.addEventListener('click', (e) => {
      if (!state.actionNoteId) return;
      if (Date.now() - lastLongPressTime < 400) return;
      if (e.target.closest('.note-card')) return;
      if (dom.modalDelete && !dom.modalDelete.classList.contains('hidden')) return;
      setCardAction(null);
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (dom.modalDelete && !dom.modalDelete.classList.contains('hidden')) {
          closeDeleteModal();
        } else if (state.actionNoteId) {
          setCardAction(null);
        }
      }
    });
    dom.btnPinNote.onclick = togglePinCurrentNote;

    dom.btnModeRead.onclick = () => {
      state.viewMode = 'reading';
      renderNoteDetail();
    };

    dom.btnModeEdit.onclick = () => {
      state.viewMode = 'edit';
      renderNoteDetail();
      setTimeout(() => dom.noteTextarea.focus(), 50);
    };

    // Format toolbar actions
    dom.formatToolbar.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-format');
      if (!btn) return;
      const fmt = btn.getAttribute('data-format');
      switch (fmt) {
        case 'bold': insertFormatSnippet('**', '**', 'negrito'); break;
        case 'italic': insertFormatSnippet('*', '*', 'itálico'); break;
        case 'h1': insertFormatSnippet('# ', '', 'Título 1'); break;
        case 'h2': insertFormatSnippet('## ', '', 'Título 2'); break;
        case 'task': insertFormatSnippet('- [ ] ', '', 'Tarefa'); break;
        case 'list': insertFormatSnippet('- ', '', 'Item'); break;
        case 'quote': insertFormatSnippet('> ', '', 'Citação'); break;
        case 'code': insertFormatSnippet('```\n', '\n```', 'código'); break;
        case 'link': insertLinkSnippet(); break;
      }
    });

    // Checkbox click in reading pane
    dom.readingPane.addEventListener('change', (e) => {
      if (e.target && e.target.classList.contains('task-checkbox')) {
        const idx = parseInt(e.target.getAttribute('data-task-idx'), 10);
        const note = state.notes.find(n => n.id === state.selectedId);
        if (note && !isNaN(idx)) {
          note.body = toggleTaskInMarkdown(note.body, idx);
          note.updated_at = new Date().toISOString();
          saveNotes(true);
          renderNoteDetail();
        }
      }
    });

    // Initial view: always start at the list of notes!
    showListView();
    render();

    // Auto-sync initial run
    syncWithGitHub(false);

    // Auto-sync a cada 5 minutos
    setInterval(() => syncWithGitHub(false), 5 * 60 * 1000);

    // Sincronizar com protecao de limite ao focar ou retornar para a aba/tela do e-ink
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        throttledSync(false);
      } else if (hasPendingLocalChanges && !state.isSyncing) {
        syncWithGitHub(false);
      }
    });
    window.addEventListener("focus", () => throttledSync(false));
    window.addEventListener("pagehide", () => {
      if (hasPendingLocalChanges && !state.isSyncing) {
        syncWithGitHub(false);
      }
    });

    // Register Service Worker for offline PWA
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(err => {
        console.warn('SW registration failed:', err);
      });
    }
  }

  window.addEventListener('DOMContentLoaded', init);
})();
