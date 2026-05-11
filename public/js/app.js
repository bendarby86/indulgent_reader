// ═══════════════════════════════════════════
// The Study — Main Application
// ═══════════════════════════════════════════

const App = {
  currentUser: null,
  currentBook: null,
  currentBookId: null,
  currentBookmark: null,
  currentBookmarks: [],
  currentChapter: null,
  epub: null,
  rendition: null,
  currentView: null,
  members: [],
  annotationSse: null,
  booksSse: null,
  totalLocations: 0,
  spineMap: {},
  spineItems: [],
  allBookAnnotations: [],
  selectedCfi: null,
  _selectedText: null,
  highlightsRenderedChapter: null,
  _lastLoadedChapter: null,
  _markerTargetExcerpt: null,
  _markerTargetLocation: null,
  _navigatingFromMarker: false,

  // ── Init ──
  progressSaveTimer: null,
  _scrollbarDragging: false,
   _skipRelocatedCount: 0,
   _skipNextTrackClick: false,
   _locationsGenerated: false,
   _lastTargetLocation: 0,
  _hasSavedProgress: false,
  _resumePct: null,
  currentLocationIndex: 0,
  currentLocationValue: 0,
  lastSavedLocation: null,
  themes: ['theme-light', 'theme-sepia', 'theme-dark'],

  async init() {
    this.patchIframes();
    this.loadTheme();
    this.cacheDOM();
    this.bindEvents();
    this.applyFontSize();
    await this.checkAuth();
  },

   patchIframes() {
     // Prevent epub.js from sandboxing iframes so our injected scripts can run.
     // Must run at init time, before any epub.js rendering.
     // epub.js creates iframes via innerHTML (bypasses createElement), so we
     // need to intercept at multiple levels to strip sandbox SYNCHRONOUSLY
     // before the iframe is added to the DOM and starts loading.
     if (Document.prototype._studyPatched) return;
     Document.prototype._studyPatched = true;

     // Monkey-patch Range setStart / setEnd to silently swallow epub.js
     // CFI resolution errors.  epub.js location-map CFIs contain internal
     // offsets that don't always match the current DOM, causing uncaught
     // IndexSizeError inside requestAnimationFrame callbacks.
     if (!Range.prototype._studyPatched) {
       Range.prototype._studyPatched = true;
       const origSetStart = Range.prototype.setStart;
       const origSetEnd = Range.prototype.setEnd;
       Range.prototype.setStart = function(node, offset) {
         try { origSetStart.call(this, node, offset); } catch {}
       };
       Range.prototype.setEnd = function(node, offset) {
         try { origSetEnd.call(this, node, offset); } catch {}
       };
     }

    // 1. Override createElement / createElementNS
    const origCreateElement = Document.prototype.createElement;
    const origCreateElementNS = Document.prototype.createElementNS;
    Document.prototype.createElement = function(tagName) {
      const el = origCreateElement.apply(this, arguments);
      if (tagName.toLowerCase() === 'iframe') el.removeAttribute('sandbox');
      return el;
    };
    Document.prototype.createElementNS = function(ns, tagName) {
      const el = origCreateElementNS.apply(this, arguments);
      if (tagName.toLowerCase() === 'iframe') el.removeAttribute('sandbox');
      return el;
    };

    // 2. Override appendChild / insertBefore to strip sandbox synchronously
    // before iframes load. Skip <script> and <style> elements — they can't
    // contain iframes, and the browser's internal script handling conflicts
    // with the monkey-patch (causes "Invalid or unexpected token" errors).
    const origAppendChild = Node.prototype.appendChild;
    const origInsertBefore = Node.prototype.insertBefore;
    const stripSandbox = (node) => {
      if (node && node.nodeType === 1) {
        if (node.tagName === 'IFRAME') node.removeAttribute('sandbox');
        for (const iframe of node.querySelectorAll?.('iframe') || []) {
          iframe.removeAttribute('sandbox');
        }
      }
    };
    Node.prototype.appendChild = function(child) {
      if (child && child.nodeType === 1) {
        const tag = child.tagName.toLowerCase();
        if (tag !== 'script' && tag !== 'style') stripSandbox(child);
      }
      return origAppendChild.apply(this, arguments);
    };
    Node.prototype.insertBefore = function(child, ref) {
      if (child && child.nodeType === 1) {
        const tag = child.tagName.toLowerCase();
        if (tag !== 'script' && tag !== 'style') stripSandbox(child);
      }
      return origInsertBefore.apply(this, arguments);
    };

    // 3. Override innerHTML to strip sandbox from parsed HTML strings
    try {
      const innerHTMLDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
      if (innerHTMLDesc) {
        Object.defineProperty(Element.prototype, 'innerHTML', {
          set(value) {
            if (typeof value === 'string' && value.includes('iframe')) {
              value = value.replace(/\s*sandbox="[^"]*"/gi, '');
            }
            return innerHTMLDesc.set.call(this, value);
          },
          get: innerHTMLDesc.get,
          configurable: true,
          enumerable: true
        });
      }
    } catch (e) {
      // innerHTML not configurable in this browser
    }

    // 4. Fallback MutationObserver for any iframes we missed
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node.nodeType === 1) {
            if (node.tagName === 'IFRAME') node.removeAttribute('sandbox');
            for (const iframe of node.querySelectorAll?.('iframe') || []) {
              iframe.removeAttribute('sandbox');
            }
          }
        }
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  },

  loadTheme() {
    const saved = localStorage.getItem('study-theme') || 'theme-light';
    document.body.classList.add(saved);
  },

  cycleTheme() {
    const current = this.themes.find((t) => document.body.classList.contains(t)) || 'theme-light';
    const next = this.themes[(this.themes.indexOf(current) + 1) % this.themes.length];
    document.body.classList.remove(current);
    document.body.classList.add(next);
    localStorage.setItem('study-theme', next);
    this.applyTheme();
  },

  getFontSize() {
    return parseInt(localStorage.getItem('study-fontSize') || '18');
  },

  changeFontSize(delta) {
    const size = Math.min(32, Math.max(12, this.getFontSize() + delta));
    localStorage.setItem('study-fontSize', size);
    this.applyFontSize();
  },

  applyFontSize() {
    const size = this.getFontSize();
    // Apply to epub reader iframe
    const iframes = this.dom.epubReader.querySelectorAll('iframe');
    iframes.forEach((iframe) => {
      try {
        const doc = iframe.contentDocument || iframe.contentWindow.document;
        const body = doc.body;
        body.style.fontSize = size + 'px';
      } catch {}
    });
    // Also apply via CSS custom property
    document.documentElement.style.setProperty('--reader-font-size', size + 'px');
    // Update font size display
    if (this.dom.fontSizeValue) {
      this.dom.fontSizeValue.textContent = size;
    }
    // Re-apply epub theme so the "default" CSS includes the new font size
    this.applyEpubTheme();
  },

  getCurrentTheme() {
    return this.themes.find((t) => document.body.classList.contains(t)) || 'theme-light';
  },

  getThemeStyles() {
    const theme = this.getCurrentTheme();
    let bg, text, link, linkVisited, border, codeBg;
    if (theme === 'theme-dark') {
      bg = '#1A1A1A';
      text = '#D4D4D4';
      link = '#C4A87A';
      linkVisited = '#B49868';
      border = '#333333';
      codeBg = '#2A2A2A';
    } else if (theme === 'theme-sepia') {
      bg = '#F4ECD8';
      text = '#5C4B37';
      link = '#8B6F47';
      linkVisited = '#7A6039';
      border = '#D8CCAA';
      codeBg = '#EDE4C8';
    } else {
      bg = '#FFFFFF';
      text = '#1A1A1A';
      link = '#2A5EB0';
      linkVisited = '#551A8B';
      border = '#CCCCCC';
      codeBg = '#F0F0F0';
    }
    return `
      html, body {
        background-color: ${bg} !important;
        color: ${text} !important;
        margin: 0;
        padding: 0;
      }
      body * {
        color: ${text} !important;
        background-color: transparent !important;
      }
      body .epub-highlight,
       body .epub-highlight * {
         background-color: var(--hl-color, rgba(255, 235, 59, 0.35)) !important;
       }
       p, h1, h2, h3, h4, h5, h6, li, span, strong, em, b, i, small, blockquote, cite, q, figcaption, legend, caption, th, td {
        color: ${text} !important;
      }
      a {
        color: ${link} !important;
      }
      a:visited {
        color: ${linkVisited} !important;
      }
      code, pre, kbd, samp {
        background-color: ${codeBg} !important;
        color: ${text} !important;
      }
      table {
        border-color: ${border} !important;
      }
      hr {
        border-color: ${border} !important;
      }
      img, svg, video, canvas, iframe {
        /* preserve media, don't force color */
      }
      ::selection {
        background: ${theme === 'theme-dark' ? 'rgba(196,168,122,0.4)' : theme === 'theme-sepia' ? 'rgba(139,111,71,0.3)' : 'rgba(42,94,176,0.25)'} !important;
        color: ${text} !important;
      }
    `;
  },

  getEpubThemeCss(name, fontSize) {
    const themes = {
      light: { bg: '#FFFFFF', text: '#1A1A1A', link: '#2A5EB0', linkVisited: '#551A8B', border: '#CCCCCC', codeBg: '#F0F0F0', selBg: 'rgba(42,94,176,0.25)' },
      sepia: { bg: '#F4ECD8', text: '#5C4B37', link: '#8B6F47', linkVisited: '#7A6039', border: '#D8CCAA', codeBg: '#EDE4C8', selBg: 'rgba(139,111,71,0.3)' },
      dark:  { bg: '#1A1A1A', text: '#D4D4D4', link: '#C4A87A', linkVisited: '#B49868', border: '#333333', codeBg: '#2A2A2A', selBg: 'rgba(196,168,122,0.4)' }
    };
    const t = themes[name] || themes.light;
    const fs = fontSize ? `font-size:${fontSize}px !important;` : '';
    return `html,body{background-color:${t.bg} !important;color:${t.text} !important;${fs}margin:0;padding:0}body *{color:${t.text} !important;background-color:transparent !important}body .epub-highlight,body .epub-highlight *{background-color:var(--hl-color,rgba(255,235,59,0.35)) !important}p,h1,h2,h3,h4,h5,h6,li,span,strong,em,b,i,small,blockquote,cite,q,figcaption,legend,caption,th,td{color:${t.text} !important}a{color:${t.link} !important}a:visited{color:${t.linkVisited} !important}code,pre,kbd,samp{background-color:${t.codeBg} !important;color:${t.text} !important}table{border-color:${t.border} !important}hr{border-color:${t.border} !important}::selection{background:${t.selBg} !important;color:${t.text} !important}`;
  },

  registerEpubThemes() {
    if (!this.rendition || !this.rendition.themes) return;
    try {
      this.rendition.themes.registerCss('light', this.getEpubThemeCss('light'));
      this.rendition.themes.registerCss('sepia', this.getEpubThemeCss('sepia'));
      this.rendition.themes.registerCss('dark', this.getEpubThemeCss('dark'));
    } catch (e) {
      console.error('Failed to register epub themes:', e);
    }
  },

  applyEpubTheme() {
    if (!this.rendition || !this.rendition.themes) return;
    const theme = this.getCurrentTheme();
    const name = theme === 'theme-dark' ? 'dark' : theme === 'theme-sepia' ? 'sepia' : 'light';
    try {
      const fontSize = this.getFontSize();
      this.rendition.themes.registerCss('default', this.getEpubThemeCss(name, fontSize));
    } catch (e) {
      console.error('Failed to apply epub theme:', e);
    }
  },

  applyThemeToDoc(doc) {
    try {
      let style = doc.getElementById('study-theme-styles');
      const css = this.getThemeStyles();
      if (style) {
        style.textContent = css;
      } else {
        style = doc.createElement('style');
        style.id = 'study-theme-styles';
        style.textContent = css;
        doc.head.appendChild(style);
      }
    } catch {}
  },

  applyTheme() {
    this.applyEpubTheme();
    this.dom.epubReader.style.backgroundColor = this.getThemeBgColor();
    if (this.currentView && this.currentView.document) {
      this.applyThemeToDoc(this.currentView.document);
    }
    const iframes = this.dom.epubReader.querySelectorAll('iframe');
    iframes.forEach((iframe) => {
      try {
        const doc = iframe.contentDocument || iframe.contentWindow.document;
        this.applyThemeToDoc(doc);
      } catch {}
    });
  },

  cacheDOM() {
    this.dom = {
      loginScreen: document.getElementById('login-screen'),
      appScreen: document.getElementById('app-screen'),
      loginForm: document.getElementById('login-form'),
      loginName: document.getElementById('login-name'),
      loginPassphrase: document.getElementById('login-passphrase'),
      loginError: document.getElementById('login-error'),
      logoutBtn: document.getElementById('logout-btn'),
      toggleSidebar: document.getElementById('toggle-sidebar'),
      sidebarBackdrop: document.getElementById('sidebar-backdrop'),
     panelToggle: document.getElementById('panel-toggle'),
       panelClose: document.getElementById('panel-close'),
       panelBackdrop: document.getElementById('panel-backdrop'),
      themeToggle: document.getElementById('theme-toggle'),
      fontDecrease: document.getElementById('font-decrease'),
      fontIncrease: document.getElementById('font-increase'),
      fontSizeValue: document.getElementById('font-size-value'),
      bookTitle: document.getElementById('book-title'),
      memberCount: document.getElementById('member-count'),
      uploadBtn: document.getElementById('upload-btn'),
      sidebar: document.getElementById('sidebar'),
      bookList: document.getElementById('book-list'),

      bookmarkSection: document.getElementById('bookmark-section'),
      bookmarkList: document.getElementById('bookmark-list'),
      bookmarkToggle: document.getElementById('bookmark-toggle'),
      progressSection: document.getElementById('progress-section'),
      progressList: document.getElementById('progress-list'),
      searchModal: document.getElementById('search-modal'),
      searchClose: document.getElementById('search-close'),
      searchInput: document.getElementById('search-input'),
      searchResults: document.getElementById('search-results'),
      searchCount: document.getElementById('search-count'),
      memberList: document.getElementById('member-list'),
      readerArea: document.getElementById('reader-area'),
      welcomeState: document.getElementById('welcome-state'),
      welcomeUploadBtn: document.getElementById('welcome-upload-btn'),
      readerContainer: document.getElementById('reader-container'),
      epubReader: document.getElementById('epub-reader'),
      scrollbarTrack: document.getElementById('reader-scrollbar-track'),
      scrollbarThumb: document.getElementById('reader-scrollbar-thumb'),
      scrollbarMarkers: document.getElementById('reader-scrollbar-markers'),
      prevChapter: document.getElementById('prev-chapter'),
      nextChapter: document.getElementById('next-chapter'),
      chapterInfo: document.getElementById('chapter-info'),
      annotationsPanel: document.getElementById('annotations-panel'),
      annotationsList: document.getElementById('annotations-list'),
      annotationCount: document.getElementById('annotation-count'),
      recordModal: document.getElementById('record-modal'),
      recordClose: document.getElementById('record-close'),
      recordExcerpt: document.getElementById('record-excerpt-text'),
      recordTimer: document.getElementById('record-timer'),
      recordBtn: document.getElementById('record-btn'),
      stopBtn: document.getElementById('stop-btn'),
      recordActions: document.getElementById('record-actions'),
      recordRetake: document.getElementById('record-retake'),
      recordPreview: document.getElementById('record-preview'),
      recordSave: document.getElementById('record-save'),
      recordWaveform: document.getElementById('record-waveform'),
      modeTextBtn: document.getElementById('mode-text'),
      modeVoiceBtn: document.getElementById('mode-voice'),
      textAnnotationArea: document.getElementById('text-annotation-area'),
      voiceAnnotationArea: document.getElementById('voice-annotation-area'),
      annotationText: document.getElementById('annotation-text'),
      saveTextBtn: document.getElementById('save-text-btn'),
      tabAnnotations: document.getElementById('tab-annotations'),
      exportBtn: document.getElementById('export-btn'),
      uploadModal: document.getElementById('upload-modal'),
      uploadClose: document.getElementById('upload-close'),
      dropZone: document.getElementById('drop-zone'),
      fileInput: document.getElementById('file-input'),
      uploadForm: document.getElementById('upload-form'),
      uploadFilename: document.getElementById('upload-filename'),
      uploadSize: document.getElementById('upload-size'),
      uploadTitle: document.getElementById('upload-title'),
      uploadAuthor: document.getElementById('upload-author'),
      uploadSubmit: document.getElementById('upload-submit'),
      audioPlayer: document.getElementById('audio-player'),
      bookmarkModal: document.getElementById('bookmark-modal'),
      bookmarkModalClose: document.getElementById('bookmark-modal-close'),
      bookmarkNoteText: document.getElementById('bookmark-note-text'),
      bookmarkSaveBtn: document.getElementById('bookmark-save-btn'),
    };
  },

  updateSidebarBackdrop() {
    const isOpen = !this.dom.sidebar.classList.contains('collapsed');
    this.dom.sidebarBackdrop.classList.toggle('active', isOpen);
  },

  updatePanelBackdrop() {
    const isOpen = this.dom.annotationsPanel.classList.contains('mobile-open');
    this.dom.panelBackdrop.classList.toggle('active', isOpen);
  },

   isPanelOpen() {
    // On mobile, panel is open when it has 'mobile-open'
    // On desktop, panel is open when it does NOT have 'panel-collapsed'
    if (window.innerWidth <= 900) {
      return this.dom.annotationsPanel.classList.contains('mobile-open');
    }
    return !this.dom.annotationsPanel.classList.contains('panel-collapsed');
  },

   togglePanel() {
    if (window.innerWidth <= 900) {
      this.dom.annotationsPanel.classList.toggle('mobile-open');
      this.updatePanelBackdrop();
    } else {
      this.dom.annotationsPanel.classList.toggle('panel-collapsed');
    }
  },

   closePanel() {
    if (window.innerWidth <= 900) {
      this.dom.annotationsPanel.classList.remove('mobile-open');
      this.updatePanelBackdrop();
    } else {
      this.dom.annotationsPanel.classList.add('panel-collapsed');
    }
  },

   openPanel() {
    if (window.innerWidth <= 900) {
      this.dom.annotationsPanel.classList.add('mobile-open');
      this.updatePanelBackdrop();
    } else {
      this.dom.annotationsPanel.classList.remove('panel-collapsed');
    }
  },

   bindEvents() {
    // Login
    this.dom.loginForm.addEventListener('submit', (e) => this.handleLogin(e));
    // Logout
    this.dom.logoutBtn.addEventListener('click', () => this.logout());

      // Sidebar
    this.dom.toggleSidebar.addEventListener('click', () => {
      this.dom.sidebar.classList.toggle('collapsed');
      this.updateSidebarBackdrop();
    });
    this.dom.sidebarBackdrop.addEventListener('click', () => {
      this.dom.sidebar.classList.add('collapsed');
      this.updateSidebarBackdrop();
    });

    // Panel toggle
    this.dom.panelToggle.addEventListener('click', () => this.togglePanel());
    this.dom.panelBackdrop.addEventListener('click', () => {
      this.dom.annotationsPanel.classList.remove('mobile-open');
      this.updatePanelBackdrop();
    });
    this.dom.panelClose.addEventListener('click', () => {
      this.dom.annotationsPanel.classList.remove('mobile-open');
      this.updatePanelBackdrop();
    });

    // Theme toggle
    this.dom.themeToggle.addEventListener('click', () => this.cycleTheme());

    // Font size
    this.dom.fontDecrease.addEventListener('click', () => this.changeFontSize(-1));
    this.dom.fontIncrease.addEventListener('click', () => this.changeFontSize(1));

    // Upload
    this.dom.uploadBtn.addEventListener('click', () => this.openUploadModal());
    this.dom.welcomeUploadBtn.addEventListener('click', () => this.openUploadModal());
    this.dom.uploadClose.addEventListener('click', () => this.closeUploadModal());
    this.dom.dropZone.addEventListener('click', () => this.dom.fileInput.click());
    this.dom.fileInput.addEventListener('change', (e) => this.handleFileSelect(e));
    this.dom.uploadSubmit.addEventListener('click', () => this.handleUpload());

    // Drag & drop
    this.dom.dropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.dom.dropZone.classList.add('drag-over');
    });
    this.dom.dropZone.addEventListener('dragleave', () => {
      this.dom.dropZone.classList.remove('drag-over');
    });
    this.dom.dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      this.dom.dropZone.classList.remove('drag-over');
      const file = e.dataTransfer.files[0];
      if (file && file.name.endsWith('.epub')) this.processSelectedFile(file);
    });

    // Chapter navigation - hold to repeat (like keyboard arrow keys)
    this.dom.prevChapter.addEventListener('mousedown', (e) => this.startChapterHold(e, 'prev'));
    this.dom.prevChapter.addEventListener('touchstart', (e) => this.startChapterHold(e, 'prev'), { passive: false });
    this.dom.prevChapter.addEventListener('mouseleave', () => this.stopChapterHold());
    this.dom.nextChapter.addEventListener('mousedown', (e) => this.startChapterHold(e, 'next'));
    this.dom.nextChapter.addEventListener('touchstart', (e) => this.startChapterHold(e, 'next'), { passive: false });
    this.dom.nextChapter.addEventListener('mouseleave', () => this.stopChapterHold());
    document.addEventListener('mouseup', () => this.stopChapterHold());
    document.addEventListener('touchend', () => this.stopChapterHold());
    document.addEventListener('touchcancel', () => this.stopChapterHold());

    // Bookmark toggle
    this.dom.bookmarkToggle.addEventListener('click', () => this.toggleBookmark());

    // Recording
    this.dom.recordClose.addEventListener('click', () => this.closeRecordModal());
    this.dom.recordBtn.addEventListener('click', () => this.startRecording());
    this.dom.stopBtn.addEventListener('click', () => this.stopRecording());
    this.dom.recordRetake.addEventListener('click', () => this.resetRecording());
    this.dom.recordPreview.addEventListener('click', () => this.previewRecording());
    this.dom.recordSave.addEventListener('click', () => this.saveAnnotation());

    // Annotation mode toggle
    this.dom.modeTextBtn.addEventListener('click', () => this.setAnnotationMode('text'));
    this.dom.modeVoiceBtn.addEventListener('click', () => this.setAnnotationMode('voice'));

    // Text annotation save
    this.dom.saveTextBtn.addEventListener('pointerdown', () => {
      this._saving = true;
      // Safety: clear the flag if the click doesn't follow within 2s
      clearTimeout(this._saveSafetyTimer);
      this._saveSafetyTimer = setTimeout(() => { this._saving = false; }, 2000);
    });
    this.dom.saveTextBtn.addEventListener('click', () => this.saveTextAnnotation());

    // Audio player events
    this.dom.audioPlayer.addEventListener('ended', () => {
      document.querySelectorAll('.audio-play-btn.playing').forEach((btn) => {
        btn.classList.remove('playing');
        btn.innerHTML = this.playIconSvg();
      });
      if (this.dom.recordPreview) {
        this.dom.recordPreview.classList.remove('preview-playing');
        const span = this.dom.recordPreview.querySelector('span');
        if (span) span.textContent = 'Preview';
      }
    });

    // Modal backdrop clicks (with null-safety)
    const recordBackdrop = this.dom.recordModal.querySelector('.modal-backdrop');
    if (recordBackdrop) recordBackdrop.addEventListener('click', () => this.closeRecordModal());
    const uploadBackdrop = this.dom.uploadModal.querySelector('.modal-backdrop');
    if (uploadBackdrop) uploadBackdrop.addEventListener('click', () => this.closeUploadModal());

    // Keyboard navigation
    document.addEventListener('keydown', (e) => this.handleKeydown(e));

    // Swipe gestures for chapter navigation on mobile
    this.setupSwipeGestures();

    // Swipe-down-to-close for mobile annotations panel
    this.setupPanelSwipe();

    // Window resize — clean up mobile overlays
    window.addEventListener('resize', () => {
      if (window.innerWidth > 900) {
        this.dom.sidebarBackdrop.classList.remove('active');
        this.dom.annotationsPanel.classList.remove('mobile-open');
        this.dom.annotationsPanel.classList.remove('panel-collapsed');
        this.dom.panelBackdrop.classList.remove('active');
      }
    });

    // Book search
    this.dom.searchClose.addEventListener('click', () => this.closeSearch());
    this.dom.searchInput.addEventListener('input', () => this.debounceSearch());
    const searchBackdrop = this.dom.searchModal.querySelector('.modal-backdrop');
      if (searchBackdrop) searchBackdrop.addEventListener('click', () => this.closeSearch());

    // Panel tabs
    this.dom.tabAnnotations.addEventListener('click', () => this.switchPanelTab('annotations'));

    // Export annotations
    this.dom.exportBtn.addEventListener('click', () => this.exportAnnotations());

    // Bookmark modal
    this.dom.bookmarkModalClose.addEventListener('click', () => this.closeBookmarkModal());
    const bookmarkBackdrop = this.dom.bookmarkModal.querySelector('.modal-backdrop');
      if (bookmarkBackdrop) bookmarkBackdrop.addEventListener('click', () => this.closeBookmarkModal());
    this.dom.bookmarkSaveBtn.addEventListener('click', () => this.saveBookmarkNote());
    this.dom.bookmarkNoteText.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.ctrlKey) this.saveBookmarkNote();
    });
  },

  setupSwipeGestures() {
    this.cleanupSwipeGestures(); // Prevent duplicate listeners on book switch
    let startX = 0, startY = 0, startTime = 0, isSwiping = false;
    let maxSwipeDist = 0; // Track peak horizontal distance during the gesture
    let touchMoved = false; // Whether touchmove fired at all
    const minSwipeDist = 80; // Increased from 50px to avoid conflict with text selection drags
    const maxSwipeTime = 600;
    const minSwipeVelocity = 0.3; // Minimum px/ms — distinguishes swipe from slow drag

    const onTouchStart = (e) => {
      // Don't capture swipe state when touching the scrollbar or epub iframes
      if (e.target.closest('.reader-scrollbar') || e.target.closest('iframe')) return;
      const touch = e.touches[0];
      startX = touch.clientX;
      startY = touch.clientY;
      startTime = Date.now();
      isSwiping = true;
      maxSwipeDist = 0;
      touchMoved = false;
    };

    const onTouchMove = (e) => {
      if (!isSwiping) return;
      touchMoved = true;
      const touch = e.touches[0];
      const dx = Math.abs(touch.clientX - startX);
      if (dx > maxSwipeDist) maxSwipeDist = dx;
    };

    const onTouchEnd = (e) => {
      if (!isSwiping) return;
      isSwiping = false;
      const touch = e.changedTouches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;
      const dt = Date.now() - startTime;

      // Only handle horizontal swipes (not vertical scrolling)
      if (maxSwipeDist < minSwipeDist || dt > maxSwipeTime) return;
      if (Math.abs(dy) > Math.abs(dx)) return;

      // Velocity check: slow drags are likely text selection, not page turns
      const velocity = maxSwipeDist / dt;
      if (velocity < minSwipeVelocity) return;

      // If the finger moved significantly during the gesture (touchmove fired),
      // but the velocity is low, it's likely a text selection drag — skip navigation
      if (touchMoved && velocity < 0.5 && dt > 300) return;

      if (dx > 0) {
        this.prevChapter();
        this.showSwipeFeedback('prev');
      } else {
        this.nextChapter();
        this.showSwipeFeedback('next');
      }
    };

    this.dom.readerArea.addEventListener('touchstart', onTouchStart, { passive: true });
    this.dom.readerArea.addEventListener('touchmove', onTouchMove, { passive: true });
    this.dom.readerArea.addEventListener('touchend', onTouchEnd, { passive: true });
    this._swipeListeners = { onTouchStart, onTouchMove, onTouchEnd };
  },

  cleanupSwipeGestures() {
    if (!this._swipeListeners) return;
    const L = this._swipeListeners;
    this.dom.readerArea.removeEventListener('touchstart', L.onTouchStart);
    this.dom.readerArea.removeEventListener('touchmove', L.onTouchMove);
    this.dom.readerArea.removeEventListener('touchend', L.onTouchEnd);
    this._swipeListeners = null;
  },

  // Brief visual feedback for swipe page turns on mobile
  showSwipeFeedback(direction) {
    const existing = document.querySelector('.swipe-feedback');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.className = 'swipe-feedback';
    overlay.style.cssText = `
      position: fixed;
      top: 0;
      ${direction === 'prev' ? 'left' : 'right'}: 0;
      width: 40%;
      height: 100%;
      background: ${direction === 'prev'
        ? 'linear-gradient(to left, transparent, rgba(255,255,255,0.15))'
        : 'linear-gradient(to right, transparent, rgba(255,255,255,0.15))'};
      z-index: 9998;
      pointer-events: none;
      opacity: 1;
      transition: opacity 0.3s ease;
    `;
    document.body.appendChild(overlay);
    requestAnimationFrame(() => {
      overlay.style.opacity = '0';
      setTimeout(() => overlay.remove(), 300);
    });
  },

  // Swipe-down-to-close gesture for mobile annotations panel
  setupPanelSwipe() {
    let panelStartY = 0, panelStartTime = 0, panelSwiping = false;
    let panelMaxDY = 0;
    const minCloseDist = 60;
    const maxCloseTime = 500;

    const onPanelTouchStart = (e) => {
      // Only active on mobile when panel is open
      if (window.innerWidth > 900) return;
      if (!this.dom.annotationsPanel.classList.contains('mobile-open')) return;

      // Only capture swipes starting from near the top of the panel (drag handle area)
      const panelRect = this.dom.annotationsPanel.getBoundingClientRect();
      const touch = e.touches[0];
      const relY = touch.clientY - panelRect.top;
      if (relY > 80) return; // Within top 80px (header area with drag handle + margin)

      panelStartY = touch.clientY;
      panelStartTime = Date.now();
      panelSwiping = true;
      panelMaxDY = 0;
    };

    const onPanelTouchMove = (e) => {
      if (!panelSwiping) return;
      const touch = e.touches[0];
      const dy = touch.clientY - panelStartY;
      if (dy > panelMaxDY) panelMaxDY = dy;
    };

    const onPanelTouchEnd = () => {
      if (!panelSwiping) return;
      panelSwiping = false;
      const dt = Date.now() - panelStartTime;

      if (panelMaxDY >= minCloseDist && dt <= maxCloseTime) {
        this.dom.annotationsPanel.classList.remove('mobile-open');
        this.updatePanelBackdrop();
      }
    };

    this.dom.annotationsPanel.addEventListener('touchstart', onPanelTouchStart, { passive: true });
    this.dom.annotationsPanel.addEventListener('touchmove', onPanelTouchMove, { passive: true });
    this.dom.annotationsPanel.addEventListener('touchend', onPanelTouchEnd, { passive: true });

    // Store references for cleanup
    this._panelSwipeListeners = { onPanelTouchStart, onPanelTouchMove, onPanelTouchEnd };
  },

  cleanupPanelSwipe() {
    if (!this._panelSwipeListeners) return;
    const L = this._panelSwipeListeners;
    this.dom.annotationsPanel.removeEventListener('touchstart', L.onPanelTouchStart);
    this.dom.annotationsPanel.removeEventListener('touchmove', L.onPanelTouchMove);
    this.dom.annotationsPanel.removeEventListener('touchend', L.onPanelTouchEnd);
    this._panelSwipeListeners = null;
  },

  // ── Book Search ──
  searchDebounce: null,

  toggleSearch() {},

  openBookSearch() {
    if (!this.epub) return;
    this.dom.searchModal.classList.remove('hidden');
    this.dom.searchInput.value = '';
    this.dom.searchResults.innerHTML = '<div class="empty-state"><p>Type to search across chapters</p></div>';
    this.dom.searchCount.textContent = '';
    setTimeout(() => this.dom.searchInput.focus(), 100);
  },

  closeSearch() {
    this.dom.searchModal.classList.add('hidden');
    this.dom.searchInput.value = '';
  },

  debounceSearch() {
    clearTimeout(this.searchDebounce);
    const query = this.dom.searchInput.value.trim();
    if (!query) {
      this.dom.searchResults.innerHTML = '<div class="empty-state"><p>Type to search across chapters</p></div>';
      this.dom.searchCount.textContent = '';
      return;
    }
    this.searchDebounce = setTimeout(() => this.searchBook(query), 300);
  },

  async searchBook(query) {
    if (!this.epub) return;
    const spine = this.epub.loaded.spine;
    const results = [];
    const lowerQuery = query.toLowerCase();

    for (const item of spine) {
      try {
        const doc = await item.load(this.epub.reader);
        const text = doc.body?.textContent || '';
        if (!text.includes(lowerQuery)) continue;

        // Find matches with context
        let idx = 0;
        let start = 0;
        while ((start = text.indexOf(lowerQuery, start)) !== -1) {
          const before = text.substring(Math.max(0, start - 60), start).trim();
          const after = text.substring(start + query.length, start + query.length + 60).trim();
          results.push({
            href: item.href,
            chapter: item.href,
            context: `${before}…${query}…${after}`.trim(),
          });
          start += query.length;
          if (results.length > 50) break;
        }
      } catch {}
      if (results.length > 50) break;
    }

    this.dom.searchCount.textContent = `${results.length} result${results.length !== 1 ? 's' : ''}`;

    if (!results.length) {
      this.dom.searchResults.innerHTML = '<div class="empty-state"><p>No matches found</p></div>';
      return;
    }

    this.dom.searchResults.innerHTML = '';
    results.forEach((r) => {
      const el = document.createElement('div');
      el.className = 'search-result-item';
      const highlighted = r.context.replace(
        new RegExp(this.escapeRegex(query), 'gi'),
        (m) => `<mark>${m}</mark>`
      );
      el.innerHTML = `
        <div class="search-result-chapter">${this.escHtml(r.href.split('/').pop().replace(/[\[\]\-_.]/g, ' '))}</div>
        <div class="search-result-text">${highlighted}</div>
      `;
      el.addEventListener('click', () => {
        this.rendition?.display(r.href);
        this.closeSearch();
      });
      this.dom.searchResults.appendChild(el);
    });
  },

  escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  },


  handleKeydown(e) {
    // Don't intercept when typing in inputs
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    // Don't intercept when the scrollbar has focus — let its handler do page-level navigation
    if (this.dom.scrollbarTrack && (
        e.target === this.dom.scrollbarTrack ||
        e.target.closest('.reader-scrollbar') ||
        document.activeElement === this.dom.scrollbarTrack ||
        (this.dom.scrollbarTrack.contains && this.dom.scrollbarTrack.contains(document.activeElement))
    )) return;
    // Don't intercept when modals are open
    if (!this.dom.recordModal.classList.contains('hidden') || !this.dom.uploadModal.classList.contains('hidden') || !this.dom.searchModal.classList.contains('hidden') || !this.dom.bookmarkModal.classList.contains('hidden')) return;

    switch (e.key) {
      case 'ArrowLeft':
        e.preventDefault();
        this.prevChapter();
        break;
      case 'ArrowRight':
      case ' ':
        e.preventDefault();
        this.nextChapter();
        break;
      case 'Escape':
        e.preventDefault();
        this.closeRecordModal();
        this.closeUploadModal();
        this.closeSearch();
        this.closeBookmarkModal();
        break;
      case '/':
        e.preventDefault();
        if (this.currentBookId) {
          this.openBookSearch();
        } else {
          this.toggleSearch();
        }
        break;
      case '[':
        e.preventDefault();
        this.dom.sidebar.classList.toggle('collapsed');
        this.updateSidebarBackdrop();
        break;
    }
  },

  // ── Auth ──
  async checkAuth() {
    if (API.token) {
      try {
        // Use authenticated endpoint to validate the token
        await this.loadBooks();
        await this.loadMembers();
        this.currentUser = API.getUser();
        this.showApp();
        this.subscribeBooks();
      } catch {
        localStorage.removeItem('study-token');
        localStorage.removeItem('study-user');
        document.cookie = 'sessionToken=; Path=/; SameSite=Strict; Max-Age=0';
        API.token = null;
        this.showLogin();
      }
    } else {
      this.showLogin();
    }
  },

  async handleLogin(e) {
    e.preventDefault();
    const name = this.dom.loginName.value.trim();
    const passphrase = this.dom.loginPassphrase.value.trim();
    this.dom.loginError.textContent = '';

    try {
      const { token, user } = await API.login(passphrase, name);
      API.setToken(token, user);
      this.currentUser = user;
      this.showApp();
      await this.loadBooks();
      this.loadMembers();
      this.subscribeBooks();
    } catch (err) {
      this.dom.loginError.textContent = err.message;
    }
  },

  showLogin() {
    this.dom.loginScreen.classList.add('active');
    this.dom.appScreen.classList.remove('active');
  },

 showApp() {
    this.dom.loginScreen.classList.remove('active');
    this.dom.appScreen.classList.add('active');
    // Open panel by default on desktop
    this.dom.annotationsPanel.classList.remove('panel-collapsed');
  },

  logout() {
    this.unsubscribeAnnotations();
    this.unsubscribeBooks();
    this.cleanupScrollbarDrag();
    this.cleanupScrollbarKeyboard();
    this.cleanupSwipeGestures();
    this.cleanupPanelSwipe();
    if (this.rendition) this.rendition.destroy();
    if (this.epub) this.epub.destroy();
    this.currentBook = null;
    this.currentBookId = null;
    this.currentUser = null;
    this.epub = null;
    this.rendition = null;
    API.token = null;
    localStorage.removeItem('study-token');
    localStorage.removeItem('study-user');
    document.cookie = 'sessionToken=; Path=/; SameSite=Strict; Max-Age=0';
    this.showLogin();
  },

   // ── Books ──
  async loadBooks() {
    try {
      const { books } = await API.getBooks();
      this.booksList = books;
      this.renderBookList(books);
    } catch (err) {
      if (err.message?.includes('Session expired')) {
        this.showLogin();
        return;
      }
      console.error('Failed to load books:', err);
    }
  },

  renderBookList(books) {
    this.dom.bookList.innerHTML = '';
    if (!books.length) {
      this.dom.bookList.innerHTML = '<p style="font-size:0.82rem;color:var(--text-muted);padding:8px;">No books yet</p>';
      return;
    }

    // Same palette as the server's memberColors — one per book, hashed by title
    const bookColors = [
      "#8B6F47", "#6B8E6B", "#7B6886", "#8B7355",
      "#5F7D8B", "#8B5E3C", "#6E7B8B", "#7D8B5F",
      "#8B5F7D", "#5F8B7D", "#8B7D5F", "#7D5F8B",
      "#5F6B8B", "#8B6B5F", "#6B5F8B",
    ];
    const hashName = (s) => { let h = 0; for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0; return Math.abs(h); };

    books.forEach((book) => {
      const el = document.createElement('div');
      el.className = 'book-item';
      el.dataset.id = book.id;
      const initial = book.title.charAt(0).toUpperCase();
      const pct = book.progress?.pct_complete || 0;
      const colorIdx = hashName(book.title.toLowerCase()) % bookColors.length;
      const color = bookColors[colorIdx];
      el.innerHTML = `
        <div class="book-cover" style="background:${color}">${initial}</div>
        <div class="book-info">
          <div class="title">${this.escHtml(book.title)}</div>
          <div class="author">${this.escHtml(book.author)}</div>
        </div>
        ${book.annotationCount ? `<div class="book-annotations">🎙 ${book.annotationCount}</div>` : ''}
        ${book.bookmarkCount ? `<div class="book-bookmarks">🔖 ${book.bookmarkCount}</div>` : ''}
        <button class="book-delete-btn" data-id="${book.id}" title="Remove">✕</button>
        ${pct > 0 ? `<div class="book-progress-bar" style="--progress:${pct}%"></div>` : ''}
      `;
      el.addEventListener('click', (e) => {
        if (e.target.closest('.book-delete-btn')) return;
        this.openBook(book);
      });
      el.querySelector('.book-delete-btn').addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!confirm(`Remove "${book.title}" from the bookshelf?`)) return;
        try {
          await API.deleteBook(book.id);
          if (this.currentBookId === book.id) {
            this.currentBook = null;
            this.currentBookId = null;
            this.unsubscribeAnnotations();
            this.cleanupScrollbarDrag();
            this.cleanupScrollbarKeyboard();
            this.cleanupSwipeGestures();
            this.cleanupPanelSwipe();
            if (this.rendition) this.rendition.destroy();
            if (this.epub) this.epub.destroy();
            this.dom.epubReader.innerHTML = '';
            this.dom.readerContainer.classList.add('hidden');
            this.dom.welcomeState.classList.remove('hidden');
            this.dom.progressSection.style.display = 'none';
            this.dom.bookmarkSection.style.display = 'none';
            this.dom.bookmarkList.innerHTML = '';
          }
          await this.loadBooks();
        } catch (err) {
          console.error('Failed to delete book:', err);
          alert('Failed to delete book.');
        }
      });
      this.dom.bookList.appendChild(el);
    });
  },

 async openBook(book) {
      // Flush progress for the previous book before switching, so the
      // debounced timer doesn't fire with a stale currentBookId.
      if (this.currentBookId) {
        await this.saveProgressNow();
      }

      this.currentBook = book;
     this.currentBookId = book.id;
     this.lastSavedLocation = null;
     this._locationsGenerated = false;
     this.currentLocationIndex = 0;
     this.currentLocationValue = 0;

    // Get saved progress BEFORE loadEpub so totalLocations is set correctly
    // for the locations.generate() callback's remapping logic.
    const savedProgress = await this.restoreProgress(book);
    this._hasSavedProgress = !!savedProgress;
    this.totalLocations = savedProgress?.locations_length || 0;

    // Update UI
    this.dom.bookTitle.textContent = book.title;
    this.dom.welcomeState.classList.add('hidden');
    this.dom.readerContainer.classList.remove('hidden');

    // Highlight active book
    document.querySelectorAll('.book-item').forEach((el) => {
      el.classList.toggle('active', parseInt(el.dataset.id) === book.id);
    });

    // Show bookmark section
    this.dom.bookmarkSection.style.display = '';

    // Close sidebar + panel on mobile for reading
    if (window.innerWidth <= 900) {
      this.dom.sidebar.classList.add('collapsed');
      this.updateSidebarBackdrop();
      this.dom.annotationsPanel.classList.remove('mobile-open');
      this.updatePanelBackdrop();
    }

   // Store saved resume target for after locations are generated
     this._savedResumeTarget = savedProgress?.cfi || savedProgress?.chapter_href || null;
     // Store saved percentage so the relocated handler can restore the
     // correct scrollbar position, rather than relying on locationFromCfi
     // which can map differently across sessions (font size changes, etc.)
     this._resumePct = savedProgress?.pct_complete ?? null;

     // Load ePUB — returns the locations.generate() promise
     const locationsReady = await this.loadEpub(book);

    // Restore saved position or start from beginning
     if (savedProgress) {
       await locationsReady;
       // Navigate to the chapter first so epub.js loads it fresh,
       // then navigate to the exact CFI within the loaded chapter.
       // This avoids the CFI-path resolution issues that occur when
       // jumping directly to a deep intra-chapter position.
       const target = this._savedResumeTarget;
       if (target) {
         if (savedProgress.chapter_href && target !== savedProgress.chapter_href) {
           this._skipRelocatedCount++;
           await this.rendition?.display(savedProgress.chapter_href);
           // Re-set _resumePct (consumed by the chapter navigation above)
           this._resumePct = savedProgress.pct_complete ?? null;
         }
         this._skipRelocatedCount++;
         await this.rendition?.display(target);
       } else {
         this._resumePct = null;
       }
     } else {
       this._resumePct = null;
     }

    // Load annotations — clear all highlight state so the explicit
    // call always renders, even if async loadAnnotations from prior
    // relocated events are still running or have set the guard.
    this.highlightsRenderedChapter = null;
    clearTimeout(this._highlightRetryTimer);
    this._highlightRendering = false;
    await this.loadAnnotations();

    // Load bookmarks
    await this.loadBookmarks();

    // Load progress dashboard
    await this.renderProgress(book.id);

    // Subscribe to real-time updates
    this.subscribeAnnotations(book.id);

    // Initialize scrollbar drag navigation
    this.initScrollbarDrag();
    this.initScrollbarKeyboard();
  },

  async loadEpub(book) {
     // Destroy previous rendition
     if (this.rendition) {
       this.rendition.destroy();
     }
     if (this.epub) {
       this.epub.destroy();
     }

    this.dom.epubReader.innerHTML = '';
     this.dom.epubReader.style.backgroundColor = '';
     this.currentView = null;
     this.highlightsRenderedChapter = null;
     this._markersRendered = false;
     this._pendingHighlights = null;

    // Clean up any previous observers and gesture listeners
      if (this.epubMutationObserver) {
        this.epubMutationObserver.disconnect();
      }
      this.cleanupSwipeGestures();
      this.cleanupPanelSwipe();

     const epubUrl = `/api/books/${book.id}/file`;

      try {
        const response = await fetch(epubUrl);
        const buffer = await response.arrayBuffer();
        this.epub = new ePub(buffer);

       // Get spine/chapters info
        const spine = await this.epub.loaded.spine;
        const metadata = await this.epub.loaded.metadata;

 this.rendition = this.epub.renderTo('epub-reader', {
           width: '100%',
           height: '100%',
           flow: 'paginated',
         });

         // Pre-set iframe backgrounds to prevent white flash on chapter changes
           this.setupIframeBackgroundObserver();

          // Setup MutationObserver to watch for epub.js iframes and inject our code
           this.setupEpubObserver();

          // Register and apply themes BEFORE display so they're injected into initial views
          this.registerEpubThemes();
          this.applyEpubTheme();

          // Register epub.js contents hook: fires after chapter content is rendered into iframe
           this.setupHighlightsHook();

          // Skip the initial relocated event — it fires for the first page and would
          // overwrite currentLocationIndex before the saved position is restored.
          this._skipRelocatedCount++;
         await this.rendition.display();

         // Force-apply theme to all iframes after display completes
         this.applyTheme();
         // Retry after a short delay to catch any late-rendering iframes
         setTimeout(() => this.applyTheme(), 200);

         // Navigation events
         this.rendition.on('relocated', (location) => {
                 // Counter-based skip: decrement and check if still skipping.
                 // Using a counter instead of a boolean prevents intermediate
                 // relocated events from consuming the skip flag before the
                 // intended navigation (e.g. resume from saved position).
                 const wasSkipped = this._skipRelocatedCount > 0;
                 if (wasSkipped) {
                   this._skipRelocatedCount--;
                 }

                 // Check drag state BEFORE clearing it — during active scrollbar drag,
                 // relocated fires ~10/sec and must NOT overwrite the thumb position
                 const wasDragging = this._scrollbarDragging;
                 // Clear drag state so keyboard/button navigation after a scrollbar
                 // interaction isn't blocked by a lingering flag
                 this._scrollbarDragging = false;

                this._currentCfi = location.start.cfi;
                this.currentChapter = location.start.href;
                this.updateChapterInfo();
        try {
                   const views = this.rendition.getViews();
                   if (views && views.length) {
                     views.forEach((view) => this.onChapterDisplay(view));
                   }
                 } catch {}

                 // Set flag before DOM-modifying call so any secondary relocated event
                 // (triggered by renderHighlights wrapping text in spans) is suppressed
                 this._skipRelocatedCount++;
                 this.loadAnnotations();
                 this._skipRelocatedCount = Math.max(0, this._skipRelocatedCount - 1);

                this.updateBookmarkState(this.currentBookmarks);
                this.applyTheme();

                if (wasDragging) {
                    // Actively dragging — keep thumb at drag position, don't recalculate
                    return;
                  }

                  if (!wasSkipped && this._locationsGenerated) {
                    // Calculate location from actual CFI — always use CFI as source of truth
                    // so the stored values match what epub.js actually landed on.
                    try {
                      let val = null;
                      if (this.epub?.locations?.locationFromCfi && location?.start?.cfi) {
                        val = this.epub.locations.locationFromCfi(location.start.cfi);
                      }
                      if ((val == null || val < 0) && this.epub?.locations?.current && typeof this.epub.locations.current === 'function') {
                        val = this.epub.locations.current();
                      }
                      if ((val == null || val < 0) && this.totalLocations && location?.start?.href) {
                        const spineIdx = this.spineMap[location.start.href];
                        if (spineIdx != null && this.spineItems.length > 0) {
                          const ratio = (spineIdx + 0.5) / this.spineItems.length;
                          val = Math.round(ratio * this.totalLocations);
                        }
                      }
                      if (val != null && val >= 0) {
                        this.currentLocationValue = val;
                        this.currentLocationIndex = val;
                      }
                    } catch {}
                   }
               // Restore position for marker navigation — the CFI-based
                 // calculation above reflects the chapter start, not the
                 // annotation's estimated position within the chapter.
                 // Only restore when this relocated event is from the marker's
                 // own rendition.display() call, not from subsequent navigation.
                 if (this._navigatingFromMarker && this._markerTargetLocation != null) {
                   const targetLoc = this._markerTargetLocation;
                   this._markerTargetLocation = null;
                   this.currentLocationIndex = targetLoc;
                   this.currentLocationValue = targetLoc;
                 }
                 this._navigatingFromMarker = false;

                 // Restore saved reading position on resume.  locationFromCfi
                 // uses the newly generated location map which can map the same
                 // CFI to a different percentage than the saved session (e.g.
                 // after font-size or viewport changes).  Use the saved
                 // pct_complete multiplied by the current totalLocations to
                 // restore the correct proportional position.
                 // Only apply after locations have been generated, otherwise
                 // the initial blank display() would consume the flag.
                  if (this._resumePct != null && this.totalLocations > 0 && this._locationsGenerated) {
                    const ratio = this._resumePct / 100;
                    this.currentLocationIndex = Math.round(ratio * this.totalLocations);
                    this.currentLocationValue = this.currentLocationIndex;
                    this._resumePct = null;
                  }

                this.updateScrollbarThumb();
                  this.onProgressUpdate(location);
            // Re-render highlights after DOM settles only if the chapter changed
            // or highlights haven't been rendered yet (avoids racing with in-flight retries)
            // Defer highlights until scrollbar markers are rendered, so that
            // locationFromCfi can resolve CFIs against the unmodified DOM.
            setTimeout(() => {
               if (this.currentChapter && this._currentChapterAnnotations && this._currentChapterAnnotations.length) {
                 const chapterKey = this.currentBookId + ':' + this.currentChapter;
                 if (this.highlightsRenderedChapter !== chapterKey) {
                   if (!this._markersRendered) {
                     // Initial load: wait for markers to render first
                     this._pendingHighlights = this._currentChapterAnnotations;
                     return;
                   }
                   // Skip any relocated event triggered by DOM modifications
                    this._skipRelocatedCount++;
                    this.renderHighlights(this._currentChapterAnnotations);
                    this._skipRelocatedCount = Math.max(0, this._skipRelocatedCount - 1);
                 }
               }
             }, 400);
          });

// Generate locations for progress tracking (once)
            const locationsReady = this.epub.locations.generate(100).then((result) => {
              const generated = Array.isArray(result) ? result.length : (typeof result === 'number' ? result : 0);
              this.totalLocations = generated;
              this._locationsGenerated = true;
              this.updateChapterInfo();

             if (this._hasSavedProgress) {
                   // The relocated handler from rendition.display(target) has already
                   // fired with _locationsGenerated === true (because loadEpub now
                   // returns the locations.generate() promise, so openBook waits for
                   // it before calling display(target)). The handler calculated the
                   // correct location from the actual displayed CFI and updated the
                   // scrollbar thumb. We only need to load annotations/markers/highlights.
                   setTimeout(() => {
                    this.loadAllBookAnnotations();
                    this._markersRendered = true;
                    if (this._pendingHighlights) {
                    this._skipRelocatedCount++;
                      this.renderHighlights(this._pendingHighlights);
                      this._skipRelocatedCount = Math.max(0, this._skipRelocatedCount - 1);
                      this._pendingHighlights = null;
                     }
                   }, 500);
               } else {
                this.refreshLocation();
                this.onProgressUpdate();
                this.loadAllBookAnnotations();
                this._markersRendered = true;
                if (this._pendingHighlights) {
                 this._skipRelocatedCount++;
                 this.renderHighlights(this._pendingHighlights);
                 this._skipRelocatedCount = Math.max(0, this._skipRelocatedCount - 1);
                  this._pendingHighlights = null;
                }
              }
           });

        // Build spine position map for scrollbar
        this.buildSpineMap();

        // Re-setup swipe gestures for the new book
        this.setupSwipeGestures();
        this.setupPanelSwipe();

        return locationsReady;
    } catch (err) {
      console.error('Failed to load ePUB:', err);
      this.dom.epubReader.innerHTML = `
        <div class="welcome-content">
          <p style="color:var(--text-muted);">Failed to load this book. Make sure it's a valid ePUB file.</p>
        </div>
      `;
    }
  },

  onChapterDisplay(view) {
    // Apply font size
    try {
      const contentDoc = view.document;
      contentDoc.body.style.fontSize = this.getFontSize() + 'px';
    } catch {}

    // Apply theme styles
    try {
      this.applyThemeToDoc(view.document);
    } catch {}

    // Inject highlight styles + selection handler into the epub iframe
    this.injectHighlightStyles(view.document);

    // Store current view for highlight rendering
    this.currentView = view;
  },

  injectHighlightStyles(doc) {
    try {
      if (!doc || !doc.head || !doc.body) return;
      if (doc.getElementById('study-highlight-styles')) return;
      const style = doc.createElement('style');
      style.id = 'study-highlight-styles';
      style.textContent = `
        .epub-highlight {
          background-color: var(--hl-color, rgba(255, 235, 59, 0.35)) !important;
          border-bottom: 2px solid var(--hl-color, rgba(255, 235, 59, 0.6)) !important;
          border-radius: 2px;
          padding: 1px 0;
          cursor: pointer;
        }
        .epub-highlight:hover {
          background-color: var(--hl-color-hover, rgba(255, 235, 59, 0.55)) !important;
        }
        body .epub-highlight,
        body .epub-highlight * {
          background-color: var(--hl-color, rgba(255, 235, 59, 0.35)) !important;
        }
        body .epub-highlight:hover,
        body .epub-highlight *:hover {
          background-color: var(--hl-color-hover, rgba(255, 235, 59, 0.55)) !important;
        }
        /* Allow proper text selection on mobile, suppress Google Search/Define */
        html, body, body * {
          -webkit-user-select: text !important;
          -webkit-touch-callout: none !important;
          user-select: text !important;
        }
        /* Prevent double-tap zoom interference with selection */
        body {
          touch-action: manipulation !important;
        }
      `;
      doc.head.appendChild(style);

      // Inject click handler script inside the iframe so window.parent resolves correctly
      if (!doc.getElementById('study-highlight-click')) {
        const script = doc.createElement('script');
        script.id = 'study-highlight-click';
        script.textContent = `
          document.addEventListener('click', function(e) {
            if (e.target.closest('.epub-highlight')) {
              try { window.parent.App.openPanel(); } catch(err) {}
            }
          }, true);
        `;
        doc.head.appendChild(script);
      }

      // ── Desktop text selection handler (inside iframe) ──
      // Injected into the iframe so it has direct access to the iframe's
      // Selection and Range objects. Communicates with parent via
      // window.parent.App.handleIframeSelection(text, rect, iframeRect).
      if (!doc.getElementById('study-selection-handler')) {
         const selScript = doc.createElement('script');
         selScript.id = 'study-selection-handler';
         selScript.textContent = `
(function(){
  var lastText='';
  function handleSel(){
    try{
      var sel=window.getSelection();
      if(!sel||sel.isCollapsed)return;
      var t=sel.toString().trim();
      if(t.length<(('ontouchstart' in window)?2:6))return;
      var origRange=sel.getRangeAt(0);
      // Skip if the selection is within an existing highlight (user is tapping to view annotation)
      var container=origRange.commonAncestorContainer;
      if(container.nodeType===3)container=container.parentNode;
      if(container&&container.closest&&container.closest('.epub-highlight'))return;
      var range=origRange;
      if(t.length>500){
        try{
          range=origRange.cloneRange();
          var root=range.commonAncestorContainer;
          if(root.nodeType===3)root=root.parentNode;
          if(!root)throw 0;
          var tw=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,null,false);
          var cc=0,node;
          while(node=tw.nextNode()){
            var txt=node.textContent||'';
            if(!txt.length)continue;
            var ov=!1;
            try{if(range.comparePoint(node,0)===0)ov=!0}catch(e){}
            if(!ov){try{if(txt.length>0&&range.comparePoint(node,txt.length-1)===0)ov=!0}catch(e){}}
            if(!ov)continue;
            var ns=0,ne=txt.length;
            if(node===range.startContainer&&range.startContainer.nodeType===3)ns=range.startOffset;
            if(node===range.endContainer&&range.endContainer.nodeType===3)ne=range.endOffset;
            var contrib=Math.max(ne-ns,0);
            if(cc+contrib<=500){cc+=contrib}
            else{range.setEnd(node,ns+500-cc);break}
          }
        }catch(_){}
      }
      var text=range.toString().trim();
      var r=range.getBoundingClientRect();
      var ir={left:0,top:0};
      try{var fe=window.frameElement;if(fe)ir=fe.getBoundingClientRect()}catch(_){}
      var cfi=null;
      try{var r2=window.parent.App&&window.parent.App.epub&&window.parent.App.epub.cfiFromRange?window.parent.App.epub.cfiFromRange(range):null;cfi=typeof r2==='string'&&r2.length>0?r2:null}catch(_){}
      if(text!==lastText){lastText=text;
        try{window.parent.App.handleIframeSelection(text,{left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height},ir,cfi)}catch(_){}
      }
    }catch(_){}
  }
  document.addEventListener('mouseup',handleSel);
  if('ontouchstart' in window){
    var _scTimer=null;
    document.addEventListener('selectionchange',function(){
      if(_scTimer)clearTimeout(_scTimer);
      _scTimer=setTimeout(handleSel,400);
    });
  }
})();`;
        doc.head.appendChild(selScript);
      }

      // ── Long-press word selection + swipe navigation (inside iframe) ──
      // A ~500 ms long press first tries to detect the browser's native
      // word selection (Chrome/iOS show resize handles).  If none exists,
      // falls back to programmatic selection.  After the initial toolbar
      // appears, a debounced selectionchange listener updates it when
      // the user drags the native selection handles.
      if (!doc.getElementById('study-longpress-select')) {
        const lpScript = doc.createElement('script');
        lpScript.id = 'study-longpress-select';
        lpScript.textContent = `
(function(){
  if(!('ontouchstart' in window))return;
  var lp=null,p=false,sx=0,sy=0,mv=false;
  document.addEventListener('contextmenu',function(e){e.preventDefault()},!0);
  document.addEventListener('touchstart',function(e){
    try{if(window.parent.App&&window.parent.App.dismissSelectionToolbar)window.parent.App.dismissSelectionToolbar()}catch(_){}
    if(e.touches.length!==1){cLp();return}
    var t=e.touches[0];sx=t.clientX;sy=t.clientY;mv=!1;p=!0;
    lp=setTimeout(function(){if(!p||mv)return;doLP(sx,sy)},500);
  },{capture:!0,passive:!0});
  document.addEventListener('touchmove',function(e){
    if(!p)return;var t=e.touches[0];
    if(Math.abs(t.clientX-sx)>12||Math.abs(t.clientY-sy)>12)cLp();
  },{capture:!0,passive:!0});
  document.addEventListener('touchend',cLp,{capture:!0,passive:!0});
  document.addEventListener('touchcancel',cLp,{capture:!0,passive:!0});
  function cLp(){p=!1;clearTimeout(lp)}
  function notifyParent(range){
    var text=range.toString().trim();
    if(text.length<2)return;
    try{
      var r=range.getBoundingClientRect();
      var ir={left:0,top:0};
      try{var fe=window.frameElement;if(fe)ir=fe.getBoundingClientRect()}catch(_){}
      var cfi=null;
      try{var result=window.parent.App&&window.parent.App.epub&&window.parent.App.epub.cfiFromRange?window.parent.App.epub.cfiFromRange(range):null;cfi=typeof result==='string'&&result.length>0?result:null}catch(_){}
      try{window.parent.App.handleIframeSelection(text,{left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height},ir,cfi)}catch(_){}
    }catch(_){}
  }
  function doLP(x,y){
    p=!1;
    try{var el=document.elementFromPoint(x,y);
      if(el&&el.closest&&el.closest('.epub-highlight'))return}catch(_){}
    // Prefer Chrome/iOS native long-press selection (shows resize handles)
    try{
      var sel=window.getSelection();
      if(sel&&!sel.isCollapsed){
        var range=sel.getRangeAt(0);
        if(range.toString().trim().length>=2){notifyParent(range);return}
      }
    }catch(_){}
    // Fallback: programmatic word selection for browsers without native long-press
    try{
      var ct=document.caretRangeFromPoint(x,y);
      if(!ct)return;var c=ct.startContainer,o=ct.startOffset;
      if(c.nodeType===1){var ch=c.childNodes[o];
        if(ch&&ch.nodeType===3){c=ch;o=0}else return}
      if(c.nodeType!==3)return;
      var t=c.textContent||'';if(!t)return;
      var ws=o,we=o;
      while(ws>0&&/\\S/.test(t[ws-1]))ws--;
      while(we<t.length&&/\\S/.test(t[we]))we++;
      if(we-ws<1)return;
      var wr=document.createRange();wr.setStart(c,ws);wr.setEnd(c,we);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(wr);
      notifyParent(wr);
    }catch(_){}
  }
  // ── Swipe navigation inside iframe ──
  (function(){
    var sX=0,sY=0,sT=0,sw=!1,mx=0,fd=0,ms=50;
    document.addEventListener('touchstart',function(e){
      sX=e.touches[0].clientX;sY=e.touches[0].clientY;
      sT=Date.now();sw=!0;mx=0;fd=0;
    },{capture:!1,passive:!0});
    document.addEventListener('touchmove',function(e){
      if(!sw)return;var dx=Math.abs(e.touches[0].clientX-sX);
      if(dx>mx)mx=dx;if(!fd)fd=Date.now()-sT;
    },{capture:!1,passive:!0});
    document.addEventListener('touchend',function(e){
      if(!sw)return;sw=!1;
      var t=e.changedTouches[0],dx=t.clientX-sX,dy=t.clientY-sY,dt=Date.now()-sT;
      if(fd>250)return;if(mx<ms||dt>800)return;
      if(Math.abs(dy)>Math.abs(dx))return;if(mx/dt<0.2)return;
      try{if(dx>0)window.parent.App.prevChapter();else window.parent.App.nextChapter()}catch(_){}
    },{capture:!1,passive:!0});
  })();
})();`;
        doc.head.appendChild(lpScript);
      }
    } catch {}
  },

  // Watch for new epub.js iframes and set their background immediately to prevent flash
  setupIframeBackgroundObserver() {
    if (this._iframeBgObserver) this._iframeBgObserver.disconnect();
    this._iframeBgObserver = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node.tagName === 'IFRAME') {
            const bg = this.getThemeBgColor();
            node.style.backgroundColor = bg;
            node.style.background = bg;
          }
        }
      }
    });
    this._iframeBgObserver.observe(this.dom.epubReader, { childList: true, subtree: true });
  },

  getThemeBgColor() {
    const theme = this.getCurrentTheme();
    if (theme === 'theme-dark') return '#1A1A1A';
    if (theme === 'theme-sepia') return '#F4ECD8';
    return '#FFFFFF';
  },

  setupHighlightsHook() {
    if (!this.rendition || !this.rendition.hooks) return;
    const self = this;
    try {
      this.rendition.hooks.content.register((view, iframe) => {
        // Remove sandbox so scripts can run inside the iframe
        if (iframe && typeof iframe.removeAttribute === 'function' && iframe.hasAttribute('sandbox')) iframe.removeAttribute('sandbox');
        return new Promise((resolve) => {
          setTimeout(() => {
            try {
              let doc = null;
              if (view && view.document) {
                doc = view.document;
              } else if (view && view.contentDocument) {
                doc = view.contentDocument;
              } else if (iframe && iframe.contentDocument) {
                doc = iframe.contentDocument;
              }
              if (!doc || !doc.body) { resolve(); return; }

              // Apply font size
              try { doc.body.style.fontSize = self.getFontSize() + 'px'; } catch {}

              // Apply theme
              try { self.applyThemeToDoc(doc); } catch {}

              // Inject highlight styles
              try { self.injectHighlightStyles(doc); } catch {}

              // Store view for subsequent rendering
              if (view && view.document) {
                self.currentView = view;
              } else if (doc) {
                self.currentView = {
                  document: doc,
                  window: doc.defaultView || doc.parentWindow,
                };
              }

              // If we already have all-book annotations, render highlights with retry
              if (self.allBookAnnotations && self.allBookAnnotations.length && self.currentChapter) {
                const chapterAnns = self.allBookAnnotations.filter(a => a.chapter_href === self.currentChapter);
                if (chapterAnns.length) {
                  self.renderHighlightsWithRetry(chapterAnns, 3);
                }
              }
            } catch (e) {
              console.error('[highlights] content hook error:', e);
            }
            resolve();
          }, 300);
        });
      });
    } catch (e) {
      console.error('[highlights] failed to register content hook:', e);
    }
  },

