// ── API Client ──
const API = {
  baseUrl: '/api',
  token: null,

  setToken(token, user) {
    this.token = token;
    localStorage.setItem('study-token', token);
    if (user) localStorage.setItem('study-user', JSON.stringify(user));
    // Set cookie for SSE EventSource connections (can't send custom headers)
    document.cookie = `sessionToken=${token}; Path=/; SameSite=Strict`;
  },

  getUser() {
    const stored = localStorage.getItem('study-user');
    return stored ? JSON.parse(stored) : null;
  },

  headers() {
    const h = { 'Content-Type': 'application/json' };
    if (this.token) h['x-session-token'] = this.token;
    return h;
  },

  async request(path, options = {}) {
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...options,
      credentials: 'include',
      headers: { ...this.headers(), ...(options.headers || {}) },
    });
    const data = await res.json();
    if (res.status === 401) {
      localStorage.removeItem('study-token');
      localStorage.removeItem('study-user');
      document.cookie = 'sessionToken=; Path=/; SameSite=Strict; Max-Age=0';
      this.token = null;
      throw new Error('Session expired. Please log in again.');
    }
    if (!res.ok) throw new Error(data.error || 'Request failed');
    return data;
  },

  // Auth
  async setup(passphrase) {
    return this.request('/auth/setup', { method: 'POST', body: JSON.stringify({ passphrase }) });
  },

  async login(passphrase, name) {
    return this.request('/auth/login', { method: 'POST', body: JSON.stringify({ passphrase, name }) });
  },

  async getStatus() {
    return this.request('/auth/status');
  },

  async getMembers() {
    return this.request('/auth/members');
  },

  // Books
  async getBooks() {
    return this.request('/books');
  },

  async getBook(id) {
    return this.request(`/books/${id}`);
  },

  async uploadBook(file, title, author) {
    const formData = new FormData();
    formData.append('epub', file);
    formData.append('title', title);
    formData.append('author', author);
    const h = this.token ? { 'x-session-token': this.token } : {};
    const res = await fetch(`${this.baseUrl}/books/upload`, {
      method: 'POST',
      credentials: 'include',
      headers: h,
      body: formData,
    });
    const data = await res.json();
    if (res.status === 401) {
      localStorage.removeItem('study-token');
      localStorage.removeItem('study-user');
      document.cookie = 'sessionToken=; Path=/; SameSite=Strict; Max-Age=0';
      this.token = null;
      throw new Error('Session expired. Please log in again.');
    }
    if (!res.ok) throw new Error(data.error || 'Upload failed');
    return data;
  },

  async deleteBook(id) {
    return this.request(`/books/${id}`, { method: 'DELETE' });
  },

  async saveProgress(bookId, chapterHref, cfi, currentLocation, totalLocations) {
    return this.request(`/books/${bookId}/progress`, {
      method: 'POST',
      body: JSON.stringify({ chapterHref, cfi, currentLocation, totalLocations }),
    });
  },

  async getBookProgress(bookId) {
    return this.request(`/books/${bookId}/progress`);
  },

  // Annotations
  async getAnnotations(bookId, chapterHref) {
    return this.request(`/annotations/book/${bookId}/chapter/${encodeURIComponent(chapterHref)}`);
  },

  async getAllAnnotations(bookId) {
    return this.request(`/annotations/book/${bookId}`);
  },

  async createAnnotation(data) {
    return this.request('/annotations', { method: 'POST', body: JSON.stringify(data) });
  },

  async updateAnnotation(id, note) {
    return this.request(`/annotations/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ note }),
    });
  },

  async deleteAnnotation(id) {
    return this.request(`/annotations/${id}`, { method: 'DELETE' });
  },

  async createVoiceAnnotation(formData) {
    const h = this.token ? { 'x-session-token': this.token } : {};
    const res = await fetch(`${this.baseUrl}/annotations/with-voice`, {
      method: 'POST',
      credentials: 'include',
      headers: h,
      body: formData,
    });
    const data = await res.json();
    if (res.status === 401) {
      localStorage.removeItem('study-token');
      localStorage.removeItem('study-user');
      document.cookie = 'sessionToken=; Path=/; SameSite=Strict; Max-Age=0';
      this.token = null;
      throw new Error('Session expired. Please log in again.');
    }
    if (!res.ok) throw new Error(data.error || 'Failed to create annotation');
    return data;
  },

  async exportAnnotations(bookId) {
    return this.request(`/annotations/export/${bookId}`);
  },

  // Bookmarks
  async getBookmarks(bookId) {
    return this.request(`/bookmarks/${bookId}`);
  },

  async createBookmark(data) {
    return this.request('/bookmarks', { method: 'POST', body: JSON.stringify(data) });
  },

  async deleteBookmark(id) {
    return this.request(`/bookmarks/${id}`, { method: 'DELETE' });
  },

 };

// Restore token from storage (user is restored via getUser() in checkAuth)
const storedToken = localStorage.getItem('study-token');
if (storedToken) {
  API.token = storedToken;
  // Set cookie for SSE EventSource connections (can't send custom headers)
  document.cookie = `sessionToken=${storedToken}; Path=/; SameSite=Strict`;
}
