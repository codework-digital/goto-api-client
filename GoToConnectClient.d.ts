export interface ClientConfig {
    /** The Client ID from GoTo Developer Portal */
    client_id: string;
    /** The Client Secret (required for Node.js/Server-side, avoid in browser) */
    client_secret?: string;
    /** The callback URI registered for the client */
    redirect_uri: string;
    /** Default scopes to request */
    scopes?: string[];
    /** Custom token storage implementation */
    store?: TokenStore;
}

export interface TokenSet {
    access_token: string;
    refresh_token?: string;
    token_type: string;
    expires_in: number;
    expires_at?: number;
    scope?: string;
    principal?: string;
    [key: string]: any;
}

export interface TokenStore {
    getItem(key: string): Promise<TokenSet | null>;
    setItem(key: string, value: TokenSet): Promise<void>;
    removeItem(key: string): Promise<void>;
}

export declare class GoToConnectClient {
    client_id: string;
    client_secret?: string;
    redirect_uri: string;
    defaultScopes: string[];
    isNode: boolean;
    isBrowser: boolean;
    store: TokenStore;
    authBaseUrl: string;
    apiBaseUrl: string;

    constructor(config: ClientConfig);

    /**
     * Generate the Authorization URL for the user to visit
     */
    getAuthorizationUrl(scopes?: string[], state?: string): string;

    /**
     * Handle the OAuth callback, extract code, and exchange for tokens
     */
    handleCallback(callbackUrl: string): Promise<TokenSet>;

    /**
     * Refresh the access token using the stored refresh token
     */
    refreshAccessToken(): Promise<TokenSet>;

    /**
     * Make an authenticated API request
     */
    request(endpoint: string, options?: RequestInit): Promise<any>;

    /**
     * Check if client has a valid access token
     */
    isAuthenticated(): Promise<boolean>;
}

export default GoToConnectClient;