setupEpubObserver() {
    // MutationObserver fallback: watch for epub.js iframe creation and inject our code
    if (this.epubMutationObserver) this.epubMutationObserver.disconnect();

    const self = this;
    this.epubMutationObserver = new MutationObserver((mutations) => {
      mutations.forEach((mutation) => {
        mutation.addedNodes.forEach((node) => {
          if (node.tagName === 'IFRAME') {
            // Remove sandbox attribute to allow scripts to run inside the iframe
            node.removeAttribute('sandbox');
            const checkReady = () => {
              try {
                const doc = node.contentDocument || node.contentWindow.document;
                if (!doc.body) { setTimeout(checkReady, 50); return; }

                // Apply font size
                doc.body.style.fontSize = self.getFontSize() + 'px';

                // Apply theme styles
                self.applyThemeToDoc(doc);

               // Delegate to injectHighlightStyles for consistent injection
                // (avoids duplicate/conflicting scripts)
                self.injectHighlightStyles(doc);
                // Inject click handler inside iframe context
                if (!doc.getElementById('study-highlight-click')) {
                  const s = doc.createElement('script');
                  s.id = 'study-highlight-click';
                  s.textContent = `document.addEventListener('click',function(e){if(e.target.closest('.epub-highlight')){try{window.parent.App.openPanel()}catch(err){}}},true);`;
                  doc.head.appendChild(s);
                }
                // ── Long-press word selection + swipe navigation (if mobile) ──
                if (!doc.getElementById('study-longpress-select')) {
                  var lp = doc.createElement('script');
                  lp.id = 'study-longpress-select';
                  lp.textContent = '(function(){if(!(\'ontouchstart\'in window))return;var lp=null,p=false,sx=0,sy=0,mv=false;document.addEventListener(\'contextmenu\',function(e){e.preventDefault()},!0);document.addEventListener(\'touchstart\',function(e){if(e.touches.length!==1){cLp();return}var t=e.touches[0];sx=t.clientX;sy=t.clientY;mv=!1;p=!0;lp=setTimeout(function(){if(!p||mv)return;doLP(sx,sy)},400)},{capture:!0,passive:!0});document.addEventListener(\'touchmove\',function(e){if(!p)return;var t=e.touches[0];if(Math.abs(t.clientX-sx)>12||Math.abs(t.clientY-sy)>12)cLp()},{capture:!0,passive:!0});document.addEventListener(\'touchend\',cLp,{capture:!0,passive:!0});document.addEventListener(\'touchcancel\',cLp,{capture:!0,passive:!0});function cLp(){p=!1;clearTimeout(lp)}function doLP(x,y){p=!1;try{var el=document.elementFromPoint(x,y);if(el&&el.closest&&el.closest(\'.epub-highlight\'))return}catch(_){}try{var r=document.caretRangeFromPoint(x,y);if(!r)return;var c=r.startContainer,o=r.startOffset;if(c.nodeType===1){var ch=c.childNodes[o];if(ch&&ch.nodeType===3){c=ch;o=0}else return}if(c.nodeType!==3)return;var t=c.textContent||\'\';if(!t)return;var ws=o,we=o;while(ws>0&&/\\S/.test(t[ws-1]))ws--;while(we<t.length&&/\\S/.test(t[we]))we++;if(we-ws<1)return;var wr=document.createRange();wr.setStart(c,ws);wr.setEnd(c,we);var sel=window.getSelection();sel.removeAllRanges();sel.addRange(wr)}catch(_){}}(function(){var sX=0,sY=0,sT=0,sw=!1,mx=0,fd=0,ms=50;document.addEventListener(\'touchstart\',function(e){sX=e.touches[0].clientX;sY=e.touches[0].clientY;sT=Date.now();sw=!0;mx=0;fd=0},{capture:!1,passive:!0});document.addEventListener(\'touchmove\',function(e){if(!sw)return;var dx=Math.abs(e.touches[0].clientX-sX);if(dx>mx)mx=dx;if(!fd)fd=Date.now()-sT},{capture:!1,passive:!0});document.addEventListener(\'touchend\',function(e){if(!sw)return;sw=!1;var t=e.changedTouches[0],dx=t.clientX-sX,dy=t.clientY-sY,dt=Date.now()-sT;if(fd>250)return;if(mx<ms||dt>800)return;if(Math.abs(dy)>Math.abs(dx))return;if(mx/dt<0.2)return;try{if(dx>0)window.parent.App.prevChapter();else window.parent.App.nextChapter()}catch(_){}},{capture:!1,passive:!0})})()})();';
                  doc.head.appendChild(lp);
                }

                // Store as current view (only if not already set by onChapterDisplay)
                if (!self.currentView || !self.currentView.document) {
                  self.currentView = {
                    document: doc,
                    window: node.contentWindow,
                    iframe: node,
                  };
                }
              } catch {}
            };
            checkReady();
          }
        });
      });
    });
   this.epubMutationObserver.observe(this.dom.epubReader, { childList: true, subtree: true });
  },

  captureSelectionCfi(selection, view) {
    this.selectedCfi = null;
    try {
      const range = selection.getRangeAt(0);
      // Try epub.js CFI extraction
      if (this.epub && this.epub.cfiFromRange) {
        this.selectedCfi = this.epub.cfiFromRange(range);
      } else if (this.rendition && this.rendition.current && typeof this.rendition.current === 'function') {
        const current = this.rendition.current();
        if (current && current.range && typeof current.range === 'function') {
          // Try to get CFI via the spine item
          const cfiBase = current.href;
          if (cfiBase) {
            const spineItem = this.epub?.loaded?.spine?.getItemWithHref(cfiBase);
            if (spineItem && spineItem.cfiBaseOffset) {
              this.selectedCfi = spineItem.cfiBaseOffset;
            }
          }
        }
      }
    } catch (e) {
      console.warn('[app] CFI extraction failed:', e.message || e);
    }
  },

  normalizeForMatch(s) {
    return s.replace(/[\u00A0\u2000-\u200B\u202F\u205F\u3000]/g, ' ')
            .replace(/[^\S ]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
  },

  renderHighlightsInView(view, annotations) {
    if (!this.currentBookId || !this.currentChapter) return false;
    if (!annotations || !annotations.length) return false;

    const doc = view.document;
    if (!doc || !doc.body) {
      console.warn('[highlights] no document/body on view');
      return false;
    }

    const excerpts = annotations
      .filter(a => a.text_excerpt)
      .map(a => ({ excerpt: a.text_excerpt, color: a.user_color, cfi: a.css_selector }));

    if (!excerpts.length) return false;

     // Always clear first to avoid nested highlights from repeated calls
     this.clearHighlightsInView(doc);
     let ok = this.injectTextHighlights(doc.body, excerpts);
     if (ok) {
       try { view.repaint?.(); } catch {}
       // If navigating from a scrollbar marker, scroll the target highlight into view
       if (this._markerTargetExcerpt) {
         const target = this._markerTargetExcerpt;
         this._markerTargetExcerpt = null;
         try {
           const highlights = doc.querySelectorAll('.epub-highlight');
           const normTarget = target.replace(/\s+/g, ' ').trim();
           let found = false;
           for (const hl of highlights) {
             const normHl = hl.textContent.replace(/\s+/g, ' ').trim();
             if (normHl.includes(normTarget) || normTarget.includes(normHl)) {
               const rect = hl.getBoundingClientRect();
               const win = doc.defaultView;
               if (win && win.scrollTo) {
                 win.scrollTo({ top: win.scrollY + rect.top - rect.height / 2, behavior: 'smooth' });
               } else {
                 hl.scrollIntoView({ behavior: 'smooth', block: 'center' });
               }
               found = true;
               break;
             }
           }
  
         } catch {}
       }
     }
     return ok;
  },

   renderHighlightsInViewFromDoc(doc, annotations) {
      if (!this.currentBookId || !this.currentChapter) return false;
      if (!annotations || !annotations.length) return false;
      if (!doc || !doc.body) return false;

      const excerpts = annotations
        .filter(a => a.text_excerpt)
        .map(a => ({ excerpt: a.text_excerpt, color: a.user_color, cfi: a.css_selector }));

      if (!excerpts.length) return false;

      // Always clear first to avoid nested highlights from repeated calls
      this.clearHighlightsInView(doc);
      let ok = this.injectTextHighlights(doc.body, excerpts);

   // If navigating from a scrollbar marker, scroll the target highlight into view
     if (ok && this._markerTargetExcerpt) {
       const target = this._markerTargetExcerpt;
       this._markerTargetExcerpt = null;
       try {
         const highlights = doc.querySelectorAll('.epub-highlight');
         const normTarget = target.replace(/\s+/g, ' ').trim();
         for (const hl of highlights) {
           const normHl = hl.textContent.replace(/\s+/g, ' ').trim();
           if (normHl.includes(normTarget) || normTarget.includes(normHl)) {
             const rect = hl.getBoundingClientRect();
             const win = doc.defaultView;
             if (win && win.scrollTo) {
               win.scrollTo({ top: win.scrollY + rect.top - rect.height / 2, behavior: 'smooth' });
             } else {
               hl.scrollIntoView({ behavior: 'smooth', block: 'center' });
             }
             break;
           }
         }
       } catch {}
     }
    return ok;
  },

  _highlightRetryTimer: null,
  _highlightRendering: false,

  injectHighlightsScript(doc, excerpts) {
    try {
      if (!doc || !doc.head) return;
      const id = 'study-inject-highlights';
      const oldScript = doc.getElementById(id);
      if (oldScript) oldScript.remove();
      const script = doc.createElement('script');
      script.id = id;
      script.textContent = `
        (function(excerpts) {
          function clearHighlights() {
            var hs = document.querySelectorAll('.epub-highlight');
            for (var i = 0; i < hs.length; i++) {
              var el = hs[i], p = el.parentNode;
              if (!p) continue;
              while (el.firstChild) p.insertBefore(el.firstChild, el);
              p.removeChild(el);
              p.normalize();
            }
          }
          function norm(s) {
            return s.replace(/[\u00A0\u2000-\u200B\u202F\u205F\u3000]/g, ' ')
                    .replace(/[^\S ]/g, ' ')
                    .replace(/\s+/g, ' ').trim();
          }
          function hexToRgba(hex, a) {
            try {
              var r = parseInt(hex.slice(1,3), 16);
              var g = parseInt(hex.slice(3,5), 16);
              var b = parseInt(hex.slice(5,7), 16);
              return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
            } catch(e) { return 'rgba(255,235,59,' + a + ')'; }
          }
          clearHighlights();
          var root = document.querySelector('[id^="chapter"]') || document.querySelector('.epub-body') || document.querySelector('body > div') || document.body;
          if (!root || !root.innerHTML || root.innerHTML.length < 100) return;
          var allNodes = [];
          var w = document.createTreeWalker(root, 1);
          while (w.nextNode()) {
            var n = w.currentNode;
            if (n.textContent.trim().length > 0 && !n.parentElement?.closest('.epub-highlight')) {
              allNodes.push(n);
            }
          }
          var groups = {};
          for (var i = 0; i < allNodes.length; i++) {
            var p = allNodes[i].parentNode;
            var k = p.tagName + ':' + (p.id || i);
            if (!groups[k]) groups[k] = { parent: p, nodes: [] };
            groups[k].nodes.push(allNodes[i]);
          }
          var keys = Object.keys(groups);
          for (var ki = 0; ki < keys.length; ki++) {
            var grp = groups[keys[ki]];
            var parent = grp.parent;
            var nodes = grp.nodes;
            var full = '';
            for (var ni = 0; ni < nodes.length; ni++) full += nodes[ni].textContent;
            var nFull = norm(full);
            for (var ei = 0; ei < excerpts.length; ei++) {
              var ex = excerpts[ei];
              var nEx = norm(ex.excerpt);
              if (!nEx) continue;
              var idx = 0;
              while ((idx = nFull.indexOf(nEx, idx)) !== -1) {
                var end = idx + nEx.length;
                var cum = 0, sNode = null, sOff = 0;
                for (var j = 0; j < nodes.length; j++) {
                  var nl = nodes[j].textContent.length;
                  if (cum + nl > idx) { sNode = nodes[j]; sOff = Math.min(idx - cum, nl); break; }
                  cum += nl;
                }
                if (!sNode) { idx = end; continue; }
                cum = 0;
                var eNode = null, eOff = 0;
                for (var j = 0; j < nodes.length; j++) {
                  var nl2 = nodes[j].textContent.length;
                  if (cum + nl2 >= end) { eNode = nodes[j]; eOff = Math.max(1, Math.min(end - cum, nl2)); break; }
                  cum += nl2;
                }
                if (!eNode) { idx = end; continue; }
                var rng = document.createRange();
                rng.setStart(sNode, sOff);
                rng.setEnd(eNode, eOff);
                var hl = document.createElement('span');
                hl.className = 'epub-highlight';
                hl.style.setProperty('--hl-color', hexToRgba(ex.color, 0.4));
                hl.style.setProperty('--hl-color-hover', hexToRgba(ex.color, 0.6));
                hl.title = ex.excerpt.substring(0, 80);
                hl.addEventListener('click', function() { try { window.parent.App.openPanel(); } catch(e) {} });
                var frag = rng.extractContents();
                hl.appendChild(frag);
                rng.insertNode(hl);
                nodes.length = 0;
                var w2 = document.createTreeWalker(parent, 1);
                while (w2.nextNode()) {
                  var nn = w2.currentNode;
                  if (nn.textContent.trim().length > 0 && !nn.parentElement?.closest('.epub-highlight')) nodes.push(nn);
                }
                full = '';
                for (var ni2 = 0; ni2 < nodes.length; ni2++) full += nodes[ni2].textContent;
                nFull = norm(full);
                idx = end + ex.excerpt.length;
              }
            }
          }
        })(` + JSON.stringify(excerpts) + `);
      `;
      doc.head.appendChild(script);
    } catch(e) {
      console.error('[highlights] injectHighlightsScript error:', e);
    }
  },

  renderHighlightsWithRetry(annotations, maxAttempts) {
    if (!this.currentChapter) return;
    if (!this.dom.epubReader) return;

    // If no annotations, clear existing highlights and return
    if (!annotations || !annotations.length) {
      const iframes = this.dom.epubReader.querySelectorAll('iframe');
      for (const iframe of iframes) {
        try {
          const doc = iframe.contentDocument || iframe.contentWindow.document;
          if (doc && doc.body) {
            this.clearHighlightsInView(doc);
          }
        } catch {}
      }
      try { this.currentView?.repaint?.(); } catch {}
      return;
    }

    // Cancel any pending retries and guard against concurrent renders
    clearTimeout(this._highlightRetryTimer);
    this._highlightRendering = true;

    const excerpts = annotations
      .filter(a => a.text_excerpt)
      .map(a => ({ excerpt: a.text_excerpt, color: a.user_color, cfi: a.css_selector }));

    if (!excerpts.length) {
      this._highlightRendering = false;
      return;
    }

    const self = this;
    const attempts = maxAttempts || 8;
    const delay = 300;

    const tryRender = (attempt) => {
      if (attempt >= attempts) {
        console.warn('[highlights] failed to render after', attempts, 'attempts');
        self._highlightRendering = false;
        return;
      }

      const iframes = self.dom.epubReader.querySelectorAll('iframe');
      let rendered = false;

      for (const iframe of iframes) {
        try {
          const doc = iframe.contentDocument || iframe.contentWindow.document;
          if (!doc || !doc.body) continue;
          if (!doc.body.innerHTML || doc.body.innerHTML.length < 100) continue;

          const ok = self.renderHighlightsInViewFromDoc(doc, excerpts.map(e => ({ text_excerpt: e.excerpt, user_color: e.color, css_selector: e.cfi })));
          if (ok) {
            rendered = true;
          }
        } catch {}
      }

      if (rendered) {
        try { self.currentView?.repaint?.(); } catch {}
      }

       if (rendered) {
          self._highlightRendering = false;
        } else {
         self._highlightRetryTimer = setTimeout(() => tryRender(attempt + 1), delay);
       }
    };

    tryRender(0);
  },

  renderHighlights(annotations) {
    this.renderHighlightsWithRetry(annotations, 5);
  },

  clearHighlights() {
    if (!this.currentView) return;
    try {
      this.clearHighlightsInView(this.currentView.document);
    } catch (e) {
      console.error('[highlights] clearHighlights error:', e);
    }
  },

  clearIframeSelection() {
    if (!this.dom.epubReader) return;
    const iframes = this.dom.epubReader.querySelectorAll('iframe');
    for (const iframe of iframes) {
      try {
        const sel = iframe.contentWindow.getSelection();
        if (sel && !sel.isCollapsed) sel.removeAllRanges();
      } catch {}
    }
  },

  clearHighlightsInView(doc) {
    try {
      const highlights = doc.querySelectorAll('.epub-highlight');
      highlights.forEach(el => {
        const parent = el.parentNode;
        if (parent) {
          while (el.firstChild) {
            parent.insertBefore(el.firstChild, el);
          }
          parent.removeChild(el);
          parent.normalize();
        }
      });
    } catch (e) {
      console.error('[highlights] clearHighlightsInView error:', e);
    }
  },

   parseCfiRangeOffsets(cfi) {
      try {
        const m = cfi.match(/^epubcfi\((.+)\)$/);
        if (!m) return null;
        const inner = m[1];
        const commaIdx = inner.indexOf(',');
        if (commaIdx === -1) return null;
        const startInner = inner.substring(0, commaIdx);
        const endInner = inner.substring(commaIdx + 1);
        const extractTerminalOffset = (s) => {
          const parts = s.split('/');
          const last = parts[parts.length - 1];
          const m2 = last.match(/^(\d+)([ip].*)?$/);
          return m2 ? parseInt(m2[1], 10) : null;
        };
        const startOffset = extractTerminalOffset(startInner);
        const endOffset = extractTerminalOffset(endInner);
        if (startOffset === null || endOffset === null) return null;
        return { startOffset, endOffset };
      } catch (e) {
        return null;
      }
    },

    getRawTextPosition(textNodes, normIdx) {
      try {
        const fullRaw = textNodes.map(n => n.textContent).join('');
        const fullNorm = this.normalizeForMatch(fullRaw);
        if (normIdx >= fullNorm.length) return fullRaw.length;
        // Find the character in the raw text that corresponds to normIdx
        // by finding the shortest raw substring whose normalization starts with fullNorm[0..normIdx]
        let lo = 0, hi = fullRaw.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          const normMid = this.normalizeForMatch(fullRaw.substring(0, mid)).length;
          if (normMid <= normIdx) lo = mid + 1;
          else hi = mid;
        }
        return lo;
      } catch (e) {
        return normIdx;
      }
    },

   injectTextHighlights(container, excerpts) {
    try {
      const doc = container.ownerDocument;
      const self = this;

      // Bail early if container is empty
      if (!container.innerHTML || container.innerHTML.length < 100) {
        console.log('[highlights] container empty, skipping');
        return false;
      }

      // Find the actual content root — epub.js may wrap content in nested divs
      let contentRoot = container.querySelector('[id^="chapter"]')
        || container.querySelector('.epub-body')
        || container.querySelector('body > div');

      // If the selected root is just an empty wrapper (epub.js sometimes
      // renders a placeholder div), fall back to the full body.
      if (contentRoot && (!contentRoot.innerHTML || contentRoot.innerHTML.length < 100)) {
        contentRoot = null;
      }
      if (!contentRoot) contentRoot = container;

      const collectTextNodes = (parent) => {
        const nodes = [];
        const walker = doc.createTreeWalker(
          parent,
          1, // SHOW_TEXT
          { acceptNode: (n) => n.textContent.trim().length > 0 ? 3 : 2 },
          false
        );
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (!node.parentElement?.closest('.epub-highlight')) {
            nodes.push(node);
          }
        }
        return nodes;
      };

      const collectTextNodesRecursive = (parent) => {
        const nodes = [];
        const walk = (el) => {
          for (const child of el.childNodes) {
            if (child.nodeType === 3) {
              if (child.textContent.trim().length > 0 && !child.parentElement?.closest('.epub-highlight')) {
                nodes.push(child);
              }
            } else if (child.nodeType === 1) {
              walk(child);
            }
          }
        };
        walk(parent);
        return nodes;
      };

      let allTextNodes = collectTextNodes(contentRoot);
      if (!allTextNodes.length) {
        allTextNodes = collectTextNodesRecursive(contentRoot);
      }
      if (!allTextNodes.length) {
        return false;
      }

      const parentGroups = new Map();
      allTextNodes.forEach(node => {
        const parent = node.parentNode;
        if (!parentGroups.has(parent)) parentGroups.set(parent, []);
        parentGroups.get(parent).push(node);
      });

      // Deduplicate excerpts: group by CFI (or by text if no CFI), keep one highlight per unique position
      const seenKeys = new Set();
      const uniqueExcerpts = [];
      for (const ex of excerpts) {
        const key = (ex.cfi || '__text__:' + ex.excerpt) ;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          uniqueExcerpts.push(ex);
        }
      }

      let anyWrapped = false;
      const wrappedCfiKeys = new Set();
      for (const [parent, textNodes] of parentGroups) {
        const fullText = textNodes.map(n => n.textContent).join('');
        const normalizedFull = self.normalizeForMatch(fullText);

        for (const { excerpt, color, cfi } of uniqueExcerpts) {
          const normExcerpt = self.normalizeForMatch(excerpt);
          if (!normExcerpt) continue;

          if (cfi) {
            if (wrappedCfiKeys.has(cfi)) continue;
            const offsets = self.parseCfiRangeOffsets(cfi);
            const targetPos = offsets ? offsets.startOffset : null;

            // Collect all occurrences in this parent group
            const occurrences = [];
            let scanIdx = 0;
            while ((scanIdx = normalizedFull.indexOf(normExcerpt, scanIdx)) !== -1) {
              const rawPos = self.getRawTextPosition(textNodes, scanIdx);
              occurrences.push({
                normIdx: scanIdx,
                normEnd: scanIdx + normExcerpt.length,
                rawPos: rawPos,
              });
              scanIdx = scanIdx + normExcerpt.length;
            }

            let chosenOcc = null;
            if (targetPos !== null && occurrences.length > 1) {
              // Multiple occurrences: pick the one closest to the CFI offset
              let bestDist = Infinity;
              for (const occ of occurrences) {
                const dist = Math.abs(occ.rawPos - targetPos);
                if (dist < bestDist) {
                  bestDist = dist;
                  chosenOcc = occ;
                }
              }
            } else if (occurrences.length > 0) {
              // Single occurrence or no valid target: use first
              chosenOcc = occurrences[0];
            }

            if (chosenOcc) {
              const wrapped = self.wrapTextRange(parent, textNodes, chosenOcc.normIdx, chosenOcc.normEnd, excerpt, color);
              if (wrapped) {
                anyWrapped = true;
                wrappedCfiKeys.add(cfi);

                textNodes.length = 0;
                textNodes.push(...collectTextNodes(parent));
                if (!textNodes.length) textNodes.push(...collectTextNodesRecursive(parent));
              }
            }
          } else {
            // No CFI: text matching fallback (wrap all occurrences)
            let idx = 0;
            while ((idx = normalizedFull.indexOf(normExcerpt, idx)) !== -1) {
              const end = idx + normExcerpt.length;
              const wrapped = self.wrapTextRange(parent, textNodes, idx, end, excerpt, color);
              if (wrapped) {
                anyWrapped = true;

                textNodes.length = 0;
                textNodes.push(...collectTextNodes(parent));
                if (!textNodes.length) textNodes.push(...collectTextNodesRecursive(parent));
                const newFull = textNodes.map(n => n.textContent).join('');
                idx = end + excerpt.length;
              } else {
                idx = end;
              }
            }
          }
        }
      }

      // Fallback: try matching across all text nodes for CFI'd excerpts not yet wrapped
      for (const { excerpt, color, cfi } of uniqueExcerpts) {
        if (!cfi || wrappedCfiKeys.has(cfi)) continue;
        const normExcerpt = self.normalizeForMatch(excerpt);
        if (!normExcerpt) continue;
        const allFull = allTextNodes.map(n => n.textContent).join('');
        const allNorm = self.normalizeForMatch(allFull);
        let scanIdx = 0;
        const allOcc = [];
        while ((scanIdx = allNorm.indexOf(normExcerpt, scanIdx)) !== -1) {
          const rawPos = self.getRawTextPosition(allTextNodes, scanIdx);
          allOcc.push({ normIdx: scanIdx, normEnd: scanIdx + normExcerpt.length, rawPos: rawPos });
          scanIdx += normExcerpt.length;
        }
        if (!allOcc.length) continue;
        const aOffsets = self.parseCfiRangeOffsets(cfi);
        const aTarget = aOffsets ? aOffsets.startOffset : null;
        let aChosen = null;
        if (aTarget !== null && allOcc.length > 1) {
          let bestD = Infinity;
          for (const o of allOcc) { const d = Math.abs(o.rawPos - aTarget); if (d < bestD) { bestD = d; aChosen = o; } }
        } else { aChosen = allOcc[0]; }
        if (aChosen) {
          const wrapped = self.wrapTextRange(contentRoot, allTextNodes, aChosen.normIdx, aChosen.normEnd, excerpt, color);
          if (wrapped) {
            anyWrapped = true;
            wrappedCfiKeys.add(cfi);

            allTextNodes.length = 0;
            allTextNodes.push(...collectTextNodes(contentRoot));
            if (!allTextNodes.length) allTextNodes.push(...collectTextNodesRecursive(contentRoot));
          }
        }
      }

      return anyWrapped;
    } catch (e) {
      console.error('[highlights] injectTextHighlights error:', e);
      return false;
    }
  },

  wrapTextRange(parent, textNodes, startIdx, endIdx, excerpt, color) {
    try {
      const doc = parent.ownerDocument;
      const range = doc.createRange();

      let cumulative = 0;
      let startNode = null;
      let startOffset = 0;
      for (const node of textNodes) {
        const nodeNorm = this.normalizeForMatch(node.textContent) || node.textContent;
        const nodeLen = nodeNorm.length;
        if (cumulative + nodeLen > startIdx) {
          startNode = node;
          startOffset = Math.min(startIdx - cumulative, node.textContent.length);
          break;
        }
        cumulative += nodeLen;
      }
      if (!startNode) return false;

      cumulative = 0;
      let endNode = null;
      let endOffset = 0;
      for (const node of textNodes) {
        const nodeNorm = this.normalizeForMatch(node.textContent) || node.textContent;
        const nodeLen = nodeNorm.length;
        if (cumulative + nodeLen >= endIdx) {
          endNode = node;
          endOffset = Math.min(Math.max(endIdx - cumulative, 1), node.textContent.length);
          break;
        }
        cumulative += nodeLen;
      }
      if (!endNode) return false;

      range.setStart(startNode, startOffset);
      range.setEnd(endNode, endOffset);

      const highlight = doc.createElement('span');
      highlight.className = 'epub-highlight';
      highlight.style.setProperty('--hl-color', this.adjustAlpha(color, 0.4));
      highlight.style.setProperty('--hl-color-hover', this.adjustAlpha(color, 0.6));
      highlight.title = excerpt.substring(0, 80) + (excerpt.length > 80 ? '...' : '');

      const frag = range.extractContents();
      highlight.appendChild(frag);
      // range.insertNode places the element exactly at the range's collapsed
      // endpoint — reliable regardless of DOM structure or partial node consumption
      range.insertNode(highlight);

      return true;
    } catch (e) {
      console.error('[highlights] wrapTextRange error:', e);
      return false;
    }
  },

   cfiStartPoint(cfi) {
     if (!cfi) return cfi;
     // Range CFI: epubcfi(/6/4!/4/2/2,/6/4!/4/2/1100)
     // The epubcfi() wrapper is at depth 1, so the range separator comma is at depth 1
     let depth = 0;
     for (let i = 0; i < cfi.length; i++) {
       const ch = cfi[i];
       if (ch === '[' || ch === '(') depth++;
       if (ch === ']' || ch === ')') depth--;
       if (ch === ',' && depth === 1) {
         return cfi.substring(0, i) + ')';
       }
     }
     return cfi;
   },

  cfiToChapterHref(cfi) {
    if (!cfi) return null;
    // CFI format: epubcfi(/6/4!/4/2/2,...)
    //   /6/4  = spine index 4 (the chapter)
    //   !     = separator between spine reference and internal path
    //   /4/2/2 = path within the chapter's DOM
    // We need to extract the href from the spine item at the given index.
    try {
      const m = cfi.match(/^epubcfi\(\d+\/(\d+)!/);
      if (m && this.spineItems.length > 0) {
        const spineIdx = parseInt(m[1], 10);
        if (spineIdx >= 0 && spineIdx < this.spineItems.length) {
          return this.spineItems[spineIdx].href;
        }
      }
    } catch {}
    return null;
  },

  adjustAlpha(hexColor, alpha) {
    try {
      const r = parseInt(hexColor.slice(1, 3), 16);
      const g = parseInt(hexColor.slice(3, 5), 16);
      const b = parseInt(hexColor.slice(5, 7), 16);
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    } catch {
      return `rgba(255, 235, 59, ${alpha})`;
    }
  },

  // Called from the injected selection handler script inside the epub iframe.
  // The iframe passes the selected text and the range's bounding rect (relative
  // to the iframe's viewport), plus the iframe's own getBoundingClientRect.
  // This method extracts the CFI from the iframe's live selection and shows the toolbar.
  handleIframeSelection(text, rect, iframeRect, cfi) {
    try {
      this.selectedCfi = null;
      if (cfi && typeof cfi === 'string') {
        this.selectedCfi = cfi;
      } else {
        const iframes = this.dom.epubReader.querySelectorAll('iframe');
        for (const iframe of iframes) {
          try {
            const sel = iframe.contentWindow.getSelection();
            if (sel && !sel.isCollapsed && sel.toString().trim() === text) {
              const range = sel.getRangeAt(0);
              if (this.epub && this.epub.cfiFromRange) {
                const result = this.epub.cfiFromRange(range);
                if (result && typeof result === 'string') {
                  this.selectedCfi = result;
                }
              }
              break;
            }
          } catch {}
        }
      }
      this._selectedText = text.length > 500 ? text.substring(0, 500) : text;
      this.showSelectionToolbar(null, null, this._selectedText, rect, iframeRect || { left: 0, top: 0 });
    } catch (e) {
      console.warn('[selection] handleIframeSelection error:', e);
    }
  },

  showSelectionToolbar(selection, contentWin, text, capturedRect, iframeOffset) {
    // Remove existing toolbar
    const existing = document.querySelector('.selection-toolbar');
    if (existing) existing.remove();

    const isMobile = 'ontouchstart' in window && window.innerWidth <= 900;

    let rect;
    if (capturedRect) {
      rect = capturedRect;
      if (iframeOffset) {
        rect = {
          left: rect.left + iframeOffset.left,
          top: rect.top + iframeOffset.top,
          right: rect.right + iframeOffset.left,
          bottom: rect.bottom + iframeOffset.top,
          width: rect.width,
          height: rect.height,
        };
      }
    } else {
      try {
        rect = selection.getRangeAt(0).getBoundingClientRect();
        if (iframeOffset) {
          rect = {
            left: rect.left + iframeOffset.left,
            top: rect.top + iframeOffset.top,
            right: rect.right + iframeOffset.left,
            bottom: rect.bottom + iframeOffset.top,
            width: rect.width,
            height: rect.height,
          };
        }
      } catch (e) {
        return;
      }
    }

    // Guard against null / undefined text (e.g. broken selection)
    const safeText = (text || '').toString();

    const toolbar = document.createElement('div');
    toolbar.className = 'selection-toolbar';

    const excerpt = safeText.substring(0, 60) + (safeText.length > 60 ? '...' : '');

    if (isMobile) {
      toolbar.classList.add('floating-mobile');
      toolbar.innerHTML = `
        <span class="toolbar-excerpt">${excerpt}</span>
        <button id="annotate-btn">
          <svg width="16" height="16" viewBox="0 0 14 14" fill="none"><path d="M10 1.5C10 1.5 10 1 10.5 1C11 1 11 1.5 11 1.5L12.5 3L7 8.5L4 9L3.5 6L9 1.5Z" fill="currentColor"/><path d="M3 11C3 11 2 12.5 4 12.5C6 12.5 5 11 5 11" fill="currentColor"/></svg>
          Annotate
        </button>
        <button id="dismiss-toolbar">
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M4 4l10 10M14 4L4 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
        </button>
      `;
    } else {
      toolbar.innerHTML = `
        <button id="annotate-btn">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M10 1.5C10 1.5 10 1 10.5 1C11 1 11 1.5 11 1.5L12.5 3L7 8.5L4 9L3.5 6L9 1.5Z" fill="currentColor"/><path d="M3 11C3 11 2 12.5 4 12.5C6 12.5 5 11 5 11" fill="currentColor"/></svg>
          Annotate
        </button>
        <div class="separator"></div>
        <button id="dismiss-toolbar">Dismiss</button>
      `;
    }

    // Floating position: above selection with translateY(-100%), or below if no room
    const toolbarHeight = isMobile ? 52 : 44;
    let top = rect.top - 8;
    if (top - toolbarHeight < 8) {
      top = rect.bottom + 8;
      toolbar.style.transform = 'none';
    }
    toolbar.style.top = top + 'px';

    // Centered on selection, clamped to viewport
    if (isMobile) {
      const pad = 8;
      toolbar.style.left = pad + 'px';
      toolbar.style.right = pad + 'px';
    } else {
      const toolbarWidth = 200;
      let left = rect.left + rect.width / 2 - toolbarWidth / 2;
      left = Math.max(8, Math.min(left, window.innerWidth - toolbarWidth - 8));
      toolbar.style.left = left + 'px';
    }

    document.body.appendChild(toolbar);

    const annotateBtn = toolbar.querySelector('#annotate-btn');
    const dismissBtn = toolbar.querySelector('#dismiss-toolbar');

    // Store text reference on App for reliable access in modal
    this._selectedText = text;

    // Use click for reliable mobile + desktop button activation
    if (annotateBtn) {
      annotateBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toolbar.remove();
        try { if (selection && selection.removeAllRanges) selection.removeAllRanges(); } catch {}
        try { if (contentWin && contentWin.getSelection && contentWin.getSelection().isCollapsed === false) contentWin.getSelection().removeAllRanges(); } catch {}
        const selText = this._selectedText || text;
        this.openRecordModal(selText, null, this.selectedCfi);
      });
    }

    if (dismissBtn) {
      dismissBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toolbar.remove();
        try { if (selection && selection.removeAllRanges) selection.removeAllRanges(); } catch {}
        try { if (contentWin && contentWin.getSelection && contentWin.getSelection().isCollapsed === false) contentWin.getSelection().removeAllRanges(); } catch {}
        try {
          const iframes = document.querySelectorAll('#epub-reader iframe');
          for (const iframe of iframes) {
            try {
              const isel = iframe.contentWindow.getSelection();
              if (isel && !isel.isCollapsed) isel.removeAllRanges();
            } catch {}
          }
        } catch {}
      });
    }

    // Auto-dismiss on outside tap — delayed to avoid conflict with selection touchend
    const dismissHandler = (e) => {
      if (toolbar.parentNode && !toolbar.contains(e.target)) {
        toolbar.remove();
        document.removeEventListener('pointerdown', dismissHandler);
      }
    };
    setTimeout(() => {
      document.addEventListener('pointerdown', dismissHandler);
    }, 500);
  },

  dismissSelectionToolbar() {
    const existing = document.querySelector('.selection-toolbar');
    if (existing) existing.remove();
  },

  async prevChapter() {
    if (this.rendition) {
      try {
        await this.rendition.prev();
      } catch {}
    }
  },

  async nextChapter() {
    if (this.rendition) {
      try {
        await this.rendition.next();
      } catch {}
    }
  },

  startChapterHold(e, direction) {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    this.stopChapterHold();
    this._chapterHoldDirection = direction;
    this._chapterHoldBusy = false;

    const trigger = () => {
      if (!this._chapterHoldBusy) {
        this._chapterHoldBusy = true;
        this[direction === 'prev' ? 'prevChapter' : 'nextChapter']().finally(() => {
          this._chapterHoldBusy = false;
        });
      }
    };

    trigger();

    this._chapterHoldTimeout = setTimeout(() => {
      this._chapterHoldTimer = setInterval(trigger, 50);
    }, 400);
  },

  stopChapterHold() {
    if (this._chapterHoldTimeout) {
      clearTimeout(this._chapterHoldTimeout);
      this._chapterHoldTimeout = null;
    }
    if (this._chapterHoldTimer) {
      clearInterval(this._chapterHoldTimer);
      this._chapterHoldTimer = null;
    }
    this._chapterHoldBusy = false;
  },

  refreshLocation() {
    try {
      let val = null;
      // Primary: CFI-based position (always current)
      if (this.epub?.locations?.locationFromCfi && this._currentCfi) {
        val = this.epub.locations.locationFromCfi(this._currentCfi);
      }
      // Fallback: page-level position from epub.js locations
      if ((val == null || val < 0) && this.epub?.locations?.current && typeof this.epub.locations.current === 'function') {
        val = this.epub.locations.current();
      }
      // Fallback: spine-based chapter position
      if ((val == null || val < 0) && this.totalLocations && this.currentChapter) {
        const spineIdx = this.spineMap[this.currentChapter];
        if (spineIdx != null && this.spineItems.length > 0) {
          const ratio = (spineIdx + 0.5) / this.spineItems.length;
          val = Math.round(ratio * this.totalLocations);
        }
      }
      if (val != null && val >= 0) {
        this.currentLocationIndex = val;
        this.currentLocationValue = val;
      }
    } catch {}
    this.updateScrollbarThumb();
  },

  updateChapterInfo() {
    if (this.currentChapter) {
      const parts = this.currentChapter.split('/');
      const filename = parts[parts.length - 1];
      const name = filename.replace(/\.[^.]+$/, '').replace(/[\[\]\-_.]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      if (this.dom.chapterInfo) this.dom.chapterInfo.textContent = name || 'Reading...';
    }
    // Highlight active chapter in TOC
    document.querySelectorAll('.toc-item').forEach((el) => {
      el.classList.toggle('active', el.dataset.href === this.currentChapter);
    });
  },

  updateChapterProgress(label) {
    if (this.dom.chapterInfo) this.dom.chapterInfo.textContent = label;
  },

 onProgressUpdate(location) {
    if (!this.currentBookId || !this.totalLocations) return;
    const current = this.currentLocationValue;
    this.saveProgressDefer(current, this.totalLocations);
  },

  saveProgressDefer(currentLocation, totalLocations) {
    // Debounce: only save if location changed meaningfully (>5% shift or first save)
    const pct = totalLocations > 0 ? currentLocation / totalLocations : 0;
    if (this.lastSavedLocation !== null && Math.abs(pct - this.lastSavedLocation) < 0.05) return;

    // Update the visual progress bar immediately
    this.updateBookProgressInList();

    clearTimeout(this.progressSaveTimer);
    this.progressSaveTimer = setTimeout(async () => {
      try {
        // Read current values at save time, not at call time. During resume,
        // the relocated event from rendition.display() updates currentLocationIndex
        // after this timer was scheduled — we want to save the latest position.
        const saveLocation = this.currentLocationValue;
        const saveTotal = this.totalLocations;
        await API.saveProgress(
          this.currentBookId,
          this.currentChapter,
          this._currentCfi || null,
          saveLocation,
          saveTotal
        );
        const savePct = saveTotal > 0 ? saveLocation / saveTotal : 0;
        this.lastSavedLocation = savePct;
      } catch (err) {
        console.error('Failed to save progress:', err);
      }
    }, 3000);
  },

  restoreProgress(book) {
    const bookData = this.booksList?.find((b) => b.id === book.id);
    if (bookData?.progress?.chapter_href) return bookData.progress;
    return null;
  },

  // Immediately persist progress for the current book (not debounced).
  // Call this before switching books so the pending save isn't lost.
  async saveProgressNow() {
    if (!this.currentBookId || !this.totalLocations) return;
    clearTimeout(this.progressSaveTimer);
    try {
      await API.saveProgress(
        this.currentBookId,
        this.currentChapter,
        this._currentCfi || null,
        this.currentLocationValue,
        this.totalLocations
      );
      const savePct = this.totalLocations > 0 ? this.currentLocationValue / this.totalLocations : 0;
      this.lastSavedLocation = savePct;
    } catch (err) {
      console.error('Failed to save progress:', err);
    }
  },

  updateBookProgressInList() {
    // Refresh progress visually in the book list without full reload
    document.querySelectorAll('.book-item').forEach((el) => {
      const id = parseInt(el.dataset.id);
      if (id !== this.currentBookId) return;
      const total = this.totalLocations || 0;
      const current = this.currentLocationValue || 0;
      const pct = total > 0 ? Math.round((current / total) * 100) : 0;
      let bar = el.querySelector('.book-progress-bar');
      if (!bar) {
        bar = document.createElement('div');
        bar.className = 'book-progress-bar';
        el.querySelector('.book-info').appendChild(bar);
      }
      bar.style.setProperty('--progress', `${pct}%`);
    });
  },

  // ── Scrollbar ──
  buildSpineMap() {
    if (!this.epub || !this.epub.spine) return;

    const items = this.epub.spine.items;
    if (!items || !items.length) return;

    this.spineItems = items.map((item, i) => ({ href: item.href, index: i }));
    this.spineMap = {};
    items.forEach((item, i) => {
      this.spineMap[item.href] = i;
    });
  },

  getChapterPosition(chapterHref) {
    const idx = this.spineMap[chapterHref];
    if (idx == null) return null;
    const total = this.spineItems.length;
    if (total === 0) return 0;
    return ((idx + 0.5) / total) * 100;
  },

  async loadAllBookAnnotations() {
    if (!this.currentBookId) return;
    try {
      const { annotations } = await API.getAllAnnotations(this.currentBookId);
      this.allBookAnnotations = annotations || [];
      this.renderScrollbarMarkers();
    } catch (err) {
      console.error('Failed to load all annotations:', err);
    }
  },

renderScrollbarMarkers() {
      if (!this.dom.scrollbarMarkers || !this.spineItems.length) return;

      this.dom.scrollbarMarkers.innerHTML = '';

      const totalLocs = this.totalLocations || 1;
      const thumbWidthPct = this.getThumbWidthPct();
      const maxPct = 100 - thumbWidthPct;

      this.allBookAnnotations.forEach((a) => {
        let locIdx = null;

        // Use stored location_index (captured at save time) as the primary source
        if (a.location_index != null && a.location_index >= 0) {
          locIdx = a.location_index;
        }

        // Fallback: try CFI-based position
        if (locIdx == null && a.css_selector) {
          const locationsApi = this.epub?.locations?.locationFromCfi;
          if (locationsApi) {
            try {
              const pointCfi = this.cfiStartPoint(a.css_selector);
              const loc = locationsApi(pointCfi);
              if (loc != null && loc >= 0) {
                locIdx = loc;
              }
            } catch {}
          }
        }

        // Fallback: chapter-level estimate
        if (locIdx == null) {
          const chapterHref = a.chapter_href || (a.css_selector ? this.cfiToChapterHref(a.css_selector) : null);
          const spineIdx = chapterHref ? this.spineMap[chapterHref] : null;
          if (spineIdx != null && this.spineItems.length > 0) {
            locIdx = Math.round(((spineIdx + 0.5) / this.spineItems.length) * (totalLocs - 1));
          }
        }

        if (locIdx == null) return;

        // Position marker center at the thumb's center for the same content position.
        const ratio = locIdx / totalLocs;
        const pos = ratio * maxPct + thumbWidthPct / 2;

        const marker = document.createElement('div');
        marker.className = 'scrollbar-marker';
        marker.style.left = `${pos}%`;
        marker.style.backgroundColor = a.user_color;
        const parts = [];
        if (a.audio_path) parts.push('voice');
        else parts.push('text');
        marker.title = `${a.user_name}: ${parts.join(', ')} — ${a.text_excerpt ? a.text_excerpt.substring(0, 80) + (a.text_excerpt.length > 80 ? '…' : '') : ''}`;
        marker.addEventListener('click', async (e) => {
          e.stopPropagation();
          const chapterHref = a.chapter_href || (a.css_selector ? this.cfiToChapterHref(a.css_selector) : null);
          if (!chapterHref) return;

          const targetLoc = locIdx;
          this.currentLocationIndex = targetLoc;
          this.currentLocationValue = targetLoc;
          this._lastTargetLocation = targetLoc;
           this._markerTargetLocation = targetLoc;
          this._navigatingFromMarker = true;
          this._markerTargetExcerpt = a.text_excerpt || null;

          this.highlightsRenderedChapter = null;

          // Step 1: navigate to the approximate position using the location map
          const locList = this.epub?.locations?._locations;
          const locCfi = (locList && targetLoc >= 0 && targetLoc < locList.length) ? locList[targetLoc] : null;
          const step1 = locCfi || chapterHref;
          this._skipRelocatedCount++;
          await this.rendition?.display(step1);

          // Step 2: jump to the exact annotation CFI within the now-loaded chapter
          const exactCfi = a.css_selector ? this.cfiStartPoint(a.css_selector) : null;
          if (exactCfi) {
            this._markerTargetLocation = targetLoc;
            this._navigatingFromMarker = true;
            await this.rendition?.display(exactCfi);
          }

          this.updateScrollbarThumb();
          this.dom.scrollbarTrack.focus({ preventScroll: true });

          // Poll for highlight to appear and scroll to it
          const targetExcerpt = (a.text_excerpt || '').replace(/\s+/g, ' ').trim();
          if (!targetExcerpt) return;
          const self = this;
          let attempt = 0;
          const maxAttempts = 20;
          const tryScroll = () => {
            attempt++;
            try {
              const doc = self.rendition?.getDocument?.();
              if (!doc) {
                if (attempt < maxAttempts) setTimeout(tryScroll, 100);
                return;
              }
              const highlights = doc.querySelectorAll('.epub-highlight');
              for (const hl of highlights) {
                const normHl = hl.textContent.replace(/\s+/g, ' ').trim();
                if (normHl.includes(targetExcerpt) || targetExcerpt.includes(normHl)) {
                  const rect = hl.getBoundingClientRect();
                  const win = doc.defaultView;
                  if (win && win.scrollTo) {
                    win.scrollTo({ top: win.scrollY + rect.top - (win.innerHeight || rect.height) / 2, behavior: 'smooth' });
                  } else {
                    hl.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  }
                  return;
                }
              }
            } catch {}
            if (attempt < maxAttempts) setTimeout(tryScroll, 100);
          };
          setTimeout(tryScroll, 300);
        });
      this.dom.scrollbarMarkers.appendChild(marker);
    });
  },

  getThumbWidthPct() {
    if (!this.dom.scrollbarThumb) return 8;
    const computed = getComputedStyle(this.dom.scrollbarThumb).getPropertyValue('--thumb-width-pct').trim();
    return parseFloat(computed) || 8;
  },

  setThumbPosition(leftPct, skipTransition) {
    if (!this.dom.scrollbarThumb) return;
    const thumbWidthPct = this.getThumbWidthPct();
    const maxLeft = 100 - thumbWidthPct;
    const clamped = Math.min(maxLeft, Math.max(0, leftPct));
    if (skipTransition) {
      this.dom.scrollbarThumb.style.transition = 'none';
      this.dom.scrollbarThumb.style.left = `${clamped}%`;
      // Force reflow then restore transition
      this.dom.scrollbarThumb.offsetHeight;
      this.dom.scrollbarThumb.style.transition = '';
    } else {
      this.dom.scrollbarThumb.style.left = `${clamped}%`;
    }
  },

  updateScrollbarThumb(position) {
    if (!this.dom.scrollbarThumb || !this.totalLocations) return;

    const current = position !== undefined ? position : this.currentLocationIndex;
    const ratio = this.totalLocations > 0 ? current / this.totalLocations : 0;
    const thumbWidthPct = this.getThumbWidthPct();
    const leftPct = ratio * (100 - thumbWidthPct);

    const targetLeft = `${leftPct}%`;
    const currentLeft = this.dom.scrollbarThumb.style.left;
    if (currentLeft === targetLeft) return;

    this.dom.scrollbarThumb.style.left = targetLeft;

    // Update ARIA attributes for accessibility
    if (this.dom.scrollbarTrack) {
      const pct = Math.round(ratio * 100);
      this.dom.scrollbarTrack.setAttribute('aria-valuenow', pct);
    }
  },

  initScrollbarDrag() {
    this.cleanupScrollbarDrag();
    if (!this.dom.scrollbarTrack || !this.dom.scrollbarThumb) return;

    let isDragging = false;
    let rafId = null;
    let lastClientX = null;
    let initialClientX = null;
    let lastNavLocation = -1;
    let cachedTrackRect = null;
    let cachedThumbWidthPct = 8;

    // Throttle rendition.display() to ~10/sec — epub.js can't keep up with 60fps calls
    const NAV_THROTTLE = 100;
    const RECT_REFRESH_INTERVAL = 3000; // Refresh track rect every 3s during long drags
    let lastNavTime = 0;
    let lastRectRefresh = 0;

    const getTrackRect = () => {
      cachedTrackRect = this.dom.scrollbarTrack.getBoundingClientRect();
      return cachedTrackRect;
    };

    const clientXToRatio = (clientX) => {
      const rect = cachedTrackRect || getTrackRect();
      return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    };

    // Unified RAF loop: updates thumb every frame, navigates at throttled rate
    const dragLoop = () => {
      if (!isDragging || lastClientX == null) return;
      const ratio = clientXToRatio(lastClientX);
      const maxLeft = 100 - cachedThumbWidthPct;
      const clampedLeft = Math.min(maxLeft, Math.max(0, ratio * maxLeft));
      this.dom.scrollbarThumb.style.left = clampedLeft + '%';

      // Periodically refresh track rect to account for layout shifts during long drags
      const now = performance.now();
      if (now - lastRectRefresh > RECT_REFRESH_INTERVAL) {
        lastRectRefresh = now;
        getTrackRect();
      }

        if (now - lastNavTime >= NAV_THROTTLE) {
           const targetLocation = this.totalLocations > 1
             ? Math.round(ratio * (this.totalLocations - 1))
             : 0;
           if (targetLocation !== lastNavLocation) {
             lastNavLocation = targetLocation;
             lastNavTime = now;
             this._lastTargetLocation = targetLocation;
             this.currentLocationIndex = targetLocation;
             this.currentLocationValue = targetLocation;

             // Spine-based chapter navigation — lightweight, no CFI resolution needed
             if (this.spineItems && this.spineItems.length > 0) {
               const spineIdx = Math.min(
                 Math.floor(ratio * this.spineItems.length),
                 this.spineItems.length - 1
               );
               if (this.spineItems[spineIdx]) {
                 this.rendition?.display(this.spineItems[spineIdx].href)?.catch(() => {});
               }
             }
           }
         }

       rafId = requestAnimationFrame(dragLoop);
    };

     const startDrag = (clientX) => {
        isDragging = true;
        this._scrollbarDragging = true;
        this.dom.scrollbarThumb.classList.add('dragging');
        // Ensure the track receives focus so arrow keys work after interaction
        this.dom.scrollbarTrack.focus({ preventScroll: true });
        lastClientX = clientX;
        initialClientX = clientX;
        lastNavLocation = -1;
        lastNavTime = performance.now() - NAV_THROTTLE; // Don't navigate until a frame passes
        lastRectRefresh = performance.now();
        getTrackRect();
        cachedThumbWidthPct = this.getThumbWidthPct();
        // Don't start RAF here — waits for first mousemove/touchmove so taps skip the drag loop
      };

    const onThumbMouseDown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      startDrag(e.clientX);
    };

    const onThumbTouchStart = (e) => {
      e.preventDefault();
      e.stopPropagation();
      startDrag(e.touches[0].clientX);
    };

    const onTrackClick = (e) => {
        if (e.target === this.dom.scrollbarThumb || e.target.closest('.scrollbar-marker')) return;
        // Skip click that fires after a drag release — endDrag already navigated
       if (this._skipNextTrackClick) {
         this._skipNextTrackClick = false;
         return;
       }
       this._skipRelocatedCount++;

       const rect = getTrackRect();
      const thumbWidthPct = this.getThumbWidthPct();
     const clickRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
       const centeredRatio = (clickRatio - thumbWidthPct / 200) * 100 / (100 - thumbWidthPct);
        const ratio = Math.max(0, Math.min(1, centeredRatio));

       const targetLocation = this.totalLocations > 1
         ? Math.round(ratio * (this.totalLocations - 1))
         : 0;
       this._lastTargetLocation = targetLocation;
       this.currentLocationIndex = targetLocation;
       this.currentLocationValue = targetLocation;

       // On click/tap: use CFI-based navigation for precise inside-chapter positioning
       const locList = this.epub?.locations?._locations;
       if (locList && locList.length > 0) {
         const idx = Math.min(Math.round(ratio * (locList.length - 1)), locList.length - 1);
         const cfi = locList[idx];
         if (cfi) {
           this.rendition?.display(cfi);
         }
       } else if (this.spineItems && this.spineItems.length > 0) {
         const spineIdx = Math.min(
           Math.floor(ratio * this.spineItems.length),
           this.spineItems.length - 1
         );
         if (this.spineItems[spineIdx]) {
           this.rendition?.display(this.spineItems[spineIdx].href)?.catch(() => {});
         }
       }
       this.setThumbPosition(ratio * (100 - thumbWidthPct));
      // Ensure the track has focus so arrow keys work after clicking
      this.dom.scrollbarTrack.focus({ preventScroll: true });
    };

     const onTrackTouchMove = (e) => {
       // If user moves far enough on the track, transition to drag mode
       const dx = Math.abs(e.touches[0].clientX - this._trackTouchStartX);
       const dy = Math.abs(e.touches[0].clientY - this._trackTouchStartY);
       if (dx > 8 || dy > 8) {
         this.dom.scrollbarTrack.removeEventListener('touchmove', onTrackTouchMove);
         startDrag(this._trackTouchStartX);
         lastClientX = e.touches[0].clientX;
         if (!rafId) rafId = requestAnimationFrame(dragLoop);
       }
     };

     const onTrackTouchStart = (e) => {
       if (e.target === this.dom.scrollbarThumb || e.target.closest('.scrollbar-marker')) return;
       this._trackTouchStartX = e.touches[0].clientX;
       this._trackTouchStartY = e.touches[0].clientY;
       this.dom.scrollbarTrack.addEventListener('touchmove', onTrackTouchMove, { passive: false });
     };

    const onMouseMove = (e) => {
      if (!isDragging) return;
      if (!rafId) rafId = requestAnimationFrame(dragLoop);
      lastClientX = e.clientX;
    };

    const onTouchMoveScoped = (e) => {
      if (!isDragging) return;
      e.preventDefault();
      if (!rafId) rafId = requestAnimationFrame(dragLoop);
      lastClientX = e.touches[0].clientX;
    };

  const endDrag = (finalClientX) => {
         if (!isDragging) return;
         isDragging = false;
        this.dom.scrollbarThumb.classList.remove('dragging');
        // Flag so onTrackClick (fired by browser-synthesized click after release)
        // doesn't trigger a second rendition.display() that races with this one
        this._skipNextTrackClick = true;
        requestAnimationFrame(() => { this._skipNextTrackClick = false; });

        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }

        // Final position flush: use actual release position (more accurate than last mousemove)
        const releaseX = finalClientX != null ? finalClientX : lastClientX;
        if (releaseX != null) {
          // Refresh track rect in case layout shifted during the drag
          getTrackRect();
          const ratio = clientXToRatio(releaseX);
          const maxLeft = 100 - cachedThumbWidthPct;
          const clampedLeft = Math.min(maxLeft, Math.max(0, ratio * maxLeft));
          this.dom.scrollbarThumb.style.left = clampedLeft + '%';

           // Detect tap vs drag
           const tapThreshold = 10;
           const moved = initialClientX != null ? Math.abs(releaseX - initialClientX) : Infinity;
           const isTap = moved <= tapThreshold;

           this._lastTargetLocation = this.totalLocations > 1
             ? Math.round(navRatio * (this.totalLocations - 1))
             : 0;
           this.currentLocationIndex = this._lastTargetLocation;
           this.currentLocationValue = this._lastTargetLocation;

            // Taps use CFI-based granular navigation (like desktop clicks);
            // drags use spine-based chapter navigation to avoid freezing.
            if (isTap) {
              const locList = this.epub?.locations?._locations;
              if (locList && locList.length > 0) {
                const idx = Math.min(Math.round(navRatio * (locList.length - 1)), locList.length - 1);
                const cfi = locList[idx];
                if (cfi) {
                  this.rendition?.display(cfi);
                }
              } else if (this.spineItems && this.spineItems.length > 0) {
                const spineIdx = Math.min(Math.floor(navRatio * this.spineItems.length), this.spineItems.length - 1);
                if (this.spineItems[spineIdx]) {
                  this.rendition?.display(this.spineItems[spineIdx].href)?.catch(() => {});
                }
              }
            } else {
              if (this.spineItems && this.spineItems.length > 0) {
                const spineIdx = Math.min(Math.floor(navRatio * this.spineItems.length), this.spineItems.length - 1);
                if (this.spineItems[spineIdx]) {
                  this.rendition?.display(this.spineItems[spineIdx].href)?.catch(() => {});
                }
              }
            }
         }

         this._scrollbarDragging = false;
      };

    const onMouseUp = (e) => endDrag(e.clientX);
    const onTouchEnd = (e) => {
      if (e.changedTouches && e.changedTouches.length) {
        endDrag(e.changedTouches[0].clientX);
      } else {
        endDrag();
      }
    };
    const onTouchCancel = () => endDrag();

    const onResize = () => {
      cachedTrackRect = null;
    };

    this.dom.scrollbarThumb.addEventListener('mousedown', onThumbMouseDown);
    this.dom.scrollbarThumb.addEventListener('touchstart', onThumbTouchStart, { passive: false });
    this.dom.scrollbarTrack.addEventListener('click', onTrackClick);
    this.dom.scrollbarTrack.addEventListener('touchstart', onTrackTouchStart, { passive: false });
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    document.addEventListener('touchmove', onTouchMoveScoped, { passive: false });
    document.addEventListener('touchend', onTouchEnd);
    document.addEventListener('touchcancel', onTouchCancel);
    window.addEventListener('resize', onResize);

    this._scrollbarListeners = {
      onThumbMouseDown,
      onThumbTouchStart,
      onTrackClick,
      onTrackTouchStart,
      onMouseMove,
      onMouseUp,
      onTouchMoveScoped,
      onTouchEnd,
      onTouchCancel,
      onResize,
    };
  },

