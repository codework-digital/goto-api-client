/**
 * @typedef {Object} ClientConfig
 * @property {string} client_id - The Client ID from GoTo Developer Portal
 * @property {string} [client_secret] - The Client Secret (required for Node.js/Server-side)
 * @property {string} redirect_uri - The callback URI registered for the client
 * @property {string[]} [scopes] - Default scopes to request
 * @property {Object} [store] - Custom token storage implementation
 */

/**
 * @typedef {Object} TokenSet
 * @property {string} access_token - The access token
 * @property {string} refresh_token - The refresh token
 * @property {number} expires_in - Seconds until expiration
 * @property {number} expires_at - Timestamp (ms) when token expires
 * @property {string} token_type - Token type (Bearer)
 * @property {string} scope - Scopes granted
 * @property {string} principal - User email
 */

class GoToConnectClient {
    /**
     * Initialize the GoTo Connect OAuth Client
     * @param {ClientConfig} config 
     */
    constructor(config) {
        if (!config.client_id) throw new Error('client_id is required');
        if (!config.redirect_uri) throw new Error('redirect_uri is required');

        this.client_id = config.client_id;
        this.client_secret = config.client_secret;
        this.redirect_uri = config.redirect_uri;
        this.defaultScopes = config.scopes || [];

        // Environment detection
        this.isNode = typeof process !== 'undefined' && process.versions && process.versions.node;
        this.isBrowser = typeof window !== 'undefined' && typeof window.document !== 'undefined';

        // Check for client secret in strict browser mode if deemed necessary, 
        // strictly following "Never expose client_secret in browser code" recommendation.
        if (this.isBrowser && this.client_secret) {
            console.warn('GoToConnectClient: client_secret should not be exposed in browser environments. ensure this is a secure context.');
        }

        // Initialize Store
        this.store = config.store || this._getDefaultStore();

        // Base URLs
        this.authBaseUrl = 'https://authentication.logmeininc.com/oauth';
        this.apiBaseUrl = 'https://api.goto.com';
    }

    /**
     * Generate the Authorization URL for the user to visit
     * @param {string[]} [scopes] - Array of scopes to request. Defaults to config.scopes.
     * @param {string} [state] - Optional state parameter for CSRF protection
     * @returns {string} The authorization URL
     */
    getAuthorizationUrl(scopes = this.defaultScopes, state = '') {
        const params = new URLSearchParams({
            response_type: 'code',
            client_id: this.client_id,
            redirect_uri: this.redirect_uri,
            scope: scopes.join(' ')
        });

        if (state) {
            params.append('state', state);
        }

        return `${this.authBaseUrl}/authorize?${params.toString()}`;
    }

    /**
     * Handle the OAuth callback, extract code, and exchange for tokens
     * @param {string} callbackUrl - The full URL received at the callback (including query params)
     * @returns {Promise<TokenSet>} The token set
     */
    async handleCallback(callbackUrl) {
        const url = new URL(callbackUrl); // works in Node (valid URL) and Browser
        const code = url.searchParams.get('code');
        const error = url.searchParams.get('error');

        if (error) {
            throw new Error(`OAuth Error: ${error} - ${url.searchParams.get('error_description') || ''}`);
        }

        if (!code) {
            throw new Error('No authorization code found in callback URL');
        }

        return this._exchangeCodeForToken(code);
    }

    /**
     * Exchange authorization code for access token
     * @private
     * @param {string} code 
     * @returns {Promise<TokenSet>}
     */
    async _exchangeCodeForToken(code) {
        const body = new URLSearchParams({
            grant_type: 'authorization_code',
            code: code,
            redirect_uri: this.redirect_uri,
            client_id: this.client_id // Explicitly requested by doc in body too
        });

        return this._requestToken(body);
    }

    /**
     * Refresh the access token using the stored refresh token
     * @returns {Promise<TokenSet>}
     */
    async refreshAccessToken() {
        const tokens = await this.store.getItem('goto_tokens');
        if (!tokens || !tokens.refresh_token) {
            throw new Error('No refresh token available');
        }

        const body = new URLSearchParams({
            grant_type: 'refresh_token',
            refresh_token: tokens.refresh_token
        });

        return this._requestToken(body);
    }

    /**
     * Internal method to make token requests
     * @private
     * @param {URLSearchParams} body 
     * @returns {Promise<TokenSet>}
     */
    async _requestToken(body) {
        if (!this.client_secret) {
            throw new Error('client_secret is required for code/refresh token exchange');
        }

        const authHeader = this._getBasicAuthHeader();

        try {
            const response = await this._fetch(`${this.authBaseUrl}/token`, {
                method: 'POST',
                headers: {
                    'Authorization': authHeader,
                    'Content-Type': 'application/x-www-form-urlencoded'
                },
                body: body.toString()
            });

            if (!response.ok) {
                const errText = await response.text();
                throw new Error(`Token request failed: ${response.status} ${response.statusText} - ${errText}`);
            }

            const data = await response.json();

            // Calculate expiry time
            const now = Date.now();
            const tokenSet = {
                ...data,
                expires_at: now + (data.expires_in * 1000)
            };

            await this.store.setItem('goto_tokens', tokenSet);
            return tokenSet;

        } catch (error) {
            console.error('Token request error:', error);
            throw error;
        }
    }