cleanupScrollbarDrag() {
    const L = this._scrollbarListeners;
    if (!L) return;
    if (this.dom.scrollbarThumb) {
      this.dom.scrollbarThumb.removeEventListener('mousedown', L.onThumbMouseDown);
      this.dom.scrollbarThumb.removeEventListener('touchstart', L.onThumbTouchStart);
    }
    if (this.dom.scrollbarTrack) {
      this.dom.scrollbarTrack.removeEventListener('click', L.onTrackClick);
      this.dom.scrollbarTrack.removeEventListener('touchstart', L.onTrackTouchStart);
    }
    document.removeEventListener('mousemove', L.onMouseMove);
    document.removeEventListener('mouseup', L.onMouseUp);
    document.removeEventListener('touchmove', L.onTouchMoveScoped || L.onTouchMove, { passive: false });
    document.removeEventListener('touchend', L.onTouchEnd);
    document.removeEventListener('touchcancel', L.onTouchCancel);
    if (L.onResize) {
      window.removeEventListener('resize', L.onResize);
    }
    this._scrollbarListeners = null;

    if (this._scrollbarRafId) {
      cancelAnimationFrame(this._scrollbarRafId);
      this._scrollbarRafId = null;
    }
  },

  initScrollbarKeyboard() {
    this.cleanupScrollbarKeyboard();
    if (!this.dom.scrollbarTrack) return;

    const onKeydown = (e) => {
      // Don't handle keys while actively dragging — let the drag take priority
      if (this._scrollbarDragging) return;
      let navigateLocation = false;

      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
        e.preventDefault();
        this.prevChapter();
        this.dom.scrollbarTrack.blur();
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
        e.preventDefault();
        this.nextChapter();
        this.dom.scrollbarTrack.blur();
      } else if (e.key === 'Home') {
        e.preventDefault();
        this.currentLocationIndex = 0;
        this.currentLocationValue = 0;
        navigateLocation = true;
      } else if (e.key === 'End') {
        e.preventDefault();
        this.currentLocationIndex = this.totalLocations - 1;
        this.currentLocationValue = this.currentLocationIndex;
        navigateLocation = true;
      }

      if (navigateLocation) {
        const locIdx = this.currentLocationIndex;
        const ratio = this.totalLocations > 0 ? locIdx / (this.totalLocations - 1) : 0;
        this._skipRelocatedCount++;
        if (this.spineItems.length > 0) {
          const spineIdx = Math.min(Math.floor(ratio * this.spineItems.length), this.spineItems.length - 1);
          if (this.spineItems[spineIdx]) {
            this.rendition?.display(this.spineItems[spineIdx].href);
          }
        }
        this.updateScrollbarThumb();
      }
    };

    this.dom.scrollbarTrack.addEventListener('keydown', onKeydown);
    this._scrollbarKeyboardListener = onKeydown;
  },

  cleanupScrollbarKeyboard() {
    if (this.dom.scrollbarTrack && this._scrollbarKeyboardListener) {
      this.dom.scrollbarTrack.removeEventListener('keydown', this._scrollbarKeyboardListener);
    }
    this._scrollbarKeyboardListener = null;
  },

  // ── SSE (Real-time) ──
  subscribeAnnotations(bookId) {
    this.unsubscribeAnnotations();
    this.annotationSse = new EventSource(`/api/sse/annotations?bookId=${bookId}`);
    this.annotationSse.addEventListener('annotation', (e) => {
      const data = JSON.parse(e.data);
      if (data.type === 'created' || data.type === 'updated' || data.type === 'deleted') {
        if (data.chapterId === this.currentChapter) {
          this.highlightsRenderedChapter = null; // Allow re-render on annotation change
          clearTimeout(this._highlightRetryTimer);
          this._highlightRendering = false;
          this.loadAnnotations();
          this.loadAllBookAnnotations();
        } else {
          // Annotation on a different chapter — just refresh counts
          this.loadBooks();
        }
      }
    });
    this.annotationSse.addEventListener('bookmark', (e) => {
      const data = JSON.parse(e.data);
      if (data.type === 'created' || data.type === 'deleted') {
        this.loadBookmarks();
      }
    });
  },

  unsubscribeAnnotations() {
    if (this.annotationSse) {
      this.annotationSse.close();
      this.annotationSse = null;
    }
  },

  subscribeBooks() {
    this.unsubscribeBooks();
    this.booksSse = new EventSource('/api/sse/books');
    this.booksSse.addEventListener('book', (e) => {
      const data = JSON.parse(e.data);
      if (data.type === 'uploaded' || data.type === 'deleted') {
        this.loadBooks();
        // If the deleted book is the one we're reading, return to welcome
        if (data.type === 'deleted' && data.bookId === this.currentBookId) {
          this.currentBook = null;
          this.currentBookId = null;
          this.unsubscribeAnnotations();
          this.cleanupScrollbarDrag();
          this.cleanupScrollbarKeyboard();
          this.cleanupSwipeGestures();
          this.cleanupPanelSwipe();
          if (this.rendition) this.rendition.destroy();
          if (this.epub) this.epub.destroy();
          this.dom.epubReader.innerHTML = '';
          this.dom.readerContainer.classList.add('hidden');
         this.dom.welcomeState.classList.remove('hidden');
            this.dom.progressSection.style.display = 'none';
        }
      }
    });

    // Real-time progress updates
    this.booksSse.addEventListener('progress', (e) => {
      const data = JSON.parse(e.data);
      if (data.bookId === this.currentBookId) {
        this.renderProgress(this.currentBookId);
      }
      // Keep booksList in sync so restoreProgress reads current data
      // when switching between books without a full page reload.
      this.loadBooks();
    });
  },

  unsubscribeBooks() {
    if (this.booksSse) {
      this.booksSse.close();
      this.booksSse = null;
    }
  },

  // ── Annotations ──
  async loadAnnotations() {
    if (!this.currentBookId || !this.currentChapter) return;

    try {
      const { annotations } = await API.getAnnotations(this.currentBookId, this.currentChapter);
      this._currentChapterAnnotations = annotations;
      this.renderAnnotations(annotations);
      this.renderHighlights(annotations);
    } catch (err) {
      console.error('Failed to load annotations:', err);
    }
  },

  renderAnnotations(annotations) {
    this.dom.annotationCount.textContent = annotations.length;

    if (!annotations.length) {
      this.dom.annotationsList.innerHTML = `
        <div class="empty-state">
          <p>No annotations on this page yet.</p>
          <p class="empty-hint">Highlight some text to leave a note or voice annotation.</p>
        </div>
      `;
      return;
    }

    this.dom.annotationsList.innerHTML = '';
    annotations.forEach((a) => {
      const card = this.createAnnotationCard(a);
      this.dom.annotationsList.appendChild(card);
    });
  },

  createAnnotationCard(annotation) {
    const card = document.createElement('div');
    card.className = 'annotation-card';
    card.dataset.id = annotation.id;

    const initial = annotation.user_name.charAt(0).toUpperCase();
    const time = this.formatTime(annotation.created_at);
    const isMine = this.currentUser && annotation.user_id === this.currentUser.id;

    card.innerHTML = `
      <div class="annotation-excerpt">"${this.escHtml(annotation.text_excerpt)}"</div>
      ${annotation.note ? `<div class="annotation-note">${this.escHtml(annotation.note)}</div>` : ''}
      <div class="annotation-meta">
        <div class="annotation-avatar" style="background:${annotation.user_color}">${initial}</div>
        <span class="annotation-author">${this.escHtml(annotation.user_name)}</span>
        <span class="annotation-time">${time}</span>
      </div>
      ${annotation.audio_path ? this.createAudioPlayer(annotation) : ''}
      ${annotation.replyCount ? this.createReplies(annotation) : ''}
      <div class="annotation-actions">
        <button class="reply-btn" data-id="${annotation.id}">Reply</button>
        ${isMine ? `<button class="edit-btn" data-id="${annotation.id}">Edit</button>` : ''}
        ${isMine ? `<button class="delete-btn danger" data-id="${annotation.id}">Delete</button>` : ''}
      </div>
    `;

    card.querySelector('.reply-btn').addEventListener('click', () => {
      this.openRecordModal(annotation.text_excerpt, annotation.id);
    });

    if (isMine) {
      card.querySelector('.edit-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        this.startEditAnnotation(card, annotation);
      });

      card.querySelector('.delete-btn').addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = e.target.dataset.id;
        if (!confirm('Delete this annotation?')) return;
        try {
          await API.deleteAnnotation(id);
          this.highlightsRenderedChapter = null;
          clearTimeout(this._highlightRetryTimer);
          this._highlightRendering = false;
          await this.loadAnnotations();
          await this.loadAllBookAnnotations();
          await this.loadBooks();
        } catch (err) {
          console.error('Failed to delete annotation:', err);
        }
      });
    }

    return card;
  },

  startEditAnnotation(card, annotation) {
    const noteEl = card.querySelector('.annotation-note');
    const actionsEl = card.querySelector('.annotation-actions');

    const editHtml = `
      <div class="annotation-edit">
        <textarea class="annotation-edit-text" placeholder="Edit your note..." rows="3">${annotation.note || ''}</textarea>
        <div class="annotation-edit-actions">
          <button class="annotation-save-btn btn-primary">Save</button>
          <button class="annotation-cancel-btn">Cancel</button>
        </div>
      </div>
    `;

    if (noteEl) {
      noteEl.replaceWith(document.createRange().createContextualFragment(editHtml));
    } else {
      const excerptEl = card.querySelector('.annotation-excerpt');
      const editDiv = document.createRange().createContextualFragment(editHtml);
      excerptEl.after(editDiv);
    }

    const textarea = card.querySelector('.annotation-edit-text');
    textarea.focus();
    textarea.select();

    const saveBtn = card.querySelector('.annotation-save-btn');
    const cancelBtn = card.querySelector('.annotation-cancel-btn');

    const save = async () => {
      const newText = textarea.value.trim();
      if (!newText) return;
      saveBtn.textContent = 'Saving...';
      saveBtn.disabled = true;
      try {
        await API.updateAnnotation(annotation.id, newText);
        await this.loadAnnotations();
        await this.loadBooks();
      } catch (err) {
        alert('Failed to save: ' + err.message);
      } finally {
        saveBtn.textContent = 'Save';
        saveBtn.disabled = false;
      }
    };

    const cancel = () => {
      this.loadAnnotations();
    };

    saveBtn.addEventListener('click', save);
    cancelBtn.addEventListener('click', cancel);
    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.ctrlKey) save();
    });
  },

  createAudioPlayer(annotation) {
    const duration = annotation.duration || 10;
    const durationStr = this.formatDuration(duration);
    const bars = Array.from({ length: 20 }, () => {
      const h = 4 + Math.random() * 16;
      return `<div class="bar" style="height:${h}px"></div>`;
    }).join('');

    return `
      <div class="annotation-audio">
        <button class="audio-play-btn" data-audio="/api/voice/${annotation.audio_path}" data-duration="${duration}">
          ${this.playIconSvg()}
        </button>
        <div class="audio-waveform">${bars}</div>
        <span class="audio-duration">${durationStr}</span>
      </div>
    `;
  },

  createReplies(annotation) {
    if (!annotation.replies || !annotation.replies.length) return '';

    const repliesHtml = annotation.replies.map((r) => {
      const initial = r.user_name.charAt(0).toUpperCase();
      return `
        <div class="reply-item">
          <div class="reply-avatar" style="background:${r.user_color}">${initial}</div>
          <div class="reply-content">
            <span class="reply-author">${this.escHtml(r.user_name)}</span>
            ${r.note ? `<div class="reply-note">${this.escHtml(r.note)}</div>` : ''}
            ${r.audio_path ? `
              <div class="reply-audio">
                <button class="audio-play-btn" data-audio="/api/voice/${r.audio_path}" data-duration="${r.duration || 5}">
                  ${this.playIconSvg()}
                </button>
                <span class="audio-duration">${this.formatDuration(r.duration || 5)}</span>
              </div>
            ` : ''}
          </div>
        </div>
      `;
    }).join('');

    return `<div class="annotation-replies">${repliesHtml}</div>`;
  },

  playIconSvg() {
    return '<svg viewBox="0 0 12 12" fill="currentColor"><path d="M3 1.5v9l7-4.5z"/></svg>';
  },

  pauseIconSvg() {
    return '<svg viewBox="0 0 12 12" fill="currentColor"><rect x="2" y="1" width="3" height="10" rx="1"/><rect x="7" y="1" width="3" height="10" rx="1"/></svg>';
  },

  // ── Voice Recording ──
  mediaRecorder: null,
  audioChunks: [],
  recordedBlob: null,
  recordTimerInterval: null,
  recordSeconds: 0,
  replyToAnnotationId: null,

  openRecordModal(excerpt, replyToId = null, cfi = null) {
    try {
      this.replyToAnnotationId = replyToId;
      this.annotationCfi = cfi || this.selectedCfi;
      this.dom.recordExcerpt.textContent = excerpt || '';
      this.dom.recordModal.classList.remove('hidden');
      this.dom.recordActions.classList.add('hidden');
      this.dom.recordBtn.classList.remove('hidden');
      this.dom.stopBtn.classList.add('hidden');
      this.dom.recordTimer.textContent = '0:00';
      this.resetWaveform();
      this.setAnnotationMode('text');

      // Handle mobile keyboard visibility
      this.setupKeyboardHandling();

      // Focus the text area on mobile after a short delay
      setTimeout(() => {
        try { this.dom.annotationText.focus(); } catch {}
      }, 300);
    } catch (e) {
      console.error('[app] openRecordModal failed:', e);
    }
  },

  setupKeyboardHandling() {
    // Clean up any previously registered handlers
    this.cleanupKeyboardHandling();

    // Detect keyboard visibility using multiple strategies:
    // 1. Visual Viewport API (Chrome Android, modern browsers)
    // 2. window.innerHeight change (Android WebView)
    // 3. Focus/blur events on the textarea (iOS Safari fallback)
    const origHeight = window.innerHeight;
    let keyboardVisible = false;

    const setKeyboardState = (visible) => {
      if (visible === keyboardVisible) return;
      keyboardVisible = visible;
      this.dom.recordModal.classList.toggle('active-keyboard', visible);
      if (visible && window.visualViewport) {
        this.dom.recordModal.style.top = window.visualViewport.offsetTop + 'px';
      } else {
        this.dom.recordModal.style.top = '';
      }
    };

    // Strategy 1: Visual Viewport API
    if (window.visualViewport) {
      const vvHandler = () => {
        const diff = origHeight - window.visualViewport.height;
        setKeyboardState(diff > 80);
      };
      window.visualViewport.addEventListener('resize', vvHandler);
      window.visualViewport.addEventListener('scroll', vvHandler);
      this._vvHandler = vvHandler;
    }

    // Strategy 2: window resize (Android)
    const checkKeyboard = () => {
      const diff = origHeight - window.innerHeight;
      setKeyboardState(diff > 100);
    };
    this._keyboardCheckHandler = checkKeyboard;

    // Strategy 3: Focus/blur events (iOS Safari fallback)
    this._keyboardFocusHandler = () => {
      // On iOS, focus on a textarea brings up the keyboard but doesn't change
      // window.innerHeight. Use 300ms delay to allow keyboard animation to complete.
      setTimeout(() => {
        if (document.activeElement === this.dom.annotationText) {
          setKeyboardState(true);
        }
      }, 300);
    };
    this._keyboardBlurHandler = () => {
      if (this._saving) return;
      setTimeout(() => {
        setKeyboardState(false);
        // Scroll active element into view to recover from iOS scroll offset
        try {
          this.dom.recordModal.querySelector('.modal-content')?.scrollIntoView({ block: 'end', behavior: 'smooth' });
        } catch {}
      }, 350);
    };

    window.addEventListener('resize', checkKeyboard);
    this.dom.annotationText.addEventListener('focus', this._keyboardFocusHandler);
    this.dom.annotationText.addEventListener('blur', this._keyboardBlurHandler);
  },

  cleanupKeyboardHandling() {
    // Clean up Visual Viewport listeners
    if (this._vvHandler && window.visualViewport) {
      window.visualViewport.removeEventListener('resize', this._vvHandler);
      window.visualViewport.removeEventListener('scroll', this._vvHandler);
      this._vvHandler = null;
    }

    if (this._keyboardCheckHandler) {
      window.removeEventListener('resize', this._keyboardCheckHandler);
      this._keyboardCheckHandler = null;
    }
    if (this._keyboardFocusHandler) {
      this.dom.annotationText.removeEventListener('focus', this._keyboardFocusHandler);
      this._keyboardFocusHandler = null;
    }
    if (this._keyboardBlurHandler) {
      this.dom.annotationText.removeEventListener('blur', this._keyboardBlurHandler);
      this._keyboardBlurHandler = null;
    }
  },

  setAnnotationMode(mode) {
    this.annotationMode = mode;
    this.dom.modeTextBtn.classList.toggle('active', mode === 'text');
    this.dom.modeVoiceBtn.classList.toggle('active', mode === 'voice');
    this.dom.textAnnotationArea.style.display = mode === 'text' ? '' : 'none';
    this.dom.voiceAnnotationArea.style.display = mode === 'voice' ? '' : 'none';
    // Dismiss keyboard when switching away from text mode on mobile
    if (mode !== 'text' && document.activeElement === this.dom.annotationText) {
      this.dom.annotationText.blur();
    }
  },

  closeRecordModal() {
    this.dom.recordModal.classList.add('hidden');
    this.dom.recordModal.style.top = '';
    this.cleanupKeyboardHandling();
    this.clearIframeSelection();
    // Properly stop all media tracks to release the microphone
    if (this.mediaRecorder) {
      try {
        // Stop the recorder if it's still active
        if (this.mediaRecorder.state !== 'inactive') {
          this.mediaRecorder.stop();
        }
        // Explicitly stop all tracks from the associated stream
        if (this.mediaRecorder.stream) {
          this.mediaRecorder.stream.getTracks().forEach((t) => t.stop());
        }
      } catch {}
    }
    this.resetRecording();
    this.annotationCfi = null;
    this.selectedCfi = null;
  },

  // Detect best supported audio MIME type for MediaRecorder
  getAudioMimeType() {
    const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/aac', 'audio/ogg;codecs=opus', 'audio/ogg'];
    for (const t of types) {
      if (MediaRecorder.isTypeSupported(t)) return t;
    }
    return ''; // Let the browser pick its default
  },

  // Get file extension from MIME type
  getAudioExtension(mimeType) {
    if (!mimeType) return 'webm';
    if (mimeType.includes('mp4')) return 'mp4';
    if (mimeType.includes('ogg')) return 'ogg';
    if (mimeType.includes('aac')) return 'aac';
    return 'webm';
  },

  async startRecording() {
    this.dom.audioPlayer.pause();
    try {
      if (!window.isSecureContext) {
        alert('Microphone access requires a secure connection (HTTPS or localhost). Please serve this app over HTTPS or http://localhost.');
        return;
      }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        alert('Your browser does not support microphone access. Please use a modern browser (Chrome, Firefox, Edge, Safari).');
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = this.getAudioMimeType();
      this._recordingMimeType = mimeType;
      this.mediaRecorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      this.audioChunks = [];

      this.mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) this.audioChunks.push(e.data);
      };

      this.mediaRecorder.onstop = () => {
        const blobType = this._recordingMimeType || this.mediaRecorder?.mimeType || 'audio/webm';
        this.recordedBlob = new Blob(this.audioChunks, { type: blobType.split(';')[0] });
        stream.getTracks().forEach((t) => t.stop());
        this.dom.recordActions.classList.remove('hidden');
        this.dom.recordBtn.classList.add('hidden');
        this.dom.stopBtn.classList.remove('hidden');
        clearInterval(this.recordTimerInterval);
      };

      this.mediaRecorder.start();
      this.dom.recordBtn.classList.add('hidden');
      this.dom.stopBtn.classList.remove('hidden');

      // Timer
      this.recordSeconds = 0;
      this.recordTimerInterval = setInterval(() => {
        this.recordSeconds++;
        this.dom.recordTimer.textContent = this.formatDuration(this.recordSeconds);
      }, 1000);

      // Waveform animation
      this.dom.recordWaveform.querySelector('.waveform-bars')?.classList.add('recording');
      this.generateWaveformBars();

    } catch (err) {
      console.error('Microphone access error:', err);
      let msg = 'Could not access the microphone.\n\n';
      if (err.name === 'NotAllowedError') {
        msg += 'Microphone permission was denied. Check your browser settings to allow microphone access for this site.';
      } else if (err.name === 'NotFoundError') {
        msg += 'No microphone was found. Make sure a microphone is connected and working.';
      } else if (err.name === 'NotReadableError' || err.name === 'AbortError') {
        msg += 'The microphone is in use by another application. Close other apps using the microphone and try again.';
      } else if (err.name === 'TypeError') {
        msg += 'Microphone access is not available. Make sure you are using a supported browser (Chrome, Firefox, Edge, Safari).';
      } else {
        msg += `Error: ${err.message || err}`;
      }
      alert(msg);
    }
  },

  stopRecording() {
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      this.mediaRecorder.stop();
    }
    clearInterval(this.recordTimerInterval);
    this.dom.recordWaveform.querySelector('.waveform-bars')?.classList.remove('recording');
  },

  previewRecording() {
    if (!this.recordedBlob) return;

    const btn = this.dom.recordPreview;
    const isPlaying = btn.classList.contains('preview-playing');

    // If currently playing, pause it
    if (isPlaying) {
      this.dom.audioPlayer.pause();
      btn.classList.remove('preview-playing');
      btn.querySelector('span').textContent = 'Preview';
      return;
    }

    // Stop any other playing audio
    this.dom.audioPlayer.pause();

    // Create object URL from the recorded blob and play
    const url = URL.createObjectURL(this.recordedBlob);
    this.dom.audioPlayer.src = url;
    this.dom.audioPlayer.play();
    btn.classList.add('preview-playing');
    btn.querySelector('span').textContent = 'Pause';
  },

  resetRecording() {
    this.dom.audioPlayer.pause();
    const previewBtn = this.dom.recordPreview;
    if (previewBtn) {
      previewBtn.classList.remove('preview-playing');
      const span = previewBtn.querySelector('span');
      if (span) span.textContent = 'Preview';
    }
    this.audioChunks = [];
    this.recordedBlob = null;
    this.recordSeconds = 0;
    this.replyToAnnotationId = null;
    this.dom.recordTimer.textContent = '0:00';
    this.dom.recordActions.classList.add('hidden');
    this.dom.recordBtn.classList.remove('hidden');
    this.dom.stopBtn.classList.add('hidden');
    this.resetWaveform();
  },

  async saveAnnotation() {
     if (!this.recordedBlob || !this.currentBookId || !this.currentChapter) return;

     const btn = this.dom.recordSave;
     btn.textContent = 'Saving...';
     btn.disabled = true;

     try {
       const formData = new FormData();
       const ext = this.getAudioExtension(this._recordingMimeType || this.recordedBlob?.type || '');
       formData.append('audio', this.recordedBlob, `annotation-${Date.now()}.${ext}`);
       formData.append('bookId', this.currentBookId);
       formData.append('chapterHref', this.currentChapter);
       formData.append('textExcerpt', this.dom.recordExcerpt.textContent);
       formData.append('duration', this.recordSeconds);
       if (this.replyToAnnotationId) {
         formData.append('parentId', this.replyToAnnotationId);
       }
       if (this.annotationCfi) {
         formData.append('cfi', this.annotationCfi);
       }
       // Capture exact location index from the selected CFI for precise scrollbar marker positioning.
       // Call locationFromCfi NOW (before highlights modify the DOM) so the CFI is still valid.
       let locIdx = null;
       if (this.annotationCfi) {
         try {
           const pointCfi = this.cfiStartPoint(this.annotationCfi);
           locIdx = this.epub?.locations?.locationFromCfi?.(pointCfi);
         } catch {}
       }
       if (locIdx == null || locIdx < 0) {
         try { locIdx = this.epub?.locations?.current?.(); } catch {}
       }
       if (locIdx == null || locIdx < 0) locIdx = this.currentLocationIndex;
       if (locIdx != null && locIdx >= 0) {
         formData.append('locationIndex', locIdx);
       }

       await API.createVoiceAnnotation(formData);

       this.closeRecordModal();
       this.clearIframeSelection();
       // Hiding the modal triggers a viewport resize which causes epub.js
       // to briefly re-render the page.  Wait for the re-render to settle.
       await new Promise(resolve => setTimeout(resolve, 400));
       this.highlightsRenderedChapter = null;
       clearTimeout(this._highlightRetryTimer);
       this._highlightRendering = false;
       await this.loadAnnotations();
       await this.loadAllBookAnnotations();
       await this.loadBooks(); // Update counts
      } catch (err) {
        console.error('Failed to save annotation:', err);
        alert('Failed to save annotation. Please try again.');
      } finally {
       btn.textContent = 'Save Annotation';
       btn.disabled = false;
     }
   },

   async saveTextAnnotation() {
    const text = this.dom.annotationText.value.trim();
    if (!text || !this.currentBookId || !this.currentChapter) return;

    const btn = this.dom.saveTextBtn;
    btn.textContent = 'Saving...';
    btn.disabled = true;

   try {
       // Capture exact location index from the selected CFI for precise scrollbar marker positioning.
       // Call locationFromCfi NOW (before highlights modify the DOM) so the CFI is still valid.
       let locIdx = null;
       if (this.annotationCfi) {
         try {
           const pointCfi = this.cfiStartPoint(this.annotationCfi);
           locIdx = this.epub?.locations?.locationFromCfi?.(pointCfi);
         } catch {}
       }
       if (locIdx == null || locIdx < 0) {
         try { locIdx = this.epub?.locations?.current?.(); } catch {}
       }
       if (locIdx == null || locIdx < 0) locIdx = this.currentLocationIndex;

       const data = {
         bookId: this.currentBookId,
         chapterHref: this.currentChapter,
         textExcerpt: this.dom.recordExcerpt.textContent,
         note: text,
         cfi: this.annotationCfi,
         locationIndex: locIdx,
       };
       if (this.replyToAnnotationId) {
         data.parentId = this.replyToAnnotationId;
       }

       await API.createAnnotation(data);

     this.closeRecordModal();
        this.clearIframeSelection();
        // Hiding the modal triggers a viewport resize which causes epub.js
        // to briefly re-render the page.  Wait for the re-render to settle
        // before loading annotations and rendering highlights.
        await new Promise(resolve => setTimeout(resolve, 400));
        this.highlightsRenderedChapter = null;
        clearTimeout(this._highlightRetryTimer);
        this._highlightRendering = false;
        await this.loadAnnotations();
        await this.loadAllBookAnnotations();
        await this.loadBooks();
        // Second render pass after iframes have fully settled from the modal-close resize
        setTimeout(() => {
          if (this._currentChapterAnnotations && this._currentChapterAnnotations.length) {
            this._highlightRendering = false;
            this.renderHighlights(this._currentChapterAnnotations);
          }
        }, 500);
      } catch (err) {
        console.error('Failed to save annotation:', err);
        alert('Failed to save annotation. Please try again.');
      } finally {
        this._saving = false;
        btn.textContent = 'Save Note';
        btn.disabled = false;
      }
   },

  generateWaveformBars() {
    const container = this.dom.recordWaveform.querySelector('.waveform-bars');
    if (!container) {
      const bars = document.createElement('div');
      bars.className = 'waveform-bars';
      this.dom.recordWaveform.appendChild(bars);
    }
    const barContainer = this.dom.recordWaveform.querySelector('.waveform-bars');
    barContainer.innerHTML = '';
    for (let i = 0; i < 32; i++) {
      const bar = document.createElement('div');
      bar.className = 'bar';
      barContainer.appendChild(bar);
    }
  },

  resetWaveform() {
    const barContainer = this.dom.recordWaveform.querySelector('.waveform-bars');
    if (barContainer) {
      barContainer.innerHTML = '';
      barContainer.classList.remove('recording');
    }
  },

  // ── Upload ──
  openUploadModal() {
    this.dom.uploadModal.classList.remove('hidden');
    this.dom.dropZone.classList.remove('hidden');
    this.dom.uploadForm.classList.add('hidden');
    this.dom.fileInput.value = '';
  },

  closeUploadModal() {
    this.dom.uploadModal.classList.add('hidden');
  },

  handleFileSelect(e) {
    const file = e.target.files[0];
    if (file) this.processSelectedFile(file);
  },

  processSelectedFile(file) {
    this.selectedFile = file;
    this.dom.dropZone.classList.add('hidden');
    this.dom.uploadForm.classList.remove('hidden');
    this.dom.uploadFilename.textContent = file.name;
    this.dom.uploadSize.textContent = this.formatFileSize(file.size);

    // Auto-fill title from filename
    const title = file.name.replace('.epub', '').replace(/[_-]/g, ' ');
    this.dom.uploadTitle.value = title;
    this.dom.uploadAuthor.value = '';
  },

  async handleUpload() {
    if (!this.selectedFile) return;

    const title = this.dom.uploadTitle.value.trim() || this.selectedFile.name.replace('.epub', '');
    const author = this.dom.uploadAuthor.value.trim() || 'Unknown';

    const btn = this.dom.uploadSubmit;
    btn.textContent = 'Uploading...';
    btn.disabled = true;

    try {
      await API.uploadBook(this.selectedFile, title, author);
      this.closeUploadModal();
      await this.loadBooks();
    } catch (err) {
      if (err.message?.includes('Session expired')) {
        this.showLogin();
        return;
      }
      console.error('Upload failed:', err);
      alert('Upload failed: ' + err.message);
    } finally {
      btn.textContent = 'Add to Bookshelf';
      btn.disabled = false;
    }
  },

  // ── Progress Dashboard ──
  async renderProgress(bookId) {
    this.dom.progressSection.style.display = 'none';
    try {
      const { progress } = await API.getBookProgress(bookId);
      if (!progress || !progress.length) {
        this.dom.progressSection.style.display = 'none';
        return;
      }
      this.dom.progressSection.style.display = '';
      this.dom.progressList.innerHTML = '';
      progress.forEach((p) => {
        const el = document.createElement('div');
        el.className = 'progress-item';
        el.dataset.userId = p.user_id;
        const initial = p.user_name.charAt(0).toUpperCase();
        const chapter = this.cleanChapterName(p.chapter_href);
        el.innerHTML = `
          <div class="progress-avatar" style="background:${p.user_color}">${initial}</div>
          <div class="progress-info">
            <div class="progress-name">${this.escHtml(p.user_name)}</div>
            <div class="progress-bar-track">
              <div class="progress-bar-fill" style="--pct:${p.pct_complete}%"></div>
            </div>
          </div>
          <span class="progress-pct">${p.pct_complete}%</span>
        `;
        this.dom.progressList.appendChild(el);
      });
    } catch (err) {
      console.error('Failed to load progress:', err);
    }
  },

  cleanChapterName(href) {
    if (!href) return '';
    const parts = href.split('/');
    const filename = parts[parts.length - 1];
    return filename.replace(/\.[^.]+$/, '').replace(/[\[\]\-_.]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  },

  // ── Members ──
  async loadMembers() {
    try {
      const { members } = await API.getMembers();
      this.members = members;
      this.renderMembers();
    } catch {}
  },

  renderMembers() {
    this.dom.memberCount.textContent = this.members.length;
    this.dom.memberList.innerHTML = '';
    this.members.forEach((m) => {
      const el = document.createElement('div');
      el.className = 'member-item';
      const initial = m.name.charAt(0).toUpperCase();
      el.innerHTML = `
        <div class="member-avatar" style="background:${m.color}">${initial}</div>
        <span class="member-name">${this.escHtml(m.name)}</span>
      `;
      this.dom.memberList.appendChild(el);
    });
  },

  // ── Audio Playback ──
  // ── Bookmarks ──
  async loadBookmarks() {
    if (!this.currentBookId) return;
    try {
      const { bookmarks } = await API.getBookmarks(this.currentBookId);
      this.currentBookmarks = bookmarks;
      this.renderBookmarks(bookmarks);
      // Check if current chapter is bookmarked
      this.updateBookmarkState(bookmarks);
    } catch (err) {
      console.error('Failed to load bookmarks:', err);
    }
  },

  renderBookmarks(bookmarks) {
    this.dom.bookmarkList.innerHTML = '';
    if (!bookmarks.length) {
      this.dom.bookmarkList.innerHTML = '<p style="font-size:0.78rem;color:var(--text-muted);padding:4px 0;">No bookmarks yet</p>';
      return;
    }
    bookmarks.forEach((bm) => {
      const el = document.createElement('div');
      el.className = 'bookmark-item';
      el.dataset.id = bm.id;
      const chapter = this.cleanChapterName(bm.chapter_href);
      const initial = (bm.user_name || '?').charAt(0).toUpperCase();
      const color = bm.user_color || '#888';
      el.innerHTML = `
        <div class="bookmark-user-avatar" style="background:${color}">${initial}</div>
        <svg class="bookmark-icon" viewBox="0 0 16 16" fill="none">
          <path d="M3 2.5C3 1.94772 3.44772 1.5 4 1.5H12C12.5523 1.5 13 1.94772 13 2.5V14.5L8 11L3 14.5V2.5Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>
        </svg>
        <span class="bookmark-chapter" title="${this.escHtml(chapter)}">${this.escHtml(chapter)}</span>
        <span class="bookmark-user-name">${this.escHtml(bm.user_name || '')}</span>
        ${bm.note ? `<span class="bookmark-note">${this.escHtml(bm.note)}</span>` : ''}
        <button class="bookmark-delete" data-id="${bm.id}" title="Remove bookmark">✕</button>
      `;
      el.addEventListener('click', (e) => {
        if (e.target.closest('.bookmark-delete')) return;
        this.rendition?.display(bm.chapter_href);
      });
      el.querySelector('.bookmark-delete').addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          await API.deleteBookmark(bm.id);
          await this.loadBookmarks();
        } catch (err) {
          console.error('Failed to delete bookmark:', err);
        }
      });
      this.dom.bookmarkList.appendChild(el);
    });
  },

  updateBookmarkState(bookmarks) {
    if (!this.currentChapter || !bookmarks) return;
    const isBookmarked = bookmarks.some((bm) => bm.chapter_href === this.currentChapter);
    this.currentBookmark = isBookmarked ? bookmarks.find((bm) => bm.chapter_href === this.currentChapter) : null;
    this.dom.bookmarkToggle.classList.toggle('active', isBookmarked);
  },

  async toggleBookmark() {
    if (!this.currentBookId || !this.currentChapter) return;

    if (this.currentBookmark) {
      // Remove bookmark
      try {
        await API.deleteBookmark(this.currentBookmark.id);
        this.currentBookmark = null;
        this.dom.bookmarkToggle.classList.remove('active');
        await this.loadBookmarks();
      } catch (err) {
        console.error('Failed to remove bookmark:', err);
      }
    } else {
      // Open bookmark note modal
      this.openBookmarkModal();
    }
  },

  openBookmarkModal() {
    this.dom.bookmarkNoteText.value = '';
    this.dom.bookmarkModal.classList.remove('hidden');
    setTimeout(() => this.dom.bookmarkNoteText.focus(), 100);
  },

  closeBookmarkModal() {
    this.dom.bookmarkModal.classList.add('hidden');
    this.dom.bookmarkNoteText.value = '';
  },

  async saveBookmarkNote() {
    const note = this.dom.bookmarkNoteText.value.trim() || undefined;
    try {
      await API.createBookmark({
        bookId: this.currentBookId,
        chapterHref: this.currentChapter,
        note,
      });
      this.closeBookmarkModal();
      await this.loadBookmarks();
    } catch (err) {
      console.error('Failed to create bookmark:', err);
    }
  },

  bindAudioPlayback() {
    this.dom.annotationsList.addEventListener('click', (e) => {
      const btn = e.target.closest('.audio-play-btn');
      if (!btn) return;

      const url = btn.dataset.audio;
      const isPlaying = btn.classList.contains('playing');

      // Reset all buttons
      document.querySelectorAll('.audio-play-btn.playing').forEach((b) => {
        b.classList.remove('playing');
        b.innerHTML = this.playIconSvg();
      });

      if (isPlaying) {
        this.dom.audioPlayer.pause();
        return;
      }

      this.dom.audioPlayer.src = url;
      this.dom.audioPlayer.play();
      btn.classList.add('playing');
      btn.innerHTML = this.pauseIconSvg();
    });
  },

  // ── Panel Tabs ──
  switchPanelTab(tab) {
    // No-op: only one tab now
  },

  // ── Export Annotations ──
  async exportAnnotations() {
    if (!this.currentBookId) return;

    try {
      const data = await API.exportAnnotations(this.currentBookId);
      const json = JSON.stringify(data, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const slug = `${data.book.title} - ${data.book.author}`.replace(/[^a-zA-Z0-9\s-]/g, '').replace(/\s+/g, '-').toLowerCase();
      const date = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `${slug}-annotations-${date}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Failed to export annotations:', err);
      alert('Failed to export annotations.');
    }
  },

  // ── Utilities ──
  escHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  },

  formatTime(isoString) {
    const d = new Date(isoString + 'Z');
    const now = new Date();
    const diff = now - d;
    if (diff < 60000) return 'just now';
    if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
    if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  },

  formatDuration(seconds) {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  },

  formatFileSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1048576).toFixed(1) + ' MB';
  },
};

// Expose App on window for iframe scripts to access
window.App = App;

// ── Bootstrap ──
document.addEventListener('DOMContentLoaded', () => {
  App.init();
  App.bindAudioPlayback();
});