    /**
     * Make an authenticated API request
     * @param {string} endpoint - API endpoint (e.g. '/users/v1/me')
     * @param {Object} [options] - Fetch options
     * @returns {Promise<any>}
     */
    async request(endpoint, options = {}) {
        // Ensure valid token
        if (!(await this.isAuthenticated())) {
            // Try refresh if we have a refresh token
            const tokens = await this.store.getItem('goto_tokens');
            if (tokens && tokens.refresh_token) {
                await this.refreshAccessToken();
            } else {
                throw new Error('Not authenticated and no refresh token available');
            }
        }

        // Get fresh token
        let tokens = await this.store.getItem('goto_tokens');

        // Construct URL
        const url = endpoint.startsWith('http') ? endpoint : `${this.apiBaseUrl}${endpoint}`;

        const makeRequest = async (accessToken) => {
            const headers = {
                ...options.headers,
                'Authorization': `Bearer ${accessToken}`,
                'Content-Type': 'application/json'
            };

            return this._fetch(url, {
                ...options,
                headers
            });
        };

        let response = await makeRequest(tokens.access_token);

        // Handle 401 Unauthorized - Retry once with refresh
        if (response.status === 401) {
            console.log('Received 401, attempting token refresh...');
            try {
                tokens = await this.refreshAccessToken();
                response = await makeRequest(tokens.access_token);
            } catch (refreshError) {
                await this.store.removeItem('goto_tokens');
                throw new Error('Session expired: Unable to refresh token');
            }
        }

        if (!response.ok) {
            throw new Error(`API Request Failed: ${response.status} ${response.statusText}`);
        }

        // Return JSON if possible, else text
        const contentType = response.headers.get('content-type');
        if (contentType && contentType.includes('application/json')) {
            return response.json();
        }
        return response.text();
    }

    /**
     * Check if client has a valid access token
     * @returns {Promise<boolean>}
     */
    async isAuthenticated() {
        const tokens = await this.store.getItem('goto_tokens');
        if (!tokens || !tokens.access_token) return false;

        // Buffer of 60 seconds
        return Date.now() < (tokens.expires_at - 60000);
    }

    /**
     * Helper for Basic Auth Header
     * @private
     */
    _getBasicAuthHeader() {
        const credentials = `${this.client_id}:${this.client_secret}`;
        let encoded;

        if (this.isNode) {
            encoded = Buffer.from(credentials).toString('base64');
        } else {
            encoded = btoa(credentials);
        }

        return `Basic ${encoded}`;
    }

    /**
     * Universal fetch wrapper
     * @private
     */
    async _fetch(url, options) {
        if (this.isBrowser) {
            return window.fetch(url, options);
        } else {
            // In Node 18+ fetch is global
            if (global.fetch) {
                return global.fetch(url, options);
            } else {
                // Fallback for older Node versions or if user didn't polyfill
                // Using dynamic import or assuming 'node-fetch' if user provides it?
                // For this snippet, we assume Node 18+ or a polyfill is present as per modern standards.
                // But let's try to require it if missing
                try {
                    const nodeFetch = require('node-fetch');
                    return nodeFetch(url, options);
                } catch (e) {
                    throw new Error('fetch is not defined. Please use Node.js 18+ or install node-fetch');
                }
            }
        }
    }

    /**
     * Get default storage based on environment
     * @private
     */
    _getDefaultStore() {
        if (this.isBrowser) {
            return {
                getItem: async (key) => {
                    const item = localStorage.getItem(key);
                    return item ? JSON.parse(item) : null;
                },
                setItem: async (key, value) => {
                    localStorage.setItem(key, JSON.stringify(value));
                },
                removeItem: async (key) => {
                    localStorage.removeItem(key);
                }
            };
        } else {
            // Simple in-memory store for Node.js (non-persistent by default)
            // Users should provide their own file-based or database store for production
            const memoryStorage = new Map();
            return {
                getItem: async (key) => memoryStorage.get(key),
                setItem: async (key, value) => { memoryStorage.set(key, value); },
                removeItem: async (key) => { memoryStorage.delete(key); }
            };
        }
    }
}

// Export for Node.js or Browser
if (typeof module !== 'undefined' && module.exports) {
    module.exports = GoToConnectClient;
} else if (typeof window !== 'undefined') {
    window.GoToConnectClient = GoToConnectClient;
}
